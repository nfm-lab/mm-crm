import { FormEvent, useEffect, useMemo, useState } from "react";
import { BusinessNumber, listNumbers, sb } from "./lib";

type Channel = "whatsapp" | "dm" | "comment";
type Step = { text: string; delay?: number; buttons?: string[] };
type Flow = {
  id: string; name: string; channel: Channel; status: "off" | "test" | "on"; account_id: string | null;
  keywords: string[]; match: Match; media_id: string | null; public_replies: string[];
  steps: Step[]; runs: number; last_run_at: string | null; created_at: string;
};
type Account = { page_id: string; page_name: string | null; ig_username: string | null; login: "facebook" | "unified" };
type Post = { media_id: string; page_id: string; caption: string | null; permalink: string | null };

const CHANNELS: { id: Channel; label: string; hint: string }[] = [
  { id: "whatsapp", label: "💬 WhatsApp", hint: "Quando o cliente manda uma mensagem com a palavra-chave no WhatsApp." },
  { id: "dm", label: "📸 Direct e Messenger", hint: "Quando o cliente manda uma mensagem com a palavra-chave no Direct do Instagram ou no Messenger." },
  { id: "comment", label: "💭 Comentários", hint: "Quando alguém comenta a palavra-chave num post (ex.: \"comente BANANA e receba o PDF no Direct\")." },
];
const STATUS: Record<Flow["status"], string> = { off: "Desligado", test: "Teste (só a lista de teste)", on: "Ligado para todos" };
const BTN_MAX: Record<Channel, number> = { whatsapp: 3, dm: 13, comment: 13 };
type Match = "contains" | "exact" | "any" | "story_reply" | "story_mention" | "ref" | "default";
/** Gatilhos de cada canal (o motor fica em supabase/functions/_shared/flows.ts). */
const MATCHES: Record<Channel, { id: Match; label: string }[]> = {
  whatsapp: [{ id: "contains", label: "Contém a palavra" }, { id: "exact", label: "Mensagem exata" }, { id: "default", label: "Resposta padrão" }],
  dm: [{ id: "contains", label: "Contém a palavra" }, { id: "exact", label: "Mensagem exata" }, { id: "story_reply", label: "Respondeu ao story" },
    { id: "story_mention", label: "Mencionou no story" }, { id: "ref", label: "Link ig.me / m.me" }, { id: "default", label: "Resposta padrão" }],
  comment: [{ id: "contains", label: "Contém a palavra" }, { id: "exact", label: "Mensagem exata" }, { id: "any", label: "Qualquer comentário" }],
};
const KW_REQUIRED = new Set<Match>(["contains", "exact", "ref"]);
const NO_KW = new Set<Match>(["any", "story_mention", "default"]);
const MATCH_HELP: Partial<Record<Match, string>> = {
  any: "Responde todo comentário novo (não as respostas a outros comentários). Se existir um fluxo com palavra-chave que combine, ele tem prioridade sobre este.",
  story_reply: "Quando alguém responde a um story da conta. Com palavras-chave, só quando a resposta contém uma delas; sem palavras-chave, qualquer resposta a story.",
  story_mention: "Quando alguém marca a conta no story dela (ótimo para agradecer e mandar um cupom). Vale só para o Instagram.",
  ref: "Quando a pessoa abre o Direct/Messenger por um link com código (?ref=). Use em anúncios, QR codes, link na bio ou posts. Cada palavra-chave abaixo é um código.",
  default: "Quando nenhum outro fluxo combina (e a IA não respondeu). Vai no máximo 1 vez a cada 12 h por conversa — ex.: “Recebemos sua mensagem, já já respondemos!”.",
};
const matchLabel = (f: Pick<Flow, "match" | "channel">) => MATCHES[f.channel].find((m) => m.id === f.match)?.label ?? f.match;

const blank = (channel: Channel): Omit<Flow, "id" | "runs" | "last_run_at" | "created_at"> => ({
  name: "", channel, status: "test", account_id: null, keywords: [], match: "contains", media_id: null,
  public_replies: channel === "comment" ? ["Te mandei no Direct! 💚"] : [],
  steps: [{ text: "", delay: 0, buttons: [] }],
});
const splitList = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);

