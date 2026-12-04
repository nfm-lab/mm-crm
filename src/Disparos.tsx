import { FormEvent, useEffect, useMemo, useState } from "react";
import { brl, BusinessNumber, callFn, Contact, ContactList, displayName, listContactLists, listNumbers, listStages, listTags, sb, Stage, takePresetAudience } from "./lib";

type Template = { id: string; waba_id: string; name: string; language: string; category: string; status: string; components: any[]; quality: string | null };
type Campaign = {
  id: string; name: string; phone_number_id: string; template_name: string; language: string; category: string | null;
  params: any; audience: any; status: string; scheduled_at: string | null; started_at: string | null; finished_at: string | null;
  created_at: string; est_cost: number | null;
};
type Report = { total: number; pending: number; sent: number; delivered: number; read: number; replied: number; failed: number; skipped: number };
type Tab = "campanhas" | "nova" | "modelos";

const STATUS_LABEL: Record<string, string> = {
  draft: "rascunho", scheduled: "agendada", running: "enviando", paused: "pausada", done: "concluída", canceled: "cancelada",
  APPROVED: "aprovado", PENDING: "em análise", REJECTED: "rejeitado", PAUSED: "pausado", DISABLED: "desativado",
};
const CATEGORY_LABEL: Record<string, string> = { MARKETING: "Marketing", UTILITY: "Utilidade", AUTHENTICATION: "Autenticação" };

const bodyOf = (t?: Template | null) => t?.components?.find((c: any) => c.type === "BODY")?.text ?? "";
const headerOf = (t?: Template | null) => t?.components?.find((c: any) => c.type === "HEADER");
const varCount = (text: string) => new Set(text.match(/\{\{\d+\}\}/g) ?? []).size;

export default function Disparos() {
  // Vindo de Contatos → "Disparar para esta lista": abre direto a nova campanha com o público pronto
  const [preset] = useState(() => takePresetAudience());
  const [tab, setTab] = useState<Tab>(preset ? "nova" : "campanhas");
  const [numbers, setNumbers] = useState<BusinessNumber[]>([]);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [openCampaign, setOpenCampaign] = useState<string | null>(null);

  async function loadTemplates() {
    const { data } = await sb.from("wa_templates").select("*").order("updated_at", { ascending: false });
    setTemplates((data ?? []) as Template[]);
  }
  useEffect(() => { listNumbers().then(setNumbers); loadTemplates(); }, []);

  return (
    <div className="page">
      <div className="row wrap">
        <div>
          <h1>Disparos</h1>
          <p className="muted">Mensagens em massa com modelos aprovados pela Meta. Cobradas por mensagem entregue.</p>
        </div>
        <div className="seg">
          <button className={tab === "campanhas" ? "active" : ""} onClick={() => { setTab("campanhas"); setOpenCampaign(null); }}>Campanhas</button>
          <button className={tab === "nova" ? "active" : ""} onClick={() => setTab("nova")}>+ Nova campanha</button>
          <button className={tab === "modelos" ? "active" : ""} onClick={() => setTab("modelos")}>Modelos</button>
        </div>
      </div>
      {tab === "campanhas" && (openCampaign
        ? <CampaignDetail id={openCampaign} onBack={() => setOpenCampaign(null)} />
        : <CampaignList onOpen={setOpenCampaign} numbers={numbers} />)}
      {tab === "nova" && <NewCampaign numbers={numbers} templates={templates} preset={preset}
        onCreated={(id) => { setTab("campanhas"); setOpenCampaign(id); }} onGoTemplates={() => setTab("modelos")} />}
      {tab === "modelos" && <Templates numbers={numbers} templates={templates} reload={loadTemplates} />}
    </div>
  );
}

