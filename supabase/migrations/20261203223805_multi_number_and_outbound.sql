-- Números da empresa conectados ao CRM
create table if not exists public.wa_business_numbers (
  phone_number_id text primary key,
  waba_id         text not null,
  display_phone_number text,
  verified_name   text,
  mode            text check (mode in ('cloud_api','coexistence')) default 'cloud_api',
  active          boolean default true,
  created_at      timestamptz default now()
);
alter table public.wa_business_numbers enable row level security;

insert into public.wa_business_numbers (phone_number_id, waba_id, display_phone_number, verified_name, mode)
values ('1582555324934590','1454186872987244','+1 555-837-7487','SAC Uma Bala','cloud_api')
on conflict (phone_number_id) do nothing;

-- Cada mensagem sabe por qual número da empresa passou
alter table public.wa_messages add column if not exists business_phone_number_id text;
create index if not exists wa_messages_business_phone on public.wa_messages (business_phone_number_id, sent_at desc);

-- Recupera mensagens já gravadas a partir dos eventos brutos
update public.wa_messages m
set business_phone_number_id = e.payload->'value'->'metadata'->>'phone_number_id'
from public.wa_webhook_events e
where m.business_phone_number_id is null
  and e.payload->'value'->'messages'->0->>'id' = m.id;