export default function Fluxos() {
  const [channel, setChannel] = useState<Channel>("dm");
  const [flows, setFlows] = useState<Flow[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [numbers, setNumbers] = useState<BusinessNumber[]>([]);
  const [editing, setEditing] = useState<Partial<Flow> | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = () => sb.from("auto_flows").select("*").order("created_at", { ascending: false })
    .then(({ data, error }) => { if (error) setErr(error.message); setFlows((data ?? []) as Flow[]); });
  useEffect(() => {
    load();
    sb.rpc("list_social_accounts").then(({ data }) => setAccounts((data ?? []) as Account[]));
    listNumbers().then(setNumbers);
  }, []);

  const accountLabel = (id: string | null, ch: Channel) => {
    if (!id) return ch === "whatsapp" ? "Todos os números" : "Todas as contas";
    if (ch === "whatsapp") { const n = numbers.find((x) => x.phone_number_id === id); return n?.label || n?.verified_name || n?.display_phone_number || id; }
    const a = accounts.find((x) => x.page_id === id);
    return a ? (a.login === "unified" ? `📸 @${a.ig_username}` : `📘 ${a.page_name}`) : id;
  };

  async function setStatus(f: Flow, status: Flow["status"]) {
    if (status === "on" && !confirm(`Ligar "${f.name}" para TODOS os clientes? Ele vai responder automaticamente em nome da empresa.`)) return;
    const { error } = await sb.from("auto_flows").update({ status, updated_at: new Date().toISOString() }).eq("id", f.id);
    if (error) setErr(error.message); else load();
  }
  async function remove(f: Flow) {
    if (!confirm(`Excluir o fluxo "${f.name}"?`)) return;
    const { error } = await sb.from("auto_flows").delete().eq("id", f.id);
    if (error) setErr(error.message); else load();
  }

  const list = flows.filter((f) => f.channel === channel);
  const current = CHANNELS.find((c) => c.id === channel)!;

  return (
    <div className="page">
      <div className="row">
        <h1>Respostas prontas</h1>
        <button className="btn primary" onClick={() => setEditing(blank(channel))}>+ Novo fluxo</button>
      </div>
      <p className="muted">Mensagens prontas enviadas <b>exatamente como você escreveu</b> quando o cliente usa uma palavra-chave. Não usam IA e
        funcionam mesmo com o bot desligado. Quando nenhuma resposta pronta combina, segue para o bot (se estiver ligado).</p>
      <div className="row start wrap top-gap">
        <div className="seg">
          {CHANNELS.map((c) => (
            <button key={c.id} className={c.id === channel ? "active" : ""} onClick={() => setChannel(c.id)}>
              {c.label} <span className="count">{flows.filter((f) => f.channel === c.id).length}</span>
            </button>
          ))}
        </div>
      </div>
      <p className="muted small">{current.hint}</p>
      {err && <div className="alert err slim">{err}</div>}

      <div className="grid2">
        <div className="stack">
          {!list.length && <div className="card muted">Nenhum fluxo aqui ainda. Clique em <b>+ Novo fluxo</b>.</div>}
          {list.map((f) => (
            <div key={f.id} className={`card${f.status === "off" ? " inactive" : ""}`}>
              <div className="row">
                <div className="grow">
                  <b>{f.name}</b>
                  <div className="muted small">{accountLabel(f.account_id, f.channel)}
                    {f.channel === "comment" && ` · ${f.media_id ? "um post específico" : "qualquer post"}`}
                    {` · ${f.steps.length} mensage${f.steps.length === 1 ? "m" : "ns"}`}
                    {` · disparado ${f.runs}x`}{f.last_run_at ? ` (último ${new Date(f.last_run_at).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })})` : ""}</div>
                </div>
                <select className="status-select" value={f.status} onChange={(e) => setStatus(f, e.target.value as Flow["status"])}>
                  {Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </div>
              <div className="chips top-gap">
                {f.match === "contains" || f.match === "exact" ? <>
                  <span className="muted small">{f.match === "exact" ? "Mensagem exata:" : "Contém:"}</span>
                  {f.keywords.map((k) => <span key={k} className="chip green">{k}</span>)}
                </> : <>
                  <span className="chip green">{matchLabel(f)}</span>
                  {f.keywords.length > 0 && <span className="muted small">{f.match === "ref" ? "códigos:" : "contém:"}</span>}
                  {f.keywords.map((k) => <span key={k} className="chip">{k}</span>)}
                </>}
              </div>
              <div className="row end top-gap">
                <button className="btn small-btn" onClick={() => setEditing(f)}>Editar</button>
                <button className="btn small-btn" onClick={() => { const { id: _id, runs: _r, last_run_at: _l, created_at: _c, ...rest } = f; setEditing({ ...rest, name: `${f.name} (cópia)`, status: "test" }); }}>Duplicar</button>
                <button className="btn small-btn danger" onClick={() => remove(f)}>Excluir</button>
              </div>
            </div>
          ))}
        </div>
        <div className="stack">
          <TestList />
          <div className="card">
            <h2>Como funciona</h2>
            <ul className="plain small muted">
              <li><b>Palavra-chave</b>: sem diferença entre maiúsculas, acentos e pontuação ("Banána!" = "banana"). "Contém" procura a palavra
                inteira dentro da mensagem; "Mensagem exata" exige que a mensagem seja só ela.</li>
              <li><b>Botões</b>: quando o cliente toca, o texto do botão chega como mensagem. Crie outro fluxo com esse texto como
                palavra-chave para continuar a conversa (ex.: botão "Ver preços" → fluxo com a palavra "Ver preços").</li>
              <li><b>Comentários</b>: a Meta deixa mandar só <b>1 mensagem no Direct</b> até a pessoa responder. Coloque um botão na 1ª
                mensagem (ex.: "Quero o PDF"): quando ela tocar ou responder qualquer coisa, as próximas mensagens são enviadas. Vale até 7 dias
                depois do comentário. Resposta pública ao comentário só no Instagram.</li>
              <li><b>Story</b> (Direct): “Respondeu ao story” e “Mencionou no story” disparam quando alguém responde ou marca a conta nos stories.</li>
              <li><b>Link ig.me / m.me</b>: gere um link com código (ex.: ?ref=bio) e use no link na bio, anúncio ou QR code — quem abrir o Direct por ele recebe o fluxo.</li>
              <li><b>Resposta padrão</b>: quando nada combina, no máximo 1 vez a cada 12 h por conversa.</li>
              <li>Novo seguidor, curtidas e visualizações de story <b>não</b> são avisados pela Meta (nem para o ManyChat): não dá para disparar fluxo por eles.</li>
              <li><b>PDF, catálogo, ingresso</b>: coloque o link na mensagem (Google Drive, site, Linktree).</li>
              <li>Conversa com o bot pausado (🤖 pausado no topo da conversa) não recebe respostas prontas no Direct nem no WhatsApp.</li>
              <li>Até o App Review, no Instagram só funcionam contas adicionadas como Testador do Instagram no app da Meta.</li>
            </ul>
          </div>
        </div>
      </div>

      {editing && (
        <Editor flow={editing} accounts={accounts} numbers={numbers} onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); load(); }} />
      )}
    </div>
  );
}

