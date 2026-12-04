-- Busca por qualquer palavra relevante (OU), ranqueando por quantas batem
create or replace function public.kb_search(q text, k int default 6)
returns table (content text, title text, rank real)
language sql stable set search_path = public as $$
  with query as (
    select nullif(replace(plainto_tsquery('portuguese', q)::text, '&', '|'), '')::tsquery as tq
  )
  select c.content, s.title, ts_rank_cd(c.tsv, query.tq) as rank
  from kb_chunks c join kb_sources s on s.id = c.source_id, query
  where query.tq is not null and s.active and s.status = 'ready' and c.tsv @@ query.tq
  order by rank desc
  limit k;
$$;

insert into public.crm_users (email, name) values ('nataliamfiorini@gmail.com', 'Natalia Fiorini')
on conflict do nothing;
