import { FormEvent, useEffect, useState } from "react";
import { BusinessNumber, callFn, formatPhone, listTags, sb, Tag } from "./lib";

type Template = { id: string; waba_id: string; name: string; language: string; category: string; status: string; components: any[] };
export type SeqStep = {
  delay_hours: number; kind: "template" | "text"; text?: string;
  template_name?: string; language?: string; category?: string;
  params?: { header?: { type: "image" | "text"; link?: string; text?: string }; body?: string[] };
};
export type Sequence = {
  id: string; name: string; active: boolean; phone_number_id: string | null; stop_on_reply: boolean; steps: SeqStep[];
  created_at: string;
};
type Enrollment = {
  id: string; sequence_id: string; wa_id: string; step: number; next_at: string; status: "active" | "done" | "stopped";
  stop_reason: string | null; last_error: string | null; source: string | null; enrolled_at: string; last_sent_at: string | null;
};

const bodyOf = (t?: Template | null) => t?.components?.find((c: any) => c.type === "BODY")?.text ?? "";
const headerOf = (t?: Template | null) => t?.components?.find((c: any) => c.type === "HEADER");
const varCount = (text: string) => new Set(text.match(/\{\{\d+\}\}/g) ?? []).size;
const when = (h: number) => (h >= 24 && h % 24 === 0 ? `${h / 24} dia${h === 24 ? "" : "s"}` : `${h} h`);
const STATUS: Record<Enrollment["status"], string> = { active: "na fila", done: "concluiu", stopped: "parou" };
const dt = (iso: string | null) => (iso ? new Date(iso).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" }) : "—");

export const listSequences = () => sb.from("sequences").select("id, name, active").order("name")
  .then(({ data }) => (data ?? []) as Pick<Sequence, "id" | "name" | "active">[]);

/** Sequências do WhatsApp: mensagens programadas (modelos aprovados) para quem entra por etiqueta, pelo painel ou por um fluxo. */
export default function Sequencias({ numbers }: { numbers: BusinessNumber[] }) {
  const [seqs, setSeqs] = useState<Sequence[]>([]);
  const [counts, setCounts] = useState<Record<string, Record<string, number>>>({});
  const [templates, setTemplates] = useState<Template[]>([]);
  const [tags, setTags] = useState<Tag[]>([]);
  const [editing, setEditing] = useState<Partial<Sequence> | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const load = async () => {
    const { data, error } = await sb.from("sequences").select("*").order("created_at", { ascending: false });
    if (error) return setErr(error.message);
    setSeqs((data ?? []) as Sequence[]);
    const { data: en } = await sb.from("sequence_enrollments").select("sequence_id, status").limit(20000);
    const c: Record<string, Record<string, number>> = {};
    for (const e of en ?? []) { c[e.sequence_id] ??= {}; c[e.sequence_id][e.status] = (c[e.sequence_id][e.status] ?? 0) + 1; }
    setCounts(c);
  };
  useEffect(() => {
    load();
    sb.from("wa_templates").select("*").eq("status", "APPROVED").order("name").then(({ data }) => setTemplates((data ?? []) as Template[]));
    listTags().then(setTags);
  }, []);

  async function toggle(s: Sequence) {
    if (!s.active && !confirm(`Ligar a sequência "${s.name}"? As mensagens passam a ser enviadas automaticamente (modelos de marketing são cobrados pela Meta).`)) return;
    const { error } = await sb.from("sequences").update({ active: !s.active, updated_at: new Date().toISOString() }).eq("id", s.id);
    if (error) setErr(error.message); else load();
  }
  async function remove(s: Sequence) {
    if (!confirm(`Excluir a sequência "${s.name}"? Quem está na fila deixa de receber.`)) return;
    const { error } = await sb.from("sequences").delete().eq("id", s.id);
    if (error) setErr(error.message); else load();
  }
  async function runNow() {
    setMsg(null); setErr(null);
    try {
      const r = await callFn("sequence-run", { action: "run_now" });
      setMsg(`Processado: ${r.sent} enviada(s), ${r.skipped} pulada(s), ${r.stopped} parada(s), ${r.failed} com erro.`);
      load();
    } catch (e) { setErr((e as Error).message); }
  }
  const numberLabel = (id: string | null) => {
    if (!id) return "1º número ativo";
    const n = numbers.find((x) => x.phone_number_id === id);
    return n?.label || n?.verified_name || n?.display_phone_number || id;
  };

  return (
    <div className="grid2 top-gap">
      <div className="stack">
        <div className="row">
          <h2>Sequências do WhatsApp</h2>
          <button className="btn primary" onClick={() => setEditing({ name: "", active: false, stop_on_reply: true, phone_number_id: null,
            steps: [{ delay_hours: 0, kind: "template", params: { body: [] } }] })}>+ Nova sequência</button>
        </div>
        {err && <div className="alert err slim">{err}</div>}
        {msg && <div className="alert ok slim">{msg}</div>}
        {!seqs.length && <div className="card muted">Nenhuma sequência ainda.</div>}
        {seqs.map((s) => {
          const c = counts[s.id] ?? {};
          return (
            <div key={s.id} className={`card${s.active ? "" : " inactive"}`}>
              <div className="row">
                <div className="grow">
                  <b>{s.name}</b>
                  <div className="muted small">{numberLabel(s.phone_number_id)} · {s.steps.length} mensage{s.steps.length === 1 ? "m" : "ns"}
                    {" · "}{s.steps.map((x, i) => `${i === 0 ? "" : "+"}${when(Number(x.delay_hours) || 0)}`).join(" → ")}
                    {s.stop_on_reply && " · para quando a pessoa responde"}</div>
                  <div className="chips top-gap">
                    <span className="chip green">{c.active ?? 0} na fila</span>
                    <span className="chip">{c.done ?? 0} concluíram</span>
                    <span className="chip">{c.stopped ?? 0} pararam</span>
                  </div>
                </div>
                <label className="row start small"><input type="checkbox" checked={s.active} onChange={() => toggle(s)} /> Ligada</label>
              </div>
              <div className="row end top-gap">
                <button className="btn small-btn" onClick={() => setOpenId(openId === s.id ? null : s.id)}>{openId === s.id ? "Fechar" : "Inscritos"}</button>
                <button className="btn small-btn" onClick={() => setEditing(s)}>Editar</button>
                <button className="btn small-btn danger" onClick={() => remove(s)}>Excluir</button>
              </div>
              {openId === s.id && <Enrollments seq={s} tags={tags} onChange={load} />}
            </div>
          );
        })}
      </div>
      <div className="stack">
        <div className="card">
          <h2>Como funciona</h2>
          <ul className="plain small muted">
            <li>Uma sequência manda mensagens programadas (ex.: na hora, depois de 1 dia, depois de 3 dias) para cada contato inscrito.</li>
            <li><b>Quem entra</b>: por etiqueta (botão “Inscritos”) ou por uma resposta pronta (em “Mais opções” da mensagem → “Inscrever na sequência”).
              No Direct, só quem já informou o WhatsApp.</li>
            <li><b>Modelo aprovado</b>: funciona a qualquer momento. Modelos de <b>marketing</b> só vão para quem aceitou receber promoções
              (opt-in) e são cobrados pela Meta (cerca de R$ 0,32 por entregue).</li>
            <li><b>Texto livre</b>: só vai se o cliente escreveu nas últimas 24 h; fora disso a mensagem é pulada.</li>
            <li>Quem pede para sair (SAIR, PARAR…) sai de todas as sequências. Com “parar quando responder”, quem responde também sai
              (para a equipe ou o bot continuarem a conversa).</li>
            <li>O envio roda sozinho a cada 5 minutos. <button type="button" className="link" onClick={runNow}>Enviar os vencidos agora</button></li>
          </ul>
        </div>
      </div>
      {editing && <SeqEditor seq={editing} numbers={numbers} templates={templates} onClose={() => setEditing(null)}
        onSaved={() => { setEditing(null); load(); }} />}
    </div>
  );
}

function Enrollments({ seq, tags, onChange }: { seq: Sequence; tags: Tag[]; onChange: () => void }) {
  const [rows, setRows] = useState<Enrollment[]>([]);
  const [names, setNames] = useState<Record<string, string>>({});
  const [tag, setTag] = useState("");
  const [phones, setPhones] = useState("");
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const load = async () => {
    const { data } = await sb.from("sequence_enrollments").select("*").eq("sequence_id", seq.id).order("enrolled_at", { ascending: false }).limit(100);
    const r = (data ?? []) as Enrollment[];
    setRows(r);
    if (r.length) {
      const { data: cs } = await sb.from("wa_contacts").select("wa_id, customer_name, name, saved_name").in("wa_id", [...new Set(r.map((x) => x.wa_id))]);
      setNames(Object.fromEntries((cs ?? []).map((c) => [c.wa_id, c.customer_name || c.saved_name || c.name || ""])));
    }
  };
  useEffect(() => { load(); }, [seq.id]);

  async function enroll(e: FormEvent) {
    e.preventDefault();
    setMsg(null);
    const ids = phones.split(/[\s,;]+/).map((p) => p.replace(/\D/g, "")).filter((p) => p.length >= 10);
    if (!tag && !ids.length) return setMsg({ kind: "err", text: "Escolha uma etiqueta ou informe números." });
    const { data, error } = await sb.rpc("sequence_enroll", { p_seq: seq.id, p_tag: tag || null, p_wa_ids: ids.length ? ids : null });
    if (error) return setMsg({ kind: "err", text: error.message });
    setMsg({ kind: "ok", text: `${data} contato(s) inscrito(s). Quem já estava na fila ou saiu do marketing ficou de fora.${seq.active ? "" : " A sequência está desligada: ligue para começar a enviar."}` });
    setTag(""); setPhones(""); load(); onChange();
  }
  async function stop(r: Enrollment) {
    const { error } = await sb.from("sequence_enrollments").update({ status: "stopped", stop_reason: "parado no painel", updated_at: new Date().toISOString() }).eq("id", r.id);
    if (error) setMsg({ kind: "err", text: error.message }); else { load(); onChange(); }
  }

  return (
    <div className="top-gap" style={{ borderTop: "1px dashed var(--line)", paddingTop: 8 }}>
      <form className="row start wrap" onSubmit={enroll}>
        <select value={tag} onChange={(e) => setTag(e.target.value)}>
          <option value="">Inscrever por etiqueta…</option>
          {tags.map((t) => <option key={t.name} value={t.name}>{t.name}</option>)}
        </select>
        <input value={phones} placeholder="ou números (5511999998888, …)" onChange={(e) => setPhones(e.target.value)} />
        <button className="btn small-btn primary">Inscrever</button>
      </form>
      {msg && <div className={`alert ${msg.kind} slim`}>{msg.text}</div>}
      {!rows.length ? <p className="muted small">Ninguém inscrito ainda.</p> : (
        <table className="table static small top-gap">
          <thead><tr><th>Contato</th><th>Situação</th><th>Próxima</th><th></th></tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.id}>
              <td>{names[r.wa_id] || formatPhone(r.wa_id)}<div className="muted">{r.source ?? ""}</div></td>
              <td>{STATUS[r.status]}{r.status === "active" ? ` · msg ${r.step + 1}/${seq.steps.length}` : ""}
                {(r.stop_reason || r.last_error) && <div className="muted">{r.stop_reason || r.last_error}</div>}</td>
              <td>{r.status === "active" ? dt(r.next_at) : dt(r.last_sent_at)}</td>
              <td>{r.status === "active" && <button type="button" className="btn small-btn" onClick={() => stop(r)}>Parar</button>}</td>
            </tr>
          ))}</tbody>
        </table>
      )}
    </div>
  );
}

