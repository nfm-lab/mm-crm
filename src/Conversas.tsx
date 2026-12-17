import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import ContactPanel from "./ContactPanel";
import { EmojiFor } from "./EmojiPicker";
import { waFormat } from "./templates";
import { BusinessNumber, callFn, Contact, displayName, formatPhone, listNumbers, listStages, Message, sb, Stage, timeLabel } from "./lib";

const WINDOW_MS = 24 * 60 * 60 * 1000;

function statusIcon(m: Message) {
  if (m.direction !== "out") return null;
  switch (m.status) {
    case "read": return <span className="tick read" title="Lida">✓✓</span>;
    case "delivered": return <span className="tick" title="Entregue">✓✓</span>;
    case "sent": return <span className="tick" title="Enviada">✓</span>;
    case "failed": return <span className="tick fail" title="Falhou">⚠</span>;
    default: return <span className="tick" title="Enviando">🕓</span>;
  }
}

function senderLabel(m: Message) {
  if (m.direction === "in") return null;
  if (m.sent_by === "bot") return "🤖 Bot";
  if (m.sent_by?.startsWith("flow:")) return `⚡ ${m.sent_by.slice(5)}`;
  if (m.sent_by?.startsWith("agent:")) return `👤 ${m.sent_by.slice(6).split("@")[0]}`;
  if (m.sent_by?.startsWith("campaign:")) return "📣 Disparo";
  if (m.source === "app") return "📱 App do celular";
  if (m.source === "history") return "Histórico";
  return null;
}

