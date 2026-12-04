-- ===== CRM =====
create table if not exists public.pipeline_stages (
  id serial primary key,
  name text not null,
  color text not null default '#94a3b8',
  position int not null default 0,
  is_won boolean default false,
  is_lost boolean default false
);
alter table public.pipeline_stages enable row level security;
create policy stages_rw on public.pipeline_stages for all to authenticated using (public.is_crm_user()) with check (public.is_crm_user());
insert into public.pipeline_stages (name, color, position, is_won, is_lost)
select * from (values
  ('Novo lead', '#3b82f6', 1, false, false),
  ('Em atendimento', '#f59e0b', 2, false, false),
  ('Cadastrado no site', '#8b5cf6', 3, false, false),
  ('Pedido enviado', '#06b6d4', 4, false, false),
  ('Cliente', '#10b981', 5, true, false),
  ('Perdido', '#ef4444', 6, false, true)
) v where not exists (select 1 from public.pipeline_stages);

alter table public.wa_contacts
  add column if not exists stage_id int references public.pipeline_stages(id),
  add column if not exists email text,
  add column if not exists company text,
  add column if not exists document text,       -- CNPJ/CPF
  add column if not exists city text,
  add column if not exists state text,
  add column if not exists deal_value numeric(12,2),
  add column if not exists owner_email text,
  add column if not exists custom jsonb default '{}'::jsonb,
  add column if not exists marketing_opt_in boolean default false,
  add column if not exists opt_in_at timestamptz,
  add column if not exists opt_in_source text,
  add column if not exists opted_out boolean default false,
  add column if not exists opted_out_at timestamptz,
  add column if not exists source text;         -- anúncio, site, importação...

update public.wa_contacts set stage_id = (select id from public.pipeline_stages where position = 1) where stage_id is null;
alter table public.wa_contacts alter column stage_id set default 1;

create table if not exists public.contact_notes (
  id bigserial primary key,
  wa_id text not null references public.wa_contacts(wa_id) on delete cascade,
  author_email text,
  body text not null,
  created_at timestamptz default now()
);
alter table public.contact_notes enable row level security;
create policy notes_rw on public.contact_notes for all to authenticated using (public.is_crm_user()) with check (public.is_crm_user());
create index if not exists contact_notes_wa on public.contact_notes (wa_id, created_at desc);

-- ===== Números conectados (token por número, só o backend lê) =====
alter table public.wa_business_numbers
  add column if not exists access_token text,
  add column if not exists business_id text,
  add column if not exists quality_rating text,
  add column if not exists messaging_limit text,
  add column if not exists status text,
  add column if not exists coexistence_synced_at timestamptz,
  add column if not exists label text;
-- O painel nunca lê a tabela (tem token); lê pela função segura abaixo
drop policy if exists numbers_r on public.wa_business_numbers;
create policy numbers_r on public.wa_business_numbers for select to authenticated using (false);
create or replace function public.list_business_numbers()
returns table (phone_number_id text, waba_id text, display_phone_number text, verified_name text, mode text,
               active boolean, business_id text, quality_rating text, messaging_limit text, status text,
               coexistence_synced_at timestamptz, label text, created_at timestamptz)
language sql stable security definer set search_path = public as $$
  select phone_number_id, waba_id, display_phone_number, verified_name, mode, active, business_id,
         quality_rating, messaging_limit, status, coexistence_synced_at, label, created_at
  from wa_business_numbers where public.is_crm_user() order by created_at;
$$;
revoke execute on function public.list_business_numbers() from public, anon;
grant execute on function public.list_business_numbers() to authenticated;

-- ===== Modelos e campanhas =====
create table if not exists public.wa_templates (
  id text primary key,                 -- id do modelo na Meta
  waba_id text not null,
  name text not null,
  language text not null,
  category text,
  status text,
  components jsonb,
  quality text,
  updated_at timestamptz default now()
);
alter table public.wa_templates enable row level security;
create policy templates_r on public.wa_templates for select to authenticated using (public.is_crm_user());

create table if not exists public.campaigns (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  phone_number_id text not null,
  template_id text references public.wa_templates(id),
  template_name text not null,
  language text not null,
  category text,
  params jsonb default '{}'::jsonb,     -- {"header": {...}, "body": ["{{nome}}", "texto fixo"]}
  audience jsonb default '{}'::jsonb,   -- {"stage_ids":[...], "tags":[...], "only_opt_in": true}
  status text not null default 'draft' check (status in ('draft','scheduled','running','paused','done','canceled')),
  scheduled_at timestamptz,
  started_at timestamptz,
  finished_at timestamptz,
  created_by text,
  created_at timestamptz default now(),
  est_cost numeric(12,2)
);
alter table public.campaigns enable row level security;
create policy campaigns_rw on public.campaigns for all to authenticated using (public.is_crm_user()) with check (public.is_crm_user());

create table if not exists public.campaign_recipients (
  campaign_id uuid references public.campaigns(id) on delete cascade,
  wa_id text not null references public.wa_contacts(wa_id) on delete cascade,
  status text not null default 'pending' check (status in ('pending','sent','failed','skipped')),
  message_id text,
  error text,
  sent_at timestamptz,
  primary key (campaign_id, wa_id)
);
alter table public.campaign_recipients enable row level security;
create policy recipients_r on public.campaign_recipients for select to authenticated using (public.is_crm_user());
create index if not exists campaign_recipients_msg on public.campaign_recipients (message_id);

-- Relatório da campanha (entregues/lidas vêm dos status do webhook; respostas = mensagens do cliente até 3 dias após o envio)
create or replace function public.campaign_report(cid uuid)
returns table (total bigint, pending bigint, sent bigint, delivered bigint, read bigint, replied bigint, failed bigint, skipped bigint)
language sql stable security definer set search_path = public as $$
  select count(*),
         count(*) filter (where r.status = 'pending'),
         count(*) filter (where r.status = 'sent'),
         count(*) filter (where m.status in ('delivered','read')),
         count(*) filter (where m.status = 'read'),
         count(*) filter (where exists (select 1 from wa_messages i where i.wa_id = r.wa_id and i.direction = 'in'
                                          and i.sent_at > r.sent_at and i.sent_at < r.sent_at + interval '3 days')),
         count(*) filter (where r.status = 'failed' or m.status = 'failed'),
         count(*) filter (where r.status = 'skipped')
  from campaign_recipients r left join wa_messages m on m.id = r.message_id
  where r.campaign_id = cid and public.is_crm_user();
$$;
revoke execute on function public.campaign_report(uuid) from public, anon;
grant execute on function public.campaign_report(uuid) to authenticated;

-- Configurações internas (só backend): chave do agendador, gerada no próprio banco
create table if not exists public.internal_settings (key text primary key, value text not null);
alter table public.internal_settings enable row level security;
insert into public.internal_settings (key, value)
values ('cron_key', encode(gen_random_bytes(24), 'hex')) on conflict do nothing;

-- Preço estimado (configurável no painel)
alter table public.bot_settings add column if not exists marketing_price_brl numeric(8,4) default 0.3217;

alter publication supabase_realtime add table public.campaign_recipients, public.campaigns;
