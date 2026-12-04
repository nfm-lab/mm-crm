-- ===== Papéis: administrador x atendente =====
alter table public.crm_users add column if not exists role text not null default 'agent'
  check (role in ('admin', 'agent'));
update public.crm_users set role = 'admin' where lower(email) = 'nataliamfiorini@gmail.com';

create or replace function public.is_crm_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.crm_users where lower(email) = lower(auth.jwt()->>'email') and role = 'admin');
$$;
revoke execute on function public.is_crm_admin() from public, anon;
grant execute on function public.is_crm_admin() to authenticated;

-- Quem sou eu (e-mail, nome e papel) para o painel
create or replace function public.crm_me() returns table (email text, name text, role text)
language sql stable security definer set search_path = public as $$
  select email, name, role from public.crm_users where lower(email) = lower(auth.jwt()->>'email');
$$;
revoke execute on function public.crm_me() from public, anon;
grant execute on function public.crm_me() to authenticated;

-- Só o administrador gerencia a equipe
drop policy if exists crm_users_admin_ins on public.crm_users;
drop policy if exists crm_users_admin_upd on public.crm_users;
drop policy if exists crm_users_admin_del on public.crm_users;
create policy crm_users_admin_ins on public.crm_users for insert to authenticated with check (public.is_crm_admin());
create policy crm_users_admin_upd on public.crm_users for update to authenticated using (public.is_crm_admin()) with check (public.is_crm_admin());
create policy crm_users_admin_del on public.crm_users for delete to authenticated
  using (public.is_crm_admin() and lower(email) <> lower(auth.jwt()->>'email'));

-- ===== Catálogo de etiquetas (só o administrador cria/edita) =====
create table if not exists public.tags (
  name        text primary key check (name = lower(btrim(name)) and name <> ''),
  color       text not null default '#64748b',
  description text,
  created_by  text,
  created_at  timestamptz default now()
);
alter table public.tags enable row level security;
create policy tags_r on public.tags for select to authenticated using (public.is_crm_user());
create policy tags_admin_w on public.tags for all to authenticated using (public.is_crm_admin()) with check (public.is_crm_admin());

-- Etiquetas que o sistema usa sozinho + as que já existem nos contatos
insert into public.tags (name, color, description, created_by) values
  ('humano', '#f59e0b', 'Bot passou a conversa para uma pessoa', 'sistema'),
  ('importado', '#64748b', 'Contato veio de planilha', 'sistema')
on conflict do nothing;
insert into public.tags (name, created_by)
select distinct lower(btrim(t)), 'migração' from public.wa_contacts, unnest(tags) t where btrim(t) <> ''
on conflict do nothing;

-- Atendentes só podem usar etiquetas do catálogo; o administrador, ao usar uma nova, já a cria.
-- Backend (service_role) e bot não passam por esta regra.
create or replace function public.enforce_contact_tags() returns trigger
language plpgsql security definer set search_path = public as $$
declare novas text[]; faltando text;
begin
  new.tags := coalesce((select array_agg(distinct lower(btrim(t))) from unnest(new.tags) t where btrim(t) <> ''), '{}');
  if coalesce(auth.role(), '') <> 'authenticated' then return new; end if;
  novas := array(select unnest(new.tags) except select unnest(coalesce(case when tg_op = 'UPDATE' then old.tags end, '{}')));
  if array_length(novas, 1) is null then return new; end if;
  if public.is_crm_admin() then
    insert into public.tags (name, created_by) select unnest(novas), auth.jwt()->>'email' on conflict do nothing;
    return new;
  end if;
  select n into faltando from unnest(novas) n where not exists (select 1 from public.tags where name = n) limit 1;
  if faltando is not null then
    raise exception 'A etiqueta "%" não existe. Só o administrador pode criar etiquetas.', faltando using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists wa_contacts_tags on public.wa_contacts;
create trigger wa_contacts_tags before insert or update of tags on public.wa_contacts
  for each row execute function public.enforce_contact_tags();

-- Renomear / apagar etiqueta em todos os contatos (só administrador)
create or replace function public.rename_tag(old_name text, new_name text) returns void
language plpgsql security definer set search_path = public as $$
declare n text := lower(btrim(new_name));
begin
  if not public.is_crm_admin() then raise exception 'Só o administrador pode renomear etiquetas.'; end if;
  if n = '' then raise exception 'Nome vazio.'; end if;
  insert into tags (name, color, description, created_by)
    select n, color, description, created_by from tags where name = old_name on conflict do nothing;
  update wa_contacts set tags = array(select distinct case when t = old_name then n else t end from unnest(tags) t)
    where old_name = any(tags);
  delete from tags where name = old_name and name <> n;
end $$;

create or replace function public.delete_tag(tag_name text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_crm_admin() then raise exception 'Só o administrador pode apagar etiquetas.'; end if;
  update wa_contacts set tags = array_remove(tags, tag_name) where tag_name = any(tags);
  delete from tags where name = tag_name;
end $$;

create or replace function public.tag_usage() returns table (name text, contacts bigint)
language sql stable security definer set search_path = public as $$
  select t, count(*) from wa_contacts, unnest(tags) t where public.is_crm_user() group by t;
$$;
revoke execute on function public.rename_tag(text, text), public.delete_tag(text), public.tag_usage() from public, anon;
grant execute on function public.rename_tag(text, text), public.delete_tag(text), public.tag_usage() to authenticated;

-- ===== Listas de transmissão (públicos salvos para disparos) =====
create table if not exists public.contact_lists (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  description text,
  created_by  text,
  created_at  timestamptz default now()
);
create table if not exists public.contact_list_members (
  list_id  uuid not null references public.contact_lists(id) on delete cascade,
  wa_id    text not null references public.wa_contacts(wa_id) on delete cascade,
  added_by text,
  added_at timestamptz default now(),
  primary key (list_id, wa_id)
);
create index if not exists contact_list_members_wa on public.contact_list_members (wa_id);
alter table public.contact_lists enable row level security;
alter table public.contact_list_members enable row level security;
create policy lists_rw on public.contact_lists for all to authenticated using (public.is_crm_user()) with check (public.is_crm_user());
create policy list_members_rw on public.contact_list_members for all to authenticated using (public.is_crm_user()) with check (public.is_crm_user());
