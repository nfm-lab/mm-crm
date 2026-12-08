-- Link na bio: páginas públicas simples com botões (uma ou mais por empresa)
create table public.bio_pages (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.company_default() references public.companies(id) on delete cascade,
  slug text not null unique check (slug ~ '^[a-z0-9][a-z0-9._-]{1,39}$'),
  title text not null,
  description text,
  avatar_url text,
  bg_color text not null default '#f5f3ff',
  button_color text not null default '#7c3aed',
  text_color text not null default '#1f2937',
  published boolean not null default true,
  views integer not null default 0,
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table public.bio_links (
  id uuid primary key default gen_random_uuid(),
  page_id uuid not null references public.bio_pages(id) on delete cascade,
  company_id uuid not null default public.company_default() references public.companies(id) on delete cascade,
  label text not null,
  url text not null,
  icon text,
  position integer not null default 0,
  active boolean not null default true,
  clicks integer not null default 0,
  created_at timestamptz not null default now()
);
create index on public.bio_links (page_id, position);
create index on public.bio_pages (company_id);

alter table public.bio_pages enable row level security;
alter table public.bio_links enable row level security;
create policy bio_pages_company on public.bio_pages for all to authenticated
  using (company_id = public.current_company() and public.is_crm_user())
  with check (company_id = public.current_company() and public.is_crm_user());
create policy bio_links_company on public.bio_links for all to authenticated
  using (company_id = public.current_company() and public.is_crm_user())
  with check (company_id = public.current_company() and public.is_crm_user());

-- o link herda a empresa da página
create or replace function public.bio_link_company() returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.company_id := (select company_id from bio_pages where id = new.page_id);
  return new;
end $$;
create trigger bio_link_company before insert or update of page_id on public.bio_links
  for each row execute function public.bio_link_company();

-- Página pública (visitante sem login): só publicada e só links ativos; conta a visita
create or replace function public.bio_public(p_slug text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare p bio_pages;
begin
  select * into p from bio_pages where slug = lower(btrim(p_slug)) and published;
  if not found then return null; end if;
  update bio_pages set views = views + 1 where id = p.id;
  return jsonb_build_object(
    'title', p.title, 'description', p.description, 'avatar_url', p.avatar_url,
    'bg_color', p.bg_color, 'button_color', p.button_color, 'text_color', p.text_color,
    'links', coalesce((select jsonb_agg(jsonb_build_object('id', l.id, 'label', l.label, 'url', l.url, 'icon', l.icon) order by l.position, l.created_at)
      from bio_links l where l.page_id = p.id and l.active), '[]'::jsonb));
end $$;

-- Clique num botão: conta e devolve o endereço
create or replace function public.bio_click(p_link uuid) returns text
language sql security definer set search_path = public as $$
  update bio_links l set clicks = clicks + 1
  from bio_pages p where l.id = p_link and p.id = l.page_id and p.published and l.active
  returning l.url;
$$;

revoke all on function public.bio_public(text), public.bio_click(uuid) from public;
grant execute on function public.bio_public(text), public.bio_click(uuid) to anon, authenticated;
