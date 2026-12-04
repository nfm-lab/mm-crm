import { FormEvent, useEffect, useState } from "react";
import { Contact, CONTACT_FIELDS, displayName, formatCnpj, formatPhone, getMe, listTags, Me, sb, Stage, Tag, tagStyle, normalizeInstagram, normalizePhone } from "./lib";

type Note = { id: number; body: string; author_email: string | null; created_at: string };

/** Ficha do contato: etapa do funil, dados da loja, etiquetas, consentimento e notas. */
export default function ContactPanel({ waId, stages, onChange, onClose }: {
  waId: string; stages: Stage[]; onChange?: () => void; onClose?: () => void;
}) {
  const [c, setC] = useState<Contact | null>(null);
  const [notes, setNotes] = useState<Note[]>([]);
  const [note, setNote] = useState("");
  const [tag, setTag] = useState("");
  const [saved, setSaved] = useState<string | null>(null);
  const [catalog, setCatalog] = useState<Tag[]>([]);
  const [me, setMe] = useState<Me | null>(null);
  useEffect(() => { listTags().then(setCatalog); getMe().then(setMe); }, []);

  async function load() {
    const { data } = await sb.from("wa_contacts").select(CONTACT_FIELDS).eq("wa_id", waId).single();
    setC(data as Contact);
    const { data: n } = await sb.from("contact_notes").select("id, body, author_email, created_at")
      .eq("wa_id", waId).order("created_at", { ascending: false }).limit(50);
    setNotes((n ?? []) as Note[]);
  }
  useEffect(() => { load(); }, [waId]);

  async function patch(p: Partial<Contact>) {
    if (!c) return;
    setC({ ...c, ...p });
    const { error } = await sb.from("wa_contacts").update({ ...p, updated_at: new Date().toISOString() }).eq("wa_id", waId);
    if (error) load(); // desfaz a mudança otimista
    setSaved(error ? `Erro: ${error.message}` : "Salvo ✓");
    setTimeout(() => setSaved(null), error ? 5000 : 1500);
    onChange?.();
  }

  async function addNote(e: FormEvent) {
    e.preventDefault();
    if (!note.trim()) return;
    const { data: { user } } = await sb.auth.getUser();
    await sb.from("contact_notes").insert({ wa_id: waId, body: note.trim(), author_email: user?.email });
    setNote("");
    load();
  }

  function addTag(value: string) {
    const t = value.trim().toLowerCase();
    if (!t || !c) return;
    if (me?.role !== "admin" && !catalog.some((x) => x.name === t)) {
      setSaved("Só o administrador cria etiquetas novas.");
      setTimeout(() => setSaved(null), 3000);
      return;
    }
    patch({ tags: Array.from(new Set([...(c.tags ?? []), t])) });
    if (!catalog.some((x) => x.name === t)) listTags().then(setCatalog);
    setTag("");
  }

  if (!c) return <aside className="contact-panel muted pad">Carregando…</aside>;
  // clean: ajusta o texto digitado; devolve null para "vazio" ou uma mensagem de erro em { error }
  const field = (key: keyof Contact, label: string, opts: { type?: string; placeholder?: string; clean?: (v: string) => string | null | { error: string }; show?: (v: string) => string } = {}) => (
    <label className="mini">{label}
      <input key={String(c[key] ?? "")} type={opts.type ?? "text"} placeholder={opts.placeholder} defaultValue={c[key] ? (opts.show ? opts.show(String(c[key])) : String(c[key])) : ""}
        onBlur={(e) => {
          const v = e.target.value.trim();
          const out = v ? (opts.clean ? opts.clean(v) : v) : null;
          if (out && typeof out === "object") { setSaved(out.error); setTimeout(() => setSaved(null), 4000); return; }
          if (out !== (c[key] ?? null)) patch({ [key]: out } as Partial<Contact>);
          else e.target.value = out ? (opts.show ? opts.show(out as string) : (out as string)) : "";
        }} />
    </label>
  );
  const since = c.created_at ? new Date(c.created_at).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric" }) : "";

  return (
    <aside className="contact-panel">
      <div className="row">
        <div>
          <b>{displayName(c)}</b>
          <div className="muted small">{formatPhone(c.wa_id)}</div>
        </div>
        {onClose && <button className="icon" onClick={onClose} title="Fechar">✕</button>}
      </div>
      <div className="muted small">{saved ?? [since && `Desde ${since}`, c.source && `Origem: ${c.source}`].filter(Boolean).join(" · ")}</div>

      {field("customer_name", "Nome do cliente", { placeholder: c.saved_name || c.name || "Como o cliente se chama" })}
      {(c.saved_name || c.name) && <div className="muted small tight-top">No WhatsApp: {[c.name, c.saved_name && c.saved_name !== c.name ? `salvo como ${c.saved_name}` : null].filter(Boolean).join(" · ")}</div>}

      <label className="mini">Etapa do funil
        <select value={c.stage_id ?? ""} onChange={(e) => patch({ stage_id: Number(e.target.value) })}>
          {stages.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      </label>

      <div className="grid-2">
        {field("company", "Instagram da loja", { placeholder: "@loja", clean: normalizeInstagram })}
        {field("document", "CNPJ", { placeholder: "00.000.000/0000-00", clean: (v) => {
          const d = v.replace(/\D/g, "");
          return d.length === 14 ? formatCnpj(d) : { error: "CNPJ precisa ter 14 dígitos." };
        } })}
        {field("city", "Cidade")}
        {field("state", "UF", { clean: (v) => v.toUpperCase() })}
        {field("email", "E-mail", { type: "email" })}
        {field("alt_phone", "Outro WhatsApp", { type: "tel", placeholder: "(11) 90000-0000", show: formatPhone, clean: (v) => {
          const n = normalizePhone(v);
          return n ?? { error: "WhatsApp inválido. Use DDD + número." };
        } })}
      </div>
      {c.company?.startsWith("@") && (
        <a className="small" href={`https://instagram.com/${c.company.slice(1)}`} target="_blank" rel="noreferrer">Ver {c.company} no Instagram ↗</a>
      )}

      <div className="mini-title">Etiquetas</div>
      <div className="chips">
        {(c.tags ?? []).map((t) => (
          <span key={t} className="chip" style={tagStyle(catalog.find((x) => x.name === t)?.color)}>{t}
            <button onClick={() => patch({ tags: c.tags.filter((x) => x !== t) })} title="Remover">×</button>
          </span>
        ))}
        {me?.role === "admin" ? (
          <form onSubmit={(e: FormEvent) => { e.preventDefault(); addTag(tag); }} className="chip-add">
            <input placeholder="+ etiqueta" list="tag-catalog" value={tag} onChange={(e) => setTag(e.target.value)}
              title="Escolha uma etiqueta ou digite uma nova (só administradores criam)" />
            <datalist id="tag-catalog">
              {catalog.filter((x) => !(c.tags ?? []).includes(x.name)).map((x) => <option key={x.name} value={x.name} />)}
            </datalist>
          </form>
        ) : (
          <select className="chip-select" value="" onChange={(e) => addTag(e.target.value)}>
            <option value="">+ etiqueta</option>
            {catalog.filter((x) => !(c.tags ?? []).includes(x.name)).map((x) => <option key={x.name} value={x.name}>{x.name}</option>)}
          </select>
        )}
      </div>

      <div className="mini-title">Marketing</div>
      {c.opted_out ? (
        <div className="alert err slim0">Pediu para não receber promoções{c.opt_in_at ? "" : ""}. Não entra em disparos.
          <button className="link" onClick={() => patch({ opted_out: false })}>desfazer</button></div>
      ) : (
        <label className="switch">
          <input type="checkbox" checked={!!c.marketing_opt_in}
            onChange={(e) => patch({ marketing_opt_in: e.target.checked,
              opt_in_at: e.target.checked ? new Date().toISOString() : null,
              opt_in_source: e.target.checked ? "painel" : null })} />
          <span>Autorizou receber promoções</span>
        </label>
      )}
      {c.marketing_opt_in && c.opt_in_at && <div className="muted small">desde {new Date(c.opt_in_at).toLocaleDateString("pt-BR")} ({c.opt_in_source})</div>}

      <label className="switch">
        <input type="checkbox" checked={c.bot_enabled}
          onChange={(e) => patch({ bot_enabled: e.target.checked, tags: e.target.checked ? (c.tags ?? []).filter((t) => t !== "humano") : c.tags })} />
        <span>Bot responde este contato</span>
      </label>

      <div className="mini-title">Notas</div>
      <form onSubmit={addNote} className="stack tight">
        <textarea rows={2} placeholder="Anotação interna (o cliente não vê)" value={note} onChange={(e) => setNote(e.target.value)} />
        <div className="row end"><button className="btn small-btn" disabled={!note.trim()}>Salvar nota</button></div>
      </form>
      <ul className="notes">
        {notes.map((n) => (
          <li key={n.id}>
            <div>{n.body}</div>
            <div className="muted small">{(n.author_email ?? "").split("@")[0]} · {new Date(n.created_at).toLocaleString("pt-BR")}</div>
          </li>
        ))}
      </ul>
    </aside>
  );
}
