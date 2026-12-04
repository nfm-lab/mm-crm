create table if not exists public.wa_contacts (
  wa_id        text primary key,
  name         text,
  saved_name   text,
  first_name   text,
  in_app_contacts boolean default false,
  tags         text[] default '{}',
  bot_enabled  boolean default true,
  last_message_at timestamptz,
  created_at   timestamptz default now(),
  updated_at   timestamptz default now()
);
create table if not exists public.wa_messages (
  id           text primary key,
  wa_id        text not null references public.wa_contacts(wa_id) on delete cascade,
  direction    text not null check (direction in ('in','out')),
  source       text not null check (source in ('cloud_api','app','history')),
  type         text,
  body         text,
  status       text,
  error        jsonb,
  payload      jsonb not null,
  sent_at      timestamptz,
  created_at   timestamptz default now()
);
create index if not exists wa_messages_wa_id_sent_at on public.wa_messages (wa_id, sent_at desc);
create table if not exists public.wa_webhook_events (
  id           bigserial primary key,
  field        text,
  payload      jsonb not null,
  received_at  timestamptz default now()
);
create index if not exists wa_webhook_events_field on public.wa_webhook_events (field, received_at desc);
alter table public.wa_contacts enable row level security;
alter table public.wa_messages enable row level security;
alter table public.wa_webhook_events enable row level security;
