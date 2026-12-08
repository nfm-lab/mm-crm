-- Respostas prontas: gatilho "qualquer comentário"
alter table public.auto_flows drop constraint if exists auto_flows_match_check;
alter table public.auto_flows add constraint auto_flows_match_check check (match in ('contains','exact','any'));
