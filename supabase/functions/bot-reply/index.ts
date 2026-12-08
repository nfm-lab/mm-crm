// Chatbot do CRM (Gemini + base de conhecimento)
// Modo "reply": chamado pelo webhook com a service role; responde o cliente no WhatsApp.
// Modo "social_dm":      chamado pelo webhook; responde Direct do Instagram / Messenger (conta com bot_dm ligado).
// Modo "social_comment": chamado pelo webhook; responde comentário (público no Instagram, privado no Direct/Messenger).
// Antes da IA vêm as Respostas prontas (auto_flows, _shared/flows.ts), que funcionam mesmo com a IA desligada.
// Modo "test":  chamado pelo painel (usuário logado); só devolve a resposta, não envia nada.
// Secrets: GEMINI_API_KEY, WA_ACCESS_TOKEN
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { companyOfNumber, crmCtx, graph, recordOutbound, tokenFor } from "../_shared/wa.ts";
import { accountBy, ensureThread, messagesNode } from "../_shared/social.ts";
import { continuePending, continueWhatsapp, defaultRecentlySent, findFlow, runCommentFlow, runDmFlow, runWhatsappFlow, trackClick, Trigger, waConv } from "../_shared/flows.ts";

const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
const GEMINI_KEY = Deno.env.get("GEMINI_API_KEY") ?? "";
const db = createClient(SB_URL, SERVICE_KEY);

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (d: unknown, s = 200) =>
  new Response(JSON.stringify(d), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });

const KB_FULL_LIMIT = 24000;   // se a base inteira couber, vai inteira no prompt
const HANDOFF = "[HANDOFF]";
/** Mensagem enviada por uma pessoa da equipe (não pelo bot nem por Resposta pronta) e que não falhou. */
const isHuman = (m: { direction: string; sent_by?: string | null; status?: string | null }) =>
  m.direction === "out" && m.sent_by !== "bot" && !(m.sent_by ?? "").startsWith("flow:") && m.status !== "failed";

type Turn = { role: "user" | "model"; text: string };

async function knowledge(company: string, query: string): Promise<{ text: string; titles: string[] }> {
  const { data: sources } = await db.from("kb_sources")
    .select("title, content").eq("company_id", company).eq("active", true).eq("status", "ready");
  const all = (sources ?? []).filter((s) => s.content);
  const total = all.reduce((n, s) => n + s.content.length, 0);
  if (total <= KB_FULL_LIMIT) {
    return {
      text: all.map((s) => `### ${s.title}\n${s.content}`).join("\n\n"),
      titles: all.map((s) => s.title),
    };
  }
  const { data: hits } = await db.rpc("kb_search", { q: query, k: 8, p_company: company });
  const rows = (hits ?? []) as { content: string; title: string }[];
  return {
    text: rows.map((r) => `### ${r.title}\n${r.content}`).join("\n\n"),
    titles: [...new Set(rows.map((r) => r.title))],
  };
}

// Gemini gratuito às vezes responde "high demand" (503) ou limite (429): tenta de novo e cai para outros modelos
const FALLBACK_MODELS = ["gemini-flash-latest", "gemini-flash-lite-latest", "gemini-3.5-flash-lite"]; // 2.5 não aceita contas novas
const TRANSIENT = [429, 500, 503, 504];

async function gemini(model: string, system: string, turns: Turn[]): Promise<string> {
  const models = [model, ...FALLBACK_MODELS.filter((m) => m !== model)];
  let last: Error | null = null;
  for (let i = 0; i < models.length; i++) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const out = await geminiOnce(models[i], system, turns);
        if (i > 0 || attempt > 0) console.log("gemini: respondeu com", models[i], "tentativa", attempt + 1);
        return out;
      } catch (e) {
        last = e as Error;
        const status = (e as Error & { status?: number }).status ?? 0;
        console.warn("gemini falhou", models[i], status, last.message);
        if (status === 404) break;                          // modelo não existe: próximo
        if (!TRANSIENT.includes(status)) throw e;           // chave errada, pedido inválido etc.
        if (attempt === 0) await new Promise((r) => setTimeout(r, 1500));
      }
    }
  }
  throw new Error(`Gemini indisponível no momento (todos os modelos ocupados). Tente de novo em alguns minutos. Último erro: ${last?.message}`);
}

