// Webhook da Cloud API do WhatsApp (com coexistência)
// Secrets necessários: WA_VERIFY_TOKEN, WA_APP_SECRET
// (SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY já existem nas Edge Functions)
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { handleSocialWebhook, socialBotQueue } from "../_shared/social.ts";
import { companyOfNumber } from "../_shared/wa.ts";

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
);
const VERIFY_TOKEN = Deno.env.get("WA_VERIFY_TOKEN") ?? "";
const APP_SECRET = Deno.env.get("WA_APP_SECRET") ?? "";
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const BOT_TYPES = new Set(["text", "button", "interactive"]);
// Palavras de descadastro de mensagens de marketing
const OPT_OUT = /^(sair|parar|pare|stop|descadastrar|cancelar inscri[cç][aã]o|n[aã]o quero (mais )?receber|parar promo[cç][oõ]es)\.?!?$/i;
const OPT_IN = /^(voltar|quero receber|aceito receber|sim,? quero receber)\.?!?$/i;
const botQueue: Promise<unknown>[] = [];

function triggerBot(wa_id: string, phone_number_id?: string, trigger = "message") {
  if (!phone_number_id) return;
  botQueue.push(fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/bot-reply`, {
    method: "POST",
    headers: { Authorization: `Bearer ${SERVICE_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ mode: "reply", wa_id, phone_number_id, trigger }),
  }).then((r) => r.text()).then((t) => console.log("bot", wa_id, t))
    .catch((e) => console.error("bot falhou", e)));
}

const digits = (s?: string) => (s ?? "").replace(/\D/g, "");
const ts = (t?: string | number) => (t ? new Date(Number(t) * 1000).toISOString() : null);

function textOf(m: any): string | null {
  switch (m?.type) {
    case "text": return m.text?.body ?? null;
    case "image": case "video": case "document": case "audio": case "sticker":
      return m[m.type]?.caption ?? `[${m.type}]`;
    case "interactive":
      return m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? "[interactive]";
    case "button": return m.button?.text ?? "[button]";
    case "reaction": return m.reaction?.emoji ?? "[reaction]";
    case "location": return `[location] ${m.location?.latitude},${m.location?.longitude}`;
    case "template": return "[template]";
    case "request_welcome": return "[abriu a conversa]";
    default: return m?.type ? `[${m.type}]` : null;
  }
}

async function validSignature(raw: string, header: string | null) {
  if (!APP_SECRET) return true; // configure WA_APP_SECRET em produção
  if (!header?.startsWith("sha256=")) return false;
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(APP_SECRET),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(raw));
  const hex = [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return hex === header.slice(7);
}

// Empresa dona do número que recebeu o evento (multiempresas)
let cid = "";
async function upsertContact(wa_id: string, extra: Record<string, unknown> = {}) {
  if (!wa_id) return;
  await supabase.from("wa_contacts").upsert(
    { company_id: cid, wa_id, updated_at: new Date().toISOString(), ...extra },
    { onConflict: "company_id,wa_id" },
  );
}

async function saveMessage(row: {
  id: string; wa_id: string; direction: "in" | "out";
  source: "cloud_api" | "app" | "history"; m: any; status?: string; bpn?: string;
}) {
  await upsertContact(row.wa_id, { last_message_at: ts(row.m.timestamp) });
  await supabase.from("wa_messages").upsert({
    id: row.id, company_id: cid, wa_id: row.wa_id, direction: row.direction, source: row.source,
    type: row.m.type, body: textOf(row.m), status: row.status ?? null,
    payload: row.m, sent_at: ts(row.m.timestamp),
    business_phone_number_id: row.bpn ?? null,
  }, { onConflict: "id", ignoreDuplicates: row.source === "history" });
}