/* ---------- Lista de campanhas ---------- */
function CampaignList({ onOpen, numbers }: { onOpen: (id: string) => void; numbers: BusinessNumber[] }) {
  const [list, setList] = useState<(Campaign & { report?: Report })[]>([]);
  async function load() {
    const { data } = await sb.from("campaigns").select("*").order("created_at", { ascending: false }).limit(100);
    const rows = (data ?? []) as Campaign[];
    const withStats = await Promise.all(rows.map(async (c) => {
      const { data: r } = await sb.rpc("campaign_report", { cid: c.id });
      return { ...c, report: (r?.[0] ?? undefined) as Report | undefined };
    }));
    setList(withStats);
  }
  useEffect(() => {
    load();
    const ch = sb.channel("camp-list").on("postgres_changes", { event: "*", schema: "public", table: "campaigns" }, () => load()).subscribe();
    const t = setInterval(load, 15000);
    return () => { sb.removeChannel(ch); clearInterval(t); };
  }, []);

  if (!list.length) return (
    <div className="card empty">
      <h2>Nenhuma campanha ainda</h2>
      <p className="muted">Comece sincronizando ou criando um modelo na aba <b>Modelos</b>, depois crie uma campanha.</p>
    </div>
  );
  return (
    <div className="card table-card">
      <table className="table">
        <thead><tr><th>Campanha</th><th>Número</th><th>Status</th><th>Público</th><th>Entregues</th><th>Lidas</th><th>Responderam</th><th>Falhas</th></tr></thead>
        <tbody>
          {list.map((c) => {
            const r = c.report;
            const pct = (n?: number) => r && r.sent + r.failed ? `${Math.round(((n ?? 0) / Math.max(1, r.sent)) * 100)}%` : "—";
            const num = numbers.find((n) => n.phone_number_id === c.phone_number_id);
            return (
              <tr key={c.id} onClick={() => onOpen(c.id)}>
                <td><b>{c.name}</b><div className="muted small">{c.template_name} · {new Date(c.created_at).toLocaleDateString("pt-BR")}</div></td>
                <td className="small">{num?.verified_name ?? num?.display_phone_number ?? c.phone_number_id}</td>
                <td><span className={`badge st-${c.status}`}>{STATUS_LABEL[c.status] ?? c.status}</span>
                  {c.status === "scheduled" && c.scheduled_at && <div className="muted small">{new Date(c.scheduled_at).toLocaleString("pt-BR")}</div>}</td>
                <td>{r?.total ?? "—"}</td>
                <td>{r ? `${r.delivered} (${pct(r.delivered)})` : "—"}</td>
                <td>{r ? `${r.read} (${pct(r.read)})` : "—"}</td>
                <td>{r ? `${r.replied} (${pct(r.replied)})` : "—"}</td>
                <td>{r ? r.failed : "—"}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/* ---------- Detalhe / relatório ---------- */
function CampaignDetail({ id, onBack }: { id: string; onBack: () => void }) {
  const [c, setC] = useState<Campaign | null>(null);
  const [r, setR] = useState<Report | null>(null);
  const [rows, setRows] = useState<{ wa_id: string; status: string; error: string | null; sent_at: string | null; contact?: Contact; msg?: string | null }[]>([]);
  const [filter, setFilter] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function load() {
    const { data } = await sb.from("campaigns").select("*").eq("id", id).single();
    setC(data as Campaign);
    const { data: rep } = await sb.rpc("campaign_report", { cid: id });
    setR((rep?.[0] ?? null) as Report | null);
    const { data: rec } = await sb.from("campaign_recipients").select("wa_id, status, error, sent_at, message_id").eq("campaign_id", id).limit(2000);
    const ids = (rec ?? []).map((x) => x.wa_id);
    const msgIds = (rec ?? []).map((x) => x.message_id).filter(Boolean);
    const [{ data: cs }, { data: ms }] = await Promise.all([
      ids.length ? sb.from("wa_contacts").select("wa_id, name, saved_name, customer_name, company").in("wa_id", ids.slice(0, 1000)) : Promise.resolve({ data: [] }),
      msgIds.length ? sb.from("wa_messages").select("id, status").in("id", msgIds.slice(0, 1000)) : Promise.resolve({ data: [] }),
    ]);
    setRows((rec ?? []).map((x) => ({
      ...x, contact: (cs ?? []).find((k: any) => k.wa_id === x.wa_id) as Contact | undefined,
      msg: ((ms ?? []).find((m: any) => m.id === x.message_id) as any)?.status ?? null,
    })));
  }
  useEffect(() => {
    load();
    const ch = sb.channel(`camp-${id}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "campaign_recipients", filter: `campaign_id=eq.${id}` }, () => load())
      .subscribe();
    const t = setInterval(load, 10000);
    return () => { sb.removeChannel(ch); clearInterval(t); };
  }, [id]);

  async function act(action: string) {
    if (action === "cancel" && !confirm("Cancelar a campanha? Quem ainda não recebeu não vai receber.")) return;
    setBusy(true); setErr(null);
    try { await callFn("campaign-run", { action, campaign_id: id }); } catch (e) { setErr((e as Error).message); }
    setBusy(false); load();
  }

  if (!c) return <div className="card muted">Carregando…</div>;
  const total = r?.total ?? 0;
  const bar = (n: number) => `${total ? (n / total) * 100 : 0}%`;
  const shown = rows.filter((x) => !filter || (filter === "lida" ? x.msg === "read" : filter === "falha" ? (x.status === "failed" || x.msg === "failed") : x.status === filter));

  return (
    <div className="stack">
      <div className="row wrap">
        <button className="link" onClick={onBack}>← Campanhas</button>
        <div className="row">
          {c.status === "running" && <button className="btn" disabled={busy} onClick={() => act("pause")}>Pausar</button>}
          {c.status === "paused" && <button className="btn primary" disabled={busy} onClick={() => act("resume")}>Retomar</button>}
          {["draft", "scheduled"].includes(c.status) && <button className="btn primary" disabled={busy} onClick={() => act("start")}>Enviar agora</button>}
          {!["done", "canceled"].includes(c.status) && <button className="btn danger" disabled={busy} onClick={() => act("cancel")}>Cancelar</button>}
        </div>
      </div>
      {err && <div className="alert err">{err}</div>}
      <div className="card">
        <div className="row wrap">
          <div>
            <h2>{c.name}</h2>
            <div className="muted small">Modelo <b>{c.template_name}</b> ({c.language}) · {CATEGORY_LABEL[c.category ?? ""] ?? c.category}</div>
          </div>
          <span className={`badge st-${c.status}`}>{STATUS_LABEL[c.status] ?? c.status}</span>
        </div>
        <div className="progress">
          <div style={{ width: bar(r?.read ?? 0), background: "#2a8bd8" }} title="lidas" />
          <div style={{ width: bar((r?.delivered ?? 0) - (r?.read ?? 0)), background: "#10b981" }} title="entregues" />
          <div style={{ width: bar((r?.sent ?? 0) - (r?.delivered ?? 0)), background: "#a7f3d0" }} title="enviadas" />
          <div style={{ width: bar(r?.failed ?? 0), background: "#ef4444" }} title="falhas" />
        </div>
        <div className="kpis">
          <div className="kpi"><span>Público</span><b>{total}</b></div>
          <div className="kpi"><span>Na fila</span><b>{r?.pending ?? 0}</b></div>
          <div className="kpi"><span>Enviadas</span><b>{r?.sent ?? 0}</b></div>
          <div className="kpi"><span>Entregues</span><b>{r?.delivered ?? 0}</b></div>
          <div className="kpi"><span>Lidas</span><b>{r?.read ?? 0}</b></div>
          <div className="kpi"><span>Responderam</span><b>{r?.replied ?? 0}</b></div>
          <div className="kpi"><span>Falhas</span><b>{r?.failed ?? 0}</b></div>
          <div className="kpi"><span>Pulados</span><b>{r?.skipped ?? 0}</b></div>
        </div>
        {c.est_cost != null && <div className="muted small">Custo estimado na criação: {brl(c.est_cost)} (a Meta cobra só as entregues).</div>}
      </div>
      <div className="card table-card">
        <div className="row pad-x">
          <h2>Destinatários</h2>
          <select value={filter} onChange={(e) => setFilter(e.target.value)}>
            <option value="">Todos</option><option value="pending">Na fila</option><option value="sent">Enviados</option>
            <option value="lida">Lidos</option><option value="falha">Falhas</option><option value="skipped">Pulados</option>
          </select>
        </div>
        <table className="table">
          <thead><tr><th>Contato</th><th>Envio</th><th>Status WhatsApp</th><th>Detalhe</th></tr></thead>
          <tbody>
            {shown.slice(0, 500).map((x) => (
              <tr key={x.wa_id}>
                <td>{x.contact ? displayName(x.contact) : x.wa_id}<div className="muted small">{x.contact?.company ?? x.wa_id}</div></td>
                <td>{({ pending: "na fila", sent: "enviado", failed: "falhou", skipped: "pulado" } as any)[x.status]}</td>
                <td>{({ sent: "enviada", delivered: "entregue", read: "lida", failed: "falhou" } as any)[x.msg ?? ""] ?? "—"}</td>
                <td className="small muted">{x.error ?? (x.sent_at ? new Date(x.sent_at).toLocaleString("pt-BR") : "")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* ---------- Nova campanha ---------- */
function NewCampaign({ numbers, templates, onCreated, onGoTemplates, preset }: {
  numbers: BusinessNumber[]; templates: Template[]; onCreated: (id: string) => void; onGoTemplates: () => void;
  preset?: { list_ids?: string[]; tags?: string[] } | null;
}) {
  const active = numbers.filter((n) => n.active);
  const [phone, setPhone] = useState(active[0]?.phone_number_id ?? "");
  const [tplId, setTplId] = useState("");
  const [name, setName] = useState("");
  const [bodyVars, setBodyVars] = useState<string[]>([]);
  const [headerVal, setHeaderVal] = useState("");
  const [stages, setStages] = useState<Stage[]>([]);
  const [stageIds, setStageIds] = useState<number[]>([]);
  const [tags, setTags] = useState<string[]>(preset?.tags ?? []);
  const [allTags, setAllTags] = useState<string[]>([]);
  const [listIds, setListIds] = useState<string[]>(preset?.list_ids ?? []);
  const [lists, setLists] = useState<ContactList[]>([]);
  const [onlyOptIn, setOnlyOptIn] = useState(true);
  const [preview, setPreview] = useState<{ total: number; eligible: number; excluded_opt_out: number; excluded_no_opt_in: number; est_cost: number | null; price: number } | null>(null);
  const [when, setWhen] = useState<"agora" | "agendar">("agora");
  const [at, setAt] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => { if (!phone && active[0]) setPhone(active[0].phone_number_id); }, [numbers]);
  useEffect(() => {
    listStages().then(setStages);
    listTags().then((t) => setAllTags(t.map((x) => x.name)));
    listContactLists().then(setLists);
  }, []);

  const waba = numbers.find((n) => n.phone_number_id === phone)?.waba_id;
  const usable = templates.filter((t) => t.waba_id === waba && t.status === "APPROVED" && t.category !== "AUTHENTICATION");
  const tpl = usable.find((t) => t.id === tplId) ?? null;
  const body = bodyOf(tpl);
  const header = headerOf(tpl);
  const nVars = varCount(body);
  useEffect(() => { setBodyVars(Array.from({ length: nVars }, (_, i) => bodyVars[i] ?? (i === 0 ? "{{nome}}" : ""))); setHeaderVal(""); }, [tplId]);

  const audience = useMemo(() => ({ stage_ids: stageIds, tags, list_ids: listIds, only_opt_in: onlyOptIn }), [stageIds, tags, listIds, onlyOptIn]);
  useEffect(() => {
    const t = setTimeout(() => {
      callFn("campaign-run", { action: "preview", audience, category: tpl?.category ?? "MARKETING" }).then(setPreview).catch(() => setPreview(null));
    }, 300);
    return () => clearTimeout(t);
  }, [audience, tpl?.category]);

  const rendered = body.replace(/\{\{(\d+)\}\}/g, (_: string, n: string) => {
    const v = bodyVars[Number(n) - 1] || `{{${n}}}`;
    return v.split("{{nome_completo}}").join("Maria Souza").split("{{nome}}").join("Maria").split("{{empresa}}").join("@lojaexemplo").split("{{cidade}}").join("Campinas");
  });

  async function create(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    if (!tpl) return setErr("Escolha um modelo aprovado.");
    if (bodyVars.some((v) => !v.trim())) return setErr("Preencha todas as variáveis do modelo.");
    if (header?.format === "IMAGE" && !/^https?:\/\//.test(headerVal)) return setErr("Informe o link da imagem do cabeçalho.");
    if (!preview?.eligible) return setErr("O público está vazio.");
    if (when === "agendar" && !at) return setErr("Escolha a data e hora.");
    const cost = preview.est_cost != null ? ` Custo estimado: ${brl(preview.est_cost)}.` : "";
    if (!confirm(`${when === "agora" ? "Enviar agora" : "Agendar"} para ${preview.eligible} contatos?${cost}`)) return;
    setBusy(true);
    const { data: { user } } = await sb.auth.getUser();
    const params: any = { body: bodyVars };
    if (header?.format === "IMAGE") params.header = { type: "image", link: headerVal };
    if (header?.format === "TEXT" && /\{\{1\}\}/.test(header.text ?? "")) params.header = { type: "text", text: headerVal || "{{nome}}" };
    const { data, error } = await sb.from("campaigns").insert({
      name: name.trim() || `${tpl.name} ${new Date().toLocaleDateString("pt-BR")}`,
      phone_number_id: phone, template_id: tpl.id, template_name: tpl.name, language: tpl.language, category: tpl.category,
      params, audience, status: when === "agendar" ? "scheduled" : "draft",
      scheduled_at: when === "agendar" ? new Date(at).toISOString() : null,
      created_by: user?.email, est_cost: preview.est_cost,
    }).select("id").single();
    if (error) { setErr(error.message); setBusy(false); return; }
    if (when === "agora") {
      try { await callFn("campaign-run", { action: "start", campaign_id: data.id }); } catch (e2) { setErr((e2 as Error).message); }
    }
    setBusy(false);
    onCreated(data.id);
  }

  if (!active.length) return <div className="card empty"><h2>Nenhum número conectado</h2><p className="muted">Conecte um número em <b>Números</b> primeiro.</p></div>;

  return (
    <form className="grid2" onSubmit={create}>
      <div className="stack">
        <div className="card">
          <h2>1. Mensagem</h2>
          <div className="grid-2">
            <label className="mini">Número que envia
              <select value={phone} onChange={(e) => { setPhone(e.target.value); setTplId(""); }}>
                {active.map((n) => <option key={n.phone_number_id} value={n.phone_number_id}>{n.verified_name ?? ""} {n.display_phone_number}</option>)}
              </select>
            </label>
            <label className="mini">Modelo aprovado
              <select value={tplId} onChange={(e) => setTplId(e.target.value)}>
                <option value="">Escolha…</option>
                {usable.map((t) => <option key={t.id} value={t.id}>{t.name} · {CATEGORY_LABEL[t.category] ?? t.category} · {t.language}</option>)}
              </select>
            </label>
          </div>
          {!usable.length && <div className="alert warn">Nenhum modelo aprovado para este número. <button type="button" className="link" onClick={onGoTemplates}>Criar ou sincronizar modelos</button></div>}
          {header?.format === "IMAGE" && <label className="mini">Link da imagem do cabeçalho (https://…)<input value={headerVal} onChange={(e) => setHeaderVal(e.target.value)} /></label>}
          {header?.format === "TEXT" && /\{\{1\}\}/.test(header.text ?? "") && <label className="mini">Variável do título<input value={headerVal} placeholder="{{nome}}" onChange={(e) => setHeaderVal(e.target.value)} /></label>}
          {bodyVars.map((v, i) => (
            <label className="mini" key={i}>Variável {`{{${i + 1}}}`}
              <input value={v} onChange={(e) => setBodyVars(bodyVars.map((x, j) => j === i ? e.target.value : x))} />
            </label>
          ))}
          {nVars > 0 && <p className="muted small">Use <code>{"{{nome}}"}</code>, <code>{"{{empresa}}"}</code> (@ da loja) ou <code>{"{{cidade}}"}</code> para personalizar com os dados do CRM, ou escreva um texto fixo.</p>}
          {tpl?.category === "MARKETING" && !/sair|parar|descadastr/i.test(body + JSON.stringify(tpl.components)) &&
            <div className="alert warn small">Dica: modelos de marketing com opção de descadastro ("Responda SAIR…" ou botão "Parar promoções") reduzem bloqueios e protegem a qualidade do número.</div>}
        </div>

        <div className="card">
          <h2>2. Público</h2>
          <div className="mini-title">Listas de transmissão (nenhuma = toda a base)</div>
          <div className="chips">
            {lists.length ? lists.map((l) => (
              <button type="button" key={l.id} className={listIds.includes(l.id) ? "chip sel" : "chip"}
                onClick={() => setListIds(listIds.includes(l.id) ? listIds.filter((x) => x !== l.id) : [...listIds, l.id])}>{l.name} ({l.members})</button>
            )) : <span className="muted small">Nenhuma lista. Crie em Contatos → Listas de transmissão.</span>}
          </div>
          <div className="mini-title">Etapas do funil (nenhuma = todas)</div>
          <div className="chips">
            {stages.map((s) => (
              <button type="button" key={s.id} className={stageIds.includes(s.id) ? "chip sel" : "chip"}
                onClick={() => setStageIds(stageIds.includes(s.id) ? stageIds.filter((x) => x !== s.id) : [...stageIds, s.id])}>{s.name}</button>
            ))}
          </div>
          <div className="mini-title">Etiquetas (nenhuma = todas)</div>
          <div className="chips">
            {allTags.length ? allTags.map((t) => (
              <button type="button" key={t} className={tags.includes(t) ? "chip sel" : "chip"}
                onClick={() => setTags(tags.includes(t) ? tags.filter((x) => x !== t) : [...tags, t])}>{t}</button>
            )) : <span className="muted small">Nenhuma etiqueta ainda.</span>}
          </div>
          <label className="switch">
            <input type="checkbox" checked={onlyOptIn} onChange={(e) => setOnlyOptIn(e.target.checked)} />
            <span>Só quem autorizou receber promoções (recomendado)</span>
          </label>
          <p className="muted small">Quem pediu para sair (respondeu SAIR/PARAR) nunca recebe.</p>
        </div>

        <div className="card">
          <h2>3. Envio</h2>
          <label className="mini">Nome da campanha<input value={name} placeholder="Ex.: Lançamento coleção verão" onChange={(e) => setName(e.target.value)} /></label>
          <div className="seg">
            <button type="button" className={when === "agora" ? "active" : ""} onClick={() => setWhen("agora")}>Enviar agora</button>
            <button type="button" className={when === "agendar" ? "active" : ""} onClick={() => setWhen("agendar")}>Agendar</button>
          </div>
          {when === "agendar" && <label className="mini">Data e hora<input type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} /></label>}
          {err && <div className="alert err">{err}</div>}
          <div className="row end"><button className="btn primary" disabled={busy || !tpl}>{busy ? "Processando…" : when === "agora" ? "Revisar e enviar" : "Agendar"}</button></div>
        </div>
      </div>

      <div className="stack sticky">
        <div className="card">
          <h2>Prévia</h2>
          <div className="phone-preview">
            {tpl ? (
              <div className="bubble in wide">
                {header?.format === "TEXT" && <div className="tpl-header">{(header.text ?? "").replace("{{1}}", headerVal.replace("{{nome}}", "Maria") || "Maria")}</div>}
                {header?.format === "IMAGE" && (headerVal ? <img src={headerVal} alt="" className="tpl-img" /> : <div className="tpl-img placeholder">imagem</div>)}
                <div className="text">{rendered}</div>
                {tpl.components.find((c: any) => c.type === "FOOTER") && <div className="tpl-footer">{tpl.components.find((c: any) => c.type === "FOOTER").text}</div>}
                {(tpl.components.find((c: any) => c.type === "BUTTONS")?.buttons ?? []).map((b: any, i: number) => <div key={i} className="tpl-btn">{b.text}</div>)}
              </div>
            ) : <p className="muted small center-text">Escolha um modelo para ver a prévia.</p>}
          </div>
        </div>
        <div className="card">
          <h2>Resumo</h2>
          {preview ? (
            <>
              <div className="kpis">
                <div className="kpi"><span>Vão receber</span><b>{preview.eligible}</b></div>
                <div className="kpi"><span>Custo estimado</span><b>{preview.est_cost != null ? brl(preview.est_cost) : "—"}</b></div>
              </div>
              <ul className="muted small plain">
                <li>{preview.total} contatos no filtro</li>
                {preview.excluded_opt_out > 0 && <li>{preview.excluded_opt_out} fora: pediram para sair</li>}
                {preview.excluded_no_opt_in > 0 && <li>{preview.excluded_no_opt_in} fora: sem consentimento registrado</li>}
                <li>Preço de referência: {brl(preview.price)} por mensagem de marketing entregue (tabela Meta Brasil). Utilidade custa bem menos.</li>
                <li>A Meta pode não entregar para quem já recebeu muitas promoções de outras empresas (limite por pessoa).</li>
              </ul>
            </>
          ) : <p className="muted small">Calculando…</p>}
        </div>
      </div>
    </form>
  );
}

/* ---------- Modelos ---------- */
function Templates({ numbers, templates, reload }: { numbers: BusinessNumber[]; templates: Template[]; reload: () => void }) {
  const wabas = [...new Map(numbers.map((n) => [n.waba_id, n])).values()];
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [f, setF] = useState({
    waba_id: wabas[0]?.waba_id ?? "", name: "", category: "MARKETING", language: "pt_BR", header_text: "",
    body: "Olá {{1}}! ", ex1: "Maria", footer: "Responda SAIR para não receber promoções", quick: "Parar promoções",
    url_text: "", url: "",
  });
  useEffect(() => { if (!f.waba_id && wabas[0]) setF({ ...f, waba_id: wabas[0].waba_id }); }, [numbers]);

  async function sync() {
    setBusy(true); setMsg(null);
    try { const r = await callFn("wa-admin", { action: "sync_templates" }); setMsg({ kind: "ok", text: `${r.synced} modelos sincronizados.` }); reload(); }
    catch (e) { setMsg({ kind: "err", text: (e as Error).message }); }
    setBusy(false);
  }

  async function create(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setMsg(null);
    try {
      const n = varCount(f.body);
      const r = await callFn("wa-admin", { action: "create_template", template: {
        waba_id: f.waba_id, name: f.name, category: f.category, language: f.language,
        header_text: f.header_text || undefined, body: f.body, body_examples: Array.from({ length: n }, (_, i) => i === 0 ? f.ex1 : `exemplo${i + 1}`),
        footer: f.footer || undefined, quick_replies: f.quick ? [f.quick] : [],
        url_button: f.url_text && f.url ? { text: f.url_text, url: f.url } : undefined,
      } });
      setMsg({ kind: "ok", text: `Modelo "${r.name}" enviado para análise da Meta (status: ${STATUS_LABEL[r.status] ?? r.status}). A aprovação costuma levar de minutos a 24h.` });
      reload();
    } catch (e2) { setMsg({ kind: "err", text: (e2 as Error).message }); }
    setBusy(false);
  }

  return (
    <div className="grid2">
      <div className="card table-card">
        <div className="row pad-x">
          <h2>Modelos da Meta</h2>
          <button className="btn" disabled={busy} onClick={sync}>{busy ? "…" : "Sincronizar"}</button>
        </div>
        {msg && <div className={`alert ${msg.kind} slim`}>{msg.text}</div>}
        <table className="table">
          <thead><tr><th>Nome</th><th>Categoria</th><th>Status</th><th>Texto</th></tr></thead>
          <tbody>
            {templates.map((t) => (
              <tr key={t.id}>
                <td><b>{t.name}</b><div className="muted small">{t.language}</div></td>
                <td>{CATEGORY_LABEL[t.category] ?? t.category}</td>
                <td><span className={`badge tpl-${t.status}`}>{STATUS_LABEL[t.status] ?? t.status}</span>{t.quality && t.quality !== "UNKNOWN" && <div className="muted small">qualidade {t.quality}</div>}</td>
                <td className="small clamp3">{bodyOf(t)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!templates.length && <p className="muted pad">Clique em Sincronizar para trazer os modelos da sua conta.</p>}
      </div>

      <form className="card" onSubmit={create}>
        <h2>Criar modelo</h2>
        <div className="grid-2">
          <label className="mini">Conta do WhatsApp
            <select value={f.waba_id} onChange={(e) => setF({ ...f, waba_id: e.target.value })}>
              {wabas.map((n) => <option key={n.waba_id} value={n.waba_id}>{n.verified_name ?? n.waba_id}</option>)}
            </select>
          </label>
          <label className="mini">Categoria
            <select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>
              <option value="MARKETING">Marketing (promoções, novidades)</option>
              <option value="UTILITY">Utilidade (pedido, entrega, cadastro)</option>
            </select>
          </label>
        </div>
        <label className="mini">Nome interno (sem espaços)<input required value={f.name} placeholder="colecao_verao_2027" onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
        <label className="mini">Título (opcional)<input value={f.header_text} maxLength={60} onChange={(e) => setF({ ...f, header_text: e.target.value })} /></label>
        <label className="mini">Texto da mensagem — use {"{{1}}"}, {"{{2}}"} para variáveis
          <textarea required rows={5} value={f.body} maxLength={1024} onChange={(e) => setF({ ...f, body: e.target.value })} />
        </label>
        {varCount(f.body) > 0 && <label className="mini">Exemplo para {"{{1}}"} (a Meta exige)<input value={f.ex1} onChange={(e) => setF({ ...f, ex1: e.target.value })} /></label>}
        <label className="mini">Rodapé<input value={f.footer} maxLength={60} onChange={(e) => setF({ ...f, footer: e.target.value })} /></label>
        <div className="grid-2">
          <label className="mini">Botão de resposta rápida<input value={f.quick} maxLength={25} onChange={(e) => setF({ ...f, quick: e.target.value })} /></label>
          <label className="mini">Botão de link: texto<input value={f.url_text} maxLength={25} placeholder="Ver coleção" onChange={(e) => setF({ ...f, url_text: e.target.value })} /></label>
        </div>
        {f.url_text && <label className="mini">Botão de link: URL<input value={f.url} placeholder="https://umabala.com.br" onChange={(e) => setF({ ...f, url: e.target.value })} /></label>}
        <p className="muted small">Boas práticas: diga quem está falando, ofereça algo útil, evite CAIXA ALTA e excesso de emojis, inclua forma de sair. O botão "Parar promoções" descadastra automaticamente quem tocar nele.</p>
        <div className="row end"><button className="btn primary" disabled={busy || !f.waba_id}>{busy ? "Enviando…" : "Enviar para aprovação"}</button></div>
      </form>
    </div>
  );
}
