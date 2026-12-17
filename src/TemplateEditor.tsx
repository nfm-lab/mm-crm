import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import EmojiPicker, { insertAtCursor, wrapSelection } from "./EmojiPicker";
import { BusinessNumber, callFn } from "./lib";
import { bodyOf, CATEGORY_LABEL, LANGUAGES, MEDIA_ACCEPT, Template, TemplateBubble, uploadPublic } from "./templates";

type HeaderFormat = "NONE" | "TEXT" | "IMAGE" | "VIDEO" | "DOCUMENT" | "LOCATION";
type BtnType = "QUICK_REPLY" | "URL" | "PHONE_NUMBER" | "COPY_CODE";
type Btn = { type: BtnType; text: string; url?: string; dynamic?: boolean; example?: string; phone?: string };
type Form = {
  waba_id: string; name: string; category: "MARKETING" | "UTILITY"; language: string;
  header_format: HeaderFormat; header_text: string; header_example: string; media_url: string;
  body: string; samples: string[]; footer: string; buttons: Btn[];
  ttl_on: boolean; ttl_hours: number;
};

const STATUS_LABEL: Record<string, string> = { APPROVED: "aprovado", PENDING: "em análise", REJECTED: "rejeitado", PAUSED: "pausado", DISABLED: "desativado", IN_APPEAL: "em recurso", DELETED: "excluído" };
const HEADER_LABEL: Record<HeaderFormat, string> = { NONE: "Nenhum", TEXT: "Texto", IMAGE: "Imagem", VIDEO: "Vídeo", DOCUMENT: "Documento", LOCATION: "Localização" };
const BTN_LABEL: Record<BtnType, string> = { QUICK_REPLY: "Resposta rápida", URL: "Abrir link", PHONE_NUMBER: "Ligar", COPY_CODE: "Copiar código" };
const BTN_MAX: Record<BtnType, number> = { QUICK_REPLY: 10, URL: 2, PHONE_NUMBER: 1, COPY_CODE: 1 };
/** Período de validade (TTL): se a Meta não conseguir entregar nesse prazo, a mensagem é descartada (e não é cobrada). */
const TTL_OPTIONS: Record<Form["category"], number[]> = { MARKETING: [12, 24, 48, 72, 168, 336, 720], UTILITY: [1, 2, 3, 6, 12] };
const ttlLabel = (h: number) => (h >= 24 ? `${h / 24} dia${h === 24 ? "" : "s"}` : `${h} hora${h === 1 ? "" : "s"}`);
const LIMIT = { body: 1024, header: 60, footer: 60, button: 25, buttons: 10 };

const EMPTY = (waba_id = ""): Form => ({
  waba_id, name: "", category: "MARKETING", language: "pt_BR", header_format: "NONE", header_text: "", header_example: "", media_url: "",
  body: "Olá {{1}}! Temos novidades para você. ", samples: ["Maria"], footer: "Responda SAIR para não receber promoções", buttons: [{ type: "QUICK_REPLY", text: "Parar promoções" }],
  ttl_on: false, ttl_hours: 12,
});

