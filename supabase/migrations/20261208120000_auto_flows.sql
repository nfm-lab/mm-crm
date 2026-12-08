-- Respostas prontas (fluxos por palavra-chave, sem IA) para WhatsApp, Direct/Messenger e comentários
create table if not exists public.auto_flows (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  channel text not null check (channel in ('whatsapp','dm','comment')),
  status text not null default 'test' check (status in ('off','test','on')),
  account_id text,                                   -- page_id (dm/comment) ou phone_number_id (whatsapp); null = todas
  keywords text[] not null default '{}',
  match text not null default 'contains' check (match in ('contains','exact')),
  media_id text,                                     -- comentário: só neste post (null = qualquer post)
  public_replies text[] not null default '{}',       -- comentário: uma é sorteada para responder em público (Instagram)
  steps jsonb not null default '[]'::jsonb,          -- [{ text, delay, buttons: [] }]
  runs integer not null default 0,
  last_run_at timestamptz,
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.auto_flows enable row level security;
drop policy if exists auto_flows_rw on public.auto_flows;
create policy auto_flows_rw on public.auto_flows for all to authenticated using (public.is_crm_user()) with check (public.is_crm_user());

-- comentário → Direct: a Meta só deixa 1 mensagem até a pessoa responder; o resto do fluxo fica aguardando aqui
alter table public.social_threads add column if not exists pending_flow_id uuid references public.auto_flows(id) on delete set null;
alter table public.social_threads add column if not exists pending_step integer;
alter table public.social_threads add column if not exists pending_at timestamptz;

create or replace function public.flow_ran(p_id uuid) returns void language sql security definer set search_path = public as $$
  update auto_flows set runs = runs + 1, last_run_at = now() where id = p_id;
$$;
revoke execute on function public.flow_ran(uuid) from public, anon, authenticated;
