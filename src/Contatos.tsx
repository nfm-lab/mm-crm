import { FormEvent, useEffect, useMemo, useState } from "react";
import ContactPanel from "./ContactPanel";
import {
  Contact, CONTACT_FIELDS, ContactList, displayName, downloadCsv, formatPhone, getMe, listContactLists, listStages, listTags,
  Me, presetCampaignAudience, sb, Stage, Tag, tagStyle, timeLabel,
} from "./lib";

type Tab = "contatos" | "etiquetas" | "listas";

export default function Contatos() {
  const [tab, setTab] = useState<Tab>("contatos");
  const [me, setMe] = useState<Me | null>(null);
  const [tags, setTags] = useState<Tag[]>([]);
  const [lists, setLists] = useState<ContactList[]>([]);
  const [openList, setOpenList] = useState<string | null>(null);

  const loadTags = () => listTags().then(setTags);
  const loadLists = () => listContactLists().then(setLists);
  useEffect(() => { getMe().then(setMe); loadTags(); loadLists(); }, []);

  return (
    <div className="page">
      <div className="row wrap">
        <div>
          <h1>Contatos</h1>
          <p className="muted">Filtre a base, organize etiquetas e monte listas de transmissão para os disparos.</p>
        </div>
        <div className="seg">
          <button className={tab === "contatos" ? "active" : ""} onClick={() => setTab("contatos")}>Contatos</button>
          <button className={tab === "etiquetas" ? "active" : ""} onClick={() => setTab("etiquetas")}>Etiquetas</button>
          <button className={tab === "listas" ? "active" : ""} onClick={() => { setTab("listas"); setOpenList(null); }}>Listas de transmissão</button>
        </div>
      </div>
      {tab === "contatos" && <ContactsTab tags={tags} lists={lists} reloadLists={loadLists} me={me} />}
      {tab === "etiquetas" && <TagsTab tags={tags} reload={loadTags} me={me} />}
      {tab === "listas" && (openList
        ? <ListDetail list={lists.find((l) => l.id === openList)!} onBack={() => { setOpenList(null); loadLists(); }} tags={tags} />
        : <ListsTab lists={lists} reload={loadLists} onOpen={setOpenList} />)}
    </div>
  );
}

/* ---------- Contatos: filtros + ações em massa ---------- */
type Filters = { q: string; tags: string[]; tagMode: "any" | "all"; noTag: boolean; stage: number | ""; opt: "" | "sim" | "nao" | "saiu"; uf: string; list: string; active: "" | "7" | "30" | "90" | "parado" };
const EMPTY: Filters = { q: "", tags: [], tagMode: "any", noTag: false, stage: "", opt: "", uf: "", list: "", active: "" };

