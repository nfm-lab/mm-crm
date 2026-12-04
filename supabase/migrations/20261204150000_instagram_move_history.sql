-- Ao conectar um Instagram pelo login unificado, leva as conversas e comentários que estavam na Página
-- (caminho antigo, login do Facebook) para a conta nova (page_id = ig_user_id). Só o backend chama.
create or replace function public.move_instagram_history(old_page text, ig text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if old_page is null or ig is null or old_page = ig then return; end if;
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
