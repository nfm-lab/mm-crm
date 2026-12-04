-- ===== Agenda (Google Agenda) para agendamentos pelo bot =====
-- Conexão: tokens ficam só no backend (o painel lê pela função calendar_status)
create table if not exists public.calendar_connections (
  provider         text primary key default 'google' check (provider in ('google')),
  account_email    text,
  refresh_token    text not null,
  access_token     text,
  token_expires_at timestamptz,
  calendar_id      text default 'primary',
  calendar_name    text,
  connected_by     text,
  connected_at     timestamptz default now()
);
alter table public.calendar_connections enable row level security; -- sem políticas: só service_role

create table if not exists public.oauth_states (
  state      text primary key,
  email      text not null,
  return_to  text not null,
  created_at timestamptz default now()
);
alter table public.oauth_states enable row level security; -- só service_role

create or replace function public.calendar_status()
returns table (provider text, account_email text, calendar_id text, calendar_name text, connected_by text, connected_at timestamptz)
language sql stable security definer set search_path = public as $$
  select provider, account_email, calendar_id, calendar_name, connected_by, connected_at
  from calendar_connections where public.is_crm_user();
$$;
revoke execute on function public.calendar_status() from public, anon;
grant execute on function public.calendar_status() to authenticated;

-- Regras de disponibilidade (linha única)
create table if not exists public.scheduling_settings (
  id               int primary key default 1 check (id = 1),
  bot_can_schedule boolean not null default false,
  timezone         text not null default 'America/Sao_Paulo',
  slot_minutes     int not null default 30 check (slot_minutes between 10 and 480),
  buffer_minutes   int not null default 0 check (buffer_minutes between 0 and 240),
  min_notice_hours int not null default 2 check (min_notice_hours between 0 and 720),
  max_days_ahead   int not null default 14 check (max_days_ahead between 1 and 180),
  -- dia da semana (0 = domingo) → lista de intervalos ["09:00","12:00"]
  hours            jsonb not null default '{"1":[["09:00","18:00"]],"2":[["09:00","18:00"]],"3":[["09:00","18:00"]],"4":[["09:00","18:00"]],"5":[["09:00","18:00"]]}',
  event_title      text not null default 'Atendimento {{nome}} (WhatsApp)',
  updated_at       timestamptz default now()
);
insert into public.scheduling_settings (id) values (1) on conflict do nothing;
alter table public.scheduling_settings enable row level security;
create policy sched_r on public.scheduling_settings for select to authenticated using (public.is_crm_user());
create policy sched_admin_w on public.scheduling_settings for update to authenticated using (public.is_crm_admin()) with check (public.is_crm_admin());

-- Agendamentos feitos pelo CRM (painel agora, bot no futuro)
create table if not exists public.appointments (
  id              uuid primary key default gen_random_uuid(),
  wa_id           text references public.wa_contacts(wa_id) on delete set null,
  title           text not null,
  start_at        timestamptz not null,
  end_at          timestamptz not null,
  google_event_id text,
  status          text not null default 'confirmed' check (status in ('confirmed', 'canceled')),
  created_by      text,
  created_at      timestamptz default now()
);
create index if not exists appointments_start on public.appointments (start_at);
alter table public.appointments enable row level security;
create policy appointments_r on public.appointments for select to authenticated using (public.is_crm_user());