function TestList() {
  const [v, setV] = useState("");
  const [saved, setSaved] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    sb.from("bot_settings").select("social_test_users").eq("id", 1).single()
      .then(({ data }) => { const t = (data?.social_test_users ?? []).join(", "); setV(t); setSaved(t); });
  }, []);
  async function save() {
    const list = v.split(/[,\n]/).map((x) => x.trim().replace(/^@/, "")).filter(Boolean);
    const { error } = await sb.from("bot_settings").update({ social_test_users: list }).eq("id", 1);
    if (error) return setMsg(error.message);
    const t = list.join(", "); setV(t); setSaved(t); setMsg("Salvo ✓"); setTimeout(() => setMsg(null), 2000);
  }
  return (
    <div className="card">
      <h2>Lista de teste</h2>
      <p className="muted small">Fluxos em <b>Teste</b> só respondem estas pessoas: @ do Instagram, nome no Messenger ou número de WhatsApp.
        É a mesma lista do modo teste do bot nas redes.</p>
      <div className="row">
        <input value={v} placeholder="ex.: nataliafiorini, 5511999998888" onChange={(e) => setV(e.target.value)} />
        <button className="btn small-btn" disabled={v === saved} onClick={save}>Salvar</button>
      </div>
      {msg && <div className="muted small">{msg}</div>}
    </div>
  );
}