function SeqEditor({ seq, numbers, templates, onClose, onSaved }: {
  seq: Partial<Sequence>; numbers: BusinessNumber[]; templates: Template[]; onClose: () => void; onSaved: () => void;
}) {
  const [s, setS] = useState<Partial<Sequence>>({ ...seq, steps: (seq.steps ?? []).map((x) => ({ ...x, params: { ...(x.params ?? {}), body: [...(x.params?.body ?? [])] } })) });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const steps = s.steps ?? [];
  const phone = s.phone_number_id || numbers.find((n) => n.active)?.phone_number_id || numbers[0]?.phone_number_id;
  const waba = numbers.find((n) => n.phone_number_id === phone)?.waba_id;
  const usable = templates.filter((t) => (!waba || t.waba_id === waba) && t.category !== "AUTHENTICATION");
  const setStep = (i: number, p: Partial<SeqStep>) => setS({ ...s, steps: steps.map((x, j) => (j === i ? { ...x, ...p } : x)) });
  const tplOf = (x: SeqStep) => usable.find((t) => t.name === x.template_name && t.language === x.language) ?? null;

  function pickTemplate(i: number, id: string) {
    const t = usable.find((x) => x.id === id);
    if (!t) return setStep(i, { template_name: undefined, language: undefined, category: undefined, params: { body: [] } });
    const n = varCount(bodyOf(t));
    setStep(i, { template_name: t.name, language: t.language, category: t.category,
      params: { body: Array.from({ length: n }, (_, k) => (k === 0 ? "{{nome}}" : "")) } });
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    if (!s.name?.trim()) return setErr("Dê um nome para a sequência.");
    if (!steps.length) return setErr("Adicione pelo menos uma mensagem.");
    for (const [i, x] of steps.entries()) {
      const n = `Mensagem ${i + 1}`;
      if (!(Number(x.delay_hours) >= 0)) return setErr(`${n}: tempo de espera inválido.`);
      if (x.kind === "text") { if (!x.text?.trim()) return setErr(`${n}: escreva o texto.`); continue; }
      const t = tplOf(x);
      if (!t) return setErr(`${n}: escolha um modelo aprovado.`);
      if ((x.params?.body ?? []).some((v) => !v.trim())) return setErr(`${n}: preencha as variáveis do modelo.`);
      const h = headerOf(t);
      if (h?.format === "IMAGE" && !/^https:\/\//.test(x.params?.header?.link ?? "")) return setErr(`${n}: informe o link (https) da imagem do cabeçalho.`);
    }
    const clean = steps.map((x): SeqStep => {
      const base = { delay_hours: Math.max(Number(x.delay_hours) || 0, 0), kind: x.kind };
      if (x.kind === "text") return { ...base, text: x.text!.trim() };
      const h = headerOf(tplOf(x));
      const params: SeqStep["params"] = { body: x.params?.body ?? [] };
      if (h?.format === "IMAGE") params.header = { type: "image", link: x.params?.header?.link };
      if (h?.format === "TEXT" && /\{\{1\}\}/.test(h.text ?? "")) params.header = { type: "text", text: x.params?.header?.text || "{{nome}}" };
      return { ...base, template_name: x.template_name, language: x.language, category: x.category, params };
    });
    setBusy(true);
    const { data: { user } } = await sb.auth.getUser();
    const row = { name: s.name.trim(), phone_number_id: s.phone_number_id || null, stop_on_reply: !!s.stop_on_reply, steps: clean,
      updated_at: new Date().toISOString() };
    const res = s.id ? await sb.from("sequences").update(row).eq("id", s.id)
      : await sb.from("sequences").insert({ ...row, active: false, created_by: user?.email });
    setBusy(false);
    if (res.error) return setErr(res.error.message);
    onSaved();
  }

  return (
    <div className="modal-bg" onClick={onClose}>
      <form className="card modal" style={{ width: "min(720px, 100%)" }} onClick={(e) => e.stopPropagation()} onSubmit={save}>
        <div className="row">
          <h2>{s.id ? "Editar sequência" : "Nova sequência"}</h2>
          <button type="button" className="icon" onClick={onClose} title="Fechar">✕</button>
        </div>
        <div className="stack tight">
          <label>Nome<input value={s.name ?? ""} placeholder="ex.: Boas-vindas atacado (3 dias)" onChange={(e) => setS({ ...s, name: e.target.value })} /></label>
          <label>Número que envia
            <select value={s.phone_number_id ?? ""} onChange={(e) => setS({ ...s, phone_number_id: e.target.value || null })}>
              <option value="">1º número ativo</option>
              {numbers.map((n) => <option key={n.phone_number_id} value={n.phone_number_id}>{n.label || n.verified_name || n.display_phone_number}</option>)}
            </select>
          </label>
          <label className="row start small"><input type="checkbox" checked={!!s.stop_on_reply} onChange={(e) => setS({ ...s, stop_on_reply: e.target.checked })} />
            Parar quando a pessoa responder</label>
          {!usable.length && <div className="alert err slim small">Este número ainda não tem modelo aprovado. Crie um em Disparos → Modelos
            (a Meta leva de minutos a 1 dia para aprovar). Até lá, só dá para usar texto livre (dentro de 24 h).</div>}

          {steps.map((x, i) => {
            const t = x.kind === "template" ? tplOf(x) : null;
            const h = headerOf(t);
            return (
              <div key={i} className="card" style={{ background: "var(--bg)" }}>
                <div className="row">
                  <b>Mensagem {i + 1}</b>
                  <button type="button" className="icon" title="Remover" disabled={steps.length === 1}
                    onClick={() => setS({ ...s, steps: steps.filter((_, j) => j !== i) })}>🗑</button>
                </div>
                <div className="grid-2">
                  <label>{i === 0 ? "Esperar depois da inscrição (horas)" : "Esperar depois da anterior (horas)"}
                    <input type="number" min={0} step={1} value={x.delay_hours} onChange={(e) => setStep(i, { delay_hours: Number(e.target.value) })} />
                    <span className="muted small">{when(Number(x.delay_hours) || 0)}{i === 0 && !Number(x.delay_hours) ? " (na hora, no próximo ciclo de até 5 min)" : ""}</span>
                  </label>
                  <label>Tipo
                    <select value={x.kind} onChange={(e) => setStep(i, { kind: e.target.value as SeqStep["kind"] })}>
                      <option value="template">Modelo aprovado</option>
                      <option value="text">Texto livre (só dentro de 24 h)</option>
                    </select>
                  </label>
                </div>
                {x.kind === "text" ? (
                  <textarea rows={3} value={x.text ?? ""} placeholder="Oi {{nome}}! …" onChange={(e) => setStep(i, { text: e.target.value })} />
                ) : <>
                  <select value={t?.id ?? ""} onChange={(e) => pickTemplate(i, e.target.value)}>
                    <option value="">Escolha o modelo…</option>
                    {usable.map((m) => <option key={m.id} value={m.id}>{m.name} ({m.language}) · {m.category === "MARKETING" ? "marketing" : "utilidade"}</option>)}
                  </select>
                  {t && <div className="muted small" style={{ whiteSpace: "pre-wrap" }}>{bodyOf(t)}</div>}
                  {h?.format === "IMAGE" && <label className="mini">Link da imagem do cabeçalho (https://…)
                    <input value={x.params?.header?.link ?? ""} onChange={(e) => setStep(i, { params: { ...x.params, header: { type: "image", link: e.target.value } } })} /></label>}
                  {h?.format === "TEXT" && /\{\{1\}\}/.test(h.text ?? "") && <label className="mini">Variável do título
                    <input value={x.params?.header?.text ?? ""} placeholder="{{nome}}" onChange={(e) => setStep(i, { params: { ...x.params, header: { type: "text", text: e.target.value } } })} /></label>}
                  {(x.params?.body ?? []).map((v, k) => (
                    <label key={k} className="mini">{`{{${k + 1}}}`}
                      <input value={v} placeholder="{{nome}}, {{empresa}}, {{cidade}} ou texto fixo"
                        onChange={(e) => setStep(i, { params: { ...x.params, body: (x.params?.body ?? []).map((b, j) => (j === k ? e.target.value : b)) } })} />
                    </label>
                  ))}
                  {t?.category === "MARKETING" && <span className="muted small">Marketing: só vai para quem aceitou receber promoções.</span>}
                </>}
              </div>
            );
          })}
          <button type="button" className="btn add-step" onClick={() => setS({ ...s, steps: [...steps, { delay_hours: 24, kind: "template", params: { body: [] } }] })}>
            + Adicionar mensagem</button>
          <span className="muted small">Variáveis: {"{{nome}}"} (primeiro nome), {"{{nome_completo}}"}, {"{{empresa}}"} (@ da loja), {"{{cidade}}"}.</span>
        </div>
        {err && <div className="alert err slim">{err}</div>}
        <div className="row end top-gap">
          <button type="button" className="btn" onClick={onClose}>Cancelar</button>
          <button className="btn primary" disabled={busy}>{busy ? "Salvando…" : "Salvar"}</button>
        </div>
      </form>
    </div>
  );
}
