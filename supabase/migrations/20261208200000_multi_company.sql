-- Multiempresas (opção 1): um banco só, coluna company_id em todas as tabelas de dados e RLS pela empresa
-- selecionada pelo usuário (crm_users.current_company_id). O painel não precisa filtrar: o banco já entrega
-- só os dados da empresa atual. As Edge Functions (service role) informam a empresa pelo número/página;
-- quando esquecem, gatilhos deduzem a empresa pelo registro pai e, por último, vale a empresa padrão.

-- 1) Empresas e membros -------------------------------------------------------------------------------
create table if not exists public.companies (
  id uuid primary key default gen_random_uuid(),
  name text not null check (btrim(name) <> ''),
  created_by text,
  created_at timestamptz not null default now()
);
alter table public.companies enable row level security;

create table if not exists public.company_members (
  company_id uuid not null references public.companies(id) on delete cascade,
  email text not null references public.crm_users(email) on update cascade on delete cascade,
  role text not null default 'agent' check (role in ('admin', 'agent')),
  created_at timestamptz not null default now(),
  primary key (company_id, email)
);
alter table public.company_members enable row level security;

alter table public.crm_users
  add column if not exists is_owner boolean not null default false,
  add column if not exists current_company_id uuid references public.companies(id) on delete set null;

do $$
declare cid uuid;
begin
  if exists (select 1 from internal_settings where key = 'default_company') then return; end if;
  insert into companies (name, created_by) values ('Qual é o Rolê SP', 'migração') returning id into cid;
  insert into internal_settings (key, value) values ('default_company', cid::text);
  insert into company_members (company_id, email, role) select cid, email, coalesce(role, 'agent') from crm_users;
  update crm_users set is_owner = true where role = 'admin';   -- dona da agência: vê e administra todas as empresas
  update crm_users set current_company_id = cid;
end $$;

-- 2) Funções de contexto ---------------------------------------------------------------------------------
create or replace function public.default_company() returns uuid
language sql stable security definer set search_path = public as $$
  select value::uuid from internal_settings where key = 'default_company';
$$;

create or replace function public.is_owner() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from crm_users where lower(email) = lower(auth.jwt()->>'email') and is_owner);
$$;

/** Empresa selecionada pelo usuário logado (validada); null para quem não é usuário do painel. */
create or replace function public.current_company() returns uuid
language sql stable security definer set search_path = public as $$
  with me as (select email, is_owner, current_company_id from crm_users where lower(email) = lower(auth.jwt()->>'email'))
  select coalesce(
    (select me.current_company_id from me where me.current_company_id is not null
       and (me.is_owner or exists (select 1 from company_members m where m.company_id = me.current_company_id and m.email = me.email))),
    (select m.company_id from company_members m join me on m.email = me.email order by m.created_at limit 1),
    (select default_company() from me where me.is_owner));
$$;

create or replace function public.company_default() returns uuid
language sql stable security definer set search_path = public as $$
  select coalesce(public.current_company(), public.default_company());
$$;

create or replace function public.is_crm_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from crm_users u where lower(u.email) = lower(auth.jwt()->>'email')
    and (u.is_owner or exists (select 1 from company_members m
      where m.email = u.email and m.company_id = public.current_company() and m.role = 'admin')));
$$;

-- 3) company_id em todas as tabelas de dados ---------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['wa_contacts','wa_messages','wa_business_numbers','wa_templates','bot_settings','kb_sources',
    'kb_chunks','pipeline_stages','contact_notes','campaigns','campaign_recipients','tags','contact_lists',
    'contact_list_members','calendar_connections','oauth_states','scheduling_settings','appointments',
    'social_accounts','social_threads','social_messages','social_comments','auto_flows']
  loop
    execute format('alter table public.%I add column if not exists company_id uuid', t);
    execute format('update public.%I set company_id = public.default_company() where company_id is null', t);
    execute format('alter table public.%I alter column company_id set default public.company_default(), alter column company_id set not null', t);
    if not exists (select 1 from pg_constraint where conname = t || '_company_fk') then
      execute format('alter table public.%I add constraint %I foreign key (company_id) references public.companies(id) on delete cascade', t, t || '_company_fk');
    end if;
    execute format('create index if not exists %I on public.%I (company_id)', t || '_company_idx', t);
  end loop;