function Editor({ flow, accounts, numbers, onClose, onSaved }: {
  flow: Partial<Flow>; accounts: Account[]; numbers: BusinessNumber[]; onClose: () => void; onSaved: () => void;
}) {
  const [f, setF] = useState<Partial<Flow>>({ ...flow, steps: (flow.steps ?? []).map((s) => ({ ...s, buttons: [...(s.buttons ?? [])] })) });
  const [kw, setKw] = useState((flow.keywords ?? []).join(", "));
  const [pubs, setPubs] = useState((flow.public_replies ?? []).join("\n"));
  const [btnText, setBtnText] = useState<string[]>((flow.steps ?? []).map((s) => (s.buttons ?? []).join(", ")));
  const [posts, setPosts] = useState<Post[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const ch = f.channel as Channel;
  const steps = f.steps ?? [];

  useEffect(() => {
    if (ch !== "comment") return;
    sb.from("social_comments").select("media_id, page_id, media_caption, media_permalink").not("media_id", "is", null)
      .order("created_at", { ascending: false }).limit(1000).then(({ data }) => {
        const seen = new Map<string, Post>();
        for (const r of data ?? []) {
          const p = seen.get(r.media_id);
          if (!p) seen.set(r.media_id, { media_id: r.media_id, page_id: r.page_id, caption: r.media_caption, permalink: r.media_permalink });
          else if (!p.caption && r.media_caption) p.caption = r.media_caption;
        }
        setPosts([...seen.values()]);
      });
  }, [ch]);

  const accountOptions = ch === "whatsapp"
    ? numbers.map((n) => ({ id: n.phone_number_id, label: n.label || n.verified_name || n.display_phone_number || n.phone_number_id }))
    : accounts.map((a) => ({ id: a.page_id, label: a.login === "unified" ? `📸 @${a.ig_username}` : `📘 ${a.page_name}` }));
  const postOptions = posts.filter((p) => !f.account_id || p.page_id === f.account_id);

  const setStep = (i: number, patch: Partial<Step>) => setF({ ...f, steps: steps.map((s, j) => (j === i ? { ...s, ...patch } : s)) });
  const move = (i: number, d: number) => {
    const j = i + d; if (j < 0 || j >= steps.length) return;
    const a = [...steps]; [a[i], a[j]] = [a[j], a[i]];
    const b = [...btnText]; [b[i], b[j]] = [b[j], b[i]];
    setF({ ...f, steps: a }); setBtnText(b);
  };
  const addStep = () => { setF({ ...f, steps: [...steps, { text: "", delay: 2, buttons: [] }] }); setBtnText([...btnText, ""]); };
  const delStep = (i: number) => { setF({ ...f, steps: steps.filter((_, j) => j !== i) }); setBtnText(btnText.filter((_, j) => j !== i)); };

  const finalSteps: Step[] = useMemo(() => steps.map((s, i) => ({
    text: s.text, delay: Math.min(Math.max(Number(s.delay) || 0, 0), 30), buttons: splitList(btnText[i] ?? ""),
  })), [steps, btnText]);

  async function save(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    const keywords = splitList(kw);
    const public_replies = pubs.split("\n").map((x) => x.trim()).filter(Boolean);
    const st = finalSteps.filter((s) => s.text.trim());
    if (!f.name?.trim()) return setErr("Dê um nome ao fluxo.");
    const m: Match = MATCHES[ch].some((x) => x.id === f.match) ? f.match as Match : "contains";
    if (!keywords.length && KW_REQUIRED.has(m)) return setErr(m === "ref" ? "Informe pelo menos um código do link." : "Informe pelo menos uma palavra-chave.");
    if (m === "ref" && keywords.some((k) => !/^[a-z0-9_-]+$/i.test(k))) return setErr("Códigos do link: só letras, números, - e _ (sem espaço nem acento).");
    if (!st.length && !(ch === "comment" && public_replies.length)) return setErr("Escreva pelo menos uma mensagem.");
    for (const s of st) {
      if (s.buttons!.length > BTN_MAX[ch]) return setErr(`No ${ch === "whatsapp" ? "WhatsApp" : "Direct"} cabem até ${BTN_MAX[ch]} botões por mensagem.`);
      const long = s.buttons!.find((b) => b.length > 20);
      if (long) return setErr(`O botão "${long}" passa de 20 caracteres (limite da Meta).`);
      if (ch === "whatsapp" && s.buttons!.length && s.text.length > 1024) return setErr("Mensagem com botões no WhatsApp: até 1024 caracteres.");
    }
    if (f.status === "on" && flow.status !== "on" && !confirm("Salvar LIGADO para todos os clientes? Ele vai responder automaticamente em nome da empresa.")) return;
    const { data: { user } } = await sb.auth.getUser();
    const row = {
      name: f.name.trim(), channel: ch, status: f.status ?? "test", account_id: f.account_id || null,
      keywords: NO_KW.has(m) ? [] : keywords, match: m, media_id: ch === "comment" ? f.media_id || null : null,
      public_replies: ch === "comment" ? public_replies : [], steps: st, updated_at: new Date().toISOString(),
    };
    setBusy(true);
    const res = f.id
      ? await sb.from("auto_flows").update(row).eq("id", f.id)
      : await sb.from("auto_flows").insert({ ...row, created_by: user?.email ?? null });
    setBusy(false);
    if (res.error) return setErr(res.error.message);
    onSaved();
  }

  const sampleKw = NO_KW.has(f.match as Match) || (f.match === "story_reply" && !splitList(kw).length)
    ? matchLabel({ match: f.match as Match, channel: ch }).toLowerCase() : splitList(kw)[0] ?? "palavra-chave";
  // links com ?ref= para as contas escolhidas (Instagram: ig.me/m/@; Facebook: m.me/página)
  const refLinks = f.match === "ref" ? accounts.filter((a) => !f.account_id || a.page_id === f.account_id).flatMap((a) =>
    splitList(kw).map((code) => a.login === "unified" || a.ig_username
      ? `https://ig.me/m/${a.ig_username}?ref=${code}` : `https://m.me/${a.page_id}?ref=${code}`)) : [];
  return (
    <div className="modal-bg" onClick={onClose}>
      <form className="card modal flow-modal" onClick={(e) => e.stopPropagation()} onSubmit={save}>
        <div className="row">
          <h2>{f.id ? "Editar fluxo" : "Novo fluxo"} · {CHANNELS.find((c) => c.id === ch)!.label}</h2>
          <button type="button" className="icon" onClick={onClose} title="Fechar">✕</button>
        </div>
        <div className="flow-editor">
          <div className="stack tight">
            <label>Nome (só para você)
              <input value={f.name ?? ""} placeholder="ex.: Divulgação e parcerias" onChange={(e) => setF({ ...f, name: e.target.value })} />
            </label>
            <div className="grid-2">
              <label>Situação
                <select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value as Flow["status"] })}>
                  {Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </label>
              <label>{ch === "whatsapp" ? "Número" : "Conta"}
                <select value={f.account_id ?? ""} onChange={(e) => setF({ ...f, account_id: e.target.value || null, media_id: null })}>
                  <option value="">{ch === "whatsapp" ? "Todos os números" : "Todas as contas"}</option>
                  {accountOptions.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
                </select>
              </label>
            </div>
            <span className="mini-title">Quando responder</span>
            <div className="seg">
              {MATCHES[ch].map((m) => (
                <button key={m.id} type="button" className={(f.match ?? "contains") === m.id ? "active" : ""} onClick={() => setF({ ...f, match: m.id })}>{m.label}</button>
              ))}
            </div>
            {MATCH_HELP[f.match as Match] && <p className="muted small tight-top">{MATCH_HELP[f.match as Match]}</p>}
            {!NO_KW.has(f.match as Match) && (
              <label>{f.match === "ref" ? "Códigos do link (separe por vírgula)" : f.match === "story_reply" ? "Palavras-chave (opcional, separe por vírgula)" : "Palavras-chave (separe por vírgula)"}
                <input value={kw} placeholder={f.match === "ref" ? "ex.: bio, anuncio-natal, qrcode-loja" : ch === "comment" ? "ex.: banana" : "ex.: parceria, divulgação, divulgar, anunciar, permuta"} onChange={(e) => setKw(e.target.value)} />
              </label>
            )}
            {refLinks.length > 0 && (
              <div className="alert ok small">
                <b>Links para divulgar</b> (quem abrir recebe este fluxo):
                {refLinks.map((u) => (
                  <div key={u} className="row" style={{ justifyContent: "flex-start", marginTop: 4 }}>
                    <code style={{ wordBreak: "break-all" }}>{u}</code>
                    <button type="button" className="btn small-btn" onClick={() => navigator.clipboard.writeText(u)}>Copiar</button>
                  </div>
                ))}
              </div>
            )}
            {ch === "comment" && <>
              <label>Post
                <select value={f.media_id ?? ""} onChange={(e) => setF({ ...f, media_id: e.target.value || null })}>
                  <option value="">Qualquer post (inclusive os novos)</option>
                  {postOptions.map((p) => <option key={p.media_id} value={p.media_id}>{(p.caption ?? "").slice(0, 70) || p.permalink || p.media_id}</option>)}
                </select>
                <span className="muted small">Aparecem aqui os posts que já receberam comentários no CRM.</span>
              </label>
              <label>Resposta pública ao comentário (opcional, uma por linha: uma é sorteada; só Instagram)
                <textarea rows={2} value={pubs} onChange={(e) => setPubs(e.target.value)} />
              </label>
            </>}

            <h3 className="mini-title top-gap">Mensagens{ch === "comment" ? " no Direct" : ""}</h3>
            {ch === "comment" && <p className="muted small tight-top">A 1ª vai na hora (resposta privada). As outras vão quando a pessoa responder ou tocar no botão.</p>}
            {steps.map((s, i) => (
              <div key={i} className="flow-step">
                <div className="row">
                  <b className="small">Mensagem {i + 1}</b>
                  <div className="actions">
                    <button type="button" className="icon" title="Subir" onClick={() => move(i, -1)} disabled={i === 0}>↑</button>
                    <button type="button" className="icon" title="Descer" onClick={() => move(i, 1)} disabled={i === steps.length - 1}>↓</button>
                    <button type="button" className="icon" title="Remover" onClick={() => delStep(i)} disabled={steps.length === 1}>🗑</button>
                  </div>
                </div>
                <label className="row start small">Esperar
                  <input type="number" min={0} max={30} className="num" value={s.delay ?? (i === 0 ? 0 : 2)} onChange={(e) => setStep(i, { delay: Number(e.target.value) })} />
                  {i === 0 ? "segundos antes de responder (0 = na hora)" : "segundos depois da mensagem anterior"}
                </label>
                <textarea rows={5} value={s.text} placeholder="Texto da mensagem (emojis e quebras de linha são enviados como estão)"
                  onChange={(e) => setStep(i, { text: e.target.value })} />
                <input value={btnText[i] ?? ""} placeholder={`Botões (opcional, separe por vírgula; até ${BTN_MAX[ch]}, 20 letras cada)`}
                  onChange={(e) => { const b = [...btnText]; b[i] = e.target.value; setBtnText(b); }} />
              </div>
            ))}
            <button type="button" className="btn add-step" onClick={addStep}>+ Adicionar mais uma mensagem (enviada depois da anterior)</button>
          </div>

          <div className="phone-preview flow-preview">
            <div className="muted small center-text">Pré-visualização</div>
            {ch === "comment" ? <>
              <div className="bubble out wide"><div className="sender">💭 comentário</div><div className="text">{sampleKw}</div></div>
              {pubs.split("\n").map((x) => x.trim()).filter(Boolean)[0] && (
                <div className="bubble in wide"><div className="sender">resposta pública</div><div className="text">{pubs.split("\n").map((x) => x.trim()).filter(Boolean)[0]}</div></div>
              )}
            </> : <div className="bubble out wide"><div className="text">{sampleKw}</div></div>}
            {finalSteps.map((s, i) => (
              <div key={i}>
                {(s.delay ?? 0) > 0 && <div className="muted small center-text">⏱ {s.delay}s</div>}
                {ch === "comment" && i === 1 && <div className="muted small center-text">… quando a pessoa responder …</div>}
                <div className="bubble in wide">
                  <div className="text">{s.text || <span className="muted">(vazio)</span>}</div>
                  {s.buttons!.map((b, j) => <div key={j} className="tpl-btn">{b}</div>)}
                </div>
              </div>
            ))}
          </div>
        </div>
        {err && <div className="alert err slim">{err}</div>}
        <div className="row end">
          <button type="button" className="btn" onClick={onClose}>Cancelar</button>
          <button className="btn primary" disabled={busy}>{busy ? "Salvando…" : "Salvar"}</button>
        </div>
      </form>
    </div>
  );
}
