import { ReactNode } from "react";
import { getMe, sb } from "./lib";

/** Modelo de mensagem da Meta (tabela wa_templates, sincronizada pelo wa-admin). */
export type Template = {
  id: string; waba_id: string; name: string; language: string; category: string; status: string; components: any[];
  quality?: string | null; rejected_reason?: string | null;
};
/** Parâmetros que o CRM guarda para enviar um modelo (campanha ou sequência); valores aceitam {{nome}}, {{empresa}}, {{cidade}}. */
export type TplHeader = {
  type: "image" | "video" | "document" | "text" | "location"; link?: string; text?: string; filename?: string;
  latitude?: string; longitude?: string; name?: string; address?: string;
};
export type TplButtonParam = { index: number; sub_type: "url" | "copy_code"; value: string };
export type TplParams = { header?: TplHeader; body?: string[]; buttons?: TplButtonParam[] };

export const CATEGORY_LABEL: Record<string, string> = { MARKETING: "Marketing", UTILITY: "Utilidade", AUTHENTICATION: "Autenticação" };
export const LANGUAGES: Record<string, string> = { pt_BR: "Português (BR)", en_US: "Inglês (EUA)", es: "Espanhol", es_MX: "Espanhol (México)", pt_PT: "Português (PT)" };

export const bodyOf = (t?: Template | null) => t?.components?.find((c: any) => c.type === "BODY")?.text ?? "";
export const headerOf = (t?: Template | null) => t?.components?.find((c: any) => c.type === "HEADER");
export const footerOf = (t?: Template | null) => t?.components?.find((c: any) => c.type === "FOOTER")?.text ?? "";
export const buttonsOf = (t?: Template | null): any[] => t?.components?.find((c: any) => c.type === "BUTTONS")?.buttons ?? [];
export const varCount = (text: string) => new Set(text.match(/\{\{\d+\}\}/g) ?? []).size;

const SAMPLE: Record<string, string> = { "{{nome_completo}}": "Maria Souza", "{{nome}}": "Maria", "{{empresa}}": "@lojaexemplo", "{{cidade}}": "Campinas" };
/** Troca os campos do CRM por valores de exemplo (para a prévia). */
export const sampleFill = (v: string) => Object.entries(SAMPLE).reduce((s, [k, x]) => s.split(k).join(x), v);

/** O que o modelo pede na hora de enviar. */
export function tplNeeds(t?: Template | null) {
  const h = headerOf(t);
  const header: TplHeader["type"] | null = !h ? null
    : h.format === "TEXT" ? (/\{\{1\}\}/.test(h.text ?? "") ? "text" : null)
    : (["IMAGE", "VIDEO", "DOCUMENT", "LOCATION"].includes(h.format) ? h.format.toLowerCase() : null);
  const buttons = buttonsOf(t).map((b, index) => ({ b, index }))
    .filter(({ b }) => (b.type === "URL" && /\{\{1\}\}/.test(b.url ?? "")) || b.type === "COPY_CODE")
    .map(({ b, index }) => ({ index, sub_type: (b.type === "URL" ? "url" : "copy_code") as TplButtonParam["sub_type"], label: b.text as string, url: b.url as string | undefined }));
  return { header, nBody: varCount(bodyOf(t)), buttons };
}

/** Parâmetros iniciais quando o modelo é escolhido. */
export function initParams(t?: Template | null): TplParams {
  const n = tplNeeds(t);
  const p: TplParams = { body: Array.from({ length: n.nBody }, (_, i) => (i === 0 ? "{{nome}}" : "")) };
  if (n.header) p.header = { type: n.header, ...(n.header === "text" ? { text: "{{nome}}" } : {}) };
  if (n.buttons.length) p.buttons = n.buttons.map((b) => ({ index: b.index, sub_type: b.sub_type, value: "" }));
  return p;
}