async function geminiOnce(model: string, system: string, turns: Turn[]): Promise<string> {
  if (!GEMINI_KEY) throw new Error("GEMINI_API_KEY não configurada");
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": GEMINI_KEY },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: turns.map((t) => ({ role: t.role, parts: [{ text: t.text }] })),
        generationConfig: { temperature: 0.4, maxOutputTokens: 2048 }, // modelos com "thinking" gastam parte desse limite
      }),
    },
  );
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(`Gemini (${model}): ${out.error?.message ?? res.status}`), { status: res.status });
  return (out.candidates?.[0]?.content?.parts ?? []).map((p: any) => p.text ?? "").join("").trim();
}

type Channel = "whatsapp" | "dm" | "comment";
const STYLE: Record<Channel, string> = {
  whatsapp: "Respostas curtas, próprias para WhatsApp.",
  dm: "Respostas curtas, próprias para o Direct do Instagram / Messenger.",
  comment: "Você está respondendo um COMENTÁRIO PÚBLICO num post: no máximo 2 frases, simpático, sem pedir nem expor dados pessoais " +
    "(telefone, CNPJ, endereço, pedidos). Se a dúvida exigir detalhes, convide a pessoa a chamar no Direct.",
};

function systemPrompt(instructions: string, kb: string, channel: Channel = "whatsapp") {
  return `${instructions}

Regras:
- Use somente as informações da BASE DE CONHECIMENTO abaixo para fatos sobre a loja (produtos, preços, prazos, políticas).
- Se a base não tiver a resposta, ou o cliente pedir para falar com uma pessoa, ou for reclamação, responda exatamente ${HANDOFF}
- ${STYLE[channel]} Não invente links, preços nem prazos.

BASE DE CONHECIMENTO:
${kb || "(vazia)"}`;
}

const settingsOf = async (company: string) =>
  (await db.from("bot_settings").select("*").eq("company_id", company).maybeSingle()).data;

async function answer(company: string, turns: Turn[], channel: Channel = "whatsapp") {
  const s = await settingsOf(company);
  if (!s) throw new Error("Empresa sem configuração do bot");
  const lastUser = [...turns].reverse().find((t) => t.role === "user")?.text ?? "";
  const kb = await knowledge(company, lastUser);
  const reply = await gemini(s.model || "gemini-flash-latest", systemPrompt(s.instructions, kb.text, channel), turns);
  return { settings: s, reply, sources: kb.titles };
}

async function sendText(phoneNumberId: string, to: string, text: string) {
  const payload = { messaging_product: "whatsapp", to, type: "text", text: { body: text } };
  const out = await graph(`${phoneNumberId}/messages`, await tokenFor(phoneNumberId), { method: "POST", body: payload });
  await recordOutbound({ id: out.messages?.[0]?.id, wa_id: to, type: "text", body: text, payload,
    business_phone_number_id: phoneNumberId, sent_by: "bot" });
}

async function handoff(company: string, waId: string, phoneNumberId: string, message: string) {
  if (message) await sendText(phoneNumberId, waId, message);
  const { data: c } = await db.from("wa_contacts").select("tags").eq("company_id", company).eq("wa_id", waId).single();
  const tags = Array.from(new Set([...(c?.tags ?? []), "humano"]));
  await db.from("wa_contacts").update({ bot_enabled: false, tags }).eq("company_id", company).eq("wa_id", waId);
}

