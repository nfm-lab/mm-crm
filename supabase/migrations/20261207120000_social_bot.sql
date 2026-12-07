-- Bot (Gemini) também no Direct do Instagram, no Messenger e nos comentários
alter table social_accounts add column if not exists bot_dm boolean not null default false;
alter table social_accounts add column if not exists bot_comments text not null default 'off';
alter table social_accounts drop constraint if exists social_accounts_bot_comments_check;
alter table social_accounts add constraint social_accounts_bot_comments_check check (bot_comments in ('off','public','private'));
alter table social_threads add column if not exists bot_enabled boolean not null default true;
alter table social_comments add column if not exists bot_replied boolean not null default false;
-- Modo teste: se tiver nomes/@, o bot só responde essas pessoas nas redes sociais (vazio = todo mundo)
alter table bot_settings add column if not exists social_test_users text[] not null default '{}';

drop function if exists list_social_accounts();
create function list_social_accounts()
returns table(page_id text, page_name text, ig_user_id text, ig_username text, picture_url text, subscribed boolean,
              active boolean, connected_by text, created_at timestamptz, login text, token_expires_at timestamptz,
              bot_dm boolean, bot_comments text)
language sql stable security definer set search_path = public as $$
  select page_id, page_name, ig_user_id, ig_username, picture_url, subscribed, active, connected_by, created_at,
         login, token_expires_at, bot_dm, bot_comments
  from social_accounts where public.is_crm_user() order by created_at;
$$;
grant execute on function list_social_accounts() to authenticated;

create or replace function set_social_bot(p_page_id text, p_bot_dm boolean, p_bot_comments text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_crm_admin() then
    raise exception 'Só administradores podem ligar o bot nas contas.';
  end if;
  update social_accounts set bot_dm = p_bot_dm, bot_comments = p_bot_comments where page_id = p_page_id;
end $$;
revoke execute on function set_social_bot(text, boolean, text) from public, anon;
grant execute on function set_social_bot(text, boolean, text) to authenticated;
