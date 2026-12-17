-- Motivo de rejeição dos modelos (sincronizado da Meta pelo wa-admin; o painel mostra na lista de modelos)
alter table public.wa_templates add column if not exists rejected_reason text;
