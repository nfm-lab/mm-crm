import { FormEvent, useEffect, useMemo, useState } from "react";
import { BusinessNumber, callFn, getMe, listNumbers, listStages, listTags, sb, Stage, Tag } from "./lib";
import FlowReport from "./FlowReport";
import { QrToggle } from "./QrCode";
import Sequencias, { listSequences } from "./Sequencias";

type Channel = "whatsapp" | "dm" | "comment";
type Media = { url: string; type: "image" | "video" | "audio" | "document"; name?: string | null };
type Collect = "customer_name" | "email" | "phone" | "document" | "city" | "instagram" | "custom";
type Step = {
  text: string; delay?: number; buttons?: string[]; media?: Media | null;
  tags_add?: string[]; tags_remove?: string[]; stage_id?: number | null;
  collect?: Collect | null; collect_key?: string | null; collect_retry?: string | null;
  followers_only?: boolean; gate_text?: string | null;
  cond?: Cond | null; cond_else?: "skip" | "stop"; cards?: Card[]; webhook?: string | null; sequence_id?: string | null;
};
type SeqOpt = { id: string; name: string; active: boolean };
type CondType = "tag" | "no_tag" | "field" | "no_field" | "field_eq" | "contact" | "no_contact";
type Cond = { type: CondType; tag?: string; field?: string; value?: string };
type Card = { title: string; subtitle?: string | null; image_url?: string | null; url: string; button?: string | null };
const COND: Record<CondType, string> = {
  tag: "tem a etiqueta", no_tag: "não tem a etiqueta", field: "já tem o dado", no_field: "ainda não tem o dado",
  field_eq: "o dado é igual a", contact: "já é contato do CRM", no_contact: "ainda não é contato do CRM",
};
const FIELD_OPTS: Record<string, string> = {
  customer_name: "Nome", email: "E-mail", phone: "WhatsApp", document: "CNPJ/CPF", city: "Cidade", instagram: "@ do Instagram",
};
const isHttps = (u?: string | null) => /^https:\/\/[^\s]+$/i.test((u ?? "").trim());
const condLabel = (c: Cond) => `${COND[c.type]}${c.tag ? ` “${c.tag}”` : ""}${c.field ? ` ${FIELD_OPTS[c.field] ?? c.field}` : ""}${c.type === "field_eq" ? ` “${c.value ?? ""}”` : ""}`;
/** Envia um arquivo para o Storage (bucket flow-media, pasta da empresa) e devolve o link público. */
async function uploadMedia(file: File): Promise<Media> {
  if (file.size > 16 * 1024 * 1024) throw new Error("Arquivo maior que 16 MB.");
  const type: Media["type"] = file.type.startsWith("image/") ? "image" : file.type.startsWith("video/") ? "video"
    : file.type.startsWith("audio/") ? "audio" : "document";
  const me = await getMe();
  const safe = file.name.normalize("NFD").replace(/[^\w.-]+/g, "_").slice(-80);
  const path = `${me?.company_id}/${crypto.randomUUID()}-${safe}`;
  const { error } = await sb.storage.from("flow-media").upload(path, file, { contentType: file.type || undefined });
  if (error) throw new Error(error.message);
  return { url: sb.storage.from("flow-media").getPublicUrl(path).data.publicUrl, type, name: file.name };
}
const COLLECT: Record<Collect, string> = {
  customer_name: "Nome", email: "E-mail", phone: "WhatsApp / telefone", document: "CNPJ ou CPF", city: "Cidade",
  instagram: "@ do Instagram da loja", custom: "Outra resposta (texto livre)",
};
const MEDIA_ICON: Record<Media["type"], string> = { image: "🖼", video: "🎬", audio: "🎧", document: "📄" };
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
type Match = "contains" | "exact" | "any" | "story_reply" | "story_mention" | "ref" | "default" | "welcome";
/** Gatilhos de cada canal (o motor fica em supabase/functions/_shared/flows.ts). */
const MATCHES: Record<Channel, { id: Match; label: string }[]> = {
  whatsapp: [{ id: "contains", label: "Contém a palavra" }, { id: "exact", label: "Mensagem exata" }, { id: "default", label: "Resposta padrão" },
    { id: "welcome", label: "Boas-vindas (1ª conversa)" }],
  dm: [{ id: "contains", label: "Contém a palavra" }, { id: "exact", label: "Mensagem exata" }, { id: "story_reply", label: "Respondeu ao story" },
    { id: "story_mention", label: "Mencionou no story" }, { id: "ref", label: "Link ig.me / m.me" }, { id: "default", label: "Resposta padrão" }],
  comment: [{ id: "contains", label: "Contém a palavra" }, { id: "exact", label: "Mensagem exata" }, { id: "any", label: "Qualquer comentário" }],
};
const KW_REQUIRED = new Set<Match>(["contains", "exact", "ref"]);
const NO_KW = new Set<Match>(["any", "story_mention", "default", "welcome"]);
const MATCH_HELP: Partial<Record<Match, string>> = {
  any: "Responde todo comentário novo (não as respostas a outros comentários). Se existir um fluxo com palavra-chave que combine, ele tem prioridade sobre este.",
  story_reply: "Quando alguém responde a um story da conta. Com palavras-chave, só quando a resposta contém uma delas; sem palavras-chave, qualquer resposta a story.",
  story_mention: "Quando alguém marca a conta no story dela (ótimo para agradecer e mandar um cupom). Vale só para o Instagram.",
  ref: "Quando a pessoa abre o Direct/Messenger por um link com código (?ref=). Use em anúncios, QR codes, link na bio ou posts. Cada palavra-chave abaixo é um código.",
  welcome: "Quando a pessoa abre a conversa com o número pela 1ª vez (antes de escrever). Precisa ligar “Mensagem de boas-vindas” na aba 👋 Boas-vindas.",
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
  const [view, setView] = useState<"flows" | "welcome" | "sequences">("flows");
  const [report, setReport] = useState<Flow | null>(null);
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
        {view === "flows" && <button className="btn primary" onClick={() => setEditing(blank(channel))}>+ Novo fluxo</button>}
      </div>
      <p className="muted">Mensagens prontas enviadas <b>exatamente como você escreveu</b> quando o cliente usa uma palavra-chave. Não usam IA e
        funcionam mesmo com o bot desligado. Quando nenhuma resposta pronta combina, segue para o bot (se estiver ligado).</p>
      <div className="row start wrap top-gap">
        <div className="seg">
          {CHANNELS.map((c) => (
            <button key={c.id} className={view === "flows" && c.id === channel ? "active" : ""} onClick={() => { setChannel(c.id); setView("flows"); }}>
              {c.label} <span className="count">{flows.filter((f) => f.channel === c.id).length}</span>
            </button>
          ))}
          <button className={view === "welcome" ? "active" : ""} onClick={() => setView("welcome")}>👋 Boas-vindas e menu</button>
          <button className={view === "sequences" ? "active" : ""} onClick={() => setView("sequences")}>⏱ Sequências</button>
        </div>
      </div>
      {view === "welcome" && <Welcome accounts={accounts} numbers={numbers} flows={flows}
        newFlow={(ch, question) => setEditing({ ...blank(ch), name: question ? `Pergunta: ${question}` : "Boas-vindas",
          match: question ? "exact" : "welcome", keywords: question ? [question] : [] })} />}
      {view === "sequences" && <Sequencias numbers={numbers} />}
      {view === "flows" && <p className="muted small">{current.hint}</p>}
      {err && <div className="alert err slim">{err}</div>}

      {view === "flows" && <div className="grid2">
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
                <button className="btn small-btn" onClick={() => setReport(f)}>📊 Relatório</button>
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
              <li><b>Imagem, vídeo, áudio e PDF</b>: em “Mais opções” de cada mensagem (até 16 MB). No Instagram, PDF vai como link.</li>
              <li><b>Pedir dado</b>: a mensagem pergunta (nome, e-mail, WhatsApp, CNPJ…), o fluxo espera a resposta, confere e salva na ficha.
                No Direct, pedir o WhatsApp cria o contato no CRM com o que já foi coletado. Resposta inválida: pede de novo 1 vez.</li>
              <li><b>Etiquetas e funil</b>: cada mensagem pode pôr/tirar etiquetas e mudar a etapa do funil.</li>
              <li><b>Só para seguidores</b> (Instagram): quem não segue recebe um pedido para seguir com o botão “Já segui”.
                A Meta só informa quem segue depois do App Review (recurso de perfil); até lá a mensagem vai para todos.</li>
              <li><b>Condição</b>: a mensagem só vai se a pessoa tiver (ou não) uma etiqueta, um dado, ou já for contato do CRM; se não, pula ou encerra o fluxo.</li>
              <li><b>Cartões com link</b>: carrossel com imagem, título e botão de link no Direct/Messenger; no WhatsApp cada cartão vai como mensagem com botão.</li>
              <li><b>Planilha / webhook</b> (administrador): manda os dados da pessoa para uma planilha do Google, Zapier ou Make.</li>
              <li><b>Menu fixo</b> do Direct/Messenger: na aba 👋 Boas-vindas e menu.</li>
              <li><b>📊 Relatório</b>: quantas vezes o fluxo rodou, mensagens enviadas, cliques em cada botão e dados coletados.</li>
              <li><b>QR code</b>: links ig.me/m.me (gatilho “Link”) e links wa.me com a palavra-chave (WhatsApp) têm QR para baixar e imprimir.</li>
              <li><b>Sequências</b> (WhatsApp): mensagens programadas com modelos aprovados; um passo pode inscrever a pessoa (aba ⏱ Sequências).</li>
              <li>Conversa com o bot pausado (🤖 pausado no topo da conversa) não recebe respostas prontas no Direct nem no WhatsApp.</li>
              <li>Até o App Review, no Instagram só funcionam contas adicionadas como Testador do Instagram no app da Meta.</li>
            </ul>
          </div>
        </div>
      </div>}

      {editing && (
        <Editor flow={editing} accounts={accounts} numbers={numbers} onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); load(); }} />
      )}
      {report && <FlowReport flow={report} onClose={() => setReport(null)} />}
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
  const [tags, setTags] = useState<Tag[]>([]);
  const [stages, setStages] = useState<Stage[]>([]);
  const [open, setOpen] = useState<number | null>(null);
  const [admin, setAdmin] = useState(false);
  const [seqs, setSeqs] = useState<SeqOpt[]>([]);
  const ch = f.channel as Channel;
  useEffect(() => { listSequences().then(setSeqs); }, []);
  useEffect(() => { listTags().then(setTags); listStages().then(setStages); getMe().then((m) => setAdmin(m?.role === "admin" || !!m?.is_owner)); }, []);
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

  const finalSteps: Step[] = useMemo(() => steps.map((s, i) => {
    const out: Step = { text: s.text, delay: Math.min(Math.max(Number(s.delay) || 0, 0), 30), buttons: splitList(btnText[i] ?? "") };
    if (s.media?.url) out.media = s.media;
    if (s.tags_add?.length) out.tags_add = s.tags_add;
    if (s.tags_remove?.length) out.tags_remove = s.tags_remove;
    if (s.stage_id) out.stage_id = s.stage_id;
    if (s.collect) {
      out.collect = s.collect;
      if (s.collect === "custom") out.collect_key = (s.collect_key ?? "").trim() || "resposta";
      if (s.collect_retry?.trim()) out.collect_retry = s.collect_retry.trim();
    }
    if (s.followers_only && ch !== "whatsapp") { out.followers_only = true; if (s.gate_text?.trim()) out.gate_text = s.gate_text.trim(); }
    if (s.cond?.type) {
      const c = s.cond;
      out.cond = { type: c.type, ...(c.type.endsWith("tag") ? { tag: c.tag ?? "" } : {}),
        ...(c.type.includes("field") ? { field: (c.field ?? "").trim() } : {}), ...(c.type === "field_eq" ? { value: c.value ?? "" } : {}) };
      out.cond_else = s.cond_else === "stop" ? "stop" : "skip";
    }
    const cards = (s.cards ?? []).map((c) => ({ title: c.title.trim(), subtitle: c.subtitle?.trim() || null, image_url: c.image_url || null,
      url: c.url.trim(), button: c.button?.trim() || null })).filter((c) => c.title || c.url);
    if (cards.length) out.cards = cards;
    if (s.webhook?.trim()) out.webhook = s.webhook.trim();
    if (s.sequence_id && ch !== "comment") out.sequence_id = s.sequence_id;
    return out;
  }), [steps, btnText, ch]);

  async function save(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    const keywords = splitList(kw);
    const public_replies = pubs.split("\n").map((x) => x.trim()).filter(Boolean);
    const st = finalSteps.filter((s) => s.text.trim() || s.media?.url || s.cards?.length || s.tags_add?.length || s.tags_remove?.length || s.stage_id || s.webhook || s.sequence_id);
    if (!f.name?.trim()) return setErr("Dê um nome ao fluxo.");
    const m: Match = MATCHES[ch].some((x) => x.id === f.match) ? f.match as Match : "contains";
    if (!keywords.length && KW_REQUIRED.has(m)) return setErr(m === "ref" ? "Informe pelo menos um código do link." : "Informe pelo menos uma palavra-chave.");
    if (m === "ref" && keywords.some((k) => !/^[a-z0-9_-]+$/i.test(k))) return setErr("Códigos do link: só letras, números, - e _ (sem espaço nem acento).");
    if (!st.length && !(ch === "comment" && public_replies.length)) return setErr("Escreva pelo menos uma mensagem.");
    if (ch === "comment" && st[0]?.media?.url) return setErr("Em fluxo de comentário a 1ª mensagem (resposta privada) só pode ser texto. Coloque a mídia na 2ª mensagem.");
    if (ch === "comment" && st[0]?.cards?.length) return setErr("Em fluxo de comentário a 1ª mensagem (resposta privada) só pode ser texto. Coloque os cartões na 2ª mensagem.");
    if (ch === "comment" && st.length && !st[0].text.trim()) return setErr("Em fluxo de comentário a 1ª mensagem precisa ter texto (é a resposta privada).");
    for (const s of st) {
      if (s.collect && !s.text.trim()) return setErr("A mensagem que pede um dado precisa ter o texto da pergunta.");
      if (s.cond && (s.cond.type.endsWith("tag") ? !s.cond.tag : s.cond.type.includes("field") ? !s.cond.field : false))
        return setErr("Complete a condição: escolha a etiqueta ou o dado.");
      for (const c of s.cards ?? []) {
        if (!c.title) return setErr("Todo cartão precisa de título.");
        if (!isHttps(c.url)) return setErr(`O cartão “${c.title}” precisa de um link começando com https://`);
        if ((c.button ?? "").length > 20) return setErr(`O botão do cartão “${c.title}” passa de 20 caracteres.`);
      }
      if ((s.cards?.length ?? 0) > 10) return setErr("Até 10 cartões por mensagem.");
      if (s.webhook && !isHttps(s.webhook)) return setErr("O endereço do webhook precisa começar com https://");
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
  // WhatsApp: link wa.me que já abre a conversa com a palavra-chave digitada (para QR code em loja, etiqueta, cartão)
  const waLinks = ch === "whatsapp" && (f.match === "contains" || f.match === "exact" || !f.match)
    ? numbers.filter((n) => (f.account_id ? n.phone_number_id === f.account_id : n.active) && n.display_phone_number)
      .flatMap((n) => splitList(kw).slice(0, 3).map((k) => `https://wa.me/${n.display_phone_number!.replace(/\D/g, "")}?text=${encodeURIComponent(k)}`))
    : [];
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
                    <QrToggle url={u} name={`qr-${f.name ?? "fluxo"}-${u.split("ref=")[1] ?? ""}`} />
                  </div>
                ))}
              </div>
            )}
            {waLinks.length > 0 && (
              <div className="alert ok small">
                <b>Links e QR code</b> (abrem o WhatsApp com a palavra-chave já escrita; a pessoa só toca em enviar):
                {waLinks.map((u) => (
                  <div key={u} className="row wrap" style={{ justifyContent: "flex-start", marginTop: 4 }}>
                    <code style={{ wordBreak: "break-all" }}>{u}</code>
                    <button type="button" className="btn small-btn" onClick={() => navigator.clipboard.writeText(u)}>Copiar</button>
                    <QrToggle url={u} name={`qr-${f.name ?? "fluxo"}`} />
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
                <StepExtras step={s} index={i} channel={ch} tags={tags} stages={stages} seqs={seqs} admin={admin} open={open === i}
                  toggle={() => setOpen(open === i ? null : i)} set={(p) => setStep(i, p)} />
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
                {s.cond?.type && <div className="muted small center-text">🔀 só se {condLabel(s.cond)}{s.cond_else === "stop" ? " (se não, o fluxo para)" : " (se não, pula)"}</div>}
                {s.followers_only && ch !== "whatsapp" && <div className="muted small center-text">🔒 só para seguidores (quem não segue recebe o pedido para seguir)</div>}
                {(s.text || s.media?.url || s.buttons!.length > 0) && <div className="bubble in wide">
                  {s.media?.url && (s.media.type === "image"
                    ? <img src={s.media.url} alt="" style={{ maxWidth: "100%", borderRadius: 8, display: "block", marginBottom: 4 }} />
                    : <div className="small">{MEDIA_ICON[s.media.type]} {s.media.name || s.media.type}</div>)}
                  {(s.text || !s.media?.url) && <div className="text">{s.text || <span className="muted">(vazio)</span>}</div>}
                  {s.buttons!.map((b, j) => <div key={j} className="tpl-btn">{b}</div>)}
                </div>}
                {s.cards?.length ? (
                  <div style={{ display: "flex", gap: 6, overflowX: "auto", paddingBottom: 4 }}>
                    {s.cards.map((c, j) => (
                      <div key={j} className="bubble in" style={{ minWidth: 150, maxWidth: 170, padding: 0, overflow: "hidden" }}>
                        {c.image_url && <img src={c.image_url} alt="" style={{ width: "100%", height: 90, objectFit: "cover", display: "block" }} />}
                        <div style={{ padding: "6px 8px" }}>
                          <b className="small">{c.title || "(título)"}</b>
                          {c.subtitle && <div className="muted small">{c.subtitle}</div>}
                        </div>
                        <div className="tpl-btn">🔗 {c.button || "Ver"}</div>
                      </div>
                    ))}
                  </div>) : null}
                {(s.tags_add?.length || s.tags_remove?.length || s.stage_id) ? (
                  <div className="muted small center-text">
                    {s.tags_add?.length ? `🏷 +${s.tags_add.join(", +")} ` : ""}{s.tags_remove?.length ? `🏷 −${s.tags_remove.join(", −")} ` : ""}
                    {s.stage_id ? `📇 ${stages.find((x) => x.id === s.stage_id)?.name ?? "etapa"}` : ""}
                  </div>) : null}
                {s.collect && <div className="muted small center-text">⏳ espera a resposta ({COLLECT[s.collect]}) e salva na ficha</div>}
                {s.webhook && <div className="muted small center-text">📤 envia os dados para {(() => { try { return new URL(s.webhook!).hostname; } catch { return "o webhook"; } })()}</div>}
                {s.sequence_id && <div className="muted small center-text">⏱ inscreve na sequência “{seqs.find((q) => q.id === s.sequence_id)?.name ?? "?"}”</div>}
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

/** Mídia, etiquetas, etapa do funil, pedir dado e "só para seguidores" de uma mensagem do fluxo. */
function StepExtras({ step: s, index: i, channel: ch, tags, stages, seqs, admin, open, toggle, set }: {
  step: Step; index: number; channel: Channel; tags: Tag[]; stages: Stage[]; seqs: SeqOpt[]; admin: boolean; open: boolean; toggle: () => void; set: (p: Partial<Step>) => void;
}) {
  const [uploading, setUploading] = useState(false);
  const [upErr, setUpErr] = useState<string | null>(null);
  const summary = [
    s.media?.url && `${MEDIA_ICON[s.media.type]} mídia`,
    (s.tags_add?.length || s.tags_remove?.length) && "🏷 etiquetas",
    s.stage_id && "📇 etapa",
    s.collect && `⏳ pede ${COLLECT[s.collect].toLowerCase()}`,
    s.followers_only && ch !== "whatsapp" && "🔒 seguidores",
    s.cond?.type && "🔀 condição",
    s.cards?.length && `🔗 ${s.cards.length} cartão${s.cards.length > 1 ? "ões" : ""}`,
    s.webhook && "📤 webhook",
    s.sequence_id && "⏱ sequência",
  ].filter(Boolean).join(" · ");

  async function upload(file: File, done: (m: Media) => void) {
    setUpErr(null); setUploading(true);
    try { done(await uploadMedia(file)); } catch (e) { setUpErr((e as Error).message); }
    setUploading(false);
  }
  const cards = s.cards ?? [];
  const setCard = (j: number, p: Partial<Card>) => set({ cards: cards.map((c, k) => (k === j ? { ...c, ...p } : c)) });
  const cond = s.cond;
  const setCond = (p: Partial<Cond> | null) => set({ cond: p === null ? null : { ...(cond ?? { type: "tag" }), ...p } as Cond });
  const toggleTag = (field: "tags_add" | "tags_remove", name: string) => {
    const cur = s[field] ?? [];
    set({ [field]: cur.includes(name) ? cur.filter((t) => t !== name) : [...cur, name] } as Partial<Step>);
  };

  return (
    <div>
      <button type="button" className="btn small-btn" onClick={toggle}>{open ? "▾" : "▸"} Mais opções{summary ? `: ${summary}` : ""}</button>
      {open && (
        <div className="stack tight top-gap" style={{ borderTop: "1px dashed var(--line)", paddingTop: 8 }}>
          <span className="mini-title">Imagem, vídeo, áudio ou PDF</span>
          {s.media?.url ? (
            <div className="row start">
              <span className="small">{MEDIA_ICON[s.media.type]} <a href={s.media.url} target="_blank" rel="noreferrer">{s.media.name || "arquivo"}</a></span>
              <button type="button" className="btn small-btn danger" onClick={() => set({ media: null })}>Tirar</button>
            </div>
          ) : (
            <input type="file" accept="image/jpeg,image/png,video/mp4,audio/mpeg,audio/ogg,audio/aac,application/pdf" disabled={uploading}
              onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(f, (m) => set({ media: m })); e.target.value = ""; }} />
          )}
          {uploading && <span className="muted small">Enviando…</span>}
          {upErr && <span className="error small">{upErr}</span>}
          {ch === "comment" && i === 0 && <span className="muted small">Na 1ª mensagem de um fluxo de comentário a mídia não vai (resposta privada é só texto).</span>}
          {s.media?.type === "document" && ch !== "whatsapp" && <span className="muted small">No Instagram o PDF vai como link na mensagem.</span>}

          <span className="mini-title">Etiquetas</span>
          {tags.length ? <>
            <div className="chips"><span className="muted small">Pôr:</span>
              {tags.map((t) => <button type="button" key={t.name} className={`chip${s.tags_add?.includes(t.name) ? " green" : ""}`}
                onClick={() => toggleTag("tags_add", t.name)}>{t.name}</button>)}</div>
            <div className="chips"><span className="muted small">Tirar:</span>
              {tags.map((t) => <button type="button" key={t.name} className={`chip${s.tags_remove?.includes(t.name) ? " red" : ""}`}
                onClick={() => toggleTag("tags_remove", t.name)}>{t.name}</button>)}</div>
          </> : <span className="muted small">Nenhuma etiqueta no catálogo (crie em Contatos → Etiquetas).</span>}

          <label className="small">Mudar a etapa do funil para
            <select value={s.stage_id ?? ""} onChange={(e) => set({ stage_id: e.target.value ? Number(e.target.value) : null })}>
              <option value="">(não mudar)</option>
              {stages.map((st) => <option key={st.id} value={st.id}>{st.name}</option>)}
            </select>
            {ch !== "whatsapp" && <span className="muted small"> No Direct, vale quando a conversa já virou contato (depois de pedir o WhatsApp).</span>}
          </label>

          <label className="small">Pedir um dado (espera a resposta e salva na ficha)
            <select value={s.collect ?? ""} onChange={(e) => set({ collect: (e.target.value || null) as Collect | null })}>
              <option value="">(não pedir)</option>
              {Object.entries(COLLECT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
          {s.collect === "custom" && (
            <input value={s.collect_key ?? ""} placeholder="Nome do campo (ex.: tamanho, interesse)" onChange={(e) => set({ collect_key: e.target.value })} />
          )}
          {s.collect && (
            <input value={s.collect_retry ?? ""} placeholder="Se a resposta não servir, pedir de novo com… (opcional)" onChange={(e) => set({ collect_retry: e.target.value })} />
          )}
          {s.collect === "phone" && ch !== "whatsapp" && <span className="muted small">Com o WhatsApp, a conversa vira contato no CRM (Contatos/funil) com o nome, @ e etiquetas.</span>}

          <span className="mini-title">Condição</span>
          <div className="row start" style={{ flexWrap: "wrap" }}>
            <span className="small">Enviar esta mensagem</span>
            <select value={cond?.type ?? ""} onChange={(e) => setCond(e.target.value ? { type: e.target.value as CondType } : null)}>
              <option value="">sempre</option>
              {Object.entries(COND).map(([k, v]) => <option key={k} value={k}>só se {v}</option>)}
            </select>
            {cond?.type.endsWith("tag") && (
              <select value={cond.tag ?? ""} onChange={(e) => setCond({ tag: e.target.value })}>
                <option value="">(etiqueta)</option>
                {tags.map((t) => <option key={t.name} value={t.name}>{t.name}</option>)}
              </select>
            )}
            {cond?.type.includes("field") && <>
              <select value={cond.field && !(cond.field in FIELD_OPTS) ? "__outro" : cond.field ?? ""}
                onChange={(e) => setCond({ field: e.target.value === "__outro" ? "resposta" : e.target.value })}>
                <option value="">(dado)</option>
                {Object.entries(FIELD_OPTS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                <option value="__outro">outro campo…</option>
              </select>
              {cond.field && !(cond.field in FIELD_OPTS) && (
                <input style={{ width: 130 }} value={cond.field} placeholder="nome do campo" onChange={(e) => setCond({ field: e.target.value })} />
              )}
            </>}
            {cond?.type === "field_eq" && <input style={{ width: 130 }} value={cond.value ?? ""} placeholder="valor" onChange={(e) => setCond({ value: e.target.value })} />}
          </div>
          {cond?.type && (
            <label className="row start small">Se não atender:
              <select value={s.cond_else ?? "skip"} onChange={(e) => set({ cond_else: e.target.value as "skip" | "stop" })}>
                <option value="skip">pular esta mensagem e seguir</option>
                <option value="stop">encerrar o fluxo aqui</option>
              </select>
            </label>
          )}
          {cond?.type && <span className="muted small">Para “se/senão”: duas mensagens seguidas, uma com “tem a etiqueta X” e outra com “não tem a etiqueta X”.
            {ch === "comment" && i === 0 ? " Na 1ª mensagem de um fluxo de comentário a condição não vale (vai sempre)." : ""}</span>}

          <span className="mini-title">Cartões com link {ch === "whatsapp" ? "(cada um vai como mensagem com botão)" : "(carrossel)"}</span>
          {cards.map((c, j) => (
            <div key={j} className="stack tight" style={{ border: "1px solid var(--line)", borderRadius: 8, padding: 6 }}>
              <div className="row">
                <input style={{ flex: 1 }} maxLength={80} value={c.title} placeholder="Título (ex.: Coleção de verão)" onChange={(e) => setCard(j, { title: e.target.value })} />
                <button type="button" className="icon" title="Tirar cartão" onClick={() => set({ cards: cards.filter((_, k) => k !== j) })}>🗑</button>
              </div>
              <input maxLength={80} value={c.subtitle ?? ""} placeholder="Descrição curta (opcional)" onChange={(e) => setCard(j, { subtitle: e.target.value })} />
              <div className="row">
                <input style={{ flex: 2 }} value={c.url} placeholder="https://link-do-produto" onChange={(e) => setCard(j, { url: e.target.value })} />
                <input style={{ flex: 1 }} maxLength={20} value={c.button ?? ""} placeholder="Texto do botão (Ver)" onChange={(e) => setCard(j, { button: e.target.value })} />
              </div>
              {c.image_url
                ? <div className="row start"><img src={c.image_url} alt="" style={{ height: 40, borderRadius: 4 }} />
                    <button type="button" className="btn small-btn danger" onClick={() => setCard(j, { image_url: null })}>Tirar imagem</button></div>
                : <label className="small">Imagem (opcional)
                    <input type="file" accept="image/jpeg,image/png" disabled={uploading}
                      onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(f, (m) => setCard(j, { image_url: m.url })); e.target.value = ""; }} />
                  </label>}
            </div>
          ))}
          {cards.length < 10 && <button type="button" className="btn small-btn" onClick={() => set({ cards: [...cards, { title: "", url: "" }] })}>+ Cartão</button>}
          {cards.length > 0 && ch === "comment" && i === 0 && <span className="muted small">Na 1ª mensagem de um fluxo de comentário os cartões não vão (resposta privada é só texto).</span>}
          {cards.length > 0 && <span className="muted small">Os cartões vão depois do texto desta mensagem.</span>}

          {ch !== "comment" || i > 0 ? <>
            <span className="mini-title">Inscrever na sequência do WhatsApp</span>
            <select value={s.sequence_id ?? ""} onChange={(e) => set({ sequence_id: e.target.value || null })}>
              <option value="">não inscrever</option>
              {seqs.map((q) => <option key={q.id} value={q.id}>{q.name}{q.active ? "" : " (desligada)"}</option>)}
            </select>
            {s.sequence_id && <span className="muted small">{ch === "whatsapp" ? "A pessoa entra na sequência quando esta mensagem é enviada."
              : "No Direct, só entra quem já informou o WhatsApp (use “Pedir dado → WhatsApp” antes)."} Sequências: aba ⏱ Sequências.</span>}
          </> : null}

          {(admin || s.webhook) && <>
            <span className="mini-title">Enviar dados para planilha / webhook</span>
            <input value={s.webhook ?? ""} disabled={!admin} placeholder="https://script.google.com/macros/s/…/exec (ou Zapier, Make)"
              onChange={(e) => set({ webhook: e.target.value })} />
            <span className="muted small">Quando esta mensagem é enviada, o CRM manda nome, WhatsApp, e-mail, @, etiquetas e dados coletados.
              Para salvar o que foi pedido num passo anterior, ponha o webhook na mensagem seguinte. <WebhookHelp /></span>
          </>}

          {ch !== "whatsapp" && <>
            <label className="row start small"><input type="checkbox" checked={!!s.followers_only} onChange={(e) => set({ followers_only: e.target.checked })} />
              Só para seguidores (Instagram)</label>
            {s.followers_only && (
              <textarea rows={2} value={s.gate_text ?? ""} placeholder="Mensagem para quem ainda não segue (vai com o botão “Já segui”)"
                onChange={(e) => set({ gate_text: e.target.value })} />
            )}
          </>}
        </div>
      )}
    </div>
  );
}

/** Perguntas prontas (ice breakers) do Instagram/Messenger e do WhatsApp + mensagem de boas-vindas do WhatsApp. */
function Welcome({ accounts, numbers, flows, newFlow }: {
  accounts: Account[]; numbers: BusinessNumber[]; flows: Flow[]; newFlow: (ch: Channel, question?: string) => void;
}) {
  const items = [
    ...numbers.map((n) => ({ key: `wa:${n.phone_number_id}`, kind: "wa" as const, id: n.phone_number_id,
      label: `💬 ${n.label || n.verified_name || n.display_phone_number}` })),
    ...accounts.map((a) => ({ key: `s:${a.page_id}`, kind: "social" as const, id: a.page_id,
      label: a.login === "unified" ? `📸 @${a.ig_username}` : `📘 ${a.page_name} (Messenger)` })),
  ];
  return (
    <div className="stack top-gap">
      <p className="muted">
        <b>Perguntas prontas</b> aparecem como botões quando a pessoa abre a conversa pela 1ª vez (até 4 por conta).
        O toque chega como mensagem com o texto da pergunta: crie um fluxo com a pergunta como palavra-chave (botão “Criar fluxo”)
        ou deixe a IA responder.
      </p>
      {!items.length && <div className="card muted">Nenhum número ou conta conectada nesta empresa.</div>}
      <div className="grid2" style={{ marginTop: 0 }}>
        {items.map((it) => <WelcomeCard key={it.key} item={it} flows={flows} newFlow={newFlow} />)}
      </div>
    </div>
  );
}

function WelcomeCard({ item, flows, newFlow }: {
  item: { kind: "wa" | "social"; id: string; label: string }; flows: Flow[]; newFlow: (ch: Channel, question?: string) => void;
}) {
  const [qs, setQs] = useState<string[]>(["", "", "", ""]);
  const [welcome, setWelcome] = useState(false);
  const [state, setState] = useState<"loading" | "ready" | "saving">("loading");
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const ch: Channel = item.kind === "wa" ? "whatsapp" : "dm";
  const fill = (list: string[]) => setQs([...list, "", "", "", ""].slice(0, 4));

  useEffect(() => {
    const req = item.kind === "wa"
      ? callFn("wa-admin", { action: "get_automation", phone_number_id: item.id }).then((r) => { fill(r.prompts ?? []); setWelcome(!!r.enable_welcome_message); })
      : callFn("social", { action: "get_ice_breakers", page_id: item.id }).then((r) => fill(r.questions ?? []));
    req.catch((e) => setMsg({ kind: "err", text: `Não deu para ler da Meta: ${(e as Error).message}` })).finally(() => setState("ready"));
  }, [item.id]);

  async function save() {
    setState("saving"); setMsg(null);
    const list = qs.map((q) => q.trim()).filter(Boolean);
    try {
      if (item.kind === "wa") await callFn("wa-admin", { action: "set_automation", phone_number_id: item.id, prompts: list, enable_welcome_message: welcome });
      else await callFn("social", { action: "set_ice_breakers", page_id: item.id, questions: list });
      setMsg({ kind: "ok", text: "Salvo na Meta ✓ (pode levar alguns minutos para aparecer no app)" });
    } catch (e) { setMsg({ kind: "err", text: (e as Error).message }); }
    setState("ready");
  }
  const flowFor = (q: string) => flows.find((f) => f.channel === ch && f.status !== "off" &&
    (f.match === "exact" || f.match === "contains") && f.keywords.some((k) => k.trim().toLowerCase() === q.trim().toLowerCase()));
  const welcomeFlow = flows.find((f) => f.channel === "whatsapp" && f.match === "welcome" && f.status !== "off");

  return (
    <div className="card">
      <h2 style={{ margin: 0 }}>{item.label}</h2>
      {state === "loading" ? <span className="muted small">Carregando…</span> : <>
        {qs.map((q, i) => {
          const f = q.trim() ? flowFor(q) : null;
          return (
            <div key={i} className="row">
              <input style={{ flex: 1 }} maxLength={80} value={q} placeholder={`Pergunta ${i + 1} (ex.: ${["Qual o preço?", "Onde fica a loja?", "Como comprar no atacado?", "Falar com atendente"][i]})`}
                onChange={(e) => setQs(qs.map((x, j) => (j === i ? e.target.value : x)))} />
              {q.trim() && (f
                ? <span className="chip green" title={`Respondida pelo fluxo “${f.name}”`}>⚡ {f.name.slice(0, 18)}</span>
                : <button type="button" className="btn small-btn" onClick={() => newFlow(ch, q.trim())}>Criar fluxo</button>)}
            </div>
          );
        })}
        {item.kind === "wa" && (
          <label className="row start small">
            <input type="checkbox" checked={welcome} onChange={(e) => setWelcome(e.target.checked)} />
            Mensagem de boas-vindas na 1ª conversa
            {welcome && (welcomeFlow
              ? <span className="chip green">⚡ {welcomeFlow.name}</span>
              : <button type="button" className="btn small-btn" onClick={() => newFlow("whatsapp")}>Criar fluxo de boas-vindas</button>)}
          </label>
        )}
        {msg && <div className={`alert ${msg.kind} small`}>{msg.text}</div>}
        <div className="row end"><button className="btn primary small-btn" disabled={state === "saving"} onClick={save}>{state === "saving" ? "Salvando…" : "Salvar perguntas"}</button></div>
        {item.kind === "social" && <MenuCard pageId={item.id} />}
      </>}
    </div>
  );
}

/** Como ligar o webhook numa planilha do Google (Apps Script). */
function WebhookHelp() {
  const [show, setShow] = useState(false);
  const code = `function doPost(e) {
  var d = JSON.parse(e.postData.contents), c = d.contact || {};
  SpreadsheetApp.getActiveSpreadsheet().getSheets()[0].appendRow([
    d.at, d.flow, d.channel, c.name, c.whatsapp, c.email, c.instagram,
    c.document, c.city, (c.tags || []).join(", "), JSON.stringify(c.fields || {})
  ]);
  return ContentService.createTextOutput("ok");
}`;
  return <>
    <button type="button" className="link" onClick={() => setShow(!show)}>{show ? "Fechar ajuda" : "Como ligar numa planilha do Google?"}</button>
    {show && (
      <span className="stack tight top-gap" style={{ display: "flex" }}>
        <span>1. Na planilha: Extensões → Apps Script. Apague o que houver e cole:</span>
        <pre style={{ whiteSpace: "pre-wrap", fontSize: 11, background: "var(--soft, #f4f4f5)", padding: 6, borderRadius: 6 }}>{code}</pre>
        <button type="button" className="btn small-btn" onClick={() => navigator.clipboard.writeText(code)}>Copiar código</button>
        <span>2. Implantar → Nova implantação → tipo “App da Web”; Executar como: você; Quem pode acessar: Qualquer pessoa.</span>
        <span>3. Copie a URL que termina em /exec e cole acima. Cada envio vira uma linha na 1ª aba.</span>
      </span>
    )}
  </>;
}

/** Menu fixo do Direct do Instagram / Messenger. */
function MenuCard({ pageId }: { pageId: string }) {
  type Item = { title: string; url: string };
  const [items, setItems] = useState<Item[]>([]);
  const [state, setState] = useState<"loading" | "ready" | "saving">("loading");
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  useEffect(() => {
    callFn("social", { action: "get_menu", page_id: pageId })
      .then((r) => setItems((r.items ?? []).map((i: { title: string; url: string | null }) => ({ title: i.title ?? "", url: i.url ?? "" }))))
      .catch((e) => setMsg({ kind: "err", text: `Não deu para ler o menu: ${(e as Error).message}` }))
      .finally(() => setState("ready"));
  }, [pageId]);
  async function save() {
    const list = items.map((i) => ({ title: i.title.trim(), url: i.url.trim() || null })).filter((i) => i.title);
    if (list.some((i) => i.url && !isHttps(i.url))) return setMsg({ kind: "err", text: "Links precisam começar com https://" });
    setState("saving"); setMsg(null);
    try { await callFn("social", { action: "set_menu", page_id: pageId, items: list }); setMsg({ kind: "ok", text: "Menu salvo na Meta ✓" }); }
    catch (e) { setMsg({ kind: "err", text: (e as Error).message }); }
    setState("ready");
  }
  if (state === "loading") return null;
  return (
    <div className="stack tight top-gap" style={{ borderTop: "1px dashed var(--line)", paddingTop: 8 }}>
      <span className="mini-title">Menu fixo do Direct (☰ ao lado do campo de mensagem)</span>
      {items.map((it, j) => (
        <div key={j} className="row">
          <input style={{ flex: 1 }} maxLength={30} value={it.title} placeholder="Item (ex.: Ver catálogo)"
            onChange={(e) => setItems(items.map((x, k) => (k === j ? { ...x, title: e.target.value } : x)))} />
          <input style={{ flex: 1 }} value={it.url} placeholder="Link (opcional)"
            onChange={(e) => setItems(items.map((x, k) => (k === j ? { ...x, url: e.target.value } : x)))} />
          <button type="button" className="icon" title="Tirar" onClick={() => setItems(items.filter((_, k) => k !== j))}>🗑</button>
        </div>
      ))}
      {items.length < 20 && <button type="button" className="btn small-btn" onClick={() => setItems([...items, { title: "", url: "" }])}>+ Item</button>}
      <span className="muted small">Com link, abre o site. Sem link, o toque chega como mensagem com o nome do item (crie um fluxo com essa palavra-chave).</span>
      {msg && <div className={`alert ${msg.kind} small`}>{msg.text}</div>}
      <div className="row end"><button className="btn primary small-btn" disabled={state === "saving"} onClick={save}>{state === "saving" ? "Salvando…" : "Salvar menu"}</button></div>
    </div>
  );
}
