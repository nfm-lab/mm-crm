// Respostas prontas: fluxos sem IA para WhatsApp, Direct/Messenger e comentários.
// Chamado pelo bot-reply antes da IA. Ordem: fluxo esperando resposta (pedir dado, só seguidores, resto de comentário)
// → gatilho especial (ref, story, boas-vindas) → palavra-chave → IA → resposta padrão.
// Cada passo pode ter: texto, mídia (imagem/vídeo/áudio/PDF), botões, etiquetas (pôr/tirar), etapa do funil,
// "pedir dado" (espera a resposta, valida e salva na ficha), "só para seguidores" (Instagram), condição (etiqueta/campo/contato:
// se não atender, pula o passo ou encerra o fluxo), cartões com link, envio dos dados para um webhook (planilha, Zapier, Make)
// e inscrição numa sequência do WhatsApp. Cada execução grava eventos em flow_events (relatório por fluxo: cliques em botões etc.).
import { db, graph, recordOutbound, tokenFor } from "./wa.ts";
import { ensureThread, linkedPageToken, messagesNode, SocialAccount } from "./social.ts";

export type Media = { url: string; type: "image" | "video" | "audio" | "document"; name?: string | null };
export type Collect = "customer_name" | "email" | "phone" | "document" | "city" | "instagram" | "custom";
export type Step = {
  text: string; delay?: number; buttons?: string[]; media?: Media | null;
  tags_add?: string[]; tags_remove?: string[]; stage_id?: number | null;
  collect?: Collect | null; collect_key?: string | null; collect_retry?: string | null;
  followers_only?: boolean; gate_text?: string | null;
  cond?: Cond | null; cond_else?: "skip" | "stop";
  cards?: Card[]; webhook?: string | null; sequence_id?: string | null;
};
export type Cond = { type: "tag" | "no_tag" | "field" | "no_field" | "field_eq" | "contact" | "no_contact"; tag?: string; field?: string; value?: string };
export type Card = { title: string; subtitle?: string | null; image_url?: string | null; url: string; button?: string | null };
export type Flow = {
  id: string; name: string; channel: "whatsapp" | "dm" | "comment"; status: "off" | "test" | "on";
  account_id: string | null; keywords: string[]; media_id: string | null; company_id: string;
  match: "contains" | "exact" | "any" | "story_reply" | "story_mention" | "ref" | "default" | "welcome";
  public_replies: string[]; steps: Step[];
};

/** O que disparou: mensagem comum, resposta/menção em story, link ig.me/m.me com ?ref=, nada casou (padrão) ou 1ª conversa no WhatsApp. */
export type Trigger = "message" | "story_reply" | "story_mention" | "ref" | "default" | "welcome";
const SPECIAL = new Set(["story_reply", "story_mention", "ref", "default", "welcome"]);
const DEFAULT_COOLDOWN_H = 12;  // resposta padrão: no máximo 1 vez a cada 12 h por conversa
const MAX_DELAY = 30;           // segundos entre mensagens
const PENDING_DAYS = 7;         // resto de um fluxo de comentário: até 7 dias
const ASK_HOURS = 24;           // pedir dado / só seguidores: espera a resposta por 24 h
const GATE_DEFAULT = "Esse conteúdo é exclusivo para quem segue a gente 💜 Segue o perfil e toca em “Já segui”!";
const GATE_BUTTON = "Já segui";
const RETRY_DEFAULT: Record<Collect, string> = {
  customer_name: "Não entendi 😅 Pode me mandar só o seu nome?",
  email: "Hmm, esse e-mail não parece certo. Pode mandar de novo? (ex.: nome@gmail.com)",
  phone: "Não consegui ler o número 😅 Manda com DDD, por exemplo: 11 91234-5678",
  document: "Não reconheci o CNPJ/CPF. Pode mandar só os números?",
  city: "Pode me mandar só o nome da cidade?",
  instagram: "Pode me mandar só o @ do Instagram?",
  custom: "Pode responder de novo, por favor?",
};

