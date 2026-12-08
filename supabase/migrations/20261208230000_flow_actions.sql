-- Respostas prontas: boas-vindas (WhatsApp), ações nos passos (etiqueta, etapa, pedir dado, só seguidores) e mídia
alter table public.auto_flows drop constraint if exists auto_flows_match_check;
alter table public.auto_flows add constraint auto_flows_match_check
  check (match in ('contains', 'exact', 'any', 'story_reply', 'story_mention', 'ref', 'default', 'welcome'));
comment on column public.auto_flows.steps is
  '[{text, delay, buttons, media:{url,type,name}, tags_add, tags_remove, stage_id, collect, collect_key, collect_retry, followers_only, gate_text}]';

-- Direct/Messenger: etiquetas e dados coletados na própria conversa; tipo da espera (continue | collect | collect_retry | gate)
alter table public.social_threads add column if not exists tags text[] not null default '{}';
alter table public.social_threads add column if not exists fields jsonb not null default '{}';
alter table public.social_threads add column if not exists pending_kind text;

-- WhatsApp: fluxo esperando a resposta do cliente (pedir dado)
alter table public.wa_contacts add column if not exists pending_flow_id uuid references public.auto_flows(id) on delete set null;
alter table public.wa_contacts add column if not exists pending_step integer;
alter table public.wa_contacts add column if not exists pending_at timestamptz;
alter table public.wa_contacts add column if not exists pending_kind text;

-- Imagens, vídeos e PDFs das Respostas prontas (públicos: a Meta busca pelo link). Pasta = id da empresa.
insert into storage.buckets (id, name, public, file_size_limit)
values ('flow-media', 'flow-media', true, 16777216)
on conflict (id) do update set public = true, file_size_limit = 16777216;
drop policy if exists flow_media_rw on storage.objects;
create policy flow_media_rw on storage.objects for all to authenticated
  using (bucket_id = 'flow-media' and public.is_crm_user() and (storage.foldername(name))[1] = public.current_company()::text)
  with check (bucket_id = 'flow-media' and public.is_crm_user() and (storage.foldername(name))[1] = public.current_company()::text);
