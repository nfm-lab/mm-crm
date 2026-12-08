import { FormEvent, useEffect, useRef, useState } from "react";
import { BotSettings, callFn, sb, Source } from "./lib";

type Kind = Source["kind"];
const TABS: { kind: Kind; label: string; hint: string }[] = [
  { kind: "faq", label: "Perguntas frequentes", hint: "Pergunta e resposta prontas. É o jeito mais preciso de ensinar o bot." },
  { kind: "link", label: "Links", hint: "Páginas do site (trocas, frete, sobre a loja). O bot lê o texto da página." },
  { kind: "file", label: "Arquivos", hint: "PDF, TXT, MD, CSV, HTML ou imagem (ex.: tabela de medidas, catálogo)." },
  { kind: "text", label: "Texto livre", hint: "Cole qualquer informação: horários, políticas, promoções do mês." },
];

const STATUS: Record<Source["status"], string> = {
  pending: "na fila", processing: "processando…", ready: "pronto", error: "erro",
};

export default function TreinarBot() {
  return (
    <div className="page">
      <h1>Treinar bot</h1>
      <p className="muted">Ensine o bot com perguntas frequentes, links e arquivos. Ele responde só com o que estiver aqui e chama uma pessoa quando não souber.</p>
      <div className="grid2">
        <div className="stack">
          <Settings />
          <Knowledge />
        </div>
        <Playground />
      </div>
    </div>
  );
}

function Settings() {
  const [s, setS] = useState<BotSettings | null>(null);
  const [keywords, setKeywords] = useState("");
  const [saved, setSaved] = useState<string | null>(null);

  useEffect(() => {
    sb.from("bot_settings").select("enabled, model, instructions, handoff_message, handoff_keywords, human_pause_minutes").eq("id", 1).single()
      .then(({ data }) => { if (data) { setS(data as BotSettings); setKeywords((data.handoff_keywords ?? []).join(", ")); } });
  }, []);

  async function save(e?: FormEvent, patch?: Partial<BotSettings>) {
    e?.preventDefault();
    if (!s) return;
    const next = { ...s, ...patch, handoff_keywords: keywords.split(",").map((k) => k.trim()).filter(Boolean) };
    const { error } = await sb.from("bot_settings")
      .update({ ...next, updated_at: new Date().toISOString() }).eq("id", 1);
    setS(next);
    setSaved(error ? `Erro: ${error.message}` : "Salvo ✓");
    setTimeout(() => setSaved(null), 2500);
  }

  if (!s) return <div className="card muted">Carregando configurações…</div>;
  return (
    <form className="card" onSubmit={save}>
      <div className="row">
        <h2>Configuração</h2>
        <label className="switch big">
          <input type="checkbox" checked={s.enabled} onChange={(e) => save(undefined, { enabled: e.target.checked })} />
          <span>{s.enabled ? "Bot ATIVO no WhatsApp" : "Bot desligado"}</span>
        </label>
      </div>
      <label>Como o bot deve se comportar
        <textarea rows={5} value={s.instructions} onChange={(e) => setS({ ...s, instructions: e.target.value })} />
      </label>
      <label>Mensagem ao passar para um humano
        <input value={s.handoff_message} onChange={(e) => setS({ ...s, handoff_message: e.target.value })} />
      </label>
      <label>Palavras que chamam um humano (separe por vírgula)
        <input value={keywords} onChange={(e) => setKeywords(e.target.value)} />
      </label>
      <label>Pausar o bot depois que alguém da equipe responder (minutos, 0 = nunca pausa)
        <input type="number" min={0} max={1440} value={s.human_pause_minutes ?? 0}
          onChange={(e) => setS({ ...s, human_pause_minutes: Number(e.target.value) })} />
      </label>
      <details>
        <summary className="muted small">Avançado</summary>
        <label>Modelo do Gemini
          <input value={s.model} onChange={(e) => setS({ ...s, model: e.target.value })} />
        </label>
      </details>
      <div className="row">
        <span className="muted small">{saved}</span>
        <button className="btn primary">Salvar</button>
      </div>
    </form>
  );
}