end $$;

-- 4) Chaves que passam a ser por empresa ---------------------------------------------------------------
-- Contato: o mesmo WhatsApp pode ser cliente de duas empresas
alter table public.wa_messages drop constraint if exists wa_messages_wa_id_fkey;
alter table public.contact_notes drop constraint if exists contact_notes_wa_id_fkey;
alter table public.campaign_recipients drop constraint if exists campaign_recipients_wa_id_fkey;
alter table public.contact_list_members drop constraint if exists contact_list_members_wa_id_fkey;
alter table public.appointments drop constraint if exists appointments_wa_id_fkey;
alter table public.social_threads drop constraint if exists social_threads_wa_id_fkey;
alter table public.wa_contacts drop constraint if exists wa_contacts_pkey;
alter table public.wa_contacts add primary key (company_id, wa_id);
-- temporário: mantém o código antigo (upsert on conflict wa_id) funcionando até as funções novas subirem;
-- removido na migração seguinte
create unique index if not exists wa_contacts_wa_id_tmp on public.wa_contacts (wa_id);
alter table public.wa_messages add constraint wa_messages_contact_fk foreign key (company_id, wa_id)
  references public.wa_contacts(company_id, wa_id) on update cascade on delete cascade;
alter table public.contact_notes add constraint contact_notes_contact_fk foreign key (company_id, wa_id)
  references public.wa_contacts(company_id, wa_id) on update cascade on delete cascade;
alter table public.campaign_recipients add constraint campaign_recipients_contact_fk foreign key (company_id, wa_id)
  references public.wa_contacts(company_id, wa_id) on update cascade on delete cascade;
alter table public.contact_list_members add constraint contact_list_members_contact_fk foreign key (company_id, wa_id)
  references public.wa_contacts(company_id, wa_id) on update cascade on delete cascade;
alter table public.appointments add constraint appointments_contact_fk foreign key (company_id, wa_id)
  references public.wa_contacts(company_id, wa_id) on update cascade on delete set null (wa_id);
alter table public.social_threads add constraint social_threads_contact_fk foreign key (company_id, wa_id)
  references public.wa_contacts(company_id, wa_id) on update cascade on delete set null (wa_id);
alter table public.wa_contacts alter column stage_id drop default;

-- Etiquetas: catálogo por empresa
alter table public.tags drop constraint if exists tags_pkey;
alter table public.tags add primary key (company_id, name);

-- Configurações: uma linha por empresa (a coluna id fica só por compatibilidade, será removida depois)
alter table public.bot_settings drop constraint if exists bot_settings_pkey;
alter table public.bot_settings drop constraint if exists bot_settings_id_check;
alter table public.bot_settings add primary key (company_id);
alter table public.scheduling_settings drop constraint if exists scheduling_settings_pkey;
alter table public.scheduling_settings drop constraint if exists scheduling_settings_id_check;
alter table public.scheduling_settings add primary key (company_id);
alter table public.calendar_connections drop constraint if exists calendar_connections_pkey;
alter table public.calendar_connections add primary key (company_id, provider);
create unique index if not exists calendar_connections_provider_tmp on public.calendar_connections (provider);  -- temporário

-- 5) Gatilhos: deduzem a empresa pelo registro pai (vale para inserções do backend) -------------------------
create or replace function public.derive_company() returns trigger
language plpgsql security definer set search_path = public as $$
declare c uuid;
begin
  case tg_table_name
    when 'wa_messages' then
      select company_id into c from wa_business_numbers where phone_number_id = new.business_phone_number_id;
    when 'wa_templates' then
      select company_id into c from wa_business_numbers where waba_id = new.waba_id limit 1;
    when 'kb_chunks' then
      select company_id into c from kb_sources where id = new.source_id;
    when 'social_threads', 'social_comments' then
      select company_id into c from social_accounts where page_id = new.page_id;
    when 'social_messages' then
      select company_id into c from social_threads where id = new.thread_id;
    when 'campaign_recipients' then
      select company_id into c from campaigns where id = new.campaign_id;
    when 'contact_list_members' then
      select company_id into c from contact_lists where id = new.list_id;
    else null;
  end case;
  if c is not null then new.company_id := c; end if;
  return new;