/** Confere se tudo que o modelo pede foi preenchido; devolve a mensagem de erro (ou null). */
export function validateParams(t: Template | null | undefined, p: TplParams): string | null {
  const n = tplNeeds(t);
  if ((p.body ?? []).length < n.nBody || (p.body ?? []).slice(0, n.nBody).some((v) => !v?.trim())) return "Preencha todas as variáveis do modelo.";
  const h = p.header;
  if (n.header && n.header !== "text" && n.header !== "location" && !/^https:\/\/\S+$/i.test(h?.link ?? ""))
    return `Envie o arquivo ou informe o link (https) ${n.header === "image" ? "da imagem" : n.header === "video" ? "do vídeo" : "do documento"} do cabeçalho.`;
  if (n.header === "location" && (!isFinite(Number(h?.latitude)) || !isFinite(Number(h?.longitude)) || !h?.latitude || !h?.longitude))
    return "Informe latitude e longitude da localização do cabeçalho.";
  if (n.header === "text" && !h?.text?.trim()) return "Preencha a variável do título.";
  for (const b of n.buttons) {
    const v = p.buttons?.find((x) => x.index === b.index)?.value?.trim();
    if (!v) return b.sub_type === "url" ? `Preencha o final do link do botão "${b.label}".` : "Informe o código do botão de copiar código.";
    if (b.sub_type === "copy_code" && v.length > 15) return "O código para copiar pode ter até 15 caracteres.";
  }
  return null;
}

/** Só o que o modelo usa (descarta sobras de um modelo escolhido antes). */
export function cleanParams(t: Template | null | undefined, p: TplParams): TplParams {
  const n = tplNeeds(t);
  const out: TplParams = { body: (p.body ?? []).slice(0, n.nBody) };
  if (n.header && p.header) out.header = { ...p.header, type: n.header };
  if (n.buttons.length) out.buttons = n.buttons.map((b) => ({ index: b.index, sub_type: b.sub_type, value: p.buttons?.find((x) => x.index === b.index)?.value?.trim() ?? "" }));
  return out;
}

/** Envia um arquivo para o bucket público flow-media (pasta da empresa) e devolve o link. */
export async function uploadPublic(file: File, maxMb = 16): Promise<string> {
  if (file.size > maxMb * 1024 * 1024) throw new Error(`Arquivo maior que ${maxMb} MB.`);
  const me = await getMe();
  const safe = file.name.normalize("NFD").replace(/[^\w.-]+/g, "_").slice(-80);
  const path = `${me?.company_id}/${crypto.randomUUID()}-${safe}`;
  const { error } = await sb.storage.from("flow-media").upload(path, file, { contentType: file.type || undefined });
  if (error) throw new Error(error.message);
  return sb.storage.from("flow-media").getPublicUrl(path).data.publicUrl;
}

export const MEDIA_ACCEPT: Record<string, { accept: string; mb: number; label: string }> = {
  image: { accept: "image/jpeg,image/png", mb: 5, label: "imagem (JPG ou PNG, até 5 MB)" },
  video: { accept: "video/mp4,video/3gpp", mb: 16, label: "vídeo (MP4, até 16 MB)" },
  document: { accept: "application/pdf", mb: 16, label: "documento (PDF, até 16 MB)" },
};

