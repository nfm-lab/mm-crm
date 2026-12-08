// Envia mensagens do WhatsApp pela Cloud API e grava no CRM
// Corpo (texto):  { "to": "5511999999999", "text": "Olá!", "phone_number_id"?: "..." }
// Corpo (modelo): { "to": "...", "template": { "name": "promo", "language": "pt_BR", "components": [...] } }
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { CORS, crmCtx, db, digits, graph, json, recordOutbound, tokenFor } from "../_shared/wa.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "use POST" }, 405);
  const input = await req.json().catch(() => null);
  if (!input) return json({ error: "JSON inválido" }, 400);
  const ctx = await crmCtx(req, input.company_id);
  if (!ctx) return json({ error: "não autorizado" }, 401);
  const sentBy = ctx.email === "service" ? null : `agent:${ctx.email}`;
  const to = digits(input.to);
  if (!to) return json({ error: "campo 'to' obrigatório" }, 400);
  if (!input.text && !input.template) return json({ error: "envie 'text' ou 'template'" }, 400);

  // Número da empresa: o informado, o da última conversa com o contato, ou o primeiro ativo
  let phoneNumberId: string | undefined = input.phone_number_id;
  if (phoneNumberId) {
    const { data: own } = await db.from("wa_business_numbers").select("phone_number_id")
      .eq("phone_number_id", phoneNumberId).eq("company_id", ctx.company).maybeSingle();
    if (!own) return json({ error: "número não pertence a esta empresa" }, 403);
  }
  if (!phoneNumberId) {
    const { data: last } = await db.from("wa_messages").select("business_phone_number_id")
      .eq("company_id", ctx.company).eq("wa_id", to).not("business_phone_number_id", "is", null).order("sent_at", { ascending: false }).limit(1);
    phoneNumberId = last?.[0]?.business_phone_number_id;
  }
  if (!phoneNumberId) {
    const { data } = await db.from("wa_business_numbers").select("phone_number_id").eq("company_id", ctx.company).eq("active", true).order("created_at").limit(1);
    phoneNumberId = data?.[0]?.phone_number_id;
  }
  if (!phoneNumberId) return json({ error: "nenhum número da empresa ativo" }, 400);

  const message: Record<string, unknown> = { messaging_product: "whatsapp", recipient_type: "individual", to };
  if (input.template) {
    message.type = "template";
    message.template = {
      name: input.template.name,
      language: { code: input.template.language ?? "pt_BR" },
      ...(input.template.components ? { components: input.template.components } : {}),
    };
  } else {
    message.type = "text";
    message.text = { body: String(input.text), preview_url: !!input.preview_url };
  }

  try {
    const out = await graph(`${phoneNumberId}/messages`, await tokenFor(phoneNumberId), { method: "POST", body: message });
    const wamid: string = out.messages?.[0]?.id;
    const waId = digits(out.contacts?.[0]?.wa_id) || to;
    await recordOutbound({
      id: wamid, wa_id: waId, type: message.type as string,
      body: input.text ?? `[modelo] ${input.template?.name}`, payload: message,
      business_phone_number_id: phoneNumberId, sent_by: sentBy,
    });
    return json({ ok: true, id: wamid, to: waId, phone_number_id: phoneNumberId });
  } catch (e) {
    const err = e as Error & { code?: number };
    const hint = err.code === 131047 ? " (fora da janela de 24h: use um modelo aprovado)" : "";
    return json({ error: err.message + hint, code: err.code ?? null }, 400);
  }
});