end $$;

do $$
declare t text;
begin
  foreach t in array array['wa_messages','wa_templates','kb_chunks','social_threads','social_comments','social_messages',
    'campaign_recipients','contact_list_members']
  loop
    execute format('drop trigger if exists %I on public.%I', t || '_company', t);
    execute format('create trigger %I before insert on public.%I for each row execute function public.derive_company()', t || '_company', t);
  end loop;
end $$;

-- Etapa do funil: a primeira etapa da empresa quando não vier uma etapa válida
create or replace function public.contact_default_stage() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.stage_id is null or not exists (select 1 from pipeline_stages where id = new.stage_id and company_id = new.company_id) then
    new.stage_id := (select id from pipeline_stages where company_id = new.company_id order by position, id limit 1);
  end if;
  return new;
end $$;
drop trigger if exists wa_contacts_stage on public.wa_contacts;
create trigger wa_contacts_stage before insert on public.wa_contacts for each row execute function public.contact_default_stage();

-- Etiquetas novas vindas de atendente: valem as da empresa do contato
create or replace function public.enforce_contact_tags() returns trigger
language plpgsql security definer set search_path = public as $$
declare novas text[]; faltando text;
begin
  new.tags := coalesce((select array_agg(distinct lower(btrim(t))) from unnest(new.tags) t where btrim(t) <> ''), '{}');
  if coalesce(auth.role(), '') <> 'authenticated' then return new; end if;
  novas := array(select unnest(new.tags) except select unnest(coalesce(case when tg_op = 'UPDATE' then old.tags end, '{}')));
  if array_length(novas, 1) is null then return new; end if;
  if public.is_crm_admin() then
    insert into public.tags (company_id, name, created_by) select new.company_id, unnest(novas), auth.jwt()->>'email' on conflict do nothing;
    return new;
  end if;
  select n into faltando from unnest(novas) n
    where not exists (select 1 from public.tags where name = n and company_id = new.company_id) limit 1;
  if faltando is not null then
    raise exception 'A etiqueta "%" não existe. Só o administrador pode criar etiquetas.', faltando using errcode = '42501';
  end if;
  return new;
end $$;

-- 6) RLS: troca "é usuário" por "é da empresa selecionada" ---------------------------------------------------
do $$
declare p record; q text; w text; roles text;
begin
  for p in select * from pg_policies where schemaname = 'public' and tablename <> 'crm_users'
    and (qual like '%is_crm_user()%' or qual like '%is_crm_admin()%' or with_check like '%is_crm_user()%' or with_check like '%is_crm_admin()%')
  loop
    q := replace(replace(p.qual, 'is_crm_admin()', '(company_id = current_company() AND is_crm_admin())'), 'is_crm_user()', '(company_id = current_company())');
    w := replace(replace(p.with_check, 'is_crm_admin()', '(company_id = current_company() AND is_crm_admin())'), 'is_crm_user()', '(company_id = current_company())');
    roles := array_to_string(p.roles, ', ');
    execute format('drop policy %I on public.%I', p.policyname, p.tablename);
    execute format('create policy %I on public.%I as %s for %s to %s %s %s', p.policyname, p.tablename, p.permissive, p.cmd, roles,
      case when q is not null then 'using (' || q || ')' else '' end,
      case when w is not null then 'with check (' || w || ')' else '' end);
  end loop;
end $$;

