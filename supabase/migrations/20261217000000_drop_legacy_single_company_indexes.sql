-- Sobras da migração para multiempresas: impediam o mesmo WhatsApp de ser contato de duas empresas
-- e cada empresa de ter a própria agenda. As chaves certas (company_id, ...) já existem.
drop index if exists public.wa_contacts_wa_id_tmp;
drop index if exists public.calendar_connections_provider_tmp;
