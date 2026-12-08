// Respostas prontas: fluxos por palavra-chave (sem IA) para WhatsApp, Direct/Messenger e comentários.
// Chamado pelo bot-reply antes da IA. A ordem é: continuação pendente → fluxo por palavra-chave → IA.
import { db, graph, recordOutbound, tokenFor } from "./wa.ts";
import { ensureThread, messagesNode, SocialAccount } from "./social.ts";

export type Step = { text: string; delay?: number; buttons?: string[] };
export type Flow = {
  id: string; name: string; channel: "whatsapp" | "dm" | "comment"; status: "off" | "test" | "on";
  account_id: string | null; keywords: string[]; match: "contains" | "exact" | "any"; media_id: string | null;
  public_replies: string[]; steps: Step[];
};

const MAX_DELAY = 30;          // segundos entre mensagens
const PENDING_DAYS = 7;        // resposta privada a comentário vale por 7 dias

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

/** Lista de teste (bot_settings.social_test_users): @, nomes ou números de WhatsApp. */
async function isTester(who: (string | null | undefined)[]) {
  const { data } = await db.from("bot_settings").select("social_test_users").eq("id", 1).single();
  const list: string[] = data?.social_test_users ?? [];
  return who.some((w) => w && list.some((l) => {
    const d = digits(l);
    if (d.length >= 8 && digits(w).endsWith(d.slice(-8))) return true;
    return norm(l.replace(/^@/, "")) === norm(w.replace(/^@/, ""));
  }));
}

export async function findFlow(channel: Flow["channel"], accountId: string, text: string | null | undefined,
  who: (string | null | undefined)[], mediaId?: string | null): Promise<Flow | null> {
  if (!(text ?? "").trim()) return null;
  const { data } = await db.from("auto_flows").select("*").eq("channel", channel).neq("status", "off");
  const flows = ((data ?? []) as Flow[])
    .filter((f) => (!f.account_id || f.account_id === accountId) && (!f.media_id || f.media_id === mediaId) && matches(f, text))
    // mais específico primeiro: palavra-chave ganha de "qualquer comentário"; post e conta definidos ganham de "qualquer"
    .sort((a, b) => Number(a.match === "any") - Number(b.match === "any") ||
      Number(!!b.media_id) - Number(!!a.media_id) || Number(!!b.account_id) - Number(!!a.account_id));
  for (const f of flows) {
    if (f.status === "on" || await isTester(who)) return f;
  }
  return null;
}

const sleep = (s: number) => new Promise((r) => setTimeout(r, Math.min(Math.max(s, 0), MAX_DELAY) * 1000));
const cleanSteps = (f: Flow) => (f.steps ?? []).filter((s) => s?.text?.trim());
const label = (f: Flow) => `flow:${f.name}`.slice(0, 120);

/* ---------- WhatsApp ---------- */

async function sendWa(phoneNumberId: string, to: string, step: Step, f: Flow) {
  const buttons = (step.buttons ?? []).map((b) => b.trim()).filter(Boolean).slice(0, 3);
  const payload = buttons.length
    ? { messaging_product: "whatsapp", to, type: "interactive", interactive: {
        type: "button", body: { text: step.text.slice(0, 1024) },
        action: { buttons: buttons.map((b, i) => ({ type: "reply", reply: { id: `b${i}`, title: b.slice(0, 20) } })) },
      } }
    : { messaging_product: "whatsapp", to, type: "text", text: { body: step.text } };
  const out = await graph(`${phoneNumberId}/messages`, await tokenFor(phoneNumberId), { method: "POST", body: payload });
  await recordOutbound({ id: out.messages?.[0]?.id, wa_id: to, type: buttons.length ? "interactive" : "text", body: step.text,
    payload, business_phone_number_id: phoneNumberId, sent_by: label(f) });
}

export async function runWhatsappFlow(f: Flow, phoneNumberId: string, waId: string) {
  const steps = cleanSteps(f);
  for (let i = 0; i < steps.length; i++) {
    await sleep(steps[i].delay ?? (i > 0 ? 2 : 0));
    await sendWa(phoneNumberId, waId, steps[i], f);
  }
  await db.rpc("flow_ran", { p_id: f.id });
  return { flow: f.name, sent: steps.length };
}