function Knowledge() {
  const [tab, setTab] = useState<Kind>("faq");
  const [sources, setSources] = useState<Source[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [f, setF] = useState({ title: "", question: "", answer: "", url: "", content: "" });
  const fileRef = useRef<HTMLInputElement>(null);
  const [edit, setEdit] = useState<{ id: string; title: string; question: string; answer: string; url: string; content: string } | null>(null);

  async function load() {
    const { data } = await sb.from("kb_sources")
      .select("id, kind, title, question, answer, url, file_path, content, status, error, active, created_at")
      .order("created_at", { ascending: false });
    setSources((data ?? []) as Source[]);
  }
  useEffect(() => { load(); }, []);

  async function ingest(id: string) {
    setSources((prev) => prev.map((s) => s.id === id ? { ...s, status: "processing", error: null } : s));
    try { await callFn("kb-ingest", { source_id: id }); } catch (e) { setErr((e as Error).message); }
    load();
  }

  async function create(row: Partial<Source>) {
    const { data, error } = await sb.from("kb_sources").insert(row).select("id").single();
    if (error) throw new Error(error.message);
    await load();
    await ingest(data.id);
  }

  async function add(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setErr(null);
    try {
      if (tab === "faq") {
        if (!f.question.trim() || !f.answer.trim()) throw new Error("Preencha pergunta e resposta.");
        await create({ kind: "faq", title: f.question.trim().slice(0, 120), question: f.question.trim(), answer: f.answer.trim() });
      } else if (tab === "link") {
        const url = f.url.trim();
        if (!/^https?:\/\//.test(url)) throw new Error("Informe um link começando com https://");
        await create({ kind: "link", title: f.title.trim() || url, url });
      } else if (tab === "text") {
        if (!f.content.trim()) throw new Error("Escreva o texto.");
        await create({ kind: "text", title: f.title.trim() || f.content.trim().slice(0, 60), content: f.content.trim() });
      } else {
        const file = fileRef.current?.files?.[0];
        if (!file) throw new Error("Escolha um arquivo.");
        if (file.size > 15 * 1024 * 1024) throw new Error("Arquivo maior que 15 MB.");
        const safe = file.name.normalize("NFD").replace(/[^\w.\-]+/g, "_");
        const path = `${crypto.randomUUID()}-${safe}`;
        const up = await sb.storage.from("kb-files").upload(path, file, { contentType: file.type || undefined });
        if (up.error) throw new Error(up.error.message);
        await create({ kind: "file", title: f.title.trim() || file.name, file_path: path });
        if (fileRef.current) fileRef.current.value = "";
      }
      setF({ title: "", question: "", answer: "", url: "", content: "" });
    } catch (e) {
      setErr((e as Error).message);
    }
    setBusy(false);
  }

  function startEdit(s: Source) {
    setErr(null);
    setEdit({ id: s.id, title: s.title ?? "", question: s.question ?? "", answer: s.answer ?? "", url: s.url ?? "", content: s.content ?? "" });
  }

  async function saveEdit(s: Source) {
    if (!edit) return;
    setErr(null);
    let patch: Partial<Source> = {};
    if (s.kind === "faq") {
      if (!edit.question.trim() || !edit.answer.trim()) return setErr("Preencha pergunta e resposta.");
      patch = { question: edit.question.trim(), answer: edit.answer.trim(), title: edit.question.trim().slice(0, 120) };
    } else if (s.kind === "text") {
      if (!edit.content.trim()) return setErr("Escreva o texto.");
      patch = { title: edit.title.trim() || edit.content.trim().slice(0, 60), content: edit.content.trim() };
    } else if (s.kind === "link") {
      if (!/^https?:\/\//.test(edit.url.trim())) return setErr("Informe um link começando com https://");
      patch = { title: edit.title.trim() || edit.url.trim(), url: edit.url.trim() };
    } else {
      patch = { title: edit.title.trim() || s.title };
    }
    setBusy(true);
    const { error } = await sb.from("kb_sources").update(patch).eq("id", s.id);
    if (error) { setErr(error.message); setBusy(false); return; }
    setEdit(null);
    // conteúdo mudou: processa de novo para o bot usar a versão nova
    const changed = s.kind === "faq" ? patch.question !== s.question || patch.answer !== s.answer
      : s.kind === "text" ? patch.content !== s.content : s.kind === "link" ? patch.url !== s.url : false;
    if (changed) await ingest(s.id); else await load();
    setBusy(false);
  }

  async function toggle(s: Source) {
    await sb.from("kb_sources").update({ active: !s.active }).eq("id", s.id);
    load();
  }

  async function remove(s: Source) {
    if (!confirm(`Remover "${s.title}" da base do bot?`)) return;
    if (s.file_path) await sb.storage.from("kb-files").remove([s.file_path]);
    await sb.from("kb_sources").delete().eq("id", s.id);
    load();
  }

  const current = TABS.find((t) => t.kind === tab)!;
  const list = sources.filter((s) => s.kind === tab);

  return (
    <div className="card">
      <h2>Base de conhecimento</h2>
      <div className="tabs">
        {TABS.map((t) => (
          <button key={t.kind} className={t.kind === tab ? "tab active" : "tab"} onClick={() => { setTab(t.kind); setErr(null); }}>
            {t.label} <span className="count">{sources.filter((s) => s.kind === t.kind).length}</span>
          </button>
        ))}
      </div>
      <p className="muted small">{current.hint}</p>

      <form className="stack tight" onSubmit={add}>
        {tab === "faq" && <>
          <input placeholder="Pergunta (ex.: Qual o prazo de entrega para SP?)" value={f.question} onChange={(e) => setF({ ...f, question: e.target.value })} />
          <textarea rows={3} placeholder="Resposta" value={f.answer} onChange={(e) => setF({ ...f, answer: e.target.value })} />
        </>}
        {tab === "link" && <>
          <input placeholder="https://umabala.com.br/pages/trocas" value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} />
          <input placeholder="Nome (opcional)" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} />
        </>}
        {tab === "file" && <>
          <input type="file" ref={fileRef} accept=".pdf,.txt,.md,.csv,.html,.htm,.json,image/*" />
          <input placeholder="Nome (opcional)" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} />
        </>}
        {tab === "text" && <>
          <input placeholder="Título (ex.: Horário de atendimento)" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} />
          <textarea rows={5} placeholder="Conteúdo" value={f.content} onChange={(e) => setF({ ...f, content: e.target.value })} />
        </>}
        {err && <div className="alert err slim">{err}</div>}
        <div className="row end"><button className="btn primary" disabled={busy}>{busy ? "Processando…" : "Adicionar"}</button></div>
      </form>

      <ul className="sources">
        {list.length === 0 && <li className="muted small">Nada aqui ainda.</li>}
        {list.map((s) => edit?.id === s.id ? (
          <li key={s.id} className="editing">
            <div className="stack tight grow">
              {s.kind === "faq" && <>
                <input placeholder="Pergunta" value={edit.question} onChange={(e) => setEdit({ ...edit, question: e.target.value })} />
                <textarea rows={4} placeholder="Resposta" value={edit.answer} onChange={(e) => setEdit({ ...edit, answer: e.target.value })} />
              </>}
              {s.kind === "text" && <>
                <input placeholder="Título" value={edit.title} onChange={(e) => setEdit({ ...edit, title: e.target.value })} />
                <textarea rows={12} placeholder="Conteúdo" value={edit.content} onChange={(e) => setEdit({ ...edit, content: e.target.value })} />
              </>}
              {s.kind === "link" && <>
                <input placeholder="https://…" value={edit.url} onChange={(e) => setEdit({ ...edit, url: e.target.value })} />
                <input placeholder="Nome" value={edit.title} onChange={(e) => setEdit({ ...edit, title: e.target.value })} />
              </>}
              {s.kind === "file" && <>
                <input placeholder="Nome" value={edit.title} onChange={(e) => setEdit({ ...edit, title: e.target.value })} />
                <span className="muted small">Para trocar o arquivo, remova este e envie o novo.</span>
              </>}
              <div className="row end">
                <button type="button" className="btn" onClick={() => setEdit(null)}>Cancelar</button>
                <button type="button" className="btn primary" disabled={busy} onClick={() => saveEdit(s)}>{busy ? "Salvando…" : "Salvar"}</button>
              </div>
            </div>
          </li>
        ) : (
          <li key={s.id} className={s.active ? "" : "inactive"}>
            <div className="grow">
              <div className="ellipsis"><b>{s.title}</b></div>
              {s.kind === "faq" && <div className="muted small clamp">{s.answer}</div>}
              {s.kind === "text" && <div className="muted small clamp">{s.content}</div>}
              {s.kind === "link" && <a className="small" href={s.url ?? "#"} target="_blank" rel="noreferrer">{s.url}</a>}
              {s.status === "ready" && s.content && s.kind !== "faq" && s.kind !== "text" && <div className="muted small">{s.content.length.toLocaleString("pt-BR")} caracteres lidos</div>}
              {s.status === "error" && <div className="error small">{s.error}</div>}
            </div>
            <span className={`badge ${s.status}`}>{STATUS[s.status]}</span>
            <div className="actions">
              <button className="icon" title="Editar" onClick={() => startEdit(s)}>✏️</button>
              <button className="icon" title={s.active ? "Desativar" : "Ativar"} onClick={() => toggle(s)}>{s.active ? "⏸" : "▶"}</button>
              {s.kind !== "faq" && <button className="icon" title="Processar de novo" onClick={() => ingest(s.id)}>↻</button>}
              <button className="icon" title="Remover" onClick={() => remove(s)}>🗑</button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

type Turn = { role: "user" | "bot"; text: string; sources?: string[]; handoff?: boolean };

function Playground() {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  useEffect(() => { bottom.current?.scrollIntoView({ behavior: "smooth" }); }, [turns.length, busy]);

  async function ask(e: FormEvent) {
    e.preventDefault();
    if (!text.trim()) return;
    const next: Turn[] = [...turns, { role: "user", text: text.trim() }];
    setTurns(next); setText(""); setBusy(true); setErr(null);
    try {
      const r = await callFn<{ reply: string; handoff: boolean; sources: string[] }>("bot-reply", {
        mode: "test", messages: next.filter((t) => !t.handoff).map((t) => ({ role: t.role, text: t.text })),
      });
      setTurns([...next, r.handoff
        ? { role: "bot", text: "↪ Passaria para um atendente humano (não achou a resposta na base ou pediram uma pessoa).", handoff: true }
        : { role: "bot", text: r.reply, sources: r.sources }]);
    } catch (e) {
      setErr((e as Error).message);
    }
    setBusy(false);
  }

  return (
    <div className="card playground">
      <div className="row">
        <h2>Testar o bot</h2>
        <button className="link" onClick={() => setTurns([])}>limpar</button>
      </div>
      <p className="muted small">Converse como se fosse um cliente. Nada é enviado no WhatsApp.</p>
      <div className="messages scroll">
        {turns.length === 0 && <p className="muted small center-text">Ex.: "Vocês entregam no Rio?"</p>}
        {turns.map((t, i) => (
          <div key={i} className={t.role === "user" ? "bubble out" : `bubble in ${t.handoff ? "handoff" : ""}`}>
            <div className="text">{t.text}</div>
            {t.sources && t.sources.length > 0 && <div className="meta">Base: {t.sources.slice(0, 3).join(", ")}{t.sources.length > 3 ? "…" : ""}</div>}
          </div>
        ))}
        {busy && <div className="bubble in"><div className="text muted">digitando…</div></div>}
        <div ref={bottom} />
      </div>
      {err && <div className="alert err slim">{err}</div>}
      <form className="composer" onSubmit={ask}>
        <input placeholder="Pergunte algo…" value={text} onChange={(e) => setText(e.target.value)} />
        <button className="btn primary" disabled={busy || !text.trim()}>Enviar</button>
      </form>
    </div>
  );
}
