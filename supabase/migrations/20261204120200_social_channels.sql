-- ===== Instagram (Direct + comentários) e Facebook Messenger / comentários da Página =====
create table if not exists public.social_accounts (
  page_id      text primary key,
  page_name    text,
  ig_user_id   text unique,
  ig_username  text,
  picture_url  text,
  access_token text not null,          -- token da Página (só o backend lê)
  subscribed   boolean default false,
  active       boolean default true,
  connected_by text,
  created_at   timestamptz default now()
);
alter table public.social_accounts enable row level security; -- sem políticas: painel usa a função abaixo

create or replace function public.list_social_accounts()
returns table (page_id text, page_name text, ig_user_id text, ig_username text, picture_url text,
               subscribed boolean, active boolean, connected_by text, created_at timestamptz)
language sql stable security definer set search_path = public as $$
  select page_id, page_name, ig_user_id, ig_username, picture_url, subscribed, active, connected_by, created_at
  from social_accounts where public.is_crm_user() order by created_at;
$$;
revoke execute on function public.list_social_accounts() from public, anon;
grant execute on function public.list_social_accounts() to authenticated;

-- Conversas de Direct/Messenger: id = '<canal>:<page_id>:<id do usuário>'
create table if not exists public.social_threads (
  id              text primary key,
  channel         text not null check (channel in ('instagram', 'messenger')),
  page_id         text not null,
  user_id         text not null,
  name            text,
  username        text,
  profile_pic     text,
  wa_id           text references public.wa_contacts(wa_id) on delete set null,
  last_message_at timestamptz,
  last_inbound_at timestamptz,
  unread          int not null default 0,
  created_at      timestamptz default now()
);
create index if not exists social_threads_last on public.social_threads (last_message_at desc);

create table if not exists public.social_messages (
  id          text primary key,           -- mid da Meta
  thread_id   text not null references public.social_threads(id) on delete cascade,
  direction   text not null check (direction in ('in', 'out')),
  body        text,
  attachments jsonb,
  sent_by     text,                        -- 'agent:<email>' | 'app' (respondido no app da Meta) | null
  sent_at     timestamptz,
  payload     jsonb
);
create index if not exists social_messages_thread on public.social_messages (thread_id, sent_at);

-- Comentários em posts/reels do Instagram e posts da Página
create table if not exists public.social_comments (
  id              text primary key,
  channel         text not null check (channel in ('instagram', 'facebook')),
  page_id         text not null,
  media_id        text,
  media_caption   text,
  media_permalink text,
  parent_id       text,                    -- resposta a outro comentário
  from_id         text,
  from_name       text,
  body            text,
  direction       text not null default 'in' check (direction in ('in', 'out')),
  replied         boolean not null default false,
  private_replied boolean not null default false,
  hidden          boolean not null default false,
  done            boolean not null default false,  -- marcado como resolvido no painel
  sent_by         text,
  created_at      timestamptz default now(),
  payload         jsonb
);
create index if not exists social_comments_created on public.social_comments (created_at desc);
create index if not exists social_comments_parent on public.social_comments (parent_id);

alter table public.social_threads enable row level security;
alter table public.social_messages enable row level security;
alter table public.social_comments enable row level security;
create policy social_threads_rw on public.social_threads for all to authenticated using (public.is_crm_user()) with check (public.is_crm_user());
create policy social_messages_r on public.social_messages for select to authenticated using (public.is_crm_user());
create policy social_comments_r on public.social_comments for select to authenticated using (public.is_crm_user());
create policy social_comments_u on public.social_comments for update to authenticated using (public.is_crm_user()) with check (public.is_crm_user());

alter publication supabase_realtime add table public.social_threads, public.social_messages, public.social_comments;