/** minúsculas, sem acento e sem pontuação: "Banána!" → "banana" */
export const norm = (s?: string | null) =>
  (s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const digits = (s?: string | null) => (s ?? "").replace(/\D/g, "");

export function matches(flow: Pick<Flow, "keywords" | "match">, text?: string | null) {
  if (flow.match === "any") return !!(text ?? "").trim();   // qualquer comentário (inclusive só emoji)
  const t = norm(text);
  if (!t) return false;
  return (flow.keywords ?? []).some((k) => {
    const n = norm(k);
    if (!n) return false;
    return flow.match === "exact" ? t === n : ` ${t} `.includes(` ${n} `);
  });
}

const hasKeywords = (f: Pick<Flow, "keywords">) => (f.keywords ?? []).some((k) => norm(k));

function fits(f: Flow, trigger: Trigger, text?: string | null, ref?: string | null) {
  switch (trigger) {
    case "message": return !SPECIAL.has(f.match) && matches(f, text);
    case "story_reply": return f.match === "story_reply" && (!hasKeywords(f) || matches({ keywords: f.keywords, match: "contains" }, text));
    case "story_mention": return f.match === "story_mention";
    case "ref": return f.match === "ref" && (!hasKeywords(f) || f.keywords.some((k) => norm(k) && norm(k) === norm(ref)));
    case "default": return f.match === "default";
    case "welcome": return f.match === "welcome";
  }
}

/** Lista de teste (bot_settings.social_test_users): @, nomes ou números de WhatsApp. */
async function isTester(company: string, who: (string | null | undefined)[]) {
  const { data } = await db.from("bot_settings").select("social_test_users").eq("company_id", company).maybeSingle();
  const list: string[] = data?.social_test_users ?? [];
  return who.some((w) => w && list.some((l) => {
    const d = digits(l);
    if (d.length >= 8 && digits(w).endsWith(d.slice(-8))) return true;
    return norm(l.replace(/^@/, "")) === norm(w.replace(/^@/, ""));
  }));
}

export async function findFlow(company: string, channel: Flow["channel"], accountId: string, text: string | null | undefined,
  who: (string | null | undefined)[], mediaId?: string | null, trigger: Trigger = "message", ref?: string | null): Promise<Flow | null> {
  if (trigger === "message" && !(text ?? "").trim()) return null;
  const { data } = await db.from("auto_flows").select("*").eq("company_id", company).eq("channel", channel).neq("status", "off");
  const flows = ((data ?? []) as Flow[])
    .filter((f) => (!f.account_id || f.account_id === accountId) && (!f.media_id || f.media_id === mediaId) && fits(f, trigger, text, ref))
    // mais específico primeiro: palavra-chave ganha de "qualquer comentário"; post e conta definidos ganham de "qualquer"
    .sort((a, b) => Number(a.match === "any") - Number(b.match === "any") ||
      Number(hasKeywords(b)) - Number(hasKeywords(a)) ||
      Number(!!b.media_id) - Number(!!a.media_id) || Number(!!b.account_id) - Number(!!a.account_id));
  let tester: boolean | null = null;
  for (const f of flows) {
    if (f.status === "on") return f;
    tester ??= await isTester(company, who);
    if (tester) return f;
  }
  return null;
}

/** A resposta padrão já foi enviada nesta conversa nas últimas horas? (evita repetir a cada mensagem) */
export async function defaultRecentlySent(f: Flow, where: { thread_id?: string; wa_id?: string; company?: string }) {
  const since = new Date(Date.now() - DEFAULT_COOLDOWN_H * 3600_000).toISOString();
  const q = where.thread_id
    ? db.from("social_messages").select("id").eq("thread_id", where.thread_id)
    : db.from("wa_messages").select("id").eq("company_id", where.company!).eq("wa_id", where.wa_id!);
  const { data } = await q.eq("sent_by", label(f)).gte("sent_at", since).limit(1);
  return !!data?.length;
}

const sleep = (s: number) => new Promise((r) => setTimeout(r, Math.min(Math.max(s, 0), MAX_DELAY) * 1000));
const cleanSteps = (f: Flow) => (f.steps ?? []).filter((s) => s && (s.text?.trim() || s.media?.url || s.cards?.length ||
  s.tags_add?.length || s.tags_remove?.length || s.stage_id || s.webhook || s.sequence_id));
const label = (f: Flow) => `flow:${f.name}`.slice(0, 120);
const MEDIA_LABEL: Record<Media["type"], string> = { image: "imagem", video: "vídeo", audio: "áudio", document: "arquivo" };
const mediaNote = (m: Media) => `[${MEDIA_LABEL[m.type]}${m.name ? `: ${m.name}` : ""}]`;

/* ---------- Validação de "pedir dado" ---------- */

/** Valida e normaliza a resposta do cliente; null = não reconhecido. */
export function collectValue(kind: Collect, raw?: string | null): string | null {
  const v = (raw ?? "").trim();
  if (!v || /^\[[^\]]+\]$/.test(v)) return null;   // anexo sem texto
  switch (kind) {
    case "email": {
      const m = v.match(/[^\s@<>()]+@[^\s@<>()]+\.[a-z]{2,}/i);
      return m ? m[0].toLowerCase() : null;
    }
    case "phone": {
      let d = digits(v);
      if (d.startsWith("00")) d = d.slice(2);
      if (d.length === 10 || d.length === 11) d = "55" + d;
      return d.length >= 12 && d.length <= 15 ? d : null;
    }
    case "document": {
      const d = digits(v);
      return d.length === 11 || d.length === 14 ? d : null;
    }
    case "instagram": {
      const m = v.replace(/^https?:\/\/(www\.)?instagram\.com\//i, "").replace(/[/?#].*$/, "").replace(/^@+/, "").trim().toLowerCase();
      return /^[a-z0-9._]{1,30}$/.test(m) ? `@${m}` : null;
    }
    case "customer_name":
      return v.length >= 2 && v.length <= 80 && /\p{L}/u.test(v) && !/\d{3,}/.test(v) ? v.replace(/\s+/g, " ") : null;
    case "city":
      return v.length >= 2 && v.length <= 80 && /\p{L}/u.test(v) ? v.replace(/\s+/g, " ") : null;
    case "custom":
      return v.slice(0, 1000);
  }
}
/** Coluna da ficha (wa_contacts) onde cada dado é salvo. */
const CONTACT_COL: Record<Exclude<Collect, "custom">, string> = {
  customer_name: "customer_name", email: "email", phone: "alt_phone", document: "document", city: "city", instagram: "company",
};
const fieldKey = (s: Step) => s.collect === "custom" ? (s.collect_key?.trim() || "resposta") : s.collect!;

/* ---------- Destino: contato do WhatsApp ou conversa do Direct/Messenger ---------- */

type Thread = { id: string; channel: "instagram" | "messenger"; user_id: string; wa_id?: string | null;
  tags?: string[] | null; fields?: Record<string, unknown> | null; name?: string | null; username?: string | null };
type Target =
  | { kind: "wa"; company: string; phoneNumberId: string; waId: string }
  | { kind: "dm"; company: string; acc: SocialAccount; thread: Thread };

const mergeTags = (cur: string[] | null | undefined, add?: string[], remove?: string[]) => {
  const rm = new Set((remove ?? []).map((t) => t.trim()).filter(Boolean));
  return [...new Set([...(cur ?? []), ...(add ?? []).map((t) => t.trim()).filter(Boolean)])].filter((t) => !rm.has(t));
};

async function updateContact(company: string, waId: string, patch: (c: any) => Record<string, unknown>) {
  const { data: c } = await db.from("wa_contacts").select("tags, custom").eq("company_id", company).eq("wa_id", waId).maybeSingle();
  if (!c) return;
  const p = patch(c);
  if (Object.keys(p).length) await db.from("wa_contacts").update({ ...p, updated_at: new Date().toISOString() }).eq("company_id", company).eq("wa_id", waId);
}

/** Etiquetas e etapa do funil do passo. */
async function applyActions(t: Target, s: Step) {
  const hasTags = (s.tags_add?.length ?? 0) + (s.tags_remove?.length ?? 0) > 0;
  const seqWa = t.kind === "wa" ? t.waId : t.thread.wa_id;
  if (s.sequence_id && seqWa) await enrollSequence(t.company, s.sequence_id, seqWa, `fluxo`);
  if (!hasTags && !s.stage_id) return;
  const contactPatch = (c: any) => ({
    ...(hasTags ? { tags: mergeTags(c.tags, s.tags_add, s.tags_remove) } : {}),
    ...(s.stage_id ? { stage_id: s.stage_id } : {}),
  });
  if (t.kind === "wa") return await updateContact(t.company, t.waId, contactPatch);
  if (hasTags) {
    t.thread.tags = mergeTags(t.thread.tags, s.tags_add, s.tags_remove);
    await db.from("social_threads").update({ tags: t.thread.tags }).eq("id", t.thread.id);
  }
  // etapa do funil só existe para quem já virou contato (passou o WhatsApp)
  if (t.thread.wa_id) await updateContact(t.company, t.thread.wa_id, contactPatch);
}

/** Salva o dado pedido: na ficha (WhatsApp) ou na conversa (Direct); telefone no Direct cria/liga o contato no CRM. */
async function saveField(t: Target, s: Step, value: string) {
  const key = fieldKey(s);
  const col = s.collect === "custom" ? null : CONTACT_COL[s.collect as Exclude<Collect, "custom">];
  const toContact = (c: any) => col ? { [col]: value } : { custom: { ...(c.custom ?? {}), [key]: value } };
  if (t.kind === "wa") {
    if (s.collect === "phone" && digits(value) === t.waId) return;   // mandou o próprio número
    return await updateContact(t.company, t.waId, toContact);
  }
  const th = t.thread;
  th.fields = { ...(th.fields ?? {}), [key]: value };
  const patch: Record<string, unknown> = { fields: th.fields };
  if (s.collect === "phone" && !th.wa_id) {
    // vira contato do CRM: aparece em Contatos/CRM com o que já foi coletado na conversa
    const { data: existing } = await db.from("wa_contacts").select("wa_id").eq("company_id", t.company).eq("wa_id", value).maybeSingle();
    const f = th.fields as Record<string, string>;
    if (!existing) {
      await db.from("wa_contacts").insert({
        company_id: t.company, wa_id: value, customer_name: f.customer_name ?? th.name ?? null,
        company: f.instagram ?? (th.channel === "instagram" && th.username ? `@${th.username}` : null),
        email: f.email ?? null, document: f.document ?? null, city: f.city ?? null, tags: th.tags ?? [],
        source: th.channel === "instagram" ? "instagram:direct" : "messenger", bot_enabled: true,
      });
    } else {
      await updateContact(t.company, value, (c) => ({ tags: mergeTags(c.tags, th.tags ?? []) }));
    }
    th.wa_id = value;
    patch.wa_id = value;
  } else if (th.wa_id && s.collect !== "phone") {
    await updateContact(t.company, th.wa_id, toContact);
  }
  await db.from("social_threads").update(patch).eq("id", th.id);
}

/* ---------- Espera (pedir dado, só seguidores, resto do fluxo de comentário) ---------- */

type PendingKind = "continue" | "collect" | "collect_retry" | "gate" | "gate_retry";
async function setPending(t: Target, flowId: string | null, step: number | null, kind: PendingKind | null) {
  const p = { pending_flow_id: flowId, pending_step: step, pending_at: flowId ? new Date().toISOString() : null, pending_kind: kind };
  if (t.kind === "wa") await db.from("wa_contacts").update(p).eq("company_id", t.company).eq("wa_id", t.waId);
  else await db.from("social_threads").update(p).eq("id", t.thread.id);
}
const clearPending = (t: Target) => setPending(t, null, null, null);

/* ---------- Relatório (flow_events) ---------- */

const convOf = (t: Target) => t.kind === "wa" ? `wa:${t.waId}` : t.thread.id;
async function logEvent(company: string, flowId: string, conv: string, kind: string, step?: number | null, lbl?: string | null, data?: unknown) {
  const { error } = await db.from("flow_events").insert({ company_id: company, flow_id: flowId, conv, kind, step: step ?? null,
    label: lbl ? String(lbl).slice(0, 200) : null, data: data ?? null });
  if (error) console.warn("fluxo: evento não gravado", kind, error.message);
}
const ev = (t: Target, f: Flow, kind: string, step?: number | null, lbl?: string | null, data?: unknown) =>
  logEvent(t.company, f.id, convOf(t), kind, step, lbl, data);
const cleanButtons = (b?: string[]) => (b ?? []).map((x) => x.trim()).filter(Boolean);

/** A mensagem é o toque num botão de um fluxo (enviado nas últimas 24 h para esta conversa)? Grava o clique. */
export async function trackClick(company: string, conv: string, text?: string | null) {
  const n = norm(text);
  if (!n) return;
  const since = new Date(Date.now() - 86_400_000).toISOString();
  const { data } = await db.from("flow_events").select("flow_id, step, data").eq("company_id", company).eq("conv", conv)
    .eq("kind", "buttons").gte("at", since).order("at", { ascending: false }).limit(5);
  for (const e of data ?? []) {
    const hit = ((e.data as any)?.buttons ?? []).find((b: string) => norm(b) === n);
    if (hit) return await logEvent(company, e.flow_id, conv, "click", e.step, hit);
  }
}
export const waConv = (waId: string) => `wa:${waId}`;

/* ---------- Sequências do WhatsApp ---------- */

/** Inscreve o contato do WhatsApp na sequência (se ativa e ele não saiu do marketing). Já inscrito: nada muda. */
export async function enrollSequence(company: string, seqId: string, waId: string, source: string) {
  const { data: seq } = await db.from("sequences").select("id, steps, active").eq("id", seqId).eq("company_id", company).maybeSingle();
  if (!seq?.active) return;
  const { data: c } = await db.from("wa_contacts").select("opted_out").eq("company_id", company).eq("wa_id", waId).maybeSingle();
  if (!c || c.opted_out) return;
  const h = Number((seq.steps as any[])?.[0]?.delay_hours ?? 0);
  const { error } = await db.from("sequence_enrollments").insert({ company_id: company, sequence_id: seq.id, wa_id: waId,
    next_at: new Date(Date.now() + Math.max(h, 0) * 3_600_000).toISOString(), source: source.slice(0, 120) });
  if (error && error.code !== "23505") console.warn("sequência: inscrição falhou", error.message);
}

/* ---------- Envio ---------- */

async function sendWa(t: Extract<Target, { kind: "wa" }>, step: Step, f: Flow, textOverride?: string, buttonsOverride?: string[]) {
  const text = (textOverride ?? step.text ?? "").trim();
  const buttons = (buttonsOverride ?? step.buttons ?? []).map((b) => b.trim()).filter(Boolean).slice(0, 3);
  const m = textOverride ? null : step.media?.url ? step.media : null;
  const token = await tokenFor(t.phoneNumberId);
  const post = async (payload: Record<string, unknown>, type: string, body: string) => {
    const out = await graph(`${t.phoneNumberId}/messages`, token, { method: "POST", body: payload });
    await recordOutbound({ id: out.messages?.[0]?.id, wa_id: t.waId, type, body, payload, business_phone_number_id: t.phoneNumberId, sent_by: label(f) });
  };
  const mediaObj = (x: Media) => ({ link: x.url, ...(x.type === "document" ? { filename: x.name || "arquivo.pdf" } : {}) });
  const base = { messaging_product: "whatsapp", to: t.waId };
  if (buttons.length) {
    // botões com mídia no cabeçalho (imagem, vídeo ou documento)
    const header = m && m.type !== "audio" ? { type: m.type, [m.type]: mediaObj(m) } : undefined;
    if (m?.type === "audio") await post({ ...base, type: "audio", audio: { link: m.url } }, "audio", mediaNote(m));
    await post({ ...base, type: "interactive", interactive: {
      type: "button", ...(header ? { header } : {}), body: { text: (text || "👇").slice(0, 1024) },
      action: { buttons: buttons.map((b, i) => ({ type: "reply", reply: { id: `b${i}`, title: b.slice(0, 20) } })) },
    } }, "interactive", `${m && m.type !== "audio" ? mediaNote(m) + " " : ""}${text}`);
    return;
  }
  if (m) {
    const caption = m.type !== "audio" && text ? { caption: text.slice(0, 1024) } : {};
    await post({ ...base, type: m.type, [m.type]: { ...mediaObj(m), ...caption } }, m.type, `${mediaNote(m)}${caption.caption ? " " + text : ""}`);
    if (m.type === "audio" && text) await post({ ...base, type: "text", text: { body: text } }, "text", text);
    return;
  }
  if (text) await post({ ...base, type: "text", text: { body: text } }, "text", text);
}

const quickReplies = (buttons?: string[]) => {
  const b = (buttons ?? []).map((x) => x.trim()).filter(Boolean).slice(0, 13);
  return b.length ? b.map((t) => ({ content_type: "text", title: t.slice(0, 20), payload: t.slice(0, 1000) })) : undefined;
};
const ATT_TYPE: Record<Media["type"], string> = { image: "image", video: "video", audio: "audio", document: "file" };

async function sendDm(t: Extract<Target, { kind: "dm" }>, step: Step, f: Flow, textOverride?: string, buttonsOverride?: string[]) {
  const { acc, thread } = t;
  const node = `${messagesNode(acc, thread.channel)}/messages`;
  const save = async (r: any, body: string) => {
    const now = new Date().toISOString();
    if (r?.message_id) await db.from("social_messages").upsert({ id: r.message_id, thread_id: thread.id, direction: "out",
      body, sent_by: label(f), sent_at: now, payload: r }, { onConflict: "id" });
    await db.from("social_threads").update({ last_message_at: now, unread: 0 }).eq("id", thread.id);
  };
  const send = (message: Record<string, unknown>) =>
    graph(node, acc.access_token, { method: "POST", body: { recipient: { id: thread.user_id }, messaging_type: "RESPONSE", message } });
  let text = (textOverride ?? step.text ?? "").trim();
  const m = textOverride ? null : step.media?.url ? step.media : null;
  if (m) {
    try {
      await save(await send({ attachment: { type: ATT_TYPE[m.type], payload: { url: m.url, is_reusable: true } } }), mediaNote(m));
    } catch (e) {
      // tipo não aceito (ex.: PDF no Instagram): manda o link no texto
      console.warn("fluxo: anexo falhou, mandando link", f.name, (e as Error).message);
      text = `${text ? text + "\n\n" : ""}📎 ${m.name || MEDIA_LABEL[m.type]}: ${m.url}`;
    }
  }
  const qr = quickReplies(buttonsOverride ?? step.buttons);
  if (!text && !qr) return;
  const message: Record<string, unknown> = { text: text || "👇" };
  if (qr) message.quick_replies = qr;
  await save(await send(message), text || "👇");
}

/* ---------- Cartões com link ---------- */

const cleanCards = (s: Step) => (s.cards ?? []).filter((c) => c?.title?.trim() && /^https:\/\//i.test(c.url ?? "")).slice(0, 10);
const cardsNote = (cards: Card[]) => cards.map((c) => `🔗 ${c.title}: ${c.url}`).join("\n");

/** WhatsApp: cada cartão vira uma mensagem com botão de link (cta_url), com a imagem no cabeçalho. */
async function sendCardsWa(t: Extract<Target, { kind: "wa" }>, cards: Card[], f: Flow) {
  const token = await tokenFor(t.phoneNumberId);
  for (const c of cards) {
    const body = [c.title.trim(), c.subtitle?.trim()].filter(Boolean).join("\n").slice(0, 1024);
    const payload = { messaging_product: "whatsapp", to: t.waId, type: "interactive", interactive: {
      type: "cta_url", ...(c.image_url ? { header: { type: "image", image: { link: c.image_url } } } : {}),
      body: { text: body }, action: { name: "cta_url", parameters: { display_text: (c.button?.trim() || "Ver").slice(0, 20), url: c.url } },
    } };
    try {
      const out = await graph(`${t.phoneNumberId}/messages`, token, { method: "POST", body: payload });
      await recordOutbound({ id: out.messages?.[0]?.id, wa_id: t.waId, type: "interactive", body: `🔗 ${body} (${c.url})`, payload,
        business_phone_number_id: t.phoneNumberId, sent_by: label(f) });
    } catch (e) {
      console.warn("fluxo: cartão falhou no WhatsApp, mandando link", f.name, (e as Error).message);
      const text = `${body}\n${c.url}`;
      const p2 = { messaging_product: "whatsapp", to: t.waId, type: "text", text: { body: text, preview_url: true } };
      const out = await graph(`${t.phoneNumberId}/messages`, token, { method: "POST", body: p2 });
      await recordOutbound({ id: out.messages?.[0]?.id, wa_id: t.waId, type: "text", body: text, payload: p2, business_phone_number_id: t.phoneNumberId, sent_by: label(f) });
    }
  }
}

/** Direct/Messenger: carrossel (modelo genérico, até 10 cartões); se a Meta recusar, manda os links em texto. */
async function sendCardsDm(t: Extract<Target, { kind: "dm" }>, cards: Card[], f: Flow) {
  const { acc, thread } = t;
  const node = `${messagesNode(acc, thread.channel)}/messages`;
  const post = (message: Record<string, unknown>) =>
    graph(node, acc.access_token, { method: "POST", body: { recipient: { id: thread.user_id }, messaging_type: "RESPONSE", message } });
  let r: any, body: string;
  try {
    r = await post({ attachment: { type: "template", payload: { template_type: "generic", elements: cards.map((c) => ({
      title: c.title.trim().slice(0, 80), ...(c.subtitle?.trim() ? { subtitle: c.subtitle.trim().slice(0, 80) } : {}),
      ...(c.image_url ? { image_url: c.image_url } : {}), default_action: { type: "web_url", url: c.url },
      buttons: [{ type: "web_url", url: c.url, title: (c.button?.trim() || "Ver").slice(0, 20) }],
    })) } } });
    body = `[cartões] ${cards.map((c) => c.title).join(" · ")}`;
  } catch (e) {
    console.warn("fluxo: cartões falharam no Direct, mandando links", f.name, (e as Error).message);
    body = cardsNote(cards);
    r = await post({ text: body.slice(0, 1000) });
  }
  const now = new Date().toISOString();
  if (r?.message_id) await db.from("social_messages").upsert({ id: r.message_id, thread_id: thread.id, direction: "out",
    body, sent_by: label(f), sent_at: now, payload: r }, { onConflict: "id" });
  await db.from("social_threads").update({ last_message_at: now, unread: 0 }).eq("id", thread.id);
}

/* ---------- Condição e dados do contato ---------- */

/** Etiquetas e campos conhecidos de quem está no fluxo (contato do WhatsApp ou conversa do Direct + contato ligado). */
async function profileOf(t: Target) {
  const waId = t.kind === "wa" ? t.waId : t.thread.wa_id;
  const { data: c }: { data: Record<string, any> | null } = waId
    ? await db.from("wa_contacts").select("wa_id, name, customer_name, email, alt_phone, document, city, company, tags, custom, stage_id")
      .eq("company_id", t.company).eq("wa_id", waId).maybeSingle()
    : { data: null };
  const fields: Record<string, string> = {};
  if (t.kind === "dm") for (const [k, v] of Object.entries(t.thread.fields ?? {})) if (v != null && v !== "") fields[k] = String(v);
  if (c) {
    for (const [k, col] of Object.entries(CONTACT_COL)) if (c[col]) fields[k] ??= String(c[col]);
    for (const [k, v] of Object.entries((c.custom ?? {}) as Record<string, unknown>)) if (v != null && v !== "") fields[k] ??= String(v);
  }
  const tags = [...new Set([...(t.kind === "dm" ? t.thread.tags ?? [] : []), ...(c?.tags ?? [])])];
  return { contact: c, fields, tags, isContact: !!c };
}

async function condOk(t: Target, cond?: Cond | null) {
  if (!cond?.type) return true;
  const p = await profileOf(t);
  const hasTag = (x?: string) => !!x && p.tags.some((tg) => norm(tg) === norm(x));
  const val = cond.field ? p.fields[cond.field] : undefined;
  switch (cond.type) {
    case "tag": return hasTag(cond.tag);
    case "no_tag": return !hasTag(cond.tag);
    case "field": return !!val;
    case "no_field": return !val;
    case "field_eq": return !!val && norm(val) === norm(cond.value);
    case "contact": return p.isContact;
    case "no_contact": return !p.isContact;
  }
  return true;
}

/* ---------- Enviar dados para webhook (planilha, Zapier, Make) ---------- */

function safeUrl(u?: string | null) {
  try {
    const url = new URL(String(u ?? "").trim());
    const h = url.hostname.toLowerCase();
    if (url.protocol !== "https:" || h === "localhost" || h.endsWith(".local") || h.endsWith(".internal") ||
      /^[\d.]+$/.test(h) || h.includes(":")) return null;
    return url.toString();
  } catch { return null; }
}

async function postWebhook(t: Target, f: Flow, step: number, url: string): Promise<void> {
  const p = await profileOf(t);
  const payload = {
    event: "flow_step", flow: f.name, flow_id: f.id, step: step + 1, at: new Date().toISOString(),
    channel: t.kind === "wa" ? "whatsapp" : t.thread.channel,
    contact: {
      whatsapp: t.kind === "wa" ? t.waId : t.thread.wa_id ?? p.fields.phone ?? null,
      name: p.fields.customer_name ?? p.contact?.name ?? (t.kind === "dm" ? t.thread.name ?? null : null),
      username: t.kind === "dm" ? t.thread.username ?? null : null,
      email: p.fields.email ?? null, document: p.fields.document ?? null, city: p.fields.city ?? null,
      instagram: p.fields.instagram ?? (t.kind === "dm" && t.thread.channel === "instagram" && t.thread.username ? `@${t.thread.username}` : null),
      tags: p.tags, fields: p.fields,
    },
  };
  try {
    const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
      signal: AbortSignal.timeout(8000), redirect: "follow" });
    console.log("fluxo: webhook", f.name, new URL(url).hostname, r.status);
    await ev(t, f, r.ok ? "webhook_ok" : "webhook_fail", step, `HTTP ${r.status}`);
  } catch (e) {
    console.warn("fluxo: webhook falhou", f.name, (e as Error).message);
    await ev(t, f, "webhook_fail", step, (e as Error).message);
  }
}

