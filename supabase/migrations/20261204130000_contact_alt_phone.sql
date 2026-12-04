-- WhatsApp alternativo informado pelo cliente (ficha do contato)
alter table public.wa_contacts add column if not exists alt_phone text;