async function replyToContact(waId: string, phoneNumberId: string, trigger: Trigger = "message") {
  const company = await companyOfNumber(phoneNumberId);
  const { data: contact } = await db.from("wa_contacts").select("*").eq("company_id", company).eq("wa_id", waId).single();
  const who = [waId, contact?.customer_name, contact?.name];
  // 1ª conversa (mensagem de boas-vindas ligada no número): só o fluxo "Boas-vindas"
  if (trigger === "welcome") {
    if (contact?.bot_enabled === false) return { skipped: "bot desligado para o contato" };
    const flow = await findFlow(company, "whatsapp", phoneNumberId, null, who, null, "welcome");
    return flow ? await runWhatsappFlow(flow, phoneNumberId, waId) : { skipped: "nenhum fluxo de boas-vindas" };
  }
  // Respostas prontas antes da IA: fluxo esperando resposta (pedir dado) → palavra-chave
  if (contact && contact.bot_enabled !== false) {
    const { data: lastIn } = await db.from("wa_messages").select("body").eq("company_id", company).eq("wa_id", waId).eq("direction", "in")
      .order("sent_at", { ascending: false }).limit(1);
    await trackClick(company, waConv(waId), lastIn?.[0]?.body);   // toque num botão de fluxo → relatório
    const pending = await continueWhatsapp(company, phoneNumberId, contact, lastIn?.[0]?.body);
    if (pending) return pending;
    const flow = await findFlow(company, "whatsapp", phoneNumberId, lastIn?.[0]?.body, who);
    if (flow) return await runWhatsappFlow(flow, phoneNumberId, waId);
  }
  // Nenhuma palavra-chave e a IA não vai responder: Resposta padrão (se houver), no máximo 1 vez a cada 12 h
  const fallback = async (why: string) => {
    if (contact?.bot_enabled === false) return { skipped: why };
    const flow = await findFlow(company, "whatsapp", phoneNumberId, null, who, null, "default");
    if (!flow || await defaultRecentlySent(flow, { company, wa_id: waId })) return { skipped: why };
    return await runWhatsappFlow(flow, phoneNumberId, waId);
  };
  const s = await settingsOf(company);
  if (!s?.enabled) return await fallback("bot desligado");
  if (!contact?.bot_enabled) return { skipped: "bot desligado para o contato" };

  const { data: msgs } = await db.from("wa_messages")
    .select("direction, source, body, sent_by, sent_at, type, status")
    .eq("company_id", company).eq("wa_id", waId).order("sent_at", { ascending: false }).limit(14);
  const recent = (msgs ?? []).reverse();
  const last = recent[recent.length - 1];
  if (!last || last.direction !== "in") return { skipped: "última mensagem não é do cliente" };

  // Humano respondeu há pouco (pelo painel ou pelo app no celular): bot não interfere
  const pauseMin = Number(s.human_pause_minutes ?? 0);
  const pauseSince = Date.now() - pauseMin * 60_000;
  const humanRecent = pauseMin > 0 && recent.some((m) => isHuman(m) &&
    new Date(m.sent_at).getTime() > pauseSince);
  if (humanRecent) return { skipped: "atendimento humano em andamento" };

  const text = (last.body ?? "").toLowerCase();
  if ((s.handoff_keywords ?? []).some((k: string) => k && text.includes(k.toLowerCase()))) {
    await handoff(company, waId, phoneNumberId, s.handoff_message);
    return { handoff: true, reason: "palavra-chave" };
  }

  const turns: Turn[] = recent.filter((m) => m.body)
    .map((m) => ({ role: m.direction === "in" ? "user" : "model", text: m.body }));
  // Gemini exige que a conversa comece pelo usuário
  while (turns.length && turns[0].role !== "user") turns.shift();

  const { reply } = await answer(company, turns);
  if (!reply || reply.includes(HANDOFF)) {
    await handoff(company, waId, phoneNumberId, s.handoff_message);
    return { handoff: true, reason: "sem resposta na base" };
  }
  await sendText(phoneNumberId, waId, reply);
  return { replied: true };
}

/* ---------- Instagram / Messenger ---------- */

const norm = (v?: string | null) => (v ?? "").trim().replace(/^@/, "").toLowerCase();
/** Modo teste: com a lista preenchida, o bot só responde quem está nela (por @ ou nome). */
function allowedForTest(list: string[] | null | undefined, ...who: (string | null | undefined)[]) {
  const l = (list ?? []).map(norm).filter(Boolean);
  if (!l.length) return true;
  return who.some((w) => w && l.includes(norm(w)));
}

async function sendSocialDm(acc: any, thread: any, text: string) {
  const r = await graph(`${messagesNode(acc, thread.channel)}/messages`, acc.access_token, {
    method: "POST", body: { recipient: { id: thread.user_id }, messaging_type: "RESPONSE", message: { text } },
  });
  const now = new Date().toISOString();
  // sem ignoreDuplicates: se o eco da Meta chegou antes, corrige o autor para "bot"
  if (r.message_id) await db.from("social_messages").upsert({ id: r.message_id, thread_id: thread.id, direction: "out",
    body: text, sent_by: "bot", sent_at: now, payload: r }, { onConflict: "id" });
  await db.from("social_threads").update({ last_message_at: now, unread: 0 }).eq("id", thread.id);
}