/* ---------- Só para seguidores (Instagram) ---------- */

/** A pessoa segue a conta? null = não deu para saber (sem o recurso de perfil da Meta): não bloqueia. */
export async function isFollower(acc: SocialAccount, igsid: string): Promise<boolean | null> {
  const tokens = [acc.access_token];
  const page = await linkedPageToken(acc);
  if (page) tokens.push(page.token);
  for (const tk of tokens) {
    try {
      const p = await graph(`${igsid}?fields=is_user_follow_business`, tk);
      if (typeof p.is_user_follow_business === "boolean") return p.is_user_follow_business;
    } catch (e) { console.warn("seguidor: não deu para consultar", igsid, (e as Error).message); }
  }
  return null;
}

/* ---------- Execução ---------- */

/** Envia a mensagem do passo (mídia, texto e botões) e depois os cartões. Com texto substituto (pedido para seguir,
 * pedir de novo) manda só o texto. */
async function send(t: Target, s: Step, f: Flow, text?: string, buttons?: string[]) {
  await (t.kind === "wa" ? sendWa(t, s, f, text, buttons) : sendDm(t, s, f, text, buttons));
  const cards = text === undefined ? cleanCards(s) : [];
  if (cards.length) await (t.kind === "wa" ? sendCardsWa(t, cards, f) : sendCardsDm(t, cards, f));
}