-- Usuários: cada um vê a si mesmo e os colegas das empresas em comum; equipe é gerida pelas funções team_*
drop policy if exists crm_users_admin_ins on public.crm_users;
drop policy if exists crm_users_admin_upd on public.crm_users;
drop policy if exists crm_users_admin_del on public.crm_users;
drop policy if exists crm_users_self on public.crm_users;
create policy crm_users_self on public.crm_users for select to authenticated using (
  lower(email) = lower(auth.jwt()->>'email') or public.is_owner()
  or exists (select 1 from company_members m where m.email = crm_users.email and m.company_id = public.current_company()));
create policy companies_r on public.companies for select to authenticated using (
  public.is_owner() or exists (select 1 from company_members m join crm_users u on u.email = m.email
    where m.company_id = companies.id and lower(u.email) = lower(auth.jwt()->>'email')));
create policy company_members_r on public.company_members for select to authenticated using (company_id = public.current_company());

-- 7) Funções do painel: empresas e equipe ----------------------------------------------------------------
drop function if exists public.crm_me();
create function public.crm_me() returns table(email text, name text, role text, is_owner boolean, company_id uuid, company_name text)
language sql stable security definer set search_path = public as $$
  select u.email, u.name,
    case when u.is_owner then 'admin' else coalesce((select m.role from company_members m where m.email = u.email and m.company_id = public.current_company()), 'agent') end,
    u.is_owner, public.current_company(), (select c.name from companies c where c.id = public.current_company())
  from crm_users u where lower(u.email) = lower(auth.jwt()->>'email');
$$;

create or replace function public.my_companies() returns table(id uuid, name text, role text, current boolean, created_at timestamptz)
language sql stable security definer set search_path = public as $$
  select c.id, c.name,
    case when u.is_owner then 'admin' else m.role end,
    c.id = public.current_company(), c.created_at
  from crm_users u
  join companies c on u.is_owner or exists (select 1 from company_members x where x.company_id = c.id and x.email = u.email)
  left join company_members m on m.company_id = c.id and m.email = u.email
  where lower(u.email) = lower(auth.jwt()->>'email')
  order by c.created_at;
$$;

create or replace function public.set_current_company(p_company uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from my_companies() where id = p_company) then raise exception 'Empresa não encontrada.'; end if;
  update crm_users set current_company_id = p_company where lower(email) = lower(auth.jwt()->>'email');
end $$;

/** Cria uma empresa já com funil, configurações do bot e da agenda. Só a dona da agência. */
create or replace function public.create_company(p_name text) returns uuid
language plpgsql security definer set search_path = public as $$
declare cid uuid; me text := (select email from crm_users where lower(email) = lower(auth.jwt()->>'email'));
begin
  if not public.is_owner() then raise exception 'Só a dona da agência cria empresas.'; end if;
  insert into companies (name, created_by) values (btrim(p_name), me) returning id into cid;
  insert into company_members (company_id, email, role) values (cid, me, 'admin');
  insert into pipeline_stages (company_id, name, color, position, is_won, is_lost) values
    (cid, 'Novo lead', '#3b82f6', 1, false, false), (cid, 'Em atendimento', '#f59e0b', 2, false, false),
    (cid, 'Cliente', '#10b981', 3, true, false), (cid, 'Perdido', '#ef4444', 4, false, true);
  insert into bot_settings (company_id, enabled, instructions, ig_login_config_id)
    values (cid, false, 'Você é a atendente virtual da ' || btrim(p_name) || '. Responda em português do Brasil, de forma simpática, curta e objetiva, usando apenas as informações da base de conhecimento. Se não souber a resposta ou o cliente pedir para falar com uma pessoa, diga que vai chamar um atendente.',
      (select ig_login_config_id from bot_settings where company_id = public.default_company()));
  insert into scheduling_settings (company_id) values (cid);
  update crm_users set current_company_id = cid where email = me;
  return cid;
end $$;

