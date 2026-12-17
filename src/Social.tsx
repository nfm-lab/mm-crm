import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { EmojiFor } from "./EmojiPicker";
import { callFn, getMe, loadFbSdk, Me, sb, timeLabel } from "./lib";

type Account = { page_id: string; page_name: string | null; ig_user_id: string | null; ig_username: string | null; picture_url: string | null; subscribed: boolean; active: boolean; connected_by: string | null; created_at: string; login: "facebook" | "unified"; token_expires_at: string | null; bot_dm: boolean; bot_comments: "off" | "public" | "private" };
type Thread = { id: string; channel: "instagram" | "messenger"; page_id: string; user_id: string; name: string | null; username: string | null; profile_pic: string | null; last_message_at: string | null; last_inbound_at: string | null; unread: number; bot_enabled: boolean;
  tags?: string[] | null; fields?: Record<string, string> | null; wa_id?: string | null };
const FIELD_LABEL: Record<string, string> = { customer_name: "Nome", email: "E-mail", phone: "WhatsApp", document: "CNPJ/CPF", city: "Cidade", instagram: "Instagram" };
type Msg = { id: string; thread_id: string; direction: "in" | "out"; body: string | null; attachments: any; sent_by: string | null; sent_at: string };
type Comment = { id: string; channel: "instagram" | "facebook"; page_id: string; media_id: string | null; media_caption: string | null; media_permalink: string | null; parent_id: string | null; from_name: string | null; body: string | null; direction: "in" | "out"; replied: boolean; private_replied: boolean; hidden: boolean; done: boolean; sent_by: string | null; created_at: string };
type Tab = "direct" | "comentarios" | "contas";

// Página do Facebook (Messenger + comentários): login do Facebook. Só permissões adicionadas ao app WPUB;
// pages_manage_engagement e pages_read_user_content ainda não estão no app ("Invalid Scopes").
// Instagram: "API com login unificado" (Login do Facebook para Empresas), com o ID da configuração salvo no painel.
const PAGE_SCOPES = ["pages_show_list", "pages_manage_metadata", "pages_messaging", "pages_read_engagement", "business_management"];
const WINDOW_MS = 24 * 3600_000;
const CH_ICON: Record<string, string> = { instagram: "📸", messenger: "💬", facebook: "📘" };
const threadName = (t: Thread) => t.name || (t.username ? `@${t.username}` : `${t.channel === "instagram" ? "Instagram" : "Messenger"} ${t.user_id.slice(-4)}`);

export default function Social() {
  const [tab, setTab] = useState<Tab>("direct");
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [me, setMe] = useState<Me | null>(null);
  const [pending, setPending] = useState(0);
  const loadAccounts = () => sb.rpc("list_social_accounts").then(({ data }) => setAccounts((data ?? []) as Account[]));
  useEffect(() => {
    getMe().then(setMe);
    loadAccounts();
    const countPending = () => sb.from("social_comments").select("id", { count: "exact", head: true })
      .eq("direction", "in").eq("replied", false).eq("private_replied", false).eq("done", false).eq("hidden", false)
      .then(({ count }) => setPending(count ?? 0));
    countPending();
    const ch = sb.channel("social-count").on("postgres_changes", { event: "*", schema: "public", table: "social_comments" }, countPending).subscribe();
    return () => { sb.removeChannel(ch); };
  }, []);

  const noAccounts = accounts.length === 0;
  return (
    <div className={tab === "direct" && !noAccounts ? "social-full" : "page"}>
      <div className={`row wrap ${tab === "direct" && !noAccounts ? "social-head" : ""}`}>
        <div>
          <h1>Instagram e Facebook</h1>
          {(tab !== "direct" || noAccounts) && <p className="muted">Direct do Instagram, Messenger e comentários dos posts num só lugar.</p>}
        </div>
        <div className="seg">
          <button className={tab === "direct" ? "active" : ""} onClick={() => setTab("direct")}>Direct / Messenger</button>
          <button className={tab === "comentarios" ? "active" : ""} onClick={() => setTab("comentarios")}>Comentários{pending ? ` (${pending})` : ""}</button>
          <button className={tab === "contas" ? "active" : ""} onClick={() => setTab("contas")}>Contas</button>
        </div>
      </div>
      {noAccounts && tab !== "contas" ? (
        <div className="card empty">
          <h2>Nenhuma conta conectada</h2>
          <p className="muted">Conecte a Página do Facebook e o Instagram profissional ligado a ela.</p>
          <div><button className="btn primary" onClick={() => setTab("contas")}>Conectar contas</button></div>
        </div>
      ) : (
        <>
          {tab === "direct" && <Direct accounts={accounts} />}
          {tab === "comentarios" && <Comments accounts={accounts} />}
          {tab === "contas" && <Accounts accounts={accounts} reload={loadAccounts} admin={me?.role === "admin"} />}
        </>
      )}
    </div>
  );
}

