-- Login unificado: vínculo Instagram <-> Página (para buscar perfil com o token da Página quando o unificado não tem acesso)
alter table public.social_accounts add column if not exists linked_page_id text;
update public.social_accounts set linked_page_id = '103363478908580'
  where page_id = '17841450735825787' and login = 'unified' and linked_page_id is null;

-- Move conversas/comentários do Instagram da Página (caminho antigo) para a conta do login unificado,
-- mesclando quando a conversa nova já existe (perfil, não lidas, datas).
create or replace function public.move_instagram_history(old_page text, ig text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if old_page is null or ig is null or old_page = ig then return; end if;
  -- conversa nova já existe: completa com os dados da antiga
  update social_threads n set
    name            = coalesce(n.name, o.name),
    username        = coalesce(n.username, o.username),
    profile_pic     = coalesce(n.profile_pic, o.profile_pic),
    wa_id           = coalesce(n.wa_id, o.wa_id),
    unread          = n.unread + o.unread,
    created_at      = least(n.created_at, o.created_at),
    last_message_at = greatest(n.last_message_at, o.last_message_at),
    last_inbound_at = greatest(n.last_inbound_at, o.last_inbound_at)
  from social_threads o
  where o.channel = 'instagram' and o.page_id = old_page and n.id = 'instagram:' || ig || ':' || o.user_id;
  insert into social_threads (id, channel, page_id, user_id, name, username, profile_pic, wa_id,
                              last_message_at, last_inbound_at, unread, created_at)
  select 'instagram:' || ig || ':' || user_id, channel, ig, user_id, name, username, profile_pic, wa_id,
         last_message_at, last_inbound_at, unread, created_at
  from social_threads where channel = 'instagram' and page_id = old_page
  on conflict (id) do nothing;
  update social_messages m set thread_id = 'instagram:' || ig || ':' || t.user_id
  from social_threads t where m.thread_id = t.id and t.channel = 'instagram' and t.page_id = old_page;
  delete from social_threads where channel = 'instagram' and page_id = old_page;
  update social_comments set page_id = ig where channel = 'instagram' and page_id = old_page;
end $$;
revoke execute on function public.move_instagram_history(text, text) from public, anon, authenticated;
