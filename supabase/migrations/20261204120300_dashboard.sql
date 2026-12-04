-- ===== Dashboard do CRM: tudo em uma chamada =====
create or replace function public.crm_dashboard(period_days int default 30)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  tz constant text := 'America/Sao_Paulo';
  since timestamptz := date_trunc('day', now() at time zone tz - make_interval(days => greatest(period_days, 1) - 1)) at time zone tz;
  result jsonb;
begin
  if not public.is_crm_user() then raise exception 'sem acesso'; end if;

  with
  m as (
    select wa_id, direction, sent_at, sent_by, source,
           lag(direction) over (partition by wa_id order by sent_at) as prev
    from wa_messages
    where sent_at >= since - interval '1 day' and source <> 'history'
  ),
  turns as (  -- cada vez que o cliente "puxa" a conversa
    select wa_id, sent_at from m where direction = 'in' and (prev is null or prev = 'out') and sent_at >= since
  ),
  resp as (
    select t.sent_at,
           (select min(o.sent_at) from wa_messages o
             where o.wa_id = t.wa_id and o.direction = 'out' and o.sent_at > t.sent_at
               and o.sent_at < t.sent_at + interval '24 hours'
               and coalesce(o.sent_by, '') not like 'campaign:%') as answered_at
    from turns t
  ),
  last_msg as (
    select distinct on (wa_id) wa_id, direction, sent_at from wa_messages
    where source <> 'history' order by wa_id, sent_at desc
  ),
  days_s as (
    select d::date as day from generate_series((since at time zone tz)::date, (now() at time zone tz)::date, interval '1 day') d
  )
  select jsonb_build_object(
    'since', since,
    'contacts', jsonb_build_object(
      'total', (select count(*) from wa_contacts),
      'new', (select count(*) from wa_contacts where created_at >= since),
      'opt_in', (select count(*) from wa_contacts where marketing_opt_in and not coalesce(opted_out, false)),
      'opted_out', (select count(*) from wa_contacts where opted_out),
      'pipeline_value', (select coalesce(sum(c.deal_value), 0) from wa_contacts c
                          left join pipeline_stages s on s.id = c.stage_id where not coalesce(s.is_lost, false))
    ),
    'messages', jsonb_build_object(
      'in', (select count(*) from m where direction = 'in' and sent_at >= since),
      'out', (select count(*) from m where direction = 'out' and sent_at >= since),
      'bot', (select count(*) from m where direction = 'out' and sent_at >= since and sent_by = 'bot'),
      'agent', (select count(*) from m where direction = 'out' and sent_at >= since and sent_by like 'agent:%'),
      'campaign', (select count(*) from m where direction = 'out' and sent_at >= since and sent_by like 'campaign:%'),
      'app', (select count(*) from m where direction = 'out' and sent_at >= since and source = 'app'),
      'conversations', (select count(distinct wa_id) from m where direction = 'in' and sent_at >= since)
    ),
    'service', jsonb_build_object(
      'turns', (select count(*) from resp),
      'answered', (select count(*) from resp where answered_at is not null),
      'median_response_min', (select round((percentile_cont(0.5) within group (order by extract(epoch from answered_at - sent_at) / 60))::numeric, 1)
                               from resp where answered_at is not null),
      'waiting_now', (select count(*) from last_msg where direction = 'in' and sent_at > now() - interval '7 days'),
      'handoff', (select count(*) from wa_contacts where 'humano' = any(tags))
    ),
    'daily', (select coalesce(jsonb_agg(jsonb_build_object(
        'day', d.day,
        'conversations', (select count(distinct wa_id) from m where direction = 'in' and (sent_at at time zone tz)::date = d.day),
        'in', (select count(*) from m where direction = 'in' and (sent_at at time zone tz)::date = d.day),
        'out', (select count(*) from m where direction = 'out' and (sent_at at time zone tz)::date = d.day),
        'new_contacts', (select count(*) from wa_contacts where (created_at at time zone tz)::date = d.day)
      ) order by d.day), '[]') from days_s d),
    'stages', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', s.id, 'name', s.name, 'color', s.color, 'is_won', s.is_won, 'is_lost', s.is_lost,
        'count', (select count(*) from wa_contacts c where c.stage_id = s.id),
        'value', (select coalesce(sum(deal_value), 0) from wa_contacts c where c.stage_id = s.id)
      ) order by s.position), '[]') from pipeline_stages s),
    'tags', (select coalesce(jsonb_agg(x order by (x->>'count')::int desc), '[]') from (
        select jsonb_build_object('name', t, 'count', count(*), 'color', (select color from tags where name = t)) x
        from wa_contacts, unnest(tags) t group by t order by count(*) desc limit 8) q),
    'sources', (select coalesce(jsonb_agg(x), '[]') from (
        select jsonb_build_object('source', src, 'count', n) x from (
          select coalesce(nullif(split_part(source, ':', 1), ''), 'conversa direta') src, count(*) n
          from wa_contacts where created_at >= since group by 1 order by 2 desc limit 6) z) q),
    'campaigns', (select jsonb_build_object(
        'count', count(distinct c.id),
        'sent', count(r.*) filter (where r.status = 'sent'),
        'delivered', count(r.*) filter (where wm.status in ('delivered', 'read')),
        'read', count(r.*) filter (where wm.status = 'read'),
        'failed', count(r.*) filter (where r.status = 'failed' or wm.status = 'failed'),
        'est_cost', (select coalesce(sum(est_cost), 0) from campaigns where created_at >= since and status <> 'canceled'))
      from campaigns c
      left join campaign_recipients r on r.campaign_id = c.id
      left join wa_messages wm on wm.id = r.message_id
      where c.created_at >= since),
    'social', jsonb_build_object(
      'dm_threads', (select count(distinct thread_id) from social_messages where direction = 'in' and sent_at >= since),
      'dm_in', (select count(*) from social_messages where direction = 'in' and sent_at >= since),
      'comments', (select count(*) from social_comments where direction = 'in' and created_at >= since),
      'comments_pending', (select count(*) from social_comments where direction = 'in' and not replied and not private_replied and not done and not hidden)
    ),
    'appointments_upcoming', (select count(*) from appointments where status = 'confirmed' and start_at >= now())
  ) into result;
  return result;
end $$;
revoke execute on function public.crm_dashboard(int) from public, anon;
grant execute on function public.crm_dashboard(int) to authenticated;