create or replace function public.rename_company(p_company uuid, p_name text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not (public.is_owner() or exists (select 1 from company_members m join crm_users u on u.email = m.email
      where m.company_id = p_company and m.role = 'admin' and lower(u.email) = lower(auth.jwt()->>'email'))) then
    raise exception 'Só administradores renomeiam a empresa.';
  end if;
  update companies set name = btrim(p_name) where id = p_company;
end $$;

create or replace function public.team_list() returns table(email text, name text, role text, is_owner boolean, created_at timestamptz)
language sql stable security definer set search_path = public as $$
  select u.email, u.name, m.role, u.is_owner, m.created_at
  from company_members m join crm_users u on u.email = m.email
  where m.company_id = public.current_company() and public.is_crm_user()
  order by m.created_at;
$$;

create or replace function public.team_save(p_email text, p_name text, p_role text) returns void
language plpgsql security definer set search_path = public as $$
declare e text := lower(btrim(p_email)); cid uuid := public.current_company();
begin
  if not public.is_crm_admin() then raise exception 'Só administradores gerenciam a equipe.'; end if;
  if p_role not in ('admin', 'agent') then raise exception 'Papel inválido.'; end if;
  if e !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'E-mail inválido.'; end if;
  insert into crm_users (email, name, role, current_company_id) values (e, nullif(btrim(p_name), ''), p_role, cid)
    on conflict (email) do update set name = coalesce(nullif(btrim(p_name), ''), crm_users.name);
  insert into company_members (company_id, email, role) values (cid, e, p_role)
    on conflict (company_id, email) do update set role = excluded.role;
end $$;

create or replace function public.team_remove(p_email text) returns void
language plpgsql security definer set search_path = public as $$
declare e text := lower(btrim(p_email));
begin
  if not public.is_crm_admin() then raise exception 'Só administradores gerenciam a equipe.'; end if;
  if e = lower(auth.jwt()->>'email') then raise exception 'Você não pode remover a si mesma.'; end if;
  delete from company_members where company_id = public.current_company() and email = e;
  -- sem nenhuma empresa e sem ser dona: perde o acesso ao painel
  delete from crm_users u where u.email = e and not u.is_owner and not exists (select 1 from company_members m where m.email = u.email);
end $$;

-- 8) Funções existentes passam a olhar só a empresa atual -------------------------------------------------
create or replace function public.list_business_numbers()
returns table(phone_number_id text, waba_id text, display_phone_number text, verified_name text, mode text, active boolean,
  business_id text, quality_rating text, messaging_limit text, status text, coexistence_synced_at timestamptz, label text, created_at timestamptz)
language sql stable security definer set search_path = public as $$
  select phone_number_id, waba_id, display_phone_number, verified_name, mode, active, business_id,
         quality_rating, messaging_limit, status, coexistence_synced_at, label, created_at
  from wa_business_numbers where company_id = public.current_company() order by created_at;
$$;

create or replace function public.list_social_accounts()
returns table(page_id text, page_name text, ig_user_id text, ig_username text, picture_url text, subscribed boolean, active boolean,
  connected_by text, created_at timestamptz, login text, token_expires_at timestamptz, bot_dm boolean, bot_comments text)
language sql stable security definer set search_path = public as $$
  select page_id, page_name, ig_user_id, ig_username, picture_url, subscribed, active, connected_by, created_at,
         login, token_expires_at, bot_dm, bot_comments
  from social_accounts where company_id = public.current_company() order by created_at;
$$;

create or replace function public.calendar_status()
returns table(provider text, account_email text, calendar_id text, calendar_name text, connected_by text, connected_at timestamptz)
language sql stable security definer set search_path = public as $$
  select provider, account_email, calendar_id, calendar_name, connected_by, connected_at
  from calendar_connections where company_id = public.current_company();
$$;

create or replace function public.tag_usage() returns table(name text, contacts bigint)
language sql stable security definer set search_path = public as $$
  select t, count(*) from wa_contacts, unnest(tags) t where company_id = public.current_company() group by t;
$$;

create or replace function public.delete_tag(tag_name text) returns void
language plpgsql security definer set search_path = public as $$
declare cid uuid := public.current_company();
begin
  if not public.is_crm_admin() then raise exception 'Só o administrador pode apagar etiquetas.'; end if;
  update wa_contacts set tags = array_remove(tags, tag_name) where company_id = cid and tag_name = any(tags);
  delete from tags where company_id = cid and name = tag_name;
end $$;