/** Envia os passos a partir de `from`. Para (e fica esperando) em "pedir dado" e em "só seguidores" de quem não segue. */
async function runSteps(f: Flow, t: Target, from = 0, opts: { skipGate?: boolean } = {}) {
  const steps = cleanSteps(f);
  await clearPending(t);
  let sent = 0;
  for (let i = from; i < steps.length; i++) {
    const s = steps[i];
    // condição: se não atender, pula este passo ou encerra o fluxo (o "Já segui" volta ao passo sem testar de novo)
    if (s.cond?.type && !(opts.skipGate && i === from) && !(await condOk(t, s.cond))) {
      if (s.cond_else === "stop") { await ev(t, f, "stopped", i, "condição"); return { flow: f.name, sent, stopped: i + 1 }; }
      continue;
    }
    await sleep(s.delay ?? (i > 0 ? 2 : 0));
    if (s.followers_only && t.kind === "dm" && t.thread.channel === "instagram" && !(opts.skipGate && i === from)) {
      if ((await isFollower(t.acc, t.thread.user_id)) === false) {
        await send(t, s, f, s.gate_text?.trim() || GATE_DEFAULT, [GATE_BUTTON]);
        await setPending(t, f.id, i, "gate");
        return { flow: f.name, sent, waiting: "seguir" };
      }
    }
    await send(t, s, f);
    sent++;
    if (s.text?.trim() || s.media?.url || cleanCards(s).length) await ev(t, f, "sent", i, (s.text ?? "").trim().slice(0, 80) || null);
    const btns = cleanButtons(s.buttons);
    if (btns.length) await ev(t, f, "buttons", i, null, { buttons: btns });
    await applyActions(t, s);
    const hook = safeUrl(s.webhook);
    if (hook) await postWebhook(t, f, i, hook);
    if (s.collect) {
      await setPending(t, f.id, i, "collect");
      return { flow: f.name, sent, waiting: s.collect };
    }
  }
  return { flow: f.name, sent };
}