async function replySocialDm(threadId: string, mid?: string, trigger: Trigger = "message", ref?: string | null) {
  const { data: t } = await db.from("social_threads").select("*").eq("id", threadId).single();
  if (!t) return { skipped: "conversa não encontrada" };
  const acc = await accountBy("page_id", t.page_id);
  if (!acc) return { skipped: "conta desconectada" };
  const company = acc.company_id;
  const who = [t.username, t.name];
  let body: string | null = null;
  if (mid) body = (await db.from("social_messages").select("body").eq("id", mid).maybeSingle()).data?.body ?? null;
  if (body) await trackClick(company, t.id, body);   // toque num botão de fluxo → relatório
  if (t.bot_enabled) {
    // 1) link ig.me/m.me com ref; 2) story (resposta/menção); 3) resto de um fluxo de comentário; 4) palavra-chave
    if (trigger !== "message") {
      const flow = await findFlow(company, "dm", acc.page_id, body, who, null, trigger, ref);
      if (flow) return await runDmFlow(flow, acc, t);
      if (trigger === "ref" && !mid) return { skipped: `nenhum fluxo para o ref ${ref}` };
    }
    const pending = await continuePending(acc, t, body);
    if (pending) return pending;
    if (body) {
      const flow = await findFlow(company, "dm", acc.page_id, body, who);
      if (flow) return await runDmFlow(flow, acc, t);
    }
  }
  // Nenhum fluxo casou e a IA não vai responder: Resposta padrão (se houver), no máximo 1 vez a cada 12 h
  const fallback = async (why: string) => {
    if (!t.bot_enabled || !mid) return { skipped: why };
    const flow = await findFlow(company, "dm", acc.page_id, body, who, null, "default");
    if (!flow || await defaultRecentlySent(flow, { thread_id: t.id })) return { skipped: why };
    return await runDmFlow(flow, acc, t);
  };
  const s = await settingsOf(company);
  if (!s?.enabled) return await fallback("bot desligado");
  if (!t.bot_enabled) return { skipped: "bot pausado nesta conversa" };
  if (!acc.bot_dm) return await fallback("bot desligado no Direct desta conta");
  if (!allowedForTest(s.social_test_users, t.username, t.name)) return await fallback("fora da lista de teste");

  // espera um pouco: o cliente costuma mandar várias mensagens seguidas; só a última dispara a resposta
  await new Promise((r) => setTimeout(r, 4000));
  const { data: msgs } = await db.from("social_messages").select("id, direction, body, sent_by, sent_at")
    .eq("thread_id", threadId).order("sent_at", { ascending: false }).limit(14);
  const recent = (msgs ?? []).reverse();
  const last = recent[recent.length - 1];
  if (!last || last.direction !== "in") return { skipped: "última mensagem não é do cliente" };
  if (mid && last.id !== mid) return { skipped: "chegou mensagem mais nova" };

  const pauseMin = Number(s.human_pause_minutes ?? 0);
  const humanRecent = pauseMin > 0 && recent.some((m) => isHuman(m) &&
    new Date(m.sent_at).getTime() > Date.now() - pauseMin * 60_000);
  if (humanRecent) return { skipped: "atendimento humano em andamento" };

  const handoffSocial = async (reason: string) => {
    if (s.handoff_message) await sendSocialDm(acc, t, s.handoff_message);
    await db.from("social_threads").update({ bot_enabled: false }).eq("id", t.id);
    return { handoff: true, reason };
  };
  const text = (last.body ?? "").toLowerCase();
  if ((s.handoff_keywords ?? []).some((k: string) => k && text.includes(k.toLowerCase()))) return await handoffSocial("palavra-chave");

  const turns: Turn[] = recent.filter((m) => m.body && !/^\[[^\]]+\]$/.test(m.body))
    .map((m) => ({ role: m.direction === "in" ? "user" : "model", text: m.body }));
  while (turns.length && turns[0].role !== "user") turns.shift();
  if (!turns.length) return await fallback("sem texto");
  const { reply } = await answer(company, turns, "dm");
  if (!reply || reply.includes(HANDOFF)) return await handoffSocial("sem resposta na base");
  await sendSocialDm(acc, t, reply);
  return { replied: true };
}

