-- Relatório por fluxo (eventos: execução, mensagens, cliques em botões, dados coletados) e sequências no WhatsApp.

create table if not exists public.flow_events (
  id bigserial primary key,
  company_id uuid not null default public.company_default() references public.companies(id) on delete cascade,
  flow_id uuid not null references public.auto_flows(id) on delete cascade,
  conv text not null,                 -- wa:<wa_id> ou id da conversa do Direct/Messenger
  kind text not null check (kind in ('run','sent','buttons','click','collected','stopped','webhook_ok','webhook_fail')),
  step int,
  label text,
  data jsonb,
  at timestamptz not null default now()
);
create index if not exists flow_events_flow_at on public.flow_events (flow_id, at desc);
create index if not exists flow_events_conv on public.flow_events (company_id, conv, kind, at desc);
alter table public.flow_events enable row level security;
drop policy if exists flow_events_r on public.flow_events;
create policy flow_events_r on public.flow_events for select to authenticated using (company_id = public.current_company());

create or replace function public.flow_report(p_flow uuid, p_days int default 30) returns jsonb
language sql stable security invoker set search_path = public as $$
  with ev as (
    select * from flow_events where flow_id = p_flow and at > now() - make_interval(days => greatest(coalesce(p_days, 30), 1))
  )
  select jsonb_build_object(
    'runs', (select count(*) from ev where kind = 'run'),
    'people', (select count(distinct conv) from ev where kind = 'run'),
    'sent', (select count(*) from ev where kind = 'sent'),
    'clicks', (select count(*) from ev where kind = 'click'),
    'stopped', (select count(*) from ev where kind = 'stopped'),
    'webhook_ok', (select count(*) from ev where kind = 'webhook_ok'),
    'webhook_fail', (select count(*) from ev where kind = 'webhook_fail'),
    'steps', coalesce((select jsonb_agg(x order by x.step) from (
        select step, count(*) filter (where kind = 'sent') sent, count(*) filter (where kind = 'buttons') shown,
               count(*) filter (where kind = 'click') clicks, count(*) filter (where kind = 'collected') collected
        from ev where step is not null group by step) x), '[]'::jsonb),
    'buttons', coalesce((select jsonb_agg(x order by x.step, x.clicks desc) from (
        select step, label, count(*) clicks from ev where kind = 'click' group by step, label) x), '[]'::jsonb),
    'collected', coalesce((select jsonb_agg(x order by x.total desc) from (
        select label, count(*) total from ev where kind = 'collected' group by label) x), '[]'::jsonb),
    'daily', coalesce((select jsonb_agg(x order by x.day) from (
        select to_char(date_trunc('day', at at time zone 'America/Sao_Paulo'), 'YYYY-MM-DD') as day,
               count(*) filter (where kind = 'run') runs, count(*) filter (where kind = 'click') clicks
        from ev group by 1) x), '[]'::jsonb)
  );
$$;
grant execute on function public.flow_report(uuid, int) to authenticated;

-- Sequências: mensagens programadas (modelos aprovados ou texto dentro de 24 h) para contatos do WhatsApp.
create table if not exists public.sequences (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.company_default() references public.companies(id) on delete cascade,
  name text not null,
  active boolean not null default false,
  phone_number_id text,
  stop_on_reply boolean not null default true,
  steps jsonb not null default '[]'::jsonb,  -- [{delay_hours, kind template|text, template_name, language, category, params{header?, body[]}, text}]
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.sequences enable row level security;
drop policy if exists sequences_rw on public.sequences;
create policy sequences_rw on public.sequences for all to authenticated
  using (company_id = public.current_company()) with check (company_id = public.current_company());

create table if not exists public.sequence_enrollments (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.company_default() references public.companies(id) on delete cascade,
  sequence_id uuid not null references public.sequences(id) on delete cascade,
  wa_id text not null,
  step int not null default 0,
  next_at timestamptz not null default now(),
  status text not null default 'active' check (status in ('active','done','stopped')),
  stop_reason text,
  last_error text,
  attempts int not null default 0,
  source text,
  enrolled_at timestamptz not null default now(),
  last_sent_at timestamptz,
  updated_at timestamptz not null default now()
);
create unique index if not exists sequence_enrollments_one_active on public.sequence_enrollments (sequence_id, wa_id) where status = 'active';
create index if not exists sequence_enrollments_due on public.sequence_enrollments (next_at) where status = 'active';
alter table public.sequence_enrollments enable row level security;
drop policy if exists sequence_enrollments_rw on public.sequence_enrollments;
create policy sequence_enrollments_rw on public.sequence_enrollments for all to authenticated
  using (company_id = public.current_company()) with check (company_id = public.current_company());

-- Inscreve contatos (por etiqueta ou lista de números) na sequência. Quem saiu do marketing (opted_out) fica de fora.
create or replace function public.sequence_enroll(p_seq uuid, p_tag text default null, p_wa_ids text[] default null)
returns int language plpgsql security invoker set search_path = public as $$
declare s sequences; n int;
begin
  select * into s from sequences where id = p_seq;
  if s.id is null then raise exception 'sequência não encontrada'; end if;
  insert into sequence_enrollments (company_id, sequence_id, wa_id, next_at, source)
  select s.company_id, s.id, c.wa_id,
         now() + make_interval(mins => round(coalesce((s.steps->0->>'delay_hours')::numeric, 0) * 60)::int),
         case when p_tag is not null then 'etiqueta:' || p_tag else 'manual' end
  from wa_contacts c
  where c.company_id = s.company_id and not coalesce(c.opted_out, false)
    and ((p_tag is not null and p_tag = any(c.tags)) or (p_wa_ids is not null and c.wa_id = any(p_wa_ids)))
  on conflict do nothing;
  get diagnostics n = row_count;
  return n;
end $$;
grant execute on function public.sequence_enroll(uuid, text, text[]) to authenticated;

create or replace function public.tick_sequences() returns void
language plpgsql security definer set search_path = public, extensions as $$
declare k text;
begin
  if not exists (select 1 from sequence_enrollments e join sequences s on s.id = e.sequence_id
                 where e.status = 'active' and e.next_at <= now() and s.active) then
    return;
  end if;
  select value into k from internal_settings where key = 'cron_key';
  perform net.http_post(
    url := 'https://utkdcbtjmkedpucjnbuz.supabase.co/functions/v1/sequence-run',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-key', k),
    body := '{}'::jsonb
  );
end $$;
revoke execute on function public.tick_sequences() from public, anon, authenticated;

select cron.unschedule('mm-crm-sequences') where exists (select 1 from cron.job where jobname = 'mm-crm-sequences');
select cron.schedule('mm-crm-sequences', '*/5 * * * *', 'select public.tick_sequences();');
