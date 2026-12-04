import { FormEvent, useEffect, useState } from "react";
import { brl, Contact, CONTACT_FIELDS, displayName, formatPhone, sb, Stage, timeLabel } from "./lib";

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
    setSaved(error ? `Erro: ${error.message}` : "Salvo ✓");
    setTimeout(() => setSaved(null), 1500);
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

  function addTag(e: FormEvent) {
    e.preventDefault();
    const t = tag.trim().toLowerCase();
    if (!t || !c) return;
    patch({ tags: Array.from(new Set([...(c.tags ?? []), t])) });
    setTag("");
  }

  if (!c) return <aside className="contact-panel muted pad">Carregando…</aside>;
  const field = (key: keyof Contact, label: string, type = "text") => (
    <label className="mini">{label}
      <input type={type} defaultValue={(c[key] as string | number | null) ?? ""}
        onBlur={(e) => {
          const v = e.target.value.trim();
          const val = type === "number" ? (v ? Number(v.replace(",", ".")) : null) : (v || null);
          if (val !== (c[key] ?? null)) patch({ [key]: val } as Partial<Contact>);
        }} />
    </label>
  );

  return (
    <aside className="contact-panel">
      <div className="row">
        <div>
          <b>{displayName(c)}</b>
          <div className="muted small">{formatPhone(c.wa_id)}</div>
        </div>
        {onClose && <button className="icon" onClick={onClose} title="Fechar">✕</button>}
      </div>
      <div className="muted small">{saved ?? (c.source ? `Origem: ${c.source}` : `Desde ${timeLabel(c.created_at ?? null)}`)}</div>

      <label className="mini">Etapa do funil
        <select value={c.stage_id ?? ""} onChange={(e) => patch({ stage_id: Number(e.target.value) })}>
          {stages.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      </label>

      <div className="grid-2">
        {field("company", "Loja / empresa")}
        {field("document", "CNPJ / CPF")}
        {field("city", "Cidade")}
        {field("state", "UF")}
        {field("email", "E-mail", "email")}
        {field("deal_value", "Valor do negócio (R$)", "number")}
      </div>
      {c.deal_value ? <div className="muted small">Valor: {brl(c.deal_value)}</div> : null}

      <div className="mini-title">Etiquetas</div>
      <div className="chips">
        {(c.tags ?? []).map((t) => (
          <span key={t} className="chip">{t}
            <button onClick={() => patch({ tags: c.tags.filter((x) => x !== t) })} title="Remover">×</button>
          </span>
        ))}
        <form onSubmit={addTag} className="chip-add">
          <input placeholder="+ etiqueta" value={tag} onChange={(e) => setTag(e.target.value)} />
        </form>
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