/* ---------- Direct do Instagram + Messenger ---------- */
function Direct({ accounts }: { accounts: Account[] }) {
  const [threads, setThreads] = useState<Thread[]>([]);
  const [sel, setSel] = useState<string | null>(null);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [filter, setFilter] = useState<"" | "instagram" | "messenger" | "unread">("");
  const [q, setQ] = useState("");
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const selRef = useRef<string | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  selRef.current = sel;
  const bottom = useRef<HTMLDivElement>(null);

  const loadThreads = () => sb.from("social_threads").select("*").order("last_message_at", { ascending: false, nullsFirst: false }).limit(500)
    .then(({ data }) => setThreads((data ?? []) as Thread[]));
  const loadMsgs = (id: string) => sb.from("social_messages").select("id, thread_id, direction, body, attachments, sent_by, sent_at")
    .eq("thread_id", id).order("sent_at").limit(500).then(({ data }) => setMsgs((data ?? []) as Msg[]));

  useEffect(() => {
    loadThreads();
    const ch = sb.channel("social-dm")
      .on("postgres_changes", { event: "*", schema: "public", table: "social_threads" }, () => loadThreads())
      .on("postgres_changes", { event: "*", schema: "public", table: "social_messages" }, (p) => {
        const m = p.new as Msg;
        if (m?.thread_id && m.thread_id === selRef.current) loadMsgs(m.thread_id);
      })
      .subscribe();
    return () => { sb.removeChannel(ch); };
  }, []);
  useEffect(() => {
    setErr(null);
    if (!sel) { setMsgs([]); return; }
    loadMsgs(sel);
    if (threads.find((t) => t.id === sel)?.unread) callFn("social", { action: "mark_read", thread_id: sel }).catch(() => {});
  }, [sel]);
  useEffect(() => { bottom.current?.scrollIntoView({ behavior: "smooth" }); }, [msgs.length, sel]);

  const shown = useMemo(() => threads.filter((t) =>
    (!filter || (filter === "unread" ? t.unread > 0 : t.channel === filter)) &&
    (!q || threadName(t).toLowerCase().includes(q.toLowerCase()) || (t.username ?? "").toLowerCase().includes(q.toLowerCase()))), [threads, filter, q]);
  const thread = threads.find((t) => t.id === sel) ?? null;
  const acc = accounts.find((a) => a.page_id === thread?.page_id);
  const windowOpen = !!thread?.last_inbound_at && Date.now() - new Date(thread.last_inbound_at).getTime() < WINDOW_MS;

  async function send(e: FormEvent) {
    e.preventDefault();
    if (!thread || !text.trim() || !windowOpen) return;
    setSending(true); setErr(null);
    try { await callFn("social", { action: "send_dm", thread_id: thread.id, text: text.trim() }); setText(""); loadMsgs(thread.id); }
    catch (e2) { setErr((e2 as Error).message); }
    setSending(false);
  }

  return (
    <div className={`chat-layout social-chat${sel ? " has-selected" : ""}`}>
      <aside className="contact-list">
        <div className="list-head">
          <input placeholder="Buscar nome ou @usuário" value={q} onChange={(e) => setQ(e.target.value)} />
          <select value={filter} onChange={(e) => setFilter(e.target.value as typeof filter)}>
            <option value="">Todas as conversas</option>
            <option value="unread">Não lidas</option>
            <option value="instagram">Só Instagram</option>
            <option value="messenger">Só Messenger</option>
          </select>
        </div>
        <div className="scroll">
          {!shown.length && <p className="muted pad">Nenhuma conversa ainda. As novas mensagens do Direct e do Messenger aparecem aqui.</p>}
          {shown.map((t) => (
            <button key={t.id} className={t.id === sel ? "contact active" : "contact"} onClick={() => setSel(t.id)}>
              {t.profile_pic ? <img className="avatar" src={t.profile_pic} alt="" /> : <div className="avatar">{threadName(t).replace(/[^\p{L}\d]/gu, "").slice(0, 1).toUpperCase() || "?"}</div>}
              <div className="contact-info">
                <div className="row"><b className="ellipsis">{threadName(t)}</b><span className="muted small">{timeLabel(t.last_message_at)}</span></div>
                <div className="row">
                  <span className="muted small ellipsis">{CH_ICON[t.channel]} {t.username ? `@${t.username}` : t.channel === "instagram" ? "Instagram" : "Messenger"}</span>
                  {t.unread > 0 && <span className="badge unread">{t.unread}</span>}
                </div>
              </div>
            </button>
          ))}
        </div>
      </aside>
      <section className="thread">
        {!thread ? <div className="center muted">Escolha uma conversa ao lado.</div> : (
          <>
            <header className="thread-head">
              <button className="icon back" onClick={() => setSel(null)} title="Voltar">←</button>
              <div className="grow">
                <b>{threadName(thread)}</b>
                <div className="muted small">{CH_ICON[thread.channel]} {thread.channel === "instagram" ? `Instagram · @${acc?.ig_username ?? ""}` : `Messenger · ${acc?.page_name ?? ""}`}</div>
                {(!!thread.tags?.length || !!Object.keys(thread.fields ?? {}).length || thread.wa_id) && (
                  <div className="chips" style={{ marginTop: 4 }} title="Coletado pelas Respostas prontas">
                    {(thread.tags ?? []).map((t) => <span key={t} className="chip">🏷 {t}</span>)}
                    {Object.entries(thread.fields ?? {}).map(([k, v]) => <span key={k} className="chip green">{FIELD_LABEL[k] ?? k}: {String(v)}</span>)}
                    {thread.wa_id && <span className="chip green">📇 contato no CRM</span>}
                  </div>
                )}
              </div>
              {acc?.bot_dm && (
                <button className={`btn small-btn${thread.bot_enabled ? "" : " danger"}`}
                  title={thread.bot_enabled ? "O bot responde esta conversa. Clique para pausar e atender você." : "Bot pausado nesta conversa (atendimento humano). Clique para devolver ao bot."}
                  onClick={async () => {
                    const { error } = await sb.from("social_threads").update({ bot_enabled: !thread.bot_enabled }).eq("id", thread.id);
                    if (error) setErr(error.message); else loadThreads();
                  }}>🤖 {thread.bot_enabled ? "Bot ligado" : "Bot pausado"}</button>
              )}
              {thread.username && thread.channel === "instagram" && <a className="btn small-btn" href={`https://instagram.com/${thread.username}`} target="_blank" rel="noreferrer">Ver perfil</a>}
            </header>
            <div className="messages scroll">
              {msgs.map((m) => (
                <div key={m.id} className={m.direction === "in" ? "bubble in" : "bubble out"}>
                  {m.direction === "out" && m.sent_by && <div className="sender">{m.sent_by.startsWith("agent:") ? `👤 ${m.sent_by.slice(6).split("@")[0]}` : m.sent_by === "app" ? "📱 App da Meta" : m.sent_by === "bot" ? "🤖 Bot" : m.sent_by.startsWith("flow:") ? `⚡ ${m.sent_by.slice(5)}` : ""}</div>}
                  <div className="text">{m.body}</div>
                  {Array.isArray(m.attachments) && m.attachments.map((a: any, i: number) => a.payload?.url && (
                    a.type === "image" ? <img key={i} className="att-img" src={a.payload.url} alt="" /> : <a key={i} href={a.payload.url} target="_blank" rel="noreferrer" className="small">abrir {a.type}</a>
                  ))}
                  <div className="meta">{timeLabel(m.sent_at)}</div>
                </div>
              ))}
              <div ref={bottom} />
            </div>
            {!windowOpen && <div className="alert warn slim">Passaram mais de 24h desde a última mensagem do cliente: a Meta só aceita resposta depois que ele escrever de novo.</div>}
            {err && <div className="alert err slim">{err}</div>}
            <form className="composer" onSubmit={send}>
              <EmojiFor field={inputRef} value={text} setValue={setText} disabled={!windowOpen} />
              <textarea ref={inputRef} rows={2} disabled={!windowOpen} placeholder={windowOpen ? "Escreva uma mensagem…" : "Janela de 24h fechada — envio bloqueado até o cliente escrever de novo"} value={text} onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(e as unknown as FormEvent); } }} />
              <button className="btn primary" disabled={sending || !text.trim() || !windowOpen}>{sending ? "…" : "Enviar"}</button>
            </form>
          </>
        )}
      </section>
    </div>
  );
}