async function replySocialComment(commentId: string) {
  const { data: c } = await db.from("social_comments").select("*").eq("id", commentId).single();
  if (!c || c.direction !== "in" || c.bot_replied || c.replied || c.private_replied || c.hidden) return { skipped: "comentário já tratado" };
  const acc = await accountBy("page_id", c.page_id);
  if (!acc) return { skipped: "conta desconectada" };
  // marca antes de responder: o webhook pode repetir o evento
  const claim = async () => {
    const { data: claimed } = await db.from("social_comments").update({ bot_replied: true })
      .eq("id", c.id).eq("bot_replied", false).select("id");
    return !!claimed?.length;
  };
  // Resposta pronta por palavra-chave (ex.: "comente BANANA e receba o PDF no Direct")
  const flow = c.parent_id ? null : await findFlow(acc.company_id, "comment", acc.page_id, c.body, [c.from_name], c.media_id);
  if (flow) {
    if (!(await claim())) return { skipped: "já em resposta" };
    return await runCommentFlow(flow, acc, c);
  }
  const s = await settingsOf(acc.company_id);
  if (!s?.enabled) return { skipped: "bot desligado" };
  const mode = acc.bot_comments ?? "off";
  if (mode === "off") return { skipped: "bot desligado nos comentários desta conta" };
  if (!allowedForTest(s.social_test_users, c.from_name)) return { skipped: "fora da lista de teste" };
  if (!(await claim())) return { skipped: "já em resposta" };

  const context = c.media_caption ? `(Comentário no post com a legenda: "${String(c.media_caption).slice(0, 400)}")\n` : "";
  const { reply } = await answer(acc.company_id, [{ role: "user", text: `${context}${c.body ?? ""}` }], mode === "public" ? "comment" : "dm");
  if (!reply || reply.includes(HANDOFF)) return { skipped: "sem resposta na base (fica para a equipe)" };

  const now = new Date().toISOString();
  // Facebook: resposta pública exige pages_manage_engagement (não está no app) → usa a resposta privada
  if (mode === "public" && c.channel === "instagram") {
    const r = await graph(`${c.id}/replies`, acc.access_token, { method: "POST", body: { message: reply } });
    if (r.id) await db.from("social_comments").upsert({ id: r.id, channel: c.channel, page_id: c.page_id, media_id: c.media_id,
      media_caption: c.media_caption, media_permalink: c.media_permalink, parent_id: c.id, from_id: acc.ig_user_id,
      from_name: acc.ig_username, body: reply, direction: "out", sent_by: "bot", created_at: now }, { onConflict: "id" });
    await db.from("social_comments").update({ replied: true }).eq("id", c.id);
    return { replied: "público" };
  }
  const r = await graph(`${messagesNode(acc, c.channel)}/messages`, acc.access_token, {
    method: "POST", body: { recipient: { comment_id: c.id }, message: { text: reply } },
  });
  await db.from("social_comments").update({ private_replied: true }).eq("id", c.id);
  if (r.recipient_id && r.message_id) {
    const tid = await ensureThread(acc, c.channel === "instagram" ? "instagram" : "messenger", r.recipient_id);
    await db.from("social_messages").upsert({ id: r.message_id, thread_id: tid, direction: "out", body: reply,
      sent_by: "bot", sent_at: now, payload: { ...r, from_comment: c.id } }, { onConflict: "id" });
    await db.from("social_threads").update({ last_message_at: now }).eq("id", tid);
  }
  return { replied: "privado" };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "use POST" }, 405);
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  let input: any;
  try { input = await req.json(); } catch { return json({ error: "JSON inválido" }, 400); }

  try {
    if (input.mode === "reply") {
      if (token !== SERVICE_KEY) return json({ error: "não autorizado" }, 401);
      return json(await replyToContact(input.wa_id, input.phone_number_id, input.trigger ?? "message"));
    }
    if (input.mode === "social_dm" || input.mode === "social_comment") {
      if (token !== SERVICE_KEY) return json({ error: "não autorizado" }, 401);
      return json(input.mode === "social_dm" ? await replySocialDm(input.thread_id, input.mid, input.trigger ?? "message", input.ref) : await replySocialComment(input.comment_id));
    }
    if (input.mode === "test") {
      const ctx = await crmCtx(req, input.company_id);
      if (!ctx) return json({ error: "não autorizado" }, 401);
      const turns: Turn[] = (input.messages ?? []).filter((m: any) => m.text)
        .map((m: any) => ({ role: m.role === "bot" ? "model" : "user", text: m.text }));
      const { reply, sources } = await answer(ctx.company, turns);
      return json({ reply, handoff: reply.includes(HANDOFF), sources });
    }
    return json({ error: "mode deve ser 'reply' ou 'test'" }, 400);
  } catch (e) {
    console.error(e);
    return json({ error: String((e as Error).message ?? e) }, 500);
  }
});
