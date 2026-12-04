-- Quem pode usar o painel (e-mails autorizados)
create table if not exists public.crm_users (
  email text primary key,
  name text,
  created_at timestamptz default now()
);
alter table public.crm_users enable row level security;

create or replace function public.is_crm_user() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.crm_users where lower(email) = lower(auth.jwt()->>'email'));
$$;

create policy crm_users_self on public.crm_users for select to authenticated using (public.is_crm_user());

-- Acesso do painel às tabelas de conversa
create policy contacts_rw on public.wa_contacts for all to authenticated using (public.is_crm_user()) with check (public.is_crm_user());
create policy messages_r on public.wa_messages for select to authenticated using (public.is_crm_user());
create policy numbers_r on public.wa_business_numbers for select to authenticated using (public.is_crm_user());

-- Configuração do bot (linha única)
create table if not exists public.bot_settings (
  id int primary key default 1 check (id = 1),
  enabled boolean default false,
  model text default 'gemini-flash-latest',
  instructions text default 'Você é a atendente virtual da Uma Bala. Responda em português do Brasil, de forma simpática, curta e objetiva, usando apenas as informações da base de conhecimento. Se não souber a resposta ou o cliente pedir para falar com uma pessoa, diga que vai chamar um atendente.',
  handoff_message text default 'Vou chamar uma pessoa do nosso time para te ajudar, só um instante! 😊',
  handoff_keywords text[] default array['atendente','humano','pessoa','falar com alguém'],
  updated_at timestamptz default now()
);
insert into public.bot_settings (id) values (1) on conflict do nothing;
alter table public.bot_settings enable row level security;
create policy bot_settings_rw on public.bot_settings for all to authenticated using (public.is_crm_user()) with check (public.is_crm_user());

-- Base de conhecimento
create table if not exists public.kb_sources (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('faq','link','file','text')),
  title text not null,
  question text,              -- FAQ
  answer text,                -- FAQ
  url text,                   -- link
  file_path text,             -- arquivo no storage
  content text,               -- texto extraído
  status text default 'pending' check (status in ('pending','processing','ready','error')),
  error text,
  active boolean default true,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);
alter table public.kb_sources enable row level security;
create policy kb_sources_rw on public.kb_sources for all to authenticated using (public.is_crm_user()) with check (public.is_crm_user());

create table if not exists public.kb_chunks (
  id bigserial primary key,
  source_id uuid not null references public.kb_sources(id) on delete cascade,
  content text not null,
  tsv tsvector generated always as (to_tsvector('portuguese', content)) stored
);
create index if not exists kb_chunks_tsv on public.kb_chunks using gin (tsv);
alter table public.kb_chunks enable row level security;
create policy kb_chunks_r on public.kb_chunks for select to authenticated using (public.is_crm_user());

-- Busca dos trechos mais relevantes (usada pelo bot)
create or replace function public.kb_search(q text, k int default 6)
returns table (content text, title text, rank real)
language sql stable set search_path = public as $$
  select c.content, s.title, ts_rank(c.tsv, websearch_to_tsquery('portuguese', q)) as rank
  from kb_chunks c join kb_sources s on s.id = c.source_id
  where s.active and s.status = 'ready'
    and c.tsv @@ websearch_to_tsquery('portuguese', q)
  order by rank desc
  limit k;
$$;

-- Registro do que o bot fez
alter table public.wa_messages add column if not exists sent_by text; -- 'bot' | 'agent:<email>' | null

-- Arquivos da base
insert into storage.buckets (id, name, public) values ('kb-files','kb-files', false) on conflict do nothing;
create policy kb_files_rw on storage.objects for all to authenticated
  using (bucket_id = 'kb-files' and public.is_crm_user())
  with check (bucket_id = 'kb-files' and public.is_crm_user());

-- Tempo real para o painel
alter publication supabase_realtime add table public.wa_messages, public.wa_contacts;
