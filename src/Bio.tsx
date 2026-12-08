import { FormEvent, useEffect, useState } from "react";
import { sb } from "./lib";
import { autoIcon, BioView } from "./BioPublic";
import { QrToggle } from "./QrCode";

type Page = {
  id: string; slug: string; title: string; description: string | null; avatar_url: string | null;
  bg_color: string; button_color: string; text_color: string; published: boolean; views: number;
};
type Link = { id: string; page_id: string; label: string; url: string; icon: string | null; position: number; active: boolean; clicks: number };

export const bioUrl = (slug: string) => `${location.origin}${import.meta.env.BASE_URL}?l=${slug}`;
const slugify = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9._-]+/g, "").slice(0, 40);
/** Aceita "www.site.com", "@perfil" e telefone: completa o endereço. */
function fixUrl(u: string) {
  const v = u.trim();
  if (!v) return v;
  if (/^(https?:|mailto:|tel:)/i.test(v)) return v;
  if (v.startsWith("@")) return `https://instagram.com/${v.slice(1)}`;
  if (/^\+?[\d\s()-]{10,}$/.test(v)) { const d = v.replace(/\D/g, ""); return `https://wa.me/${d.length <= 11 ? "55" + d : d}`; }
  return `https://${v}`;
}
const THEMES = [
  { name: "Lilás", bg: "#f5f3ff", btn: "#7c3aed", text: "#1f2937" },
  { name: "Escuro", bg: "#111827", btn: "#374151", text: "#f9fafb" },
  { name: "Rosa", bg: "#fdf2f8", btn: "#db2777", text: "#1f2937" },
  { name: "Verde", bg: "#ecfdf5", btn: "#059669", text: "#064e3b" },
  { name: "Areia", bg: "#faf7f2", btn: "#1f2937", text: "#1f2937" },
];