/** Responde a um fluxo que estava esperando (pedir dado, só seguidores ou o resto de um fluxo de comentário).
 * null = nada esperando (ou a pessoa mudou de assunto): segue o caminho normal (palavra-chave, IA). */
async function continueFlow(t: Target, p: { pending_flow_id?: string | null; pending_step?: number | null; pending_at?: string | null; pending_kind?: string | null },
  text: string | null | undefined) {
  if (!p.pending_flow_id || !p.pending_at) return null;
  const kind = (p.pending_kind ?? "continue") as PendingKind;
  const maxAge = kind === "continue" ? PENDING_DAYS * 86_400_000 : ASK_HOURS * 3_600_000;
  if (Date.now() - new Date(p.pending_at).getTime() > maxAge) { await clearPending(t); return null; }
  const { data: f } = await db.from("auto_flows").select("*").eq("id", p.pending_flow_id).maybeSingle();
  if (!f || f.status === "off") { await clearPending(t); return null; }
  const flow = f as Flow;
  const at = p.pending_step ?? 0;
  const step = cleanSteps(flow)[at];
  if (kind === "continue" || !step) return await runSteps(flow, t, kind === "continue" ? at : at + 1);

  if (kind === "gate" || kind === "gate_retry") {
    const fol = t.kind === "dm" ? await isFollower(t.acc, t.thread.user_id) : null;
    if (fol !== false) return await runSteps(flow, t, at, { skipGate: true });
    if (kind === "gate_retry") { await clearPending(t); return null; }
    await send(t, step, flow, "Ainda não apareceu aqui que você segue 🙈 Segue o perfil e toca em “Já segui” de novo!", [GATE_BUTTON]);
    await setPending(t, flow.id, at, "gate_retry");
    return { flow: flow.name, waiting: "seguir" };
  }

  // pedir dado
  const value = collectValue(step.collect!, text);
  if (value) {
    await saveField(t, step, value);
    await ev(t, flow, "collected", at, fieldKey(step));
    return await runSteps(flow, t, at + 1);
  }
  if (kind === "collect_retry") { await clearPending(t); return null; }   // 2ª resposta inválida: desiste
  await send(t, step, flow, step.collect_retry?.trim() || RETRY_DEFAULT[step.collect!], []);
  await setPending(t, flow.id, at, "collect_retry");
  return { flow: flow.name, waiting: step.collect, retry: true };
}

