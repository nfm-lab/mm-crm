revoke execute on function public.is_crm_user() from public, anon;
grant execute on function public.is_crm_user() to authenticated;
revoke execute on function public.kb_search(text, int) from public, anon;