/* ---------- Comentários ---------- */
function Comments({ accounts }: { accounts: Account[] }) {
  const [list, setList] = useState<Comment[]>([]);
  const [view, setView] = useState<"pendentes" | "todos" | "ocultos">("pendentes");
  const [channel, setChannel] = useState<"" | "instagram" | "facebook">("");
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const load = () => sb.from("social_comments").select("*").order("created_at", { ascending: false }).limit(1000)
    .then(({ data }) => setList((data ?? []) as Comment[]));
  useEffect(() => {
    load();
    const ch = sb.channel("social-comments").on("postgres_changes", { event: "*", schema: "public", table: "social_comments" }, () => load()).subscribe();
    return () => { sb.removeChannel(ch); };
  }, []);

  const replies = useMemo(() => {
    const m: Record<string, Comment[]> = {};
    for (const c of list) if (c.parent_id) (m[c.parent_id] ??= []).push(c);
    Object.values(m).forEach((a) => a.sort((x, y) => x.created_at.localeCompare(y.created_at)));
    return m;
  }, [list]);
  const roots = list.filter((c) => c.direction === "in" && (!channel || c.channel === channel) && (
    view === "ocultos" ? c.hidden : view === "pendentes" ? !c.hidden && !c.done && !c.replied && !c.private_replied : !c.hidden));

  async function act(c: Comment, action: string, extra: Record<string, unknown> = {}, ok?: string) {
    setBusy(c.id + action); setMsg(null);
    try { await callFn("social", { action, comment_id: c.id, ...extra }); if (ok) setMsg({ kind: "ok", text: ok }); load(); }
    catch (e) { setMsg({ kind: "err", text: (e as Error).message }); }
    setBusy(null);
  }
  async function markDone(c: Comment, done: boolean) {
    await sb.from("social_comments").update({ done }).eq("id", c.id);
    load();
  }
  async function sync() {
    setBusy("sync"); setMsg(null);
    let total = 0;
    for (const a of accounts.filter((x) => x.active)) {
      try { const r = await callFn("social", { action: "sync_comments", page_id: a.page_id }); total += r.imported ?? 0; }
      catch (e) { setMsg({ kind: "err", text: `${a.page_name}: ${(e as Error).message}` }); }
    }
    setMsg((m) => m ?? { kind: "ok", text: `${total} comentários novos importados.` });
    setBusy(null);
    load();
  }

  return (
    <div className="stack top-gap">
      <div className="row wrap">
        <div className="seg">
          <button className={view === "pendentes" ? "active" : ""} onClick={() => setView("pendentes")}>Sem resposta</button>
          <button className={view === "todos" ? "active" : ""} onClick={() => setView("todos")}>Todos</button>
          <button className={view === "ocultos" ? "active" : ""} onClick={() => setView("ocultos")}>Ocultos</button>
        </div>
        <div className="row">
          <select value={channel} onChange={(e) => setChannel(e.target.value as typeof channel)}>
            <option value="">Instagram e Facebook</option>
            <option value="instagram">Só Instagram</option>
            <option value="facebook">Só Facebook</option>
          </select>
          <button className="btn" disabled={busy === "sync"} onClick={sync}>{busy === "sync" ? "Buscando…" : "Buscar comentários recentes"}</button>
        </div>
      </div>
      {msg && <div className={`alert ${msg.kind}`}>{msg.text}</div>}
      {!roots.length && <div className="card empty"><p className="muted">{view === "pendentes" ? "Nenhum comentário esperando resposta. 🎉" : "Nenhum comentário."}</p></div>}
      {roots.map((c) => <CommentCard key={c.id} c={c} replies={replies[c.id] ?? []} busy={busy} act={act} markDone={markDone} />)}
    </div>
  );
}