/* ---------- WhatsApp ---------- */

export async function runWhatsappFlow(f: Flow, phoneNumberId: string, waId: string) {
  const t: Target = { kind: "wa", company: f.company_id, phoneNumberId, waId };
  await ev(t, f, "run");
  const r = await runSteps(f, t);
  await db.rpc("flow_ran", { p_id: f.id });
  return r;
}

/** Contato do WhatsApp com fluxo esperando resposta. */
export async function continueWhatsapp(company: string, phoneNumberId: string, contact: any, text: string | null | undefined) {
  if (!contact?.pending_flow_id) return null;
  return await continueFlow({ kind: "wa", company, phoneNumberId, waId: contact.wa_id }, contact, text);
}

/* ---------- Direct do Instagram / Messenger ---------- */

export async function runDmFlow(f: Flow, acc: SocialAccount, thread: Thread, from = 0) {
  const t: Target = { kind: "dm", company: acc.company_id, acc, thread };
  if (from === 0) await ev(t, f, "run");
  const r = await runSteps(f, t, from);
  if (from === 0) await db.rpc("flow_ran", { p_id: f.id });
  return r;
}

/** Conversa do Direct/Messenger com fluxo esperando resposta. */
export async function continuePending(acc: SocialAccount, thread: any, text?: string | null) {
  if (!thread.pending_flow_id) return null;
  return await continueFlow({ kind: "dm", company: acc.company_id, acc, thread }, thread, text);
}