/** Campos para preencher os parâmetros de um modelo (cabeçalho, variáveis, botões dinâmicos). */
export function TemplateParamsFields({ tpl, value, onChange, onError }: {
  tpl: Template | null | undefined; value: TplParams; onChange: (p: TplParams) => void; onError?: (msg: string) => void;
}) {
  const n = tplNeeds(tpl);
  if (!tpl) return null;
  const h = value.header ?? (n.header ? { type: n.header } : undefined);
  const setH = (x: Partial<TplHeader>) => onChange({ ...value, header: { ...(h as TplHeader), ...x } });
  const body = value.body ?? [];
  const btnVal = (i: number) => value.buttons?.find((b) => b.index === i)?.value ?? "";
  const setBtn = (i: number, sub_type: TplButtonParam["sub_type"], v: string) =>
    onChange({ ...value, buttons: [...(value.buttons ?? []).filter((b) => b.index !== i), { index: i, sub_type, value: v }] });
  return (
    <div className="stack tight">
      {n.header && ["image", "video", "document"].includes(n.header) && (
        <div className="mini">
          <span>{n.header === "image" ? "Imagem" : n.header === "video" ? "Vídeo" : "Documento"} do cabeçalho</span>
          <div className="row start wrap">
            <label className="btn small-btn file-btn">Enviar arquivo
              <input type="file" hidden accept={MEDIA_ACCEPT[n.header].accept} onChange={async (e) => {
                const f = e.target.files?.[0]; e.target.value = "";
                if (!f) return;
                try { setH({ link: await uploadPublic(f, MEDIA_ACCEPT[n.header!].mb), ...(n.header === "document" ? { filename: f.name } : {}) }); }
                catch (er) { onError?.((er as Error).message); }
              }} />
            </label>
            <input style={{ flex: 1, minWidth: 200 }} value={h?.link ?? ""} placeholder="ou cole o link https://…" onChange={(e) => setH({ link: e.target.value })} />
          </div>
          {n.header === "document" && <input value={h?.filename ?? ""} placeholder="Nome do arquivo para o cliente (ex.: catalogo.pdf)" onChange={(e) => setH({ filename: e.target.value })} />}
        </div>
      )}
      {n.header === "location" && (
        <div className="grid-2">
          <label className="mini">Latitude<input value={h?.latitude ?? ""} placeholder="-23.5505" onChange={(e) => setH({ latitude: e.target.value })} /></label>
          <label className="mini">Longitude<input value={h?.longitude ?? ""} placeholder="-46.6333" onChange={(e) => setH({ longitude: e.target.value })} /></label>
          <label className="mini">Nome do local<input value={h?.name ?? ""} placeholder="Loja Uma Bala" onChange={(e) => setH({ name: e.target.value })} /></label>
          <label className="mini">Endereço<input value={h?.address ?? ""} placeholder="Rua …, São Paulo" onChange={(e) => setH({ address: e.target.value })} /></label>
        </div>
      )}
      {n.header === "text" && <label className="mini">Variável do título<input value={h?.text ?? ""} placeholder="{{nome}}" onChange={(e) => setH({ text: e.target.value })} /></label>}
      {Array.from({ length: n.nBody }, (_, i) => (
        <label className="mini" key={i}>Variável {`{{${i + 1}}}`}
          <input value={body[i] ?? ""} placeholder="{{nome}}, {{empresa}}, {{cidade}} ou texto fixo"
            onChange={(e) => onChange({ ...value, body: Array.from({ length: n.nBody }, (_, j) => (j === i ? e.target.value : body[j] ?? "")) })} />
        </label>
      ))}
      {n.buttons.map((b) => b.sub_type === "url" ? (
        <label className="mini" key={b.index}>Final do link do botão “{b.label}” <span className="muted">({(b.url ?? "").replace("{{1}}", "…")})</span>
          <input value={btnVal(b.index)} placeholder="ex.: colecao-verao?utm_source=whatsapp" onChange={(e) => setBtn(b.index, "url", e.target.value)} />
        </label>
      ) : (
        <label className="mini" key={b.index}>Código do botão “Copiar código” (até 15)
          <input value={btnVal(b.index)} maxLength={15} placeholder="VERAO10" onChange={(e) => setBtn(b.index, "copy_code", e.target.value)} />
        </label>
      ))}
      {n.nBody > 0 && <p className="muted small">Use <code>{"{{nome}}"}</code>, <code>{"{{empresa}}"}</code> (@ da loja) ou <code>{"{{cidade}}"}</code> para personalizar com os dados do CRM, ou escreva um texto fixo.</p>}
    </div>
  );
}

