-- Instagram pela "API com login unificado" (Login do Facebook para Empresas + configuração), sem Página obrigatória.
-- Contas desse tipo ficam em social_accounts com page_id = ig_user_id e login = 'unified'.
alter table public.social_accounts add column if not exists login text not null default 'facebook';
alter table public.social_accounts drop constraint if exists social_accounts_login_check;
alter table public.social_accounts add constraint social_accounts_login_check check (login in ('facebook', 'unified'));
alter table public.social_accounts add column if not exists token_expires_at timestamptz;   -- null = não expira

-- ID da configuração do login unificado (não é segredo; o administrador preenche no painel)
alter table public.bot_settings add column if not exists ig_login_config_id text;

drop function if exists public.list_social_accounts();
create function public.list_social_accounts()
returns table (page_id text, page_name text, ig_user_id text, ig_username text, picture_url text,
               subscribed boolean, active boolean, connected_by text, created_at timestamptz,
               login text, token_expires_at timestamptz)
language sql stable security definer set search_path = public as $$
  select page_id, page_name, ig_user_id, ig_username, picture_url, subscribed, active, connected_by, created_at,
         login, token_expires_at
  from social_accounts where public.is_crm_user() order by created_at;
$$;
revoke execute on function public.list_social_accounts() from public, anon;
grant execute on function public.list_social_accounts() to authenticated;
