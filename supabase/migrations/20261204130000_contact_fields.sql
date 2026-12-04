-- Campos da ficha preenchidos pela equipe
alter table public.wa_contacts add column if not exists alt_phone text;      -- outro WhatsApp do cliente
alter table public.wa_contacts add column if not exists customer_name text;  -- nome do cliente (tem prioridade sobre o perfil do WhatsApp)