/** Formatação do WhatsApp: *negrito*, _itálico_, ~tachado~, ```monoespaçado``` e `código`. */
export function waFormat(text: string | null | undefined): ReactNode {
  if (!text) return text;
  const re = /(```[\s\S]+?```|\*[^*\n]+\*|_[^_\n]+_|~[^~\n]+~|`[^`\n]+`)/g;
  const out: ReactNode[] = [];
  let last = 0; let k = 0;
  for (const m of text.matchAll(re)) {
    const i = m.index ?? 0;
    const tok = m[0];
    // só formata quando o marcador não está colado numa letra (como o WhatsApp faz: a*b*c não vira negrito)
    const before = text[i - 1]; const after = text[i + tok.length];
    if ((before && /[\p{L}\p{N}]/u.test(before)) || (after && /[\p{L}\p{N}]/u.test(after))) continue;
    if (i > last) out.push(text.slice(last, i));
    if (tok.startsWith("```")) out.push(<code key={k++} className="wa-mono">{tok.slice(3, -3)}</code>);
    else if (tok[0] === "*") out.push(<b key={k++}>{waFormat(tok.slice(1, -1))}</b>);
    else if (tok[0] === "_") out.push(<i key={k++}>{waFormat(tok.slice(1, -1))}</i>);
    else if (tok[0] === "~") out.push(<s key={k++}>{waFormat(tok.slice(1, -1))}</s>);
    else out.push(<code key={k++}>{tok.slice(1, -1)}</code>);
    last = i + tok.length;
  }
  if (!out.length) return text;
  if (last < text.length) out.push(text.slice(last));
  return out;
}

const BTN_ICON: Record<string, string> = { URL: "↗", PHONE_NUMBER: "📞", COPY_CODE: "⧉", QUICK_REPLY: "↩" };

/** Prévia no estilo do WhatsApp a partir dos componentes de um modelo. */
export function TemplateBubble({ components, mediaUrl, location, time = true }: {
  components: any[]; mediaUrl?: string; location?: { name?: string; address?: string }; time?: boolean;
}) {
  const h = components.find((c) => c.type === "HEADER");
  const body = components.find((c) => c.type === "BODY")?.text ?? "";
  const footer = components.find((c) => c.type === "FOOTER")?.text;
  const buttons: any[] = components.find((c) => c.type === "BUTTONS")?.buttons ?? [];
  const shown = buttons.length > 3 ? buttons.slice(0, 2) : buttons;
  return (
    <div className="wa-preview">
      <div className="wa-bubble">
        {h?.format === "TEXT" && <div className="tpl-header">{h.text}</div>}
        {h?.format === "IMAGE" && (mediaUrl ? <img src={mediaUrl} alt="" className="tpl-img" /> : <div className="tpl-img placeholder">🖼 imagem</div>)}
        {h?.format === "VIDEO" && (mediaUrl ? <video src={mediaUrl} className="tpl-img" muted /> : <div className="tpl-img placeholder">▶ vídeo</div>)}
        {h?.format === "DOCUMENT" && <div className="tpl-doc">📄 {mediaUrl ? decodeURIComponent(mediaUrl.split("/").pop() ?? "documento").replace(/^[0-9a-f-]{36}-/, "") : "documento.pdf"}</div>}
        {h?.format === "LOCATION" && <div className="tpl-img placeholder">📍 {location?.name || "localização"}{location?.address ? <><br /><small>{location.address}</small></> : null}</div>}
        <div className="text">{body ? waFormat(body) : <span className="muted">O texto da mensagem aparece aqui.</span>}</div>
        {footer && <div className="tpl-footer">{footer}</div>}
        {time && <div className="wa-time">{new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}</div>}
      </div>
      {shown.map((b, i) => <div key={i} className="wa-btn">{BTN_ICON[b.type] ?? ""} {b.text || "Botão"}</div>)}
      {buttons.length > 3 && <div className="wa-btn">☰ Ver todas as opções</div>}
    </div>
  );
}

/** Componentes do modelo com as variáveis trocadas pelos parâmetros (para a prévia de campanha/sequência). */
export function filledComponents(t: Template, p: TplParams): any[] {
  return (t.components ?? []).map((c: any) => {
    if (c.type === "BODY") return { ...c, text: String(c.text ?? "").replace(/\{\{(\d+)\}\}/g, (_: string, n: string) => sampleFill(p.body?.[Number(n) - 1] || `{{${n}}}`)) };
    if (c.type === "HEADER" && c.format === "TEXT") return { ...c, text: String(c.text ?? "").replace("{{1}}", sampleFill(p.header?.text || "{{1}}")) };
    return c;
  });
}