function ContactsTab({ tags, lists, reloadLists, me }: { tags: Tag[]; lists: ContactList[]; reloadLists: () => void; me: Me | null }) {
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [stages, setStages] = useState<Stage[]>([]);
  const [f, setF] = useState<Filters>(EMPTY);
  const [inList, setInList] = useState<Set<string> | null>(null);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<string | null>(null);
  const [bulk, setBulk] = useState<"tag" | "untag" | "list" | null>(null);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [limit, setLimit] = useState(200);

  async function load() {
    const [st, { data }] = await Promise.all([
      listStages(),
      sb.from("wa_contacts").select(CONTACT_FIELDS).order("last_message_at", { ascending: false, nullsFirst: false }).limit(10000),
    ]);
    setStages(st);
    setContacts((data ?? []) as Contact[]);
  }
  useEffect(() => { load(); }, []);
  useEffect(() => {
    if (!f.list) { setInList(null); return; }
    sb.from("contact_list_members").select("wa_id").eq("list_id", f.list).limit(50000)
      .then(({ data }) => setInList(new Set((data ?? []).map((m) => m.wa_id))));
  }, [f.list]);

  const tagColor = useMemo(() => Object.fromEntries(tags.map((t) => [t.name, t.color])), [tags]);
  const ufs = useMemo(() => [...new Set(contacts.map((c) => (c.state ?? "").toUpperCase()).filter(Boolean))].sort(), [contacts]);

  const filtered = useMemo(() => {
    const q = f.q.trim().toLowerCase(), qd = q.replace(/\D/g, "");
    const now = Date.now();
    return contacts.filter((c) => {
      if (q && !(displayName(c).toLowerCase().includes(q) || (qd && (c.wa_id.includes(qd) || (c.alt_phone ?? "").includes(qd))) || (c.company ?? "").toLowerCase().includes(q) ||
                 (c.city ?? "").toLowerCase().includes(q) || (c.email ?? "").toLowerCase().includes(q) || (c.document ?? "").includes(q))) return false;
      const ct = c.tags ?? [];
      if (f.noTag && ct.length) return false;
      if (f.tags.length && !(f.tagMode === "all" ? f.tags.every((t) => ct.includes(t)) : f.tags.some((t) => ct.includes(t)))) return false;
      if (f.stage && c.stage_id !== f.stage) return false;
      if (f.opt === "sim" && !(c.marketing_opt_in && !c.opted_out)) return false;
      if (f.opt === "nao" && (c.marketing_opt_in || c.opted_out)) return false;
      if (f.opt === "saiu" && !c.opted_out) return false;
      if (f.uf && (c.state ?? "").toUpperCase() !== f.uf) return false;
      if (inList && !inList.has(c.wa_id)) return false;
      if (f.active) {
        const age = c.last_message_at ? (now - new Date(c.last_message_at).getTime()) / 86400_000 : Infinity;
        if (f.active === "parado" ? age <= 30 : age > Number(f.active)) return false;
      }
      return true;
    });
  }, [contacts, f, inList]);

  const allSelected = filtered.length > 0 && filtered.every((c) => sel.has(c.wa_id));
  const toggleAll = () => setSel(allSelected ? new Set() : new Set(filtered.map((c) => c.wa_id)));
  const toggle = (id: string) => { const s = new Set(sel); if (s.has(id)) s.delete(id); else s.add(id); setSel(s); };
  const set = (p: Partial<Filters>) => { setF({ ...f, ...p }); setLimit(200); };
  const flash = (kind: "ok" | "err", text: string) => { setMsg({ kind, text }); setTimeout(() => setMsg(null), 5000); };

  async function applyTag(tag: string, remove: boolean) {
    const targets = contacts.filter((c) => sel.has(c.wa_id) && (remove ? (c.tags ?? []).includes(tag) : !(c.tags ?? []).includes(tag)));
    let fail = 0, firstErr = "";
    for (let i = 0; i < targets.length; i += 25) {
      const rs = await Promise.all(targets.slice(i, i + 25).map((c) => sb.from("wa_contacts").update({
        tags: remove ? (c.tags ?? []).filter((t) => t !== tag) : [...(c.tags ?? []), tag], updated_at: new Date().toISOString(),
      }).eq("wa_id", c.wa_id)));
      rs.forEach((r) => { if (r.error) { fail++; firstErr ||= r.error.message; } });
    }
    flash(fail ? "err" : "ok", fail ? `${fail} falharam: ${firstErr}` : `Etiqueta "${tag}" ${remove ? "removida de" : "aplicada a"} ${targets.length} contatos.`);
    setBulk(null);
    load();
  }

  async function addToList(listId: string | null, newName: string) {
    let id = listId;
    const email = me?.email ?? null;
    if (!id) {
      const { data, error } = await sb.from("contact_lists").insert({ name: newName.trim(), created_by: email }).select("id").single();
      if (error) return flash("err", error.message);
      id = data.id;
    }
    const rows = [...sel].map((wa_id) => ({ list_id: id, wa_id, added_by: email }));
    for (let i = 0; i < rows.length; i += 500) {
      const { error } = await sb.from("contact_list_members").upsert(rows.slice(i, i + 500), { onConflict: "list_id,wa_id", ignoreDuplicates: true });
      if (error) return flash("err", error.message);
    }
    flash("ok", `${rows.length} contatos adicionados à lista.`);
    setBulk(null);
    reloadLists();
  }

  function exportCsv() {
    const rows = filtered.filter((c) => !sel.size || sel.has(c.wa_id));
    downloadCsv(`contatos-${new Date().toISOString().slice(0, 10)}.csv`, [
      ["telefone", "nome", "instagram", "cnpj", "email", "cidade", "uf", "outro whatsapp", "etapa", "etiquetas", "aceita promocoes", "ultima mensagem"],
      ...rows.map((c) => [c.wa_id, displayName(c), c.company, c.document, c.email, c.city, c.state, c.alt_phone,
        stages.find((s) => s.id === c.stage_id)?.name, (c.tags ?? []).join(", "),
        c.opted_out ? "saiu" : c.marketing_opt_in ? "sim" : "nao", c.last_message_at ? new Date(c.last_message_at).toLocaleString("pt-BR") : ""]),
    ]);
  }

  const activeFilters = JSON.stringify(f) !== JSON.stringify(EMPTY);

  return (
    <div className="crm-layout embedded">
      <div className="crm-page">
        <div className="filters">
          <input placeholder="Buscar nome, número, @ da loja, cidade, e-mail ou CNPJ" value={f.q} onChange={(e) => set({ q: e.target.value })} />
          <select value={f.stage} onChange={(e) => set({ stage: e.target.value ? Number(e.target.value) : "" })}>
            <option value="">Todas as etapas</option>
            {stages.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <select value={f.opt} onChange={(e) => set({ opt: e.target.value as Filters["opt"] })}>
            <option value="">Consentimento: todos</option>
            <option value="sim">Aceitam promoções</option>
            <option value="nao">Sem consentimento</option>
            <option value="saiu">Pediram para sair</option>
          </select>
          <select value={f.uf} onChange={(e) => set({ uf: e.target.value })}>
            <option value="">Todas as UFs</option>
            {ufs.map((u) => <option key={u}>{u}</option>)}
          </select>
          <select value={f.active} onChange={(e) => set({ active: e.target.value as Filters["active"] })}>
            <option value="">Qualquer atividade</option>
            <option value="7">Falou nos últimos 7 dias</option>
            <option value="30">Falou nos últimos 30 dias</option>
            <option value="90">Falou nos últimos 90 dias</option>
            <option value="parado">Sem conversa há +30 dias</option>
          </select>
          <select value={f.list} onChange={(e) => set({ list: e.target.value })}>
            <option value="">Qualquer lista</option>
            {lists.map((l) => <option key={l.id} value={l.id}>Na lista: {l.name}</option>)}
          </select>
        </div>
        <div className="chips tag-filter">
          <span className="muted small">Etiquetas:</span>
          {tags.map((t) => (
            <button type="button" key={t.name} className={f.tags.includes(t.name) ? "chip sel" : "chip"}
              style={f.tags.includes(t.name) ? undefined : tagStyle(t.color)}
              onClick={() => set({ noTag: false, tags: f.tags.includes(t.name) ? f.tags.filter((x) => x !== t.name) : [...f.tags, t.name] })}>{t.name}</button>
          ))}
          <button type="button" className={f.noTag ? "chip sel" : "chip"} onClick={() => set({ noTag: !f.noTag, tags: [] })}>sem etiqueta</button>
          {f.tags.length > 1 && (
            <span className="seg tiny">
              <button className={f.tagMode === "any" ? "active" : ""} onClick={() => set({ tagMode: "any" })}>qualquer uma</button>
              <button className={f.tagMode === "all" ? "active" : ""} onClick={() => set({ tagMode: "all" })}>todas</button>
            </span>
          )}
          {activeFilters && <button className="link small" onClick={() => set(EMPTY)}>limpar filtros</button>}
        </div>

        <div className="row wrap bulkbar">
          <span className="muted">{filtered.length} contatos{sel.size ? ` · ${sel.size} selecionados` : ""}</span>
          <div className="actions-cell">
            <button className="btn small-btn" disabled={!sel.size} onClick={() => setBulk("tag")}>+ Etiqueta</button>
            <button className="btn small-btn" disabled={!sel.size} onClick={() => setBulk("untag")}>− Etiqueta</button>
            <button className="btn small-btn" disabled={!sel.size} onClick={() => setBulk("list")}>Adicionar à lista</button>
            <button className="btn small-btn" disabled={!filtered.length} onClick={exportCsv}>Exportar CSV</button>
            {sel.size > 0 && <button className="link small" onClick={() => setSel(new Set())}>limpar seleção</button>}
          </div>
        </div>
        {msg && <div className={`alert ${msg.kind}`}>{msg.text}</div>}

        <div className="card table-card">
          <table className="table">
            <thead><tr>
              <th className="check"><input type="checkbox" checked={allSelected} onChange={toggleAll} title="Selecionar todos os filtrados" /></th>
              <th>Contato</th><th>Instagram</th><th>Cidade</th><th>Etapa</th><th>Etiquetas</th><th>Promoções</th><th>Última msg</th>
            </tr></thead>
            <tbody>
              {filtered.slice(0, limit).map((c) => {
                const st = stages.find((s) => s.id === c.stage_id);
                return (
                  <tr key={c.wa_id} onClick={() => setOpen(c.wa_id)} className={sel.has(c.wa_id) ? "selected" : ""}>
                    <td className="check" onClick={(e) => e.stopPropagation()}><input type="checkbox" checked={sel.has(c.wa_id)} onChange={() => toggle(c.wa_id)} /></td>
                    <td><b>{displayName(c)}</b><div className="muted small">{formatPhone(c.wa_id)}</div></td>
                    <td>{c.company ?? "—"}</td>
                    <td>{[c.city, c.state].filter(Boolean).join("/") || "—"}</td>
                    <td><span className="dot" style={{ background: st?.color }} /> {st?.name ?? "—"}</td>
                    <td><div className="chips">{(c.tags ?? []).map((t) => <span key={t} className="chip" style={tagStyle(tagColor[t])}>{t}</span>)}</div></td>
                    <td>{c.opted_out ? "saiu" : c.marketing_opt_in ? "sim" : "—"}</td>
                    <td className="muted">{timeLabel(c.last_message_at)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {!filtered.length && <p className="muted pad">Nenhum contato com esses filtros.</p>}
          {filtered.length > limit && <div className="row end"><button className="btn small-btn" onClick={() => setLimit(limit + 500)}>Mostrar mais ({filtered.length - limit} restantes)</button></div>}
        </div>
      </div>

      {open && (
        <div className="drawer">
          <ContactPanel waId={open} stages={stages} onChange={load} onClose={() => setOpen(null)} />
        </div>
      )}
      {(bulk === "tag" || bulk === "untag") && (
        <PickTag tags={bulk === "untag" ? tags.filter((t) => contacts.some((c) => sel.has(c.wa_id) && (c.tags ?? []).includes(t.name))) : tags}
          title={bulk === "tag" ? `Aplicar etiqueta a ${sel.size} contatos` : `Remover etiqueta de ${sel.size} contatos`}
          onPick={(t) => applyTag(t, bulk === "untag")} onClose={() => setBulk(null)} isAdmin={me?.role === "admin"} />
      )}
      {bulk === "list" && <PickList lists={lists} count={sel.size} onPick={addToList} onClose={() => setBulk(null)} />}
    </div>
  );
}

function PickTag({ tags, title, onPick, onClose, isAdmin }: { tags: Tag[]; title: string; onPick: (t: string) => void; onClose: () => void; isAdmin: boolean }) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal card" onClick={(e) => e.stopPropagation()}>
        <div className="row"><h2>{title}</h2><button className="icon" onClick={onClose}>✕</button></div>
        <div className="chips">
          {tags.map((t) => <button key={t.name} className="chip" style={tagStyle(t.color)} disabled={busy}
            onClick={() => { setBusy(true); onPick(t.name); }}>{t.name}</button>)}
          {!tags.length && <span className="muted small">Nenhuma etiqueta disponível.</span>}
        </div>
        {!isAdmin && <p className="muted small">Só o administrador cria etiquetas novas (aba Etiquetas).</p>}
        {busy && <p className="muted small">Aplicando…</p>}
      </div>
    </div>
  );
}

function PickList({ lists, count, onPick, onClose }: { lists: ContactList[]; count: number; onPick: (id: string | null, name: string) => void; onClose: () => void }) {
  const [id, setId] = useState<string>(lists[0]?.id ?? "");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <div className="modal-bg" onClick={onClose}>
      <form className="modal card" onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => { e.preventDefault(); setBusy(true); onPick(id || null, name); }}>
        <div className="row"><h2>Adicionar {count} contatos a uma lista</h2><button type="button" className="icon" onClick={onClose}>✕</button></div>
        <label className="mini">Lista
          <select value={id} onChange={(e) => setId(e.target.value)}>
            {lists.map((l) => <option key={l.id} value={l.id}>{l.name} ({l.members})</option>)}
            <option value="">+ Nova lista…</option>
          </select>
        </label>
        {!id && <label className="mini">Nome da nova lista<input required value={name} onChange={(e) => setName(e.target.value)} placeholder="Ex.: Lojistas SP – coleção verão" /></label>}
        <div className="row end"><button className="btn primary" disabled={busy || (!id && !name.trim())}>{busy ? "Salvando…" : "Adicionar"}</button></div>
      </form>
    </div>
  );
}

/* ---------- Etiquetas (só administrador edita) ---------- */
const PALETTE = ["#2563eb", "#059669", "#d97706", "#dc2626", "#7c3aed", "#db2777", "#0891b2", "#65a30d", "#64748b", "#92400e"];

function TagsTab({ tags, reload, me }: { tags: Tag[]; reload: () => void; me: Me | null }) {
  const admin = me?.role === "admin";
  const [usage, setUsage] = useState<Record<string, number>>({});
  const [name, setName] = useState("");
  const [color, setColor] = useState(PALETTE[0]);
  const [desc, setDesc] = useState("");
  const [err, setErr] = useState<string | null>(null);

  const loadUsage = () => sb.rpc("tag_usage").then(({ data }) =>
    setUsage(Object.fromEntries(((data ?? []) as { name: string; contacts: number }[]).map((u) => [u.name, u.contacts]))));
  useEffect(() => { loadUsage(); }, [tags]);

  async function create(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    const n = name.trim().toLowerCase();
    if (!n) return;
    const { error } = await sb.from("tags").insert({ name: n, color, description: desc.trim() || null, created_by: me?.email });
    if (error) return setErr(error.code === "23505" ? "Essa etiqueta já existe." : error.message);
    setName(""); setDesc("");
    reload();
  }
  async function update(t: Tag, p: Partial<Tag>) {
    const { error } = await sb.from("tags").update(p).eq("name", t.name);
    if (error) setErr(error.message); else reload();
  }
  async function rename(t: Tag) {
    const n = prompt(`Novo nome para "${t.name}" (atualiza todos os contatos):`, t.name)?.trim().toLowerCase();
    if (!n || n === t.name) return;
    const { error } = await sb.rpc("rename_tag", { old_name: t.name, new_name: n });
    if (error) setErr(error.message); else reload();
  }
  async function remove(t: Tag) {
    const used = usage[t.name] ?? 0;
    if (!confirm(`Apagar a etiqueta "${t.name}"?${used ? ` Ela será removida de ${used} contatos.` : ""}`)) return;
    const { error } = await sb.rpc("delete_tag", { tag_name: t.name });
    if (error) setErr(error.message); else reload();
  }

  return (
    <div className="grid2">
      <div className="card table-card">
        <table className="table static">
          <thead><tr><th>Etiqueta</th><th>Descrição</th><th>Contatos</th>{admin && <th></th>}</tr></thead>
          <tbody>
            {tags.map((t) => (
              <tr key={t.name}>
                <td>
                  <span className="chip" style={tagStyle(t.color)}>{t.name}</span>
                  {admin && (
                    <div className="swatches">
                      {PALETTE.map((c) => <button key={c} className={c === t.color ? "swatch on" : "swatch"} style={{ background: c }}
                        title={c} onClick={() => update(t, { color: c })} />)}
                    </div>
                  )}
                </td>
                <td>{admin
                  ? <input className="inline" defaultValue={t.description ?? ""} placeholder="Para que serve?"
                      onBlur={(e) => e.target.value.trim() !== (t.description ?? "") && update(t, { description: e.target.value.trim() || null })} />
                  : <span className="muted">{t.description ?? "—"}</span>}</td>
                <td>{usage[t.name] ?? 0}</td>
                {admin && (
                  <td className="actions-cell">
                    <button className="btn small-btn" onClick={() => rename(t)}>Renomear</button>
                    <button className="btn small-btn danger" onClick={() => remove(t)}>Apagar</button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
        {!tags.length && <p className="muted pad">Nenhuma etiqueta criada.</p>}
      </div>

      <div className="stack">
        {admin ? (
          <form className="card" onSubmit={create}>
            <h2>Nova etiqueta</h2>
            <label className="mini">Nome<input value={name} onChange={(e) => setName(e.target.value)} placeholder="Ex.: atacado-sp, revendedora, vip" /></label>
            <label className="mini">Descrição<input value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="Quando a equipe deve usar" /></label>
            <div className="mini-title">Cor</div>
            <div className="swatches">
              {PALETTE.map((c) => <button type="button" key={c} className={c === color ? "swatch on" : "swatch"} style={{ background: c }} onClick={() => setColor(c)} />)}
            </div>
            {name.trim() && <div>Prévia: <span className="chip" style={tagStyle(color)}>{name.trim().toLowerCase()}</span></div>}
            {err && <div className="alert err">{err}</div>}
            <div className="row end"><button className="btn primary" disabled={!name.trim()}>Criar etiqueta</button></div>
          </form>
        ) : (
          <div className="card">
            <h2>Etiquetas padrão</h2>
            <p className="muted">As etiquetas são definidas pelo administrador. Você pode aplicá-las e removê-las dos contatos, mas não criar novas.
              Precisa de uma etiqueta diferente? Peça ao administrador.</p>
            {err && <div className="alert err">{err}</div>}
          </div>
        )}
        <div className="card">
          <h2>Como usar</h2>
          <ul className="plain muted small">
            <li>Aplique etiquetas pela ficha do contato (Chat ao vivo / CRM) ou em massa na aba Contatos.</li>
            <li>Use-as para filtrar a base e escolher o público dos disparos.</li>
            <li><b>humano</b> é aplicada pelo bot quando ele passa a conversa para a equipe.</li>
          </ul>
        </div>
      </div>
    </div>
  );
}

/* ---------- Listas de transmissão ---------- */
function ListsTab({ lists, reload, onOpen }: { lists: ContactList[]; reload: () => void; onOpen: (id: string) => void }) {
  const [name, setName] = useState("");
  const [desc, setDesc] = useState("");
  const [err, setErr] = useState<string | null>(null);

  async function create(e: FormEvent) {
    e.preventDefault();
    const me = await getMe();
    const { data, error } = await sb.from("contact_lists").insert({ name: name.trim(), description: desc.trim() || null, created_by: me?.email }).select("id").single();
    if (error) return setErr(error.message);
    setName(""); setDesc("");
    reload();
    onOpen(data.id);
  }

  return (
    <div className="grid2">
      <div className="card table-card">
        <table className="table">
          <thead><tr><th>Lista</th><th>Contatos</th><th>Criada por</th><th></th></tr></thead>
          <tbody>
            {lists.map((l) => (
              <tr key={l.id} onClick={() => onOpen(l.id)}>
                <td><b>{l.name}</b>{l.description && <div className="muted small">{l.description}</div>}</td>
                <td>{l.members}</td>
                <td className="muted small">{(l.created_by ?? "").split("@")[0]} · {new Date(l.created_at).toLocaleDateString("pt-BR")}</td>
                <td className="actions-cell" onClick={(e) => e.stopPropagation()}>
                  <button className="btn small-btn primary" disabled={!l.members} onClick={() => presetCampaignAudience({ list_ids: [l.id] })}>Disparar</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!lists.length && <p className="muted pad">Nenhuma lista ainda. Crie uma ao lado ou selecione contatos na aba Contatos e use “Adicionar à lista”.</p>}
      </div>
      <form className="card" onSubmit={create}>
        <h2>Nova lista de transmissão</h2>
        <p className="muted small">Uma lista é um público salvo. No disparo, só recebe quem aceitou promoções (se a opção estiver marcada) e nunca quem pediu para sair.</p>
        <label className="mini">Nome<input required value={name} onChange={(e) => setName(e.target.value)} placeholder="Ex.: Clientes VIP" /></label>
        <label className="mini">Descrição<input value={desc} onChange={(e) => setDesc(e.target.value)} /></label>
        {err && <div className="alert err">{err}</div>}
        <div className="row end"><button className="btn primary" disabled={!name.trim()}>Criar lista</button></div>
      </form>
    </div>
  );
}

function ListDetail({ list, onBack, tags }: { list: ContactList; onBack: () => void; tags: Tag[] }) {
  const [members, setMembers] = useState<(Contact & { added_at: string })[]>([]);
  const [q, setQ] = useState("");
  const [name, setName] = useState(list?.name ?? "");
  const [desc, setDesc] = useState(list?.description ?? "");
  const tagColor = useMemo(() => Object.fromEntries(tags.map((t) => [t.name, t.color])), [tags]);

  async function load() {
    const { data } = await sb.from("contact_list_members").select(`added_at, wa_contacts(${CONTACT_FIELDS})`).eq("list_id", list.id).limit(50000);
    setMembers((data ?? []).map((m: any) => ({ ...m.wa_contacts, added_at: m.added_at })).filter((m: any) => m.wa_id));
  }
  useEffect(() => {
    if (!list) return;
    setName(list.name); setDesc(list.description ?? "");
    load();
  }, [list?.id]);
  if (!list) return null;

  const shown = members.filter((c) => !q || displayName(c).toLowerCase().includes(q.toLowerCase()) || c.wa_id.includes(q.replace(/\D/g, "") || "§"));
  const eligible = members.filter((c) => !c.opted_out && c.marketing_opt_in).length;

  async function remove(wa_id: string) {
    await sb.from("contact_list_members").delete().eq("list_id", list.id).eq("wa_id", wa_id);
    setMembers(members.filter((m) => m.wa_id !== wa_id));
  }
  async function save() {
    await sb.from("contact_lists").update({ name: name.trim() || list.name, description: desc.trim() || null }).eq("id", list.id);
  }
  async function del() {
    if (!confirm(`Apagar a lista "${list.name}"? Os contatos continuam no CRM.`)) return;
    await sb.from("contact_lists").delete().eq("id", list.id);
    onBack();
  }

  return (
    <div className="stack top-gap">
      <div className="row wrap">
        <button className="link" onClick={onBack}>← Listas</button>
        <div className="actions-cell">
          <button className="btn small-btn danger" onClick={del}>Apagar lista</button>
          <button className="btn small-btn primary" disabled={!members.length} onClick={() => presetCampaignAudience({ list_ids: [list.id] })}>Disparar para esta lista</button>
        </div>
      </div>
      <div className="card">
        <div className="grid-2">
          <label className="mini">Nome<input value={name} onChange={(e) => setName(e.target.value)} onBlur={save} /></label>
          <label className="mini">Descrição<input value={desc} onChange={(e) => setDesc(e.target.value)} onBlur={save} /></label>
        </div>
        <div className="kpis compact">
          <div className="kpi"><span>Contatos</span><b>{members.length}</b></div>
          <div className="kpi"><span>Aceitam promoções</span><b>{eligible}</b></div>
          <div className="kpi"><span>Pediram para sair</span><b>{members.filter((c) => c.opted_out).length}</b></div>
        </div>
        <p className="muted small">Para incluir contatos, vá na aba <b>Contatos</b>, filtre, selecione e clique em “Adicionar à lista”.</p>
      </div>
      <div className="card table-card">
        <input placeholder="Buscar na lista" value={q} onChange={(e) => setQ(e.target.value)} />
        <table className="table static">
          <thead><tr><th>Contato</th><th>Instagram</th><th>Etiquetas</th><th>Promoções</th><th>Adicionado</th><th></th></tr></thead>
          <tbody>
            {shown.slice(0, 1000).map((c) => (
              <tr key={c.wa_id}>
                <td><b>{displayName(c)}</b><div className="muted small">{formatPhone(c.wa_id)}</div></td>
                <td>{c.company ?? "—"}</td>
                <td><div className="chips">{(c.tags ?? []).map((t) => <span key={t} className="chip" style={tagStyle(tagColor[t])}>{t}</span>)}</div></td>
                <td>{c.opted_out ? "saiu" : c.marketing_opt_in ? "sim" : "—"}</td>
                <td className="muted small">{new Date(c.added_at).toLocaleDateString("pt-BR")}</td>
                <td><button className="btn small-btn" onClick={() => remove(c.wa_id)}>Remover</button></td>
              </tr>
            ))}
          </tbody>
        </table>
        {!members.length && <p className="muted pad">Lista vazia.</p>}
      </div>
    </div>
  );
}