/** Link na bio: páginas simples com botões para colocar na bio do Instagram. */
export default function Bio() {
  const [pages, setPages] = useState<Page[]>([]);
  const [sel, setSel] = useState<string | null>(null);
  const [links, setLinks] = useState<Link[]>([]);
  const [draft, setDraft] = useState<Page | null>(null);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [newSlug, setNewSlug] = useState("");
  const [newTitle, setNewTitle] = useState("");

  async function loadPages(select?: string) {
    const { data } = await sb.from("bio_pages").select("*").order("created_at");
    const list = (data ?? []) as Page[];
    setPages(list);
    const id = select !== undefined ? (list.some((p) => p.id === select) ? select : list[0]?.id ?? null) : sel ?? list[0]?.id ?? null;
    setSel(id);
    setDraft(list.find((p) => p.id === id) ?? null);
  }
  async function loadLinks(id = sel) {
    if (!id) return setLinks([]);
    const { data } = await sb.from("bio_links").select("*").eq("page_id", id).order("position").order("created_at");
    setLinks((data ?? []) as Link[]);
  }
  useEffect(() => { loadPages(); }, []);
  useEffect(() => { loadLinks(); }, [sel]);

  async function create(e: FormEvent) {
    e.preventDefault();
    const slug = slugify(newSlug);
    if (slug.length < 2) return setMsg({ kind: "err", text: "Endereço muito curto (mínimo 2 letras ou números)." });
    const { data: u } = await sb.auth.getUser();
    const { data, error } = await sb.from("bio_pages").insert({ slug, title: newTitle.trim() || slug, created_by: u.user?.email }).select("id").single();
    if (error) return setMsg({ kind: "err", text: error.code === "23505" ? "Esse endereço já está em uso. Escolha outro." : error.message });
    setNewSlug(""); setNewTitle(""); setMsg({ kind: "ok", text: "Página criada. Agora adicione os botões." });
    loadPages(data.id);
  }
  async function savePage() {
    if (!draft) return;
    const slug = slugify(draft.slug);
    const { error } = await sb.from("bio_pages").update({
      slug, title: draft.title.trim(), description: draft.description?.trim() || null, avatar_url: draft.avatar_url?.trim() || null,
      bg_color: draft.bg_color, button_color: draft.button_color, text_color: draft.text_color, published: draft.published,
      updated_at: new Date().toISOString(),
    }).eq("id", draft.id);
    if (error) return setMsg({ kind: "err", text: error.code === "23505" ? "Esse endereço já está em uso. Escolha outro." : error.message });
    setMsg({ kind: "ok", text: "Página salva." });
    loadPages(draft.id);
  }
  async function removePage() {
    if (!draft || !confirm(`Apagar a página “${draft.title}” e todos os botões? O link deixa de funcionar.`)) return;
    await sb.from("bio_pages").delete().eq("id", draft.id);
    setSel(null); loadPages("");
  }

  async function addLink(label = "Novo botão", url = "https://") {
    if (!sel) return;
    const position = (links[links.length - 1]?.position ?? 0) + 1;
    const { error } = await sb.from("bio_links").insert({ page_id: sel, label, url, position });
    if (error) setMsg({ kind: "err", text: error.message }); else loadLinks();
  }
  async function saveLink(l: Link) {
    const { error } = await sb.from("bio_links").update({ label: l.label.trim(), url: fixUrl(l.url), icon: l.icon?.trim() || null, active: l.active }).eq("id", l.id);
    if (error) setMsg({ kind: "err", text: error.message }); else loadLinks();
  }
  async function move(i: number, dir: -1 | 1) {
    const j = i + dir;
    if (j < 0 || j >= links.length) return;
    const next = [...links];
    [next[i], next[j]] = [next[j], next[i]];
    setLinks(next);
    await Promise.all(next.map((l, k) => sb.from("bio_links").update({ position: k + 1 }).eq("id", l.id)));
    loadLinks();
  }
  async function removeLink(l: Link) {
    if (!confirm(`Apagar o botão “${l.label}”?`)) return;
    await sb.from("bio_links").delete().eq("id", l.id);
    loadLinks();
  }
  const edit = (id: string, p: Partial<Link>) => setLinks((ls) => ls.map((x) => (x.id === id ? { ...x, ...p } : x)));

  const current = pages.find((p) => p.id === sel);
  const totalClicks = links.reduce((s, l) => s + l.clicks, 0);
  const preview = draft && {
    ...draft, links: links.filter((l) => l.active).map((l) => ({ id: l.id, label: l.label, url: fixUrl(l.url), icon: l.icon })),
  };

  return (
    <div className="page">
      <h1>Link na bio</h1>
      <p className="muted">Uma página simples com botões (WhatsApp, site, catálogo, Instagram…) para colocar no link da bio do Instagram. Cada clique é contado.</p>
      {msg && <div className={`alert ${msg.kind}`}>{msg.text}</div>}

      <div className="chips" style={{ marginTop: 12 }}>
        {pages.map((p) => (
          <button key={p.id} className="chip" style={p.id === sel ? { borderColor: "var(--brand)", color: "var(--brand-dark)", fontWeight: 700 } : undefined}
            onClick={() => { setSel(p.id); setDraft(p); }}>
            {p.title}{!p.published && " (rascunho)"}
          </button>
        ))}
      </div>

      <div className="grid2">
        <div style={{ display: "grid", gap: 16 }}>
          {draft && current && (
            <>
              <div className="card">
                <div className="row">
                  <h2 style={{ margin: 0 }}>Página</h2>
                  <span className="muted small">{current.views} visitas · {totalClicks} cliques</span>
                </div>
                <div className="alert ok small" style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                  <b>Link para a bio:</b>
                  <a href={bioUrl(current.slug)} target="_blank" rel="noreferrer">{bioUrl(current.slug)}</a>
                  <button className="btn small-btn" onClick={() => { navigator.clipboard.writeText(bioUrl(current.slug)); setMsg({ kind: "ok", text: "Link copiado." }); }}>Copiar</button>
                  <QrToggle url={bioUrl(current.slug)} name={`qr-bio-${current.slug}`} />
                </div>
                <label className="mini">Endereço (depois do ?l=)
                  <input value={draft.slug} onChange={(e) => setDraft({ ...draft, slug: slugify(e.target.value) })} />
                </label>
                <label className="mini">Título<input value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} /></label>
                <label className="mini">Descrição
                  <textarea rows={2} value={draft.description ?? ""} onChange={(e) => setDraft({ ...draft, description: e.target.value })} placeholder="Ex.: Atacado de moda feminina · Brás, SP" />
                </label>
                <label className="mini">Foto (endereço da imagem)
                  <input value={draft.avatar_url ?? ""} onChange={(e) => setDraft({ ...draft, avatar_url: e.target.value })} placeholder="https://… (vazio = inicial do título)" />
                </label>
                <div className="mini">Cores
                  <div className="chips" style={{ marginTop: 6 }}>
                    {THEMES.map((t) => (
                      <button key={t.name} type="button" className="chip" onClick={() => setDraft({ ...draft, bg_color: t.bg, button_color: t.btn, text_color: t.text })}>
                        <span style={{ width: 12, height: 12, borderRadius: 3, background: t.btn, display: "inline-block" }} />{t.name}
                      </button>
                    ))}
                  </div>
                  <div className="row" style={{ justifyContent: "flex-start", marginTop: 8 }}>
                    <label className="small">Fundo <input type="color" value={draft.bg_color} onChange={(e) => setDraft({ ...draft, bg_color: e.target.value })} /></label>
                    <label className="small">Botões <input type="color" value={draft.button_color} onChange={(e) => setDraft({ ...draft, button_color: e.target.value })} /></label>
                    <label className="small">Texto <input type="color" value={draft.text_color} onChange={(e) => setDraft({ ...draft, text_color: e.target.value })} /></label>
                  </div>
                </div>
                <label className="small"><input type="checkbox" checked={draft.published} onChange={(e) => setDraft({ ...draft, published: e.target.checked })} /> Publicada (desmarcada = o link mostra “página não encontrada”)</label>
                <div className="row">
                  <button className="btn danger small-btn" onClick={removePage}>Apagar página</button>
                  <button className="btn primary" onClick={savePage}>Salvar página</button>
                </div>
              </div>

              <div className="card">
                <div className="row"><h2 style={{ margin: 0 }}>Botões</h2>
                  <div className="chips">
                    <button className="chip" onClick={() => addLink("Fale no WhatsApp", "https://wa.me/55")}>+ WhatsApp</button>
                    <button className="chip" onClick={() => addLink("Nosso site", "https://")}>+ Site</button>
                    <button className="chip" onClick={() => addLink("Instagram", "https://instagram.com/")}>+ Instagram</button>
                    <button className="chip" onClick={() => addLink()}>+ Outro</button>
                  </div>
                </div>
                <p className="muted small">Dica: no endereço dá para digitar só o telefone (vira link do WhatsApp) ou @perfil (vira link do Instagram).</p>
                {links.map((l, i) => (
                  <div key={l.id} style={{ border: "1px solid var(--line)", borderRadius: 10, padding: 10, display: "grid", gap: 8, opacity: l.active ? 1 : .55 }}>
                    <div className="row">
                      <input style={{ width: 52 }} value={l.icon ?? ""} placeholder={autoIcon(l.url)} title="Emoji do botão (vazio = automático)"
                        onChange={(e) => edit(l.id, { icon: e.target.value })} onBlur={() => saveLink(l)} />
                      <input style={{ flex: 1 }} value={l.label} onChange={(e) => edit(l.id, { label: e.target.value })} onBlur={() => saveLink(l)} placeholder="Texto do botão" />
                      <span className="badge" title="Cliques">{l.clicks} cliques</span>
                    </div>
                    <input value={l.url} onChange={(e) => edit(l.id, { url: e.target.value })} onBlur={() => saveLink(l)} placeholder="https://…" />
                    <div className="row">
                      <label className="small"><input type="checkbox" checked={l.active} onChange={(e) => saveLink({ ...l, active: e.target.checked })} /> Mostrar</label>
                      <div className="actions-cell">
                        <button className="btn small-btn" disabled={i === 0} onClick={() => move(i, -1)} title="Subir">↑</button>
                        <button className="btn small-btn" disabled={i === links.length - 1} onClick={() => move(i, 1)} title="Descer">↓</button>
                        <button className="btn small-btn danger" onClick={() => removeLink(l)}>Apagar</button>
                      </div>
                    </div>
                  </div>
                ))}
                {!links.length && <p className="muted small">Nenhum botão ainda. Use os atalhos acima.</p>}
              </div>
            </>
          )}

          <form className="card" onSubmit={create}>
            <h2 style={{ margin: 0 }}>Nova página</h2>
            <label className="mini">Endereço
              <input required value={newSlug} onChange={(e) => setNewSlug(slugify(e.target.value))} placeholder="ex.: qualeorolesp" />
            </label>
            {newSlug && <div className="muted small">Vai ficar: {bioUrl(slugify(newSlug))}</div>}
            <label className="mini">Título<input value={newTitle} onChange={(e) => setNewTitle(e.target.value)} placeholder="Ex.: Qual é o Rolê SP" /></label>
            <div className="row end"><button className="btn primary">Criar página</button></div>
          </form>
        </div>

        <div style={{ position: "sticky", top: 0 }}>
          <div className="muted small" style={{ marginBottom: 6 }}>Prévia</div>
          <div style={{ width: 340, maxWidth: "100%", height: 640, borderRadius: 32, border: "10px solid #111", overflow: "auto", margin: "0 auto", background: "#fff" }}>
            {preview ? <BioView d={preview} onClick={() => {}} /> : <div className="center muted" style={{ height: "100%" }}>Crie uma página</div>}
          </div>
        </div>
      </div>
    </div>
  );
}
