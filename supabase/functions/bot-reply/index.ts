// Chatbot do CRM (Gemini + base de conhecimento)
// Modo "reply": chamado pelo webhook com a service role; responde o cliente no WhatsApp.
// Modo "test":  chamado pelo painel (usuário logado); só devolve a resposta, não envia nada.
// Secrets: GEMINI_API_KEY, WA_ACCESS_TOKEN
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { graph, recordOutbound, tokenFor } from "../_shared/wa.ts";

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

type Turn = { role: "user" | "model"; text: string };

async function knowledge(query: string): Promise<{ text: string; titles: string[] }> {
  const { data: sources } = await db.from("kb_sources")
    .select("title, content").eq("active", true).eq("status", "ready");
  const all = (sources ?? []).filter((s) => s.content);
  const total = all.reduce((n, s) => n + s.content.length, 0);
  if (total <= KB_FULL_LIMIT) {
    return {
      text: all.map((s) => `### ${s.title}\n${s.content}`).join("\n\n"),
      titles: all.map((s) => s.title),
    };
  }
  const { data: hits } = await db.rpc("kb_search", { q: query, k: 8 });
  const rows = (hits ?? []) as { content: string; title: string }[];
  return {
    text: rows.map((r) => `### ${r.title}\n${r.content}`).join("\n\n"),
    titles: [...new Set(rows.map((r) => r.title))],
  };
}

async function gemini(model: string, system: string, turns: Turn[]): Promise<string> {
  if (!GEMINI_KEY) throw new Error("GEMINI_API_KEY não configurada");
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": GEMINI_KEY },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: turns.map((t) => ({ role: t.role, parts: [{ text: t.text }] })),
        generationConfig: { temperature: 0.4, maxOutputTokens: 800 },
      }),
    },
  );
  const out = await res.json();
  if (!res.ok) throw new Error(`Gemini: ${out.error?.message ?? res.status}`);
  return (out.candidates?.[0]?.content?.parts ?? []).map((p: any) => p.text ?? "").join("").trim();
}

function systemPrompt(instructions: string, kb: string) {
  return `${instructions}

Regras:
- Use somente as informações da BASE DE CONHECIMENTO abaixo para fatos sobre a loja (produtos, preços, prazos, políticas).
- Se a base não tiver a resposta, ou o cliente pedir para falar com uma pessoa, ou for reclamação, responda exatamente ${HANDOFF}
- Respostas curtas, próprias para WhatsApp. Não invente links, preços nem prazos.

BASE DE CONHECIMENTO:
${kb || "(vazia)"}`;
}

async function answer(turns: Turn[]) {
  const { data: s } = await db.from("bot_settings").select("*").eq("id", 1).single();
  const lastUser = [...turns].reverse().find((t) => t.role === "user")?.text ?? "";
  const kb = await knowledge(lastUser);
  const reply = await gemini(s.model || "gemini-flash-latest", systemPrompt(s.instructions, kb.text), turns);
  return { settings: s, reply, sources: kb.titles };
}

async function sendText(phoneNumberId: string, to: string, text: string) {
  const payload = { messaging_product: "whatsapp", to, type: "text", text: { body: text } };
  const out = await graph(`${phoneNumberId}/messages`, await tokenFor(phoneNumberId), { method: "POST", body: payload });
  await recordOutbound({ id: out.messages?.[0]?.id, wa_id: to, type: "text", body: text, payload,
    business_phone_number_id: phoneNumberId, sent_by: "bot" });
}

async function handoff(waId: string, phoneNumberId: string, message: string) {
  if (message) await sendText(phoneNumberId, waId, message);
  const { data: c } = await db.from("wa_contacts").select("tags").eq("wa_id", waId).single();
  const tags = Array.from(new Set([...(c?.tags ?? []), "humano"]));
  await db.from("wa_contacts").update({ bot_enabled: false, tags }).eq("wa_id", waId);
}

async function replyToContact(waId: string, phoneNumberId: string) {
  const { data: s } = await db.from("bot_settings").select("*").eq("id", 1).single();
  if (!s?.enabled) return { skipped: "bot desligado" };
  const { data: contact } = await db.from("wa_contacts").select("*").eq("wa_id", waId).single();
  if (!contact?.bot_enabled) return { skipped: "bot desligado para o contato" };

  const { data: msgs } = await db.from("wa_messages")
    .select("direction, source, body, sent_by, sent_at, type")
    .eq("wa_id", waId).order("sent_at", { ascending: false }).limit(14);
  const recent = (msgs ?? []).reverse();
  const last = recent[recent.length - 1];
  if (!last || last.direction !== "in") return { skipped: "última mensagem não é do cliente" };

  // Humano respondeu há pouco (pelo painel ou pelo app no celular): bot não interfere
  const pauseMin = Number(s.human_pause_minutes ?? 0);
  const pauseSince = Date.now() - pauseMin * 60_000;
  const humanRecent = pauseMin > 0 && recent.some((m) => m.direction === "out" && m.sent_by !== "bot" &&
    new Date(m.sent_at).getTime() > pauseSince);
  if (humanRecent) return { skipped: "atendimento humano em andamento" };

  const text = (last.body ?? "").toLowerCase();
  if ((s.handoff_keywords ?? []).some((k: string) => k && text.includes(k.toLowerCase()))) {
    await handoff(waId, phoneNumberId, s.handoff_message);
    return { handoff: true, reason: "palavra-chave" };
  }

  const turns: Turn[] = recent.filter((m) => m.body)
    .map((m) => ({ role: m.direction === "in" ? "user" : "model", text: m.body }));
  // Gemini exige que a conversa comece pelo usuário
  while (turns.length && turns[0].role !== "user") turns.shift();

  const { reply } = await answer(turns);
  if (!reply || reply.includes(HANDOFF)) {
    await handoff(waId, phoneNumberId, s.handoff_message);
    return { handoff: true, reason: "sem resposta na base" };
  }
  await sendText(phoneNumberId, waId, reply);
  return { replied: true };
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
      return json(await replyToContact(input.wa_id, input.phone_number_id));
    }
    if (input.mode === "test") {
      const user = createClient(SB_URL, ANON_KEY, { global: { headers: { Authorization: `Bearer ${token}` } } });
      const { data: ok } = await user.rpc("is_crm_user");
      if (!ok) return json({ error: "não autorizado" }, 401);
      const turns: Turn[] = (input.messages ?? []).filter((m: any) => m.text)
        .map((m: any) => ({ role: m.role === "bot" ? "model" : "user", text: m.text }));
      const { reply, sources } = await answer(turns);
      return json({ reply, handoff: reply.includes(HANDOFF), sources });
    }
    return json({ error: "mode deve ser 'reply' ou 'test'" }, 400);
  } catch (e) {
    console.error(e);
    return json({ error: String((e as Error).message ?? e) }, 500);
  }
});