/* ---------- Direct do Instagram / Messenger ---------- */

const quickReplies = (step: Step) => {
  const b = (step.buttons ?? []).map((x) => x.trim()).filter(Boolean).slice(0, 13);
  return b.length ? b.map((t) => ({ content_type: "text", title: t.slice(0, 20), payload: t.slice(0, 1000) })) : undefined;
};

async function sendDm(acc: SocialAccount, thread: { id: string; channel: "instagram" | "messenger"; user_id: string }, step: Step, f: Flow) {
  const message: Record<string, unknown> = { text: step.text };
  const qr = quickReplies(step);
  if (qr) message.quick_replies = qr;
  const r = await graph(`${messagesNode(acc, thread.channel)}/messages`, acc.access_token, {
    method: "POST", body: { recipient: { id: thread.user_id }, messaging_type: "RESPONSE", message },
  });
  const now = new Date().toISOString();
  if (r.message_id) await db.from("social_messages").upsert({ id: r.message_id, thread_id: thread.id, direction: "out",
    body: step.text, sent_by: label(f), sent_at: now, payload: r }, { onConflict: "id" });
  await db.from("social_threads").update({ last_message_at: now, unread: 0 }).eq("id", thread.id);
}

export async function runDmFlow(f: Flow, acc: SocialAccount, thread: any, from = 0) {
  const steps = cleanSteps(f);
  await db.from("social_threads").update({ pending_flow_id: null, pending_step: null, pending_at: null }).eq("id", thread.id);
  for (let i = from; i < steps.length; i++) {
    await sleep(steps[i].delay ?? (i > 0 ? 2 : 0));
    await sendDm(acc, thread, steps[i], f);
  }
  if (from === 0) await db.rpc("flow_ran", { p_id: f.id });
  return { flow: f.name, sent: steps.length - from };
}

/** Continua um fluxo de comentário quando a pessoa responde no Direct. */
export async function continuePending(acc: SocialAccount, thread: any) {
  if (!thread.pending_flow_id || !thread.pending_at) return null;
  if (Date.now() - new Date(thread.pending_at).getTime() > PENDING_DAYS * 86_400_000) return null;
  const { data: f } = await db.from("auto_flows").select("*").eq("id", thread.pending_flow_id).maybeSingle();
  if (!f || f.status === "off") return null;
  return await runDmFlow(f as Flow, acc, thread, thread.pending_step ?? 1);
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
  // Direct (resposta privada): a Meta aceita 1 mensagem; o resto vai quando a pessoa responder
  const steps = cleanSteps(f);
  if (steps.length) {
    const first = steps[0];
    const send = (withButtons: boolean) => {
      const message: Record<string, unknown> = { text: first.text };
      const qr = withButtons ? quickReplies(first) : undefined;
      if (qr) message.quick_replies = qr;
      return graph(`${messagesNode(acc, c.channel)}/messages`, acc.access_token, {
        method: "POST", body: { recipient: { comment_id: c.id }, message },
      });
    };
    let r: any;
    try { r = await send(true); }
    catch (e) {
      if (!quickReplies(first)) throw e;
      console.warn("fluxo: resposta privada com botões falhou, enviando sem", (e as Error).message);
      r = await send(false);
    }
    await db.from("social_comments").update({ private_replied: true }).eq("id", c.id);
    done.push("privado");
    if (r.recipient_id) {
      const tid = await ensureThread(acc, c.channel === "instagram" ? "instagram" : "messenger", r.recipient_id);
      if (r.message_id) await db.from("social_messages").upsert({ id: r.message_id, thread_id: tid, direction: "out", body: first.text,
        sent_by: label(f), sent_at: now, payload: { ...r, from_comment: c.id } }, { onConflict: "id" });
      await db.from("social_threads").update({ last_message_at: now,
        ...(steps.length > 1 ? { pending_flow_id: f.id, pending_step: 1, pending_at: now } : {}) }).eq("id", tid);
    }
  }
  await db.rpc("flow_ran", { p_id: f.id });
  return { flow: f.name, done };
}