function CommentCard({ c, replies, busy, act, markDone }: {
  c: Comment; replies: Comment[]; busy: string | null;
  act: (c: Comment, action: string, extra?: Record<string, unknown>, ok?: string) => Promise<void>; markDone: (c: Comment, done: boolean) => void;
}) {
  const [mode, setMode] = useState<"public" | "private" | null>(null);
  const [text, setText] = useState("");
  const replyRef = useRef<HTMLTextAreaElement>(null);
  const oldForPrivate = Date.now() - new Date(c.created_at).getTime() > 7 * 86400_000;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!text.trim() || !mode) return;
    await act(c, mode === "public" ? "reply_comment" : "private_reply", { text: text.trim() },
      mode === "public" ? "Resposta publicada." : "Mensagem enviada no Direct/Messenger.");
    setText(""); setMode(null);
  }

  return (
    <div className={`card comment${c.hidden ? " inactive" : ""}`}>
      <div className="row">
        <div className="grow">
          <div className="muted small">
            {CH_ICON[c.channel]} {c.channel === "instagram" ? "Instagram" : "Facebook"} · {timeLabel(c.created_at)}
            {c.media_permalink && <> · <a href={c.media_permalink} target="_blank" rel="noreferrer">ver post</a></>}
            {c.media_caption && <span className="ellipsis caption"> · “{c.media_caption.slice(0, 80)}”</span>}
          </div>
          <div><b>{c.from_name ? (c.channel === "instagram" ? `@${c.from_name}` : c.from_name) : "Alguém"}</b> {c.body}</div>
        </div>
        <div className="chips">
          {c.replied && <span className="chip green">respondido</span>}
          {c.private_replied && <span className="chip green">respondido no Direct</span>}
          {c.done && <span className="chip">resolvido</span>}
          {c.hidden && <span className="chip red">oculto</span>}
        </div>
      </div>
      {replies.length > 0 && (
        <div className="replies">
          {replies.map((r) => <div key={r.id} className={r.direction === "out" ? "reply ours" : "reply"}>
            <b>{r.direction === "out" ? (r.sent_by?.startsWith("agent:") ? `Você (${r.sent_by.slice(6).split("@")[0]})` : "Sua conta") : r.from_name}</b> {r.body}
            <span className="muted small"> · {timeLabel(r.created_at)}</span>
          </div>)}
        </div>
      )}
      {mode ? (
        <form className="stack tight" onSubmit={submit}>
          <textarea ref={replyRef} rows={2} autoFocus value={text} onChange={(e) => setText(e.target.value)}
            placeholder={mode === "public" ? "Resposta pública no post…" : "Mensagem privada (vai para o Direct/Messenger da pessoa)…"} />
          <div className="row end">
            <EmojiFor field={replyRef} value={text} setValue={setText} up={false} />
            <button type="button" className="btn small-btn" onClick={() => setMode(null)}>Cancelar</button>
            <button className="btn small-btn primary" disabled={!text.trim() || !!busy}>{mode === "public" ? "Publicar resposta" : "Enviar no privado"}</button>
          </div>
        </form>
      ) : (
        <div className="actions-cell">
          <button className="btn small-btn primary" onClick={() => setMode("public")}>Responder</button>
          <button className="btn small-btn" disabled={c.private_replied || oldForPrivate}
            title={c.private_replied ? "A Meta permite só uma resposta privada por comentário" : oldForPrivate ? "Só até 7 dias depois do comentário" : ""}
            onClick={() => setMode("private")}>Responder no privado</button>
          <button className="btn small-btn" disabled={!!busy} onClick={() => act(c, "hide_comment", { hide: !c.hidden })}>{c.hidden ? "Mostrar" : "Ocultar"}</button>
          <button className="btn small-btn" onClick={() => markDone(c, !c.done)}>{c.done ? "Reabrir" : "Marcar resolvido"}</button>
        </div>
      )}
    </div>
  );
}

