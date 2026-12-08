-- Respostas prontas: gatilhos de story, link ig.me/m.me (?ref=) e resposta padrão
alter table public.auto_flows drop constraint if exists auto_flows_match_check;
alter table public.auto_flows add constraint auto_flows_match_check
  check (match in ('contains','exact','any','story_reply','story_mention','ref','default'));
comment on column public.auto_flows.match is 'contains|exact|any (comentários) | story_reply|story_mention|ref (Direct) | default (nada casou e a IA não respondeu; 1x a cada 12h por conversa)';