/* ---------- Comentários ---------- */

export async function runCommentFlow(f: Flow, acc: SocialAccount, c: any) {
  const steps0 = cleanSteps(f);
  if (steps0[0]?.delay) await sleep(steps0[0].delay);   // "esperar antes de responder"
  const now = new Date().toISOString();
  const done: string[] = [];
  // resposta pública (só Instagram: no Facebook exige pages_manage_engagement)
  const pubs = (f.public_replies ?? []).map((p) => p.trim()).filter(Boolean);
  if (pubs.length && c.channel === "instagram") {
    const text = pubs[Math.floor(Math.random() * pubs.length)];
    try {
      const r = await graph(`${c.id}/replies`, acc.access_token, { method: "POST", body: { message: text } });
      if (r.id) await db.from("social_comments").upsert({ id: r.id, channel: c.channel, page_id: c.page_id, media_id: c.media_id,
        media_caption: c.media_caption, media_permalink: c.media_permalink, parent_id: c.id, from_id: acc.ig_user_id,
        from_name: acc.ig_username, body: text, direction: "out", sent_by: label(f), created_at: now }, { onConflict: "id" });
      await db.from("social_comments").update({ replied: true }).eq("id", c.id);
      done.push("público");
    } catch (e) { console.warn("fluxo: resposta pública falhou", f.name, (e as Error).message); }
  }
  // Direct (resposta privada): a Meta aceita 1 mensagem de texto; o resto vai quando a pessoa responder
  const steps = steps0;
  if (steps.length) {
    const first = steps[0];
    // "só para seguidores" no 1º passo: quem não segue recebe o pedido para seguir
    const gated = first.followers_only && c.channel === "instagram" && c.from_id && (await isFollower(acc, c.from_id)) === false;
    const text = gated ? (first.gate_text?.trim() || GATE_DEFAULT) : (first.text?.trim() || "👇");
    const buttons = gated ? [GATE_BUTTON] : first.buttons;
    const sendPrivate = (withButtons: boolean) => {
      const message: Record<string, unknown> = { text };
      const qr = withButtons ? quickReplies(buttons) : undefined;
      if (qr) message.quick_replies = qr;
      return graph(`${messagesNode(acc, c.channel)}/messages`, acc.access_token, {
        method: "POST", body: { recipient: { comment_id: c.id }, message },
      });
    };
    let r: any;
    try { r = await sendPrivate(true); }
    catch (e) {
      if (!quickReplies(buttons)) throw e;
      console.warn("fluxo: resposta privada com botões falhou, enviando sem", (e as Error).message);
      r = await sendPrivate(false);
    }
    await db.from("social_comments").update({ private_replied: true }).eq("id", c.id);
    done.push("privado");
    if (r.recipient_id) {
      const tid = await ensureThread(acc, c.channel === "instagram" ? "instagram" : "messenger", r.recipient_id);
      if (r.message_id) await db.from("social_messages").upsert({ id: r.message_id, thread_id: tid, direction: "out", body: text,
        sent_by: label(f), sent_at: now, payload: { ...r, from_comment: c.id } }, { onConflict: "id" });
      await db.from("social_threads").update({ last_message_at: now }).eq("id", tid);
      const { data: thread } = await db.from("social_threads").select("*").eq("id", tid).single();
      const t: Target = { kind: "dm", company: acc.company_id, acc, thread };
      await ev(t, f, "run", null, "comentário");
      await ev(t, f, "sent", 0, text.slice(0, 80));
      const btns = cleanButtons(buttons);
      if (btns.length && !gated) await ev(t, f, "buttons", 0, null, { buttons: btns });
      if (gated) await setPending(t, f.id, 0, "gate");
      else {
        // (a resposta privada é só texto: mídia no 1º passo de um fluxo de comentário não vai — o painel avisa)
        await applyActions(t, first);
        const hook = safeUrl(first.webhook);
        if (hook) await postWebhook(t, f, 0, hook);
        if (first.collect) await setPending(t, f.id, 0, "collect");
        else if (steps.length > 1) await setPending(t, f.id, 1, "continue");
      }
    }
  }
  await db.rpc("flow_ran", { p_id: f.id });
  return { flow: f.name, done };
}