async function handleChange(field: string, value: any) {
  const business = digits(value?.metadata?.display_phone_number);
  const bpn: string | undefined = value?.metadata?.phone_number_id;
  cid = await companyOfNumber(bpn);

  if (field === "messages") {
    const names: Record<string, string> = {};
    for (const c of value.contacts ?? []) names[c.wa_id] = c.profile?.name;
    for (const m of value.messages ?? []) {
      const wa_id = digits(m.from);
      await upsertContact(wa_id, names[wa_id] ? { name: names[wa_id] } : {});
      await saveMessage({ id: m.id, wa_id, direction: "in", source: "cloud_api", m, bpn });
      const said = (textOf(m) ?? "").trim();
      if (OPT_OUT.test(said)) {
        await supabase.from("wa_contacts").update({ opted_out: true, opted_out_at: new Date().toISOString(), marketing_opt_in: false }).eq("company_id", cid).eq("wa_id", wa_id);
        continue; // não aciona o bot para pedido de descadastro
      }
      if (OPT_IN.test(said)) {
        await supabase.from("wa_contacts").update({ opted_out: false, marketing_opt_in: true, opt_in_at: new Date().toISOString(), opt_in_source: "whatsapp" }).eq("company_id", cid).eq("wa_id", wa_id);
      }
      // Origem do contato: anúncio de clique para WhatsApp (referral) ou conversa direta
      if (m.referral) {
        await supabase.from("wa_contacts").update({ source: `anuncio:${m.referral.source_id ?? m.referral.headline ?? "ctwa"}` }).eq("company_id", cid).eq("wa_id", wa_id).is("source", null);
      }
      if (BOT_TYPES.has(m.type)) triggerBot(wa_id, bpn);
      else if (m.type === "request_welcome") triggerBot(wa_id, bpn, "welcome");   // 1ª conversa (boas-vindas ligada no número)
    }
    for (const s of value.statuses ?? []) {
      const { data } = await supabase.from("wa_messages")
        .update({ status: s.status, error: s.errors ?? null })
        .eq("id", s.id).select("id");
      if (!data?.length && s.recipient_id) {
        // status chegou antes da mensagem ser gravada: cria a linha mínima
        const wa_id = digits(s.recipient_id);
        await upsertContact(wa_id);
        await supabase.from("wa_messages").upsert({
          id: s.id, company_id: cid, wa_id, direction: "out", source: "cloud_api",
          status: s.status, error: s.errors ?? null, payload: {},
          sent_at: ts(s.timestamp), business_phone_number_id: bpn ?? null,
        }, { onConflict: "id", ignoreDuplicates: true });
      }
    }
  }

  // Mensagens enviadas pelo app WhatsApp Business no celular
  if (field === "smb_message_echoes") {
    for (const m of value.message_echoes ?? []) {
      await saveMessage({ id: m.id, wa_id: digits(m.to), direction: "out", source: "app", m, bpn });
    }
  }

  // Histórico (até 180 dias antes da conexão)
  if (field === "history") {
    for (const h of value.history ?? []) {
      for (const t of h.threads ?? []) {
        const wa_id = digits(t.id);
        for (const m of t.messages ?? []) {
          const out = digits(m.from) === business;
          await saveMessage({
            id: m.id, wa_id, direction: out ? "out" : "in", source: "history", m,
            status: m.history_context?.status?.toLowerCase(), bpn,
          });
        }
      }
    }
  }

  // Agenda de contatos do app Business
  if (field === "smb_app_state_sync") {
    for (const s of value.state_sync ?? []) {
      if (s.type !== "contact" || !s.contact) continue;
      const wa_id = digits(s.contact.phone_number);
      if (s.action === "remove") {
        await upsertContact(wa_id, { in_app_contacts: false });
      } else {
        await upsertContact(wa_id, {
          saved_name: s.contact.full_name ?? null,
          first_name: s.contact.first_name ?? null,
          in_app_contacts: true,
        });
      }
    }
  }
}

Deno.serve(async (req) => {
  const url = new URL(req.url);

  // Verificação do webhook pela Meta
  if (req.method === "GET") {
    if (url.searchParams.get("hub.mode") === "subscribe" &&
        url.searchParams.get("hub.verify_token") === VERIFY_TOKEN && VERIFY_TOKEN) {
      return new Response(url.searchParams.get("hub.challenge") ?? "", { status: 200 });
    }
    return new Response("forbidden", { status: 403 });
  }

  if (req.method !== "POST") return new Response("method not allowed", { status: 405 });

  const raw = await req.text();
  if (!(await validSignature(raw, req.headers.get("x-hub-signature-256")))) {
    return new Response("invalid signature", { status: 401 });
  }

  let body: any;
  try { body = JSON.parse(raw); } catch { return new Response("bad json", { status: 400 }); }

  // Instagram (Direct/comentários) e Página do Facebook (Messenger/comentários) usam o mesmo app e a mesma URL
  if (body.object === "instagram" || body.object === "page") {
    await handleSocialWebhook(body);
    if (socialBotQueue.length) EdgeRuntime.waitUntil(Promise.allSettled(socialBotQueue.splice(0)));
    return new Response("ok", { status: 200 });
  }

  for (const entry of body.entry ?? []) {
    for (const change of entry.changes ?? []) {
      // Guarda o evento bruto primeiro: nada se perde mesmo se o parse falhar
      await supabase.from("wa_webhook_events").insert({ field: change.field, payload: change });
      try {
        await handleChange(change.field, change.value);
      } catch (e) {
        console.error("erro processando", change.field, e);
      }
    }
  }
  // Responde rápido à Meta; o bot termina em segundo plano
  if (botQueue.length) EdgeRuntime.waitUntil(Promise.allSettled(botQueue.splice(0)));
  return new Response("ok", { status: 200 });
});