create or replace function public.rename_tag(old_name text, new_name text) returns void
language plpgsql security definer set search_path = public as $$
declare n text := lower(btrim(new_name)); cid uuid := public.current_company();
begin
  if not public.is_crm_admin() then raise exception 'Só o administrador pode renomear etiquetas.'; end if;
  if n = '' then raise exception 'Nome vazio.'; end if;
  insert into tags (company_id, name, color, description, created_by)
    select cid, n, color, description, created_by from tags where company_id = cid and name = old_name on conflict do nothing;
  update wa_contacts set tags = array(select distinct case when t = old_name then n else t end from unnest(tags) t)
    where company_id = cid and old_name = any(tags);
  delete from tags where company_id = cid and name = old_name and name <> n;
end $$;

create or replace function public.set_social_bot(p_page_id text, p_bot_dm boolean, p_bot_comments text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_crm_admin() then raise exception 'Só administradores podem ligar o bot nas contas.'; end if;
  update social_accounts set bot_dm = p_bot_dm, bot_comments = p_bot_comments
    where page_id = p_page_id and company_id = public.current_company();
end $$;

create or replace function public.campaign_report(cid uuid)
returns table(total bigint, pending bigint, sent bigint, delivered bigint, read bigint, replied bigint, failed bigint, skipped bigint)
language sql stable security definer set search_path = public as $$
  select count(*),
         count(*) filter (where r.status = 'pending'),
         count(*) filter (where r.status = 'sent'),
         count(*) filter (where m.status in ('delivered','read')),
         count(*) filter (where m.status = 'read'),
         count(*) filter (where exists (select 1 from wa_messages i where i.company_id = r.company_id and i.wa_id = r.wa_id
                                          and i.direction = 'in' and i.sent_at > r.sent_at and i.sent_at < r.sent_at + interval '3 days')),
         count(*) filter (where r.status = 'failed' or m.status = 'failed'),
         count(*) filter (where r.status = 'skipped')
  from campaign_recipients r left join wa_messages m on m.id = r.message_id
  where r.campaign_id = cid and r.company_id = public.current_company();
$$;

drop function if exists public.kb_search(text, integer);
create function public.kb_search(q text, k integer default 6, p_company uuid default null)
returns table(content text, title text, rank real)
language sql stable set search_path = public as $$
  with query as (
    select nullif(replace(plainto_tsquery('portuguese', q)::text, '&', '|'), '')::tsquery as tq
  )
  select c.content, s.title, ts_rank_cd(c.tsv, query.tq) as rank
  from kb_chunks c join kb_sources s on s.id = c.source_id, query
  where query.tq is not null and s.active and s.status = 'ready' and c.tsv @@ query.tq
    and s.company_id = coalesce(p_company, public.current_company())
  order by rank desc
  limit k;
$$;

create or replace function public.crm_dashboard(period_days integer default 30) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  tz constant text := 'America/Sao_Paulo';
  cid uuid := public.current_company();
  since timestamptz := date_trunc('day', now() at time zone tz - make_interval(days => greatest(period_days, 1) - 1)) at time zone tz;
  result jsonb;
begin
  if cid is null then raise exception 'sem acesso'; end if;

  with
  m as (
    select wa_id, direction, sent_at, sent_by, source,
           lag(direction) over (partition by wa_id order by sent_at) as prev
    from wa_messages
    where company_id = cid and sent_at >= since - interval '1 day' and source <> 'history'
  ),
  turns as (
    select wa_id, sent_at from m where direction = 'in' and (prev is null or prev = 'out') and sent_at >= since
  ),
  resp as (
    select t.sent_at,
           (select min(o.sent_at) from wa_messages o
             where o.company_id = cid and o.wa_id = t.wa_id and o.direction = 'out' and o.sent_at > t.sent_at
               and o.sent_at < t.sent_at + interval '24 hours'
               and coalesce(o.sent_by, '') not like 'campaign:%') as answered_at
    from turns t
  ),
  last_msg as (
    select distinct on (wa_id) wa_id, direction, sent_at from wa_messages
    where company_id = cid and source <> 'history' order by wa_id, sent_at desc
  ),
  c as (select * from wa_contacts where company_id = cid),
  days_s as (
    select d::date as day from generate_series((since at time zone tz)::date, (now() at time zone tz)::date, interval '1 day') d
  )
  select jsonb_build_object(
    'since', since,
    'contacts', jsonb_build_object(
      'total', (select count(*) from c),
      'new', (select count(*) from c where created_at >= since),
      'opt_in', (select count(*) from c where marketing_opt_in and not coalesce(opted_out, false)),
      'opted_out', (select count(*) from c where opted_out),
      'pipeline_value', (select coalesce(sum(c.deal_value), 0) from c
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
      'handoff', (select count(*) from c where 'humano' = any(tags))
    ),
    'daily', (select coalesce(jsonb_agg(jsonb_build_object(
        'day', d.day,
        'conversations', (select count(distinct wa_id) from m where direction = 'in' and (sent_at at time zone tz)::date = d.day),
        'in', (select count(*) from m where direction = 'in' and (sent_at at time zone tz)::date = d.day),
        'out', (select count(*) from m where direction = 'out' and (sent_at at time zone tz)::date = d.day),
        'new_contacts', (select count(*) from c where (created_at at time zone tz)::date = d.day)
      ) order by d.day), '[]') from days_s d),
    'stages', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', s.id, 'name', s.name, 'color', s.color, 'is_won', s.is_won, 'is_lost', s.is_lost,
        'count', (select count(*) from c where c.stage_id = s.id),
        'value', (select coalesce(sum(deal_value), 0) from c where c.stage_id = s.id)
      ) order by s.position), '[]') from pipeline_stages s where s.company_id = cid),
    'tags', (select coalesce(jsonb_agg(x order by (x->>'count')::int desc), '[]') from (
        select jsonb_build_object('name', t, 'count', count(*), 'color', (select color from tags where company_id = cid and name = t)) x
        from c, unnest(c.tags) t group by t order by count(*) desc limit 8) q),
    'sources', (select coalesce(jsonb_agg(x), '[]') from (
        select jsonb_build_object('source', src, 'count', n) x from (
          select coalesce(nullif(split_part(source, ':', 1), ''), 'conversa direta') src, count(*) n
          from c where created_at >= since group by 1 order by 2 desc limit 6) z) q),
    'campaigns', (select jsonb_build_object(
        'count', count(distinct cp.id),
        'sent', count(r.*) filter (where r.status = 'sent'),
        'delivered', count(r.*) filter (where wm.status in ('delivered', 'read')),
        'read', count(r.*) filter (where wm.status = 'read'),
        'failed', count(r.*) filter (where r.status = 'failed' or wm.status = 'failed'),
        'est_cost', (select coalesce(sum(est_cost), 0) from campaigns where company_id = cid and created_at >= since and status <> 'canceled'))
      from campaigns cp
      left join campaign_recipients r on r.campaign_id = cp.id
      left join wa_messages wm on wm.id = r.message_id
      where cp.company_id = cid and cp.created_at >= since),
    'social', jsonb_build_object(
      'dm_threads', (select count(distinct thread_id) from social_messages where company_id = cid and direction = 'in' and sent_at >= since),
      'dm_in', (select count(*) from social_messages where company_id = cid and direction = 'in' and sent_at >= since),
      'comments', (select count(*) from social_comments where company_id = cid and direction = 'in' and created_at >= since),
      'comments_pending', (select count(*) from social_comments where company_id = cid and direction = 'in'
                             and not replied and not private_replied and not done and not hidden)
    ),
    'appointments_upcoming', (select count(*) from appointments where company_id = cid and status = 'confirmed' and start_at >= now())
  ) into result;
  return result;
end $$;

revoke execute on function public.create_company(text) from anon;
revoke execute on function public.team_save(text, text, text) from anon;
revoke execute on function public.team_remove(text) from anon;
revoke execute on function public.set_current_company(uuid) from anon;
revoke execute on function public.rename_company(uuid, text) from anon;
