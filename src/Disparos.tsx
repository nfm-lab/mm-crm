import { FormEvent, useEffect, useMemo, useState } from "react";
import Templates from "./TemplateEditor";
import { bodyOf, CATEGORY_LABEL, cleanParams, filledComponents, initParams, Template, TemplateBubble, TemplateParamsFields, TplParams, validateParams } from "./templates";
import { brl, BusinessNumber, callFn, Contact, ContactList, displayName, listContactLists, listNumbers, listStages, listTags, sb, Stage, takePresetAudience } from "./lib";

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
  const [params, setParams] = useState<TplParams>({ body: [] });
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
  useEffect(() => { setParams(initParams(tpl)); }, [tplId]);

  const audience = useMemo(() => ({ stage_ids: stageIds, tags, list_ids: listIds, only_opt_in: onlyOptIn }), [stageIds, tags, listIds, onlyOptIn]);
  useEffect(() => {
    const t = setTimeout(() => {
      callFn("campaign-run", { action: "preview", audience, category: tpl?.category ?? "MARKETING" }).then(setPreview).catch(() => setPreview(null));
    }, 300);
    return () => clearTimeout(t);
  }, [audience, tpl?.category]);

  async function create(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    if (!tpl) return setErr("Escolha um modelo aprovado.");
    const bad = validateParams(tpl, params);
    if (bad) return setErr(bad);
    if (!preview?.eligible) return setErr("O público está vazio.");
    if (when === "agendar" && !at) return setErr("Escolha a data e hora.");
    const cost = preview.est_cost != null ? ` Custo estimado: ${brl(preview.est_cost)}.` : "";
    if (!confirm(`${when === "agora" ? "Enviar agora" : "Agendar"} para ${preview.eligible} contatos?${cost}`)) return;
    setBusy(true);
    const { data: { user } } = await sb.auth.getUser();
    const { data, error } = await sb.from("campaigns").insert({
      name: name.trim() || `${tpl.name} ${new Date().toLocaleDateString("pt-BR")}`,
      phone_number_id: phone, template_id: tpl.id, template_name: tpl.name, language: tpl.language, category: tpl.category,
      params: cleanParams(tpl, params), audience, status: when === "agendar" ? "scheduled" : "draft",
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
          <TemplateParamsFields tpl={tpl} value={params} onChange={setParams} onError={setErr} />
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
              <TemplateBubble components={filledComponents(tpl, params)} mediaUrl={params.header?.link} location={params.header} />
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