/** Nome aceito pela Meta: minúsculas, números e _. */
export const normalizeName = (s: string) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9_]+/g, "_").replace(/_+/g, "_").slice(0, 512);
const varsIn = (s: string) => (s.match(/\{\{\s*(\d+)\s*\}\}/g) ?? []).map((v) => Number(v.replace(/\D/g, "")));
const EMOJI = /\p{Extended_Pictographic}/u;
const isUrl = (u: string) => /^https?:\/\/[^\s/$.?#][^\s]*\.[^\s]+$/i.test(u.trim());

/** Regras da Meta para modelos, com mensagens claras. errors bloqueiam o envio; tips são recomendações. */
export function checkTemplate(f: Form): { errors: string[]; tips: string[] } {
  const errors: string[] = [];
  const tips: string[] = [];
  const body = f.body;
  if (!f.name) errors.push("Dê um nome ao modelo (só letras minúsculas, números e _).");
  if (!body.trim()) errors.push("Escreva o texto da mensagem.");
  if (body.length > LIMIT.body) errors.push(`O texto passou de ${LIMIT.body} caracteres (${body.length}).`);

  // variáveis do corpo
  const raw = body.match(/\{\{[^}]*\}\}|\{\{|\}\}/g) ?? [];
  if (raw.some((v) => !/^\{\{\s*\d+\s*\}\}$/.test(v)))
    errors.push("Variáveis precisam ser números entre chaves duplas: {{1}}, {{2}}… (os campos do CRM, como {{nome}}, são escolhidos na hora do disparo).");
  const nums = varsIn(body);
  const uniq = [...new Set(nums)].sort((a, b) => a - b);
  const missing = uniq.length ? Array.from({ length: uniq[uniq.length - 1] }, (_, i) => i + 1).filter((n) => !uniq.includes(n)) : [];
  if (missing.length) errors.push(`As variáveis precisam ser sequenciais, começando em {{1}}. Falta: ${missing.map((n) => `{{${n}}}`).join(", ")}.`);
  if (nums.length !== uniq.length) errors.push("Cada variável só pode aparecer uma vez no texto. Para repetir a informação, crie outra variável.");
  const trimmed = body.trim();
  if (/^\{\{\s*\d+\s*\}\}/.test(trimmed) || /\{\{\s*\d+\s*\}\}$/.test(trimmed))
    errors.push("As variáveis não podem estar no início nem no fim do texto. Escreva algo antes e depois (um ponto final já resolve no fim).");
  if (/\}\}\s*\{\{/.test(body)) errors.push("Duas variáveis não podem ficar coladas: coloque texto entre elas.");
  const words = trimmed.replace(/\{\{\s*\d+\s*\}\}/g, " ").split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
  if (uniq.length && words < uniq.length * 3 + 1)
    errors.push(`Este modelo tem muitas variáveis para a extensão do texto (${uniq.length} variável${uniq.length > 1 ? "eis" : ""} e ${words} palavra${words === 1 ? "" : "s"} fixa${words === 1 ? "" : "s"}). Escreva mais texto fixo ou use menos variáveis.`);
  uniq.forEach((n, i) => {
    const s = f.samples[i] ?? "";
    if (!s.trim()) errors.push(`Escreva uma amostra para {{${n}}} (a Meta usa as amostras para analisar o modelo).`);
    else if (/[\n\t]|\s{4,}/.test(s)) errors.push(`A amostra de {{${n}}} não pode ter quebra de linha, tabulação ou 4 espaços seguidos.`);
  });
  if (/\n{3,}/.test(body)) tips.push("Evite mais de uma linha em branco seguida: a Meta pode recusar.");

  // cabeçalho
  if (f.header_format === "TEXT") {
    const h = f.header_text;
    if (!h.trim()) errors.push("Escreva o texto do cabeçalho ou escolha \"Nenhum\".");
    if (h.length > LIMIT.header) errors.push(`O cabeçalho passou de ${LIMIT.header} caracteres.`);
    if (/\n/.test(h)) errors.push("O cabeçalho não pode ter quebra de linha.");
    if (EMOJI.test(h)) errors.push("O cabeçalho de texto não aceita emoji.");
    if (/[*_~`]/.test(h)) errors.push("O cabeçalho não aceita formatação (*, _, ~, `).");
    const hv = varsIn(h);
    if (hv.length > 1 || hv.some((n) => n !== 1)) errors.push("O cabeçalho aceita no máximo 1 variável, e ela deve ser {{1}}.");
    if (hv.length === 1 && !f.header_example.trim()) errors.push("Escreva a amostra da variável do cabeçalho.");
  }
  if (["IMAGE", "VIDEO", "DOCUMENT"].includes(f.header_format) && !/^https:\/\//i.test(f.media_url))
    errors.push(`Envie ${f.header_format === "IMAGE" ? "a imagem" : f.header_format === "VIDEO" ? "o vídeo" : "o documento"} de exemplo do cabeçalho (a Meta exige um exemplo).`);

  // rodapé
  if (f.footer.length > LIMIT.footer) errors.push(`O rodapé passou de ${LIMIT.footer} caracteres.`);
  if (/\{\{/.test(f.footer)) errors.push("O rodapé não aceita variáveis.");

  // botões
  if (f.buttons.length > LIMIT.buttons) errors.push(`No máximo ${LIMIT.buttons} botões.`);
  for (const t of Object.keys(BTN_MAX) as BtnType[]) {
    const c = f.buttons.filter((b) => b.type === t).length;
    if (c > BTN_MAX[t]) errors.push(`No máximo ${BTN_MAX[t]} botão${BTN_MAX[t] > 1 ? "ões" : ""} do tipo "${BTN_LABEL[t]}".`);
  }
  const texts = f.buttons.filter((b) => b.type !== "COPY_CODE").map((b) => b.text.trim().toLowerCase());
  if (new Set(texts).size !== texts.length) errors.push("Os botões precisam ter textos diferentes.");
  f.buttons.forEach((b, i) => {
    const n = `Botão ${i + 1}`;
    if (b.type !== "COPY_CODE" && !b.text.trim()) errors.push(`${n}: escreva o texto do botão.`);
    if (b.text.length > LIMIT.button) errors.push(`${n}: o texto pode ter até ${LIMIT.button} caracteres.`);
    if (b.type === "URL") {
      if (!isUrl(b.url ?? "")) errors.push(`${n}: informe um link válido começando com https://.`);
      else if (/\{\{/.test(b.url ?? "")) errors.push(`${n}: não escreva {{1}} no link; marque "Final do link muda em cada envio".`);
      if (b.dynamic && !b.example?.trim()) errors.push(`${n}: escreva um exemplo do final do link.`);
    }
    if (b.type === "PHONE_NUMBER" && !/^\+\d{10,15}$/.test((b.phone ?? "").replace(/[\s()-]/g, "")))
      errors.push(`${n}: informe o telefone com + e DDI (ex.: +5511999998888).`);
    if (b.type === "COPY_CODE") {
      if (f.category !== "MARKETING") errors.push(`${n}: "Copiar código" só existe em modelos de marketing.`);
      if (!b.example?.trim()) errors.push(`${n}: escreva um código de exemplo.`);
      else if (b.example.length > 15) errors.push(`${n}: o código pode ter até 15 caracteres.`);
    }
  });

  // recomendações
  if (f.category === "MARKETING" && !/sair|parar|descadastr|stop/i.test(body + f.footer + f.buttons.map((b) => b.text).join(" ")))
    tips.push("Inclua uma forma de sair (\"Responda SAIR…\" ou botão \"Parar promoções\"): reduz bloqueios e protege a qualidade do número.");
  if ((body.match(/\p{Extended_Pictographic}/gu) ?? []).length > 10) tips.push("Muitos emojis deixam a mensagem com cara de spam.");
  if ((body.match(/\b[A-ZÀ-Ú]{5,}\b/g) ?? []).length > 3) tips.push("Evite CAIXA ALTA: parece grito e a Meta pode classificar como spam.");
  if (f.category === "UTILITY" && /promo|desconto|oferta|cupom|liquida/i.test(body)) tips.push("Texto com promoção costuma ser reclassificado como Marketing pela Meta.");
  if (f.ttl_on && !TTL_OPTIONS[f.category].includes(f.ttl_hours)) errors.push("Escolha um período de validade da lista.");
  return { errors, tips };
}

/** Converte o formulário para o formato do wa-admin (create_template). Respostas rápidas ficam juntas no início (regra da Meta). */
function toPayload(f: Form) {
  const nVars = [...new Set(varsIn(f.body))].length;
  const sorted = [...f.buttons.filter((b) => b.type === "QUICK_REPLY"), ...f.buttons.filter((b) => b.type !== "QUICK_REPLY")];
  return {
    waba_id: f.waba_id, name: f.name, category: f.category, language: f.language,
    header: f.header_format === "NONE" ? undefined : {
      format: f.header_format, text: f.header_format === "TEXT" ? f.header_text : undefined,
      example: f.header_format === "TEXT" && /\{\{1\}\}/.test(f.header_text) ? f.header_example : undefined,
      media_url: ["IMAGE", "VIDEO", "DOCUMENT"].includes(f.header_format) ? f.media_url : undefined,
    },
    body: f.body.trim(), body_examples: f.samples.slice(0, nVars),
    message_send_ttl_seconds: f.ttl_on ? f.ttl_hours * 3600 : undefined,
    footer: f.footer.trim() || undefined,
    buttons: sorted.map((b) => b.type === "QUICK_REPLY" ? { type: b.type, text: b.text.trim() }
      : b.type === "URL" ? { type: b.type, text: b.text.trim(), url: b.url!.trim() + (b.dynamic ? "{{1}}" : ""), example: b.dynamic ? b.url!.trim() + b.example!.trim() : undefined }
      : b.type === "PHONE_NUMBER" ? { type: b.type, text: b.text.trim(), phone_number: b.phone!.replace(/[\s()-]/g, "") }
      : { type: b.type, example: b.example!.trim() }),
  };
}

/** Componentes para a prévia (variáveis trocadas pelas amostras). */
function previewComponents(f: Form) {
  const sample = (s: string, arr: string[]) => s.replace(/\{\{\s*(\d+)\s*\}\}/g, (m, n) => arr[Number(n) - 1]?.trim() || m);
  const c: any[] = [];
  if (f.header_format === "TEXT") c.push({ type: "HEADER", format: "TEXT", text: sample(f.header_text, [f.header_example]) });
  else if (f.header_format !== "NONE") c.push({ type: "HEADER", format: f.header_format });
  c.push({ type: "BODY", text: sample(f.body, f.samples) });
  if (f.footer.trim()) c.push({ type: "FOOTER", text: f.footer });
  if (f.buttons.length) c.push({ type: "BUTTONS", buttons: f.buttons.map((b) => ({ type: b.type, text: b.type === "COPY_CODE" ? "Copiar código" : b.text })) });
  return c;
}

/** Modelo existente → formulário (para "Usar como base"). */
function fromTemplate(t: Template): Form {
  const h = t.components.find((c: any) => c.type === "HEADER");
  const body = bodyOf(t);
  const btns: any[] = t.components.find((c: any) => c.type === "BUTTONS")?.buttons ?? [];
  const ex: string[] = t.components.find((c: any) => c.type === "BODY")?.example?.body_text?.[0] ?? [];
  return {
    waba_id: t.waba_id, name: `${t.name}_v2`.slice(0, 512), category: t.category === "UTILITY" ? "UTILITY" : "MARKETING", language: t.language,
    header_format: (h?.format ?? "NONE") as HeaderFormat, header_text: h?.format === "TEXT" ? h.text ?? "" : "",
    header_example: h?.example?.header_text?.[0] ?? "", media_url: "",
    body, samples: ex.length ? ex : Array.from({ length: varsIn(body).length }, () => ""),
    footer: t.components.find((c: any) => c.type === "FOOTER")?.text ?? "",
    buttons: btns.map((b) => {
      if (b.type === "URL") { const dyn = /\{\{1\}\}$/.test(b.url ?? ""); return { type: "URL", text: b.text, url: (b.url ?? "").replace(/\{\{1\}\}$/, ""), dynamic: dyn, example: "" }; }
      if (b.type === "PHONE_NUMBER") return { type: "PHONE_NUMBER", text: b.text, phone: b.phone_number };
      if (b.type === "COPY_CODE") return { type: "COPY_CODE", text: "", example: "" };
      return { type: "QUICK_REPLY", text: b.text };
    }) as Btn[],
    ttl_on: false, ttl_hours: 12,
  };
}

export default function Templates({ numbers, templates, reload }: { numbers: BusinessNumber[]; templates: Template[]; reload: () => void }) {
  const wabas = [...new Map(numbers.map((n) => [n.waba_id, n])).values()];
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [f, setF] = useState<Form>(() => EMPTY(wabas[0]?.waba_id));
  const [touched, setTouched] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [filter, setFilter] = useState("");
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => { if (!f.waba_id && wabas[0]) setF((x) => ({ ...x, waba_id: wabas[0].waba_id })); }, [numbers]);

  // amostras acompanham a quantidade de variáveis
  const nVars = [...new Set(varsIn(f.body))].length;
  useEffect(() => {
    if (f.samples.length !== nVars) setF((x) => ({ ...x, samples: Array.from({ length: nVars }, (_, i) => x.samples[i] ?? "") }));
  }, [nVars]);

  const check = useMemo(() => checkTemplate(f), [f]);
  const comps = useMemo(() => previewComponents(f), [f]);
  const set = (p: Partial<Form>) => { setF((x) => ({ ...x, ...p })); setTouched(true); };
  const setBtn = (i: number, p: Partial<Btn>) => set({ buttons: f.buttons.map((b, j) => (j === i ? { ...b, ...p } : b)) });
  const canAdd = (t: BtnType) => f.buttons.length < LIMIT.buttons && f.buttons.filter((b) => b.type === t).length < BTN_MAX[t] && (t !== "COPY_CODE" || f.category === "MARKETING");

  function addVar() {
    const next = Math.max(0, ...varsIn(f.body)) + 1;
    set({ body: insertAtCursor(bodyRef.current, f.body, `{{${next}}}`) });
  }

  async function sync() {
    setBusy(true); setMsg(null);
    try { const r = await callFn("wa-admin", { action: "sync_templates" }); setMsg({ kind: "ok", text: `${r.synced} modelos sincronizados.` }); reload(); }
    catch (e) { setMsg({ kind: "err", text: (e as Error).message }); }
    setBusy(false);
  }

  async function remove(t: Template) {
    if (!confirm(`Excluir o modelo "${t.name}" (${t.language}) na Meta? Campanhas e sequências que usam este modelo deixam de enviar. O nome só pode ser reutilizado depois de 30 dias.`)) return;
    setBusy(true); setMsg(null);
    try { await callFn("wa-admin", { action: "delete_template", waba_id: t.waba_id, name: t.name, template_id: t.id }); setMsg({ kind: "ok", text: `Modelo "${t.name}" excluído.` }); reload(); }
    catch (e) { setMsg({ kind: "err", text: (e as Error).message }); }
    setBusy(false);
  }

  async function onMedia(file?: File) {
    if (!file) return;
    const spec = MEDIA_ACCEPT[f.header_format.toLowerCase()];
    if (spec && !spec.accept.split(",").includes(file.type)) { setMsg({ kind: "err", text: `Formato não aceito. Envie ${spec.label}.` }); return; }
    setUploading(true); setMsg(null);
    try { set({ media_url: await uploadPublic(file, spec?.mb ?? 16) }); }
    catch (e) { setMsg({ kind: "err", text: (e as Error).message }); }
    setUploading(false);
  }

  async function create(e: FormEvent) {
    e.preventDefault();
    setTouched(true);
    if (check.errors.length) return;
    setBusy(true); setMsg(null);
    try {
      const r = await callFn("wa-admin", { action: "create_template", template: toPayload(f) });
      setMsg({ kind: "ok", text: `Modelo "${r.name}" enviado para análise da Meta (status: ${STATUS_LABEL[r.status] ?? r.status ?? "em análise"}). A aprovação costuma levar de minutos a 24 h.${r.warning ? ` Atenção: ${r.warning}` : ""}` });
      setF(EMPTY(f.waba_id)); setTouched(false);
      reload();
    } catch (e2) { setMsg({ kind: "err", text: (e2 as Error).message }); }
    setBusy(false);
  }

  const shown = templates.filter((t) => (filter ? t.status === filter : t.status !== "DELETED"));
  const mediaSpec = MEDIA_ACCEPT[f.header_format.toLowerCase()];

  return (
    <div className="stack">
      <div className="card table-card">
        <div className="row pad-x wrap">
          <h2>Modelos da Meta</h2>
          <div className="row start">
            <select value={filter} onChange={(e) => setFilter(e.target.value)} style={{ width: "auto" }}>
              <option value="">Todos os status</option>
              {Object.entries(STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
            <button className="btn" disabled={busy} onClick={sync}>{busy ? "…" : "Sincronizar"}</button>
          </div>
        </div>
        {msg && <div className={`alert ${msg.kind} slim`}>{msg.text}</div>}
        <table className="table">
          <thead><tr><th>Nome</th><th>Categoria</th><th>Status</th><th>Texto</th><th></th></tr></thead>
          <tbody>
            {shown.map((t) => (
              <tr key={t.id}>
                <td><b>{t.name}</b><div className="muted small">{LANGUAGES[t.language] ?? t.language}</div></td>
                <td>{CATEGORY_LABEL[t.category] ?? t.category}</td>
                <td>
                  <span className={`badge tpl-${t.status}`}>{STATUS_LABEL[t.status] ?? t.status}</span>
                  {t.quality && t.quality !== "UNKNOWN" && <div className="muted small">qualidade {t.quality}</div>}
                  {t.status === "REJECTED" && t.rejected_reason && t.rejected_reason !== "NONE" && <div className="small err-text">motivo: {REJECT_LABEL[t.rejected_reason] ?? t.rejected_reason}</div>}
                </td>
                <td className="small clamp3">{bodyOf(t)}</td>
                <td className="nowrap">
                  <button className="icon" title="Usar como base para um modelo novo" onClick={() => { setF(fromTemplate(t)); setTouched(false); formRef.current?.scrollIntoView({ behavior: "smooth" }); }}>📝</button>
                  {t.status !== "DELETED" && <button className="icon" title="Excluir na Meta" disabled={busy} onClick={() => remove(t)}>🗑</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!templates.length && <p className="muted pad">Clique em Sincronizar para trazer os modelos da sua conta.</p>}
      </div>

      <form className="grid2" onSubmit={create} ref={formRef}>
        <div className="card">
          <h2>Criar modelo</h2>
          <div className="grid-2">
            <label className="mini">Conta do WhatsApp
              <select value={f.waba_id} onChange={(e) => set({ waba_id: e.target.value })}>
                {wabas.map((n) => <option key={n.waba_id} value={n.waba_id}>{n.verified_name ?? n.waba_id}</option>)}
              </select>
            </label>
            <label className="mini">Categoria
              <select value={f.category} onChange={(e) => set({ category: e.target.value as Form["category"], ttl_hours: 12, buttons: e.target.value === "MARKETING" ? f.buttons : f.buttons.filter((b) => b.type !== "COPY_CODE") })}>
                <option value="MARKETING">Marketing (promoções, novidades)</option>
                <option value="UTILITY">Utilidade (pedido, entrega, cadastro)</option>
              </select>
            </label>
            <label className="mini">Nome do modelo
              <input value={f.name} placeholder="colecao_verao_2027" maxLength={512} onChange={(e) => set({ name: normalizeName(e.target.value) })} />
            </label>
            <label className="mini">Idioma
              <select value={f.language} onChange={(e) => set({ language: e.target.value })}>
                {Object.entries(LANGUAGES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </label>
          </div>

          <div className="mini-title">Cabeçalho <span className="muted">(opcional)</span></div>
          <div className="seg wrap">
            {(Object.keys(HEADER_LABEL) as HeaderFormat[]).map((h) => (
              <button type="button" key={h} className={f.header_format === h ? "active" : ""} onClick={() => set({ header_format: h, media_url: "" })}>{HEADER_LABEL[h]}</button>
            ))}
          </div>
          {f.header_format === "TEXT" && <>
            <label className="mini"><span className="label-row">Texto do cabeçalho <span className="muted counter">{f.header_text.length}/{LIMIT.header}</span></span>
              <input value={f.header_text} maxLength={LIMIT.header} placeholder="Novidades da semana" onChange={(e) => set({ header_text: e.target.value })} />
            </label>
            <div className="row start"><button type="button" className="btn small-btn" disabled={/\{\{/.test(f.header_text)} onClick={() => set({ header_text: f.header_text + "{{1}}" })}>+ Adicionar variável</button>
              <span className="muted small">Até 1 variável, sem emoji nem formatação.</span></div>
            {/\{\{1\}\}/.test(f.header_text) && <label className="mini">Amostra de {"{{1}}"} no cabeçalho<input value={f.header_example} placeholder="Maria" onChange={(e) => set({ header_example: e.target.value })} /></label>}
          </>}
          {mediaSpec && (
            <label className={`dropzone${uploading ? " busy" : ""}`}
              onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); onMedia(e.dataTransfer.files?.[0]); }}>
              <input type="file" hidden accept={mediaSpec.accept} onChange={(e) => { onMedia(e.target.files?.[0]); e.target.value = ""; }} />
              <span>{uploading ? "Enviando…" : f.media_url ? <>✅ Arquivo de exemplo enviado. <u>Trocar</u></> : <>Arraste ou <u>escolha</u> {f.header_format === "IMAGE" ? "uma" : "um"} {mediaSpec.label}</>}</span>
              <span className="muted small">É só um exemplo para a análise da Meta; em cada disparo você escolhe o arquivo de verdade.</span>
            </label>
          )}
          {f.header_format === "LOCATION" && <p className="muted small">O endereço (latitude/longitude) é informado em cada disparo.</p>}

          <div className="mini-title">Texto da mensagem <span className="muted counter">{f.body.length}/{LIMIT.body}</span></div>
          <div className="fmt-bar">
            <EmojiPicker up={false} onPick={(e) => set({ body: insertAtCursor(bodyRef.current, f.body, e) })} />
            <button type="button" className="icon" title="Negrito" onClick={() => set({ body: wrapSelection(bodyRef.current, f.body, "*") })}><b>B</b></button>
            <button type="button" className="icon" title="Itálico" onClick={() => set({ body: wrapSelection(bodyRef.current, f.body, "_") })}><i>I</i></button>
            <button type="button" className="icon" title="Tachado" onClick={() => set({ body: wrapSelection(bodyRef.current, f.body, "~") })}><s>S</s></button>
            <button type="button" className="icon" title="Monoespaçado" onClick={() => set({ body: wrapSelection(bodyRef.current, f.body, "```") })}>{"</>"}</button>
            <button type="button" className="btn small-btn" onClick={addVar}>+ Adicionar variável</button>
          </div>
          <textarea ref={bodyRef} rows={6} value={f.body} maxLength={LIMIT.body} onChange={(e) => set({ body: e.target.value })} />

          {nVars > 0 && (
            <div className="samples">
              <div className="mini-title">Amostras de variáveis</div>
              <p className="muted small">Escreva um exemplo real para cada variável (ex.: um nome). Não coloque dados de clientes de verdade.</p>
              {f.samples.map((s, i) => (
                <label className="mini" key={i}>{`{{${i + 1}}}`}
                  <input value={s} placeholder={i === 0 ? "Maria" : "exemplo"} onChange={(e) => set({ samples: f.samples.map((x, j) => (j === i ? e.target.value : x)) })} />
                </label>
              ))}
            </div>
          )}

          <div className="mini-title">Período de validade</div>
          <label className="row start small"><input type="checkbox" checked={f.ttl_on} onChange={(e) => set({ ttl_on: e.target.checked })} />
            Período de validade personalizado</label>
          {f.ttl_on ? <>
            <select value={f.ttl_hours} onChange={(e) => set({ ttl_hours: Number(e.target.value) })}>
              {TTL_OPTIONS[f.category].map((h) => <option key={h} value={h}>{ttlLabel(h)}</option>)}
            </select>
            <p className="muted small">Se o WhatsApp não conseguir entregar dentro desse prazo (celular desligado, sem internet), a mensagem é descartada
              e não é cobrada. Bom para ofertas com prazo.{f.category === "MARKETING" && <> <b>Marketing:</b> a Meta só aplica a validade quando a mensagem
              sai pela Marketing Messages API; o CRM hoje envia pela Cloud API, onde o padrão da Meta (até 30 dias) continua valendo.</>}</p>
          </> : <p className="muted small">Desligado: vale o padrão da Meta (a entrega é tentada por até 30 dias).</p>}

          <label className="mini"><span className="label-row">Rodapé (opcional) <span className="muted counter">{f.footer.length}/{LIMIT.footer}</span></span>
            <input value={f.footer} maxLength={LIMIT.footer} onChange={(e) => set({ footer: e.target.value })} />
          </label>

          <div className="mini-title">Botões <span className="muted">(opcional, até 10 — com mais de 3, o WhatsApp mostra em lista)</span></div>
          {f.buttons.map((b, i) => (
            <div key={i} className="btn-row">
              <span className="badge">{BTN_LABEL[b.type]}</span>
              {b.type !== "COPY_CODE" && <input value={b.text} maxLength={LIMIT.button} placeholder="Texto do botão" onChange={(e) => setBtn(i, { text: e.target.value })} />}
              {b.type === "URL" && <>
                <input value={b.url ?? ""} placeholder="https://umabala.com.br/" onChange={(e) => setBtn(i, { url: e.target.value })} />
                <label className="row start small nowrap"><input type="checkbox" checked={!!b.dynamic} onChange={(e) => setBtn(i, { dynamic: e.target.checked })} /> Final do link muda em cada envio</label>
                {b.dynamic && <input value={b.example ?? ""} placeholder="exemplo do final: colecao-verao" onChange={(e) => setBtn(i, { example: e.target.value })} />}
              </>}
              {b.type === "PHONE_NUMBER" && <input value={b.phone ?? ""} placeholder="+5511999998888" onChange={(e) => setBtn(i, { phone: e.target.value })} />}
              {b.type === "COPY_CODE" && <input value={b.example ?? ""} maxLength={15} placeholder="Código de exemplo (ex.: VERAO10)" onChange={(e) => setBtn(i, { example: e.target.value })} />}
              <button type="button" className="icon" title="Remover botão" onClick={() => set({ buttons: f.buttons.filter((_, j) => j !== i) })}>✕</button>
            </div>
          ))}
          <div className="row start wrap">
            {(Object.keys(BTN_LABEL) as BtnType[]).map((t) => (
              <button type="button" key={t} className="btn small-btn" disabled={!canAdd(t)} onClick={() => set({ buttons: [...f.buttons, { type: t, text: "" }] })}>+ {BTN_LABEL[t]}</button>
            ))}
          </div>
          <p className="muted small">O botão "Parar promoções" descadastra automaticamente quem tocar nele. Respostas rápidas ficam juntas antes dos outros botões (regra da Meta).</p>
        </div>

        <div className="stack sticky">
          <div className="card">
            <h2>Prévia</h2>
            <div className="phone-preview"><TemplateBubble components={comps} mediaUrl={f.media_url || undefined} /></div>
          </div>
          <div className="card">
            {touched && check.errors.length > 0 && <div className="alert err small"><ul className="msg-list">{check.errors.map((e) => <li key={e}>{e}</li>)}</ul></div>}
            {check.tips.length > 0 && <div className="alert warn small"><ul className="msg-list">{check.tips.map((e) => <li key={e}>{e}</li>)}</ul></div>}
            {!check.errors.length && <p className="muted small">Tudo certo para enviar. A Meta analisa em minutos ou até 24 h; acompanhe o status na lista acima (Sincronizar).</p>}
            <div className="row end"><button className="btn primary" disabled={busy || uploading || !f.waba_id || (touched && check.errors.length > 0)}>{busy ? "Enviando…" : "Enviar para análise"}</button></div>
          </div>
        </div>
      </form>
    </div>
  );
}

const REJECT_LABEL: Record<string, string> = {
  ABUSIVE_CONTENT: "conteúdo abusivo", INVALID_FORMAT: "formato inválido", PROMOTIONAL: "promocional demais para a categoria",
  TAG_CONTENT_MISMATCH: "categoria não combina com o texto", SCAM: "suspeita de golpe", INCORRECT_CATEGORY: "categoria errada",
};