export default function Conversas() {
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [search, setSearch] = useState("");
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stages, setStages] = useState<Stage[]>([]);
  const [numbers, setNumbers] = useState<BusinessNumber[]>([]);
  const [showPanel, setShowPanel] = useState(true);
  const [stageFilter, setStageFilter] = useState<number | "">("");
  const bottomRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const selectedRef = useRef<string | null>(null);
  selectedRef.current = selected;

  async function loadContacts() {
    const { data } = await sb.from("wa_contacts")
      .select("wa_id, name, saved_name, customer_name, tags, bot_enabled, last_message_at, stage_id, company, opted_out")
      .order("last_message_at", { ascending: false, nullsFirst: false }).limit(500);
    setContacts((data ?? []) as Contact[]);
  }

  async function loadMessages(waId: string) {
    const { data } = await sb.from("wa_messages")
      .select("id, wa_id, direction, source, type, body, status, sent_at, sent_by, business_phone_number_id")
      .eq("wa_id", waId).order("sent_at", { ascending: false }).limit(500); // as 500 mais recentes
    setMessages(((data ?? []) as Message[]).reverse());
  }

  useEffect(() => {
    listStages().then(setStages);
    listNumbers().then(setNumbers);
    loadContacts();
    const ch = sb.channel("crm")
      .on("postgres_changes", { event: "*", schema: "public", table: "wa_contacts" }, () => loadContacts())
      .on("postgres_changes", { event: "*", schema: "public", table: "wa_messages" }, (p) => {
        const m = (p.new ?? p.old) as Message;
        if (m?.wa_id && m.wa_id === selectedRef.current) {
          setMessages((prev) => {
            const i = prev.findIndex((x) => x.id === m.id);
            if (p.eventType === "DELETE") return prev.filter((x) => x.id !== m.id);
            if (i >= 0) { const copy = [...prev]; copy[i] = { ...copy[i], ...(p.new as Message) }; return copy; }
            return [...prev, p.new as Message].sort((a, b) => (a.sent_at ?? "").localeCompare(b.sent_at ?? ""));
          });
        }
      })
      .subscribe();
    return () => { sb.removeChannel(ch); };
  }, []);

  useEffect(() => {
    setError(null);
    if (selected) loadMessages(selected); else setMessages([]);
  }, [selected]);

  useEffect(() => { bottomRef.current?.scrollIntoView({ behavior: "smooth" }); }, [messages.length, selected]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return contacts.filter((c) => (!stageFilter || c.stage_id === stageFilter) &&
      (!q || displayName(c).toLowerCase().includes(q) || (c.company ?? "").toLowerCase().includes(q) || c.wa_id.includes(q.replace(/\D/g, "") || "§")));
  }, [contacts, search, stageFilter]);

  const contact = contacts.find((c) => c.wa_id === selected) ?? null;
  const lastInbound = [...messages].reverse().find((m) => m.direction === "in");
  const windowOpen = !!lastInbound?.sent_at && Date.now() - new Date(lastInbound.sent_at).getTime() < WINDOW_MS;

  async function send(e: FormEvent) {
    e.preventDefault();
    if (!selected || !text.trim() || !windowOpen) return;
    setSending(true); setError(null);
    try {
      await callFn("send-message", { to: selected, text: text.trim() });
      setText("");
      loadMessages(selected);
    } catch (err) {
      setError((err as Error).message);
    }
    setSending(false);
  }

  async function toggleBot() {
    if (!contact) return;
    const enable = !contact.bot_enabled;
    const tags = enable ? (contact.tags ?? []).filter((t) => t !== "humano") : contact.tags;
    await sb.from("wa_contacts").update({ bot_enabled: enable, tags }).eq("wa_id", contact.wa_id);
    loadContacts();
  }

  return (
    <div className={`chat-layout${selected ? " has-selected" : ""}${selected && showPanel ? " with-panel" : ""}`}>
      <aside className="contact-list">
        <div className="list-head">
          <h2>Chat ao vivo</h2>
          <input placeholder="Buscar nome, loja ou número" value={search} onChange={(e) => setSearch(e.target.value)} />
          <select value={stageFilter} onChange={(e) => setStageFilter(e.target.value ? Number(e.target.value) : "")}>
            <option value="">Todas as etapas</option>
            {stages.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </div>
        <div className="scroll">
          {filtered.length === 0 && <p className="muted pad">Nenhuma conversa ainda.</p>}
          {filtered.map((c) => (
            <button key={c.wa_id} className={c.wa_id === selected ? "contact active" : "contact"} onClick={() => setSelected(c.wa_id)}>
              <div className="avatar">{displayName(c).replace(/[^\p{L}\d]/gu, "").slice(0, 1).toUpperCase() || "?"}</div>
              <div className="contact-info">
                <div className="row">
                  <b className="ellipsis">{displayName(c)}</b>
                  <span className="muted small">{timeLabel(c.last_message_at)}</span>
                </div>
                <div className="row">
                  <span className="muted small ellipsis">{c.company ?? formatPhone(c.wa_id)}</span>
                  <span>
                    {(() => { const st = stages.find((s) => s.id === c.stage_id); return st ? <span className="badge" style={{ background: st.color + "22", color: st.color }}>{st.name}</span> : null; })()}
                    {c.tags?.includes("humano") && <span className="badge warn">humano</span>}
                    {!c.bot_enabled && !c.tags?.includes("humano") && <span className="badge">bot off</span>}
                  </span>
                </div>
              </div>
            </button>
          ))}
        </div>
      </aside>

      <section className="thread">
        {!contact ? (
          <div className="center muted">Escolha uma conversa ao lado.</div>
        ) : (
          <>
            <header className="thread-head">
              <button className="icon back" onClick={() => setSelected(null)} title="Voltar">←</button>
              <div className="grow">
                <b>{displayName(contact)}</b>
                <div className="muted small">{formatPhone(contact.wa_id)}</div>
              </div>
              <label className="switch" title="Liga/desliga o bot só para este contato">
                <input type="checkbox" checked={contact.bot_enabled} onChange={toggleBot} />
                <span>Bot {contact.bot_enabled ? "ligado" : "desligado"}</span>
              </label>
              <button className="btn small-btn" onClick={() => setShowPanel(!showPanel)}>{showPanel ? "Ocultar ficha" : "Ficha"}</button>
            </header>
            <div className="messages scroll">
              {messages.map((m) => (
                <div key={m.id} className={m.direction === "in" ? "bubble in" : `bubble out ${m.sent_by === "bot" || m.sent_by?.startsWith("flow:") ? "bot" : ""}`}>
                  {senderLabel(m) && <div className="sender">{senderLabel(m)}</div>}
                  <div className="text">{m.body ? waFormat(m.body) : `[${m.type ?? "mensagem"}]`}</div>
                  <div className="meta">{numbers.length > 1 && m.business_phone_number_id ? `${numbers.find((n) => n.phone_number_id === m.business_phone_number_id)?.verified_name ?? ""} · ` : ""}{timeLabel(m.sent_at)} {statusIcon(m)}</div>
                </div>
              ))}
              <div ref={bottomRef} />
            </div>
            {!windowOpen && (
              <div className="alert warn slim">
                Fora da janela de 24h: o WhatsApp só aceita <b>modelos aprovados</b> para este contato até ele mandar uma nova mensagem. Para chamar o cliente agora, use um modelo em <a href="#disparos">Disparos</a>.
              </div>
            )}
            {error && <div className="alert err slim">{error}</div>}
            <form className="composer" onSubmit={send}>
              <EmojiFor field={inputRef} value={text} setValue={setText} disabled={!windowOpen} />
              <textarea ref={inputRef}
                placeholder={windowOpen ? "Escreva uma mensagem…" : "Janela de 24h fechada — envio bloqueado até o cliente escrever de novo"}
                value={text} rows={2} disabled={!windowOpen}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(e as unknown as FormEvent); } }}
              />
              <button className="btn primary" disabled={sending || !text.trim() || !windowOpen}>{sending ? "…" : "Enviar"}</button>
            </form>
          </>
        )}
      </section>
      {contact && showPanel && (
        <ContactPanel key={contact.wa_id} waId={contact.wa_id} stages={stages} onChange={loadContacts} />
      )}
    </div>
  );
}