/* ---------- Contas conectadas ---------- */
function Accounts({ accounts, reload, admin }: { accounts: Account[]; reload: () => void; admin: boolean }) {
  const [busy, setBusy] = useState(false);
  const [configId, setConfigId] = useState("");
  const [savedConfigId, setSavedConfigId] = useState("");
  const [log, setLog] = useState<{ kind: "ok" | "err" | "warn"; text: string }[]>([]);
  const add = (kind: "ok" | "err" | "warn", text: string) => setLog((l) => [{ kind, text }, ...l]);
  useEffect(() => { if (admin) loadFbSdk(); }, [admin]);
  const [botOn, setBotOn] = useState<boolean | null>(null);
  const [testUsers, setTestUsers] = useState("");
  const [savedTestUsers, setSavedTestUsers] = useState("");
  useEffect(() => {
    sb.from("bot_settings").select("ig_login_config_id, enabled, social_test_users").eq("id", 1).single()
      .then(({ data }) => {
        setConfigId(data?.ig_login_config_id ?? ""); setSavedConfigId(data?.ig_login_config_id ?? "");
        setBotOn(!!data?.enabled);
        const t = (data?.social_test_users ?? []).join(", "); setTestUsers(t); setSavedTestUsers(t);
      });
  }, []);

  async function saveTestUsers() {
    const list = testUsers.split(/[,\n]/).map((x) => x.trim().replace(/^@/, "")).filter(Boolean);
    const { error } = await sb.from("bot_settings").update({ social_test_users: list }).eq("id", 1);
    if (error) return add("err", error.message);
    const t = list.join(", "); setTestUsers(t); setSavedTestUsers(t);
    add("ok", list.length ? `Modo teste: o bot só responde ${list.map((x) => "@" + x).join(", ")}.` : "Lista de teste vazia: o bot responde todo mundo nas contas em que estiver ligado.");
  }
  async function setBot(a: Account, bot_dm: boolean, bot_comments: Account["bot_comments"]) {
    if (!savedTestUsers && (bot_dm || bot_comments !== "off") &&
      !confirm(`A lista de teste está vazia: o bot vai responder TODOS os clientes de ${label(a)}. Continuar?`)) return;
    const { error } = await sb.rpc("set_social_bot", { p_page_id: a.page_id, p_bot_dm: bot_dm, p_bot_comments: bot_comments });
    if (error) add("err", error.message); else reload();
  }

  async function saveConfigId() {
    const v = configId.replace(/\D/g, "");
    const { error } = await sb.from("bot_settings").update({ ig_login_config_id: v || null }).eq("id", 1);
    if (error) return add("err", error.message);
    setConfigId(v); setSavedConfigId(v); add("ok", "ID da configuração salvo.");
  }

  async function connectInstagram() {
    if (!savedConfigId) return add("warn", "Salve primeiro o ID da configuração do login unificado.");
    setBusy(true);
    const FB = await loadFbSdk();
    FB.login((resp: any) => {
      const code = resp?.authResponse?.code;
      if (!code) { add("warn", "Login cancelado na janela da Meta."); setBusy(false); return; }
      callFn("social", { action: "connect_instagram", code }).then((r) => {
        if (!r.accounts?.length) add("warn", "Nenhuma conta do Instagram foi autorizada. Refaça e selecione a conta profissional da loja.");
        for (const a of r.accounts ?? []) {
          add(a.subscribed ? "ok" : "warn", `📸 @${a.instagram}: ${a.subscribed ? "conectada e recebendo eventos" : `conectada, mas falhou a inscrição nos eventos: ${a.warning}`}`);
        }
        if (r.expires_at) add("warn", `O acesso vence em ${new Date(r.expires_at).toLocaleDateString("pt-BR")}. Conecte de novo antes disso.`);
        reload();
      }).catch((e) => add("err", e.message)).finally(() => setBusy(false));
    }, { config_id: savedConfigId, response_type: "code", override_default_response_type: true });
  }

  async function connectPages() {
    setBusy(true);
    const FB = await loadFbSdk();
    FB.login((resp: any) => {
      const token = resp?.authResponse?.accessToken;
      if (!token) { add("warn", "Login cancelado na janela da Meta."); setBusy(false); return; }
      callFn("social", { action: "connect", user_token: token }).then((r) => {
        if (!r.pages?.length) add("warn", "Nenhuma Página foi autorizada. Refaça e marque a Página da empresa.");
        for (const p of r.pages ?? []) {
          add(p.subscribed ? "ok" : "warn", `📘 ${p.page}: ${p.subscribed ? "conectada e recebendo eventos" : `conectada, mas falhou a inscrição: ${p.warning}`}`);
        }
        reload();
      }).catch((e) => add("err", e.message)).finally(() => setBusy(false));
    }, { scope: PAGE_SCOPES.join(","), return_scopes: true, auth_type: "rerequest" });
  }
  async function act(a: Account, action: string, extra: Record<string, unknown> = {}) {
    setBusy(true);
    try { await callFn("social", { action, page_id: a.page_id, ...extra }); add("ok", "Feito."); reload(); }
    catch (e) { add("err", (e as Error).message); }
    setBusy(false);
  }
  const label = (a: Account) => a.login === "unified" ? `@${a.ig_username ?? a.ig_user_id}` : a.page_name;

  return (
    <div className="grid2">
      <div className="stack">
        <div className="card table-card">
          <table className="table static">
            <thead><tr><th>Conta</th><th>Eventos</th><th>🤖 Bot</th><th>Conectada por</th>{admin && <th></th>}</tr></thead>
            <tbody>
              {accounts.map((a) => (
                <tr key={a.page_id} className={a.active ? "" : "inactive-row"}>
                  <td className="row start">
                    {a.picture_url && <img className="avatar sm" src={a.picture_url} alt="" />}
                    {a.login === "unified" ? (
                      <div><b>📸 @{a.ig_username ?? a.ig_user_id}</b>
                        <div className="muted small">Instagram · login unificado{a.token_expires_at ? ` · vence em ${new Date(a.token_expires_at).toLocaleDateString("pt-BR")}` : ""}</div></div>
                    ) : (
                      <div><b>📘 {a.page_name}</b>
                        <div className="muted small">{a.ig_username ? `📸 @${a.ig_username} pelo caminho antigo · reconecte no login unificado` : "Facebook · Messenger e comentários"}</div></div>
                    )}
                  </td>
                  <td>{a.subscribed ? <span className="badge ready">recebendo</span> : <span className="badge error">não inscrita</span>}</td>
                  <td className="small">
                    {admin ? (
                      <div className="stack tight">
                        <label className="row start"><input type="checkbox" checked={a.bot_dm} onChange={(e) => setBot(a, e.target.checked, a.bot_comments)} />
                          {a.login === "unified" ? "Direct" : "Messenger"}</label>
                        <select value={a.bot_comments} onChange={(e) => setBot(a, a.bot_dm, e.target.value as Account["bot_comments"])}>
                          <option value="off">Comentários: não</option>
                          {a.login === "unified" && <option value="public">Comentários: resposta pública</option>}
                          <option value="private">Comentários: resposta no {a.login === "unified" ? "Direct" : "Messenger"}</option>
                        </select>
                      </div>
                    ) : <span className="muted">{a.bot_dm || a.bot_comments !== "off" ? "ligado" : "desligado"}</span>}
                  </td>
                  <td className="muted small">{(a.connected_by ?? "").split("@")[0]} · {new Date(a.created_at).toLocaleDateString("pt-BR")}</td>
                  {admin && (
                    <td className="actions-cell">
                      <button className="btn small-btn" disabled={busy} onClick={() => act(a, "set_active", { active: !a.active })}>{a.active ? "Pausar" : "Ativar"}</button>
                      <button className="btn small-btn danger" disabled={busy} onClick={() => confirm(`Desconectar ${label(a)}?`) && act(a, "disconnect")}>Desconectar</button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
          {!accounts.length && <p className="muted pad">Nenhuma conta conectada.</p>}
        </div>
        {log.map((l, i) => <div key={i} className={`alert ${l.kind}`}>{l.text}</div>)}
        <div className="card">
          <h2>🤖 Bot no Instagram e no Messenger</h2>
          {botOn === false && <div className="alert warn slim">O bot está <b>desligado</b> no geral. Ligue em <a href="#bot">Treinar bot</a> depois de preencher a base de conhecimento.</div>}
          <p className="muted small">Ligue por conta na tabela acima. Usa as mesmas instruções e base de conhecimento do WhatsApp. Responde só dentro
            das 24h da última mensagem do cliente. Quando não sabe a resposta, manda a mensagem de transferência e pausa o bot naquela
            conversa (o botão 🤖 no topo da conversa liga de novo). Comentário sem resposta na base fica para a equipe.
            No Facebook a resposta a comentários é sempre no Messenger.</p>
          {admin && (
            <label className="mini">Modo teste: só responder estes @ ou nomes (separe por vírgula; vazio = todo mundo)
              <div className="row">
                <input value={testUsers} placeholder="ex.: nataliafiorini, Natalia Fiorini" onChange={(e) => setTestUsers(e.target.value)} />
                <button className="btn small-btn" disabled={testUsers === savedTestUsers} onClick={saveTestUsers}>Salvar</button>
              </div>
            </label>
          )}
        </div>
      </div>

      <div className="stack">
        <div className="card">
          <h2>📸 Instagram (login unificado)</h2>
          {admin ? (
            <>
              <p className="muted small">Configuração recomendada pela Meta. Não precisa de Página do Facebook: entre com o Instagram ou o Facebook e
                escolha a conta <b>profissional</b> (empresa ou criador) da loja. Se a conta já estava ligada a uma Página, as conversas e
                comentários vêm junto.</p>
              <label className="mini">ID da configuração do login unificado
                <div className="row">
                  <input value={configId} inputMode="numeric" placeholder="ex.: 1234567890123456" onChange={(e) => setConfigId(e.target.value)} />
                  <button className="btn small-btn" disabled={configId.replace(/\D/g, "") === savedConfigId} onClick={saveConfigId}>Salvar</button>
                </div>
              </label>
              <div className="row end">
                <button className="btn" disabled={busy} title="Busca nome, @ e foto das conversas do Instagram que estão sem nome"
                  onClick={() => { setBusy(true); callFn("social", { action: "backfill_profiles" })
                    .then((r) => { add("ok", `Perfis: ${r.filled} de ${r.checked} conversas sem nome foram preenchidas.`); reload(); })
                    .catch((e) => add("err", e.message)).finally(() => setBusy(false)); }}>Atualizar nomes</button>
                <button className="btn primary" disabled={busy || !savedConfigId} onClick={connectInstagram}>{busy ? "Conectando…" : "Conectar Instagram"}</button></div>
            </>
          ) : <p className="muted">Só o administrador conecta ou desconecta contas.</p>}
        </div>
        <div className="card">
          <h2>📘 Facebook (Messenger e comentários)</h2>
          {admin ? (
            <>
              <p className="muted small">Entre com um perfil do Facebook que administra a Página da empresa. O Instagram é conectado no cartão acima.</p>
              <div className="row end"><button className="btn" disabled={busy} onClick={connectPages}>{busy ? "Conectando…" : "Conectar Página"}</button></div>
            </>
          ) : <p className="muted">Só o administrador conecta ou desconecta contas.</p>}
        </div>
        <div className="card">
          <h2>Checklist no app da Meta</h2>
          <ul className="plain small muted">
            <li>Caso de uso do Instagram → <b>Configuração da API com login unificado</b>: adicione as permissões de mensagens e comentários
              (instagram_basic, instagram_manage_messages, instagram_manage_comments), crie a configuração e cole o ID dela acima.</li>
            <li>Webhooks do Instagram (messages, comments) e da Página (messages, message_echoes, feed) na mesma URL do webhook do WhatsApp.</li>
            <li>No Instagram do celular: Configurações → Mensagens → <b>Permitir acesso às mensagens</b> (ferramentas conectadas).</li>
            <li>Para clientes fora da equipe do app, as permissões precisam de acesso avançado (App Review).</li>
          </ul>
        </div>
      </div>
    </div>
  );
}
