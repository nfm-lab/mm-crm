// Sequências do WhatsApp: mensagens programadas para contatos inscritos (por etiqueta, pelo painel ou por um passo
// das Respostas prontas). Chamada pelo agendador (pg_cron mm-crm-sequences, a cada 5 min, header x-cron-key).
//  - passo "template": modelo aprovado (fora da janela de 24 h); MARKETING só para quem aceitou (marketing_opt_in)
//  - passo "text": texto livre, só se o cliente escreveu nas últimas 24 h (senão o passo é pulado)
//  - quem saiu do marketing (opted_out) é retirado; com "parar quando responder", quem respondeu depois de inscrito também
//  - painel: {action:"run_now"} (usuário do painel) processa os vencidos da empresa na hora
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { CORS, crmCtx, db, graph, json, recordOutbound, tokenFor } from "../_shared/wa.ts";

const BATCH = 150;
const CONCURRENCY = 6;
const MAX_ATTEMPTS = 3;
const FATAL = [190, 200, 10, 132000, 132001, 132005, 132007, 132015, 132016, 131031, 368];

type SeqStep = {
  delay_hours?: number; kind?: "template" | "text"; text?: string;
  template_name?: string; language?: string; category?: string;
  params?: { header?: { type: "image" | "text"; link?: string; text?: string }; body?: string[] };
};

function fill(value: string, c: any) {
  const first = (c.customer_name || c.first_name || c.saved_name || c.name || "").split(" ")[0];
  return value
    .replaceAll("{{nome}}", first || "cliente")
    .replaceAll("{{nome_completo}}", c.customer_name || c.saved_name || c.name || "cliente")
    .replaceAll("{{empresa}}", c.company || "")
    .replaceAll("{{cidade}}", c.city || "");
}

function templatePayload(s: SeqStep, c: any) {
  const p = s.params ?? {};
  const components: any[] = [];
  if (p.header?.type === "image" && p.header.link) {
    components.push({ type: "header", parameters: [{ type: "image", image: { link: p.header.link } }] });
  } else if (p.header?.type === "text" && p.header.text) {
    components.push({ type: "header", parameters: [{ type: "text", text: fill(p.header.text, c) }] });
  }
  if (Array.isArray(p.body) && p.body.length) {
    components.push({ type: "body", parameters: p.body.map((v) => ({ type: "text", text: fill(v, c) || "-" })) });
  }
  return {
    messaging_product: "whatsapp", recipient_type: "individual", to: c.wa_id, type: "template",
    template: { name: s.template_name, language: { code: s.language || "pt_BR" }, ...(components.length ? { components } : {}) },
  };
}

const hours = (h: unknown) => Math.max(Number(h ?? 0) || 0, 0) * 3_600_000;

async function cronAuthorized(req: Request) {
  const key = req.headers.get("x-cron-key");
  if (!key) return false;
  const { data } = await db.from("internal_settings").select("value").eq("key", "cron_key").single();
  return !!data?.value && data.value === key;
}

async function numberFor(seq: any): Promise<string | null> {
  if (seq.phone_number_id) return seq.phone_number_id;
  const { data } = await db.from("wa_business_numbers").select("phone_number_id").eq("company_id", seq.company_id)
    .eq("active", true).order("created_at").limit(1);
  return data?.[0]?.phone_number_id ?? null;
}

async function processOne(e: any, seq: any, stats: Record<string, number>) {
  const upd = (patch: Record<string, unknown>) =>
    db.from("sequence_enrollments").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", e.id);
  const stop = async (reason: string) => { stats.stopped++; await upd({ status: "stopped", stop_reason: reason }); };
  const steps: SeqStep[] = Array.isArray(seq.steps) ? seq.steps : [];
  const advance = async (sent: boolean, note?: string) => {
    const next = e.step + 1;
    const patch: Record<string, unknown> = { step: next, attempts: 0, last_error: note ?? null,
      ...(sent ? { last_sent_at: new Date().toISOString() } : {}) };
    if (next >= steps.length) Object.assign(patch, { status: "done" });
    else patch.next_at = new Date(Date.now() + hours(steps[next]?.delay_hours)).toISOString();
    await upd(patch);
  };

  const step = steps[e.step];
  if (!step) { stats.done++; return await upd({ status: "done" }); }
  const { data: c } = await db.from("wa_contacts")
    .select("wa_id, name, saved_name, customer_name, first_name, company, city, opted_out, marketing_opt_in")
    .eq("company_id", e.company_id).eq("wa_id", e.wa_id).maybeSingle();
  if (!c) return await stop("contato apagado");
  if (c.opted_out) return await stop("saiu do marketing");
  if (seq.stop_on_reply) {
    const { count } = await db.from("wa_messages").select("id", { count: "exact", head: true })
      .eq("company_id", e.company_id).eq("wa_id", e.wa_id).eq("direction", "in").gt("sent_at", e.enrolled_at);
    if (count) return await stop("respondeu");
  }
  const phoneNumberId = await numberFor(seq);
  if (!phoneNumberId) return await upd({ last_error: "nenhum número conectado", next_at: new Date(Date.now() + 3_600_000).toISOString() });

  let payload: any, body: string, type: string;
  if ((step.kind ?? "template") === "text") {
    const text = fill((step.text ?? "").trim(), c);
    if (!text) { stats.skipped++; return await advance(false, "passo sem texto"); }
    const { data: lastIn } = await db.from("wa_messages").select("sent_at").eq("company_id", e.company_id).eq("wa_id", e.wa_id)
      .eq("direction", "in").order("sent_at", { ascending: false }).limit(1);
    const at = lastIn?.[0]?.sent_at ? new Date(lastIn[0].sent_at).getTime() : 0;
    if (Date.now() - at > 24 * 3_600_000) { stats.skipped++; return await advance(false, "fora da janela de 24 h (texto pulado)"); }
    payload = { messaging_product: "whatsapp", to: e.wa_id, type: "text", text: { body: text } };
    body = text; type = "text";
  } else {
    if (!step.template_name) { stats.skipped++; return await advance(false, "passo sem modelo"); }
    const { data: tpl } = await db.from("wa_templates").select("status, category").eq("company_id", e.company_id)
      .eq("name", step.template_name).eq("language", step.language || "pt_BR").limit(1);
    const t = tpl?.[0];
    if (t && t.status !== "APPROVED") { stats.skipped++; return await advance(false, `modelo ${step.template_name} não aprovado (${t.status})`); }
    if ((t?.category ?? step.category ?? "MARKETING") === "MARKETING" && !c.marketing_opt_in) {
      return await stop("sem consentimento de marketing");
    }
    payload = templatePayload(step, c);
    body = `[modelo] ${step.template_name}`; type = "template";
  }

  try {
    const out = await graph(`${phoneNumberId}/messages`, await tokenFor(phoneNumberId), { method: "POST", body: payload });
    await recordOutbound({ id: out.messages?.[0]?.id, wa_id: e.wa_id, type, body, payload,
      business_phone_number_id: phoneNumberId, sent_by: `seq:${seq.name}`.slice(0, 120) });
    stats.sent++;
    await advance(true);
  } catch (err) {
    const x = err as Error & { code?: number };
    stats.failed++;
    const msg = x.code === 131049 ? "limite de marketing por pessoa (Meta)" : x.code === 131047 ? "fora da janela de 24 h" : x.message;
    console.warn("sequência: envio falhou", seq.name, e.wa_id, x.code, x.message);
    if (FATAL.includes(x.code ?? -1)) {
      // problema da conta/token/modelo: tenta de novo em 1 h sem perder o passo
      return await upd({ last_error: msg, next_at: new Date(Date.now() + 3_600_000).toISOString() });
    }
    if (e.attempts + 1 >= MAX_ATTEMPTS || x.code === 131049 || x.code === 131047) return await advance(false, msg);
    await upd({ last_error: msg, attempts: e.attempts + 1, next_at: new Date(Date.now() + 30 * 60_000).toISOString() });
  }
}

async function runDue(company?: string) {
  let q = db.from("sequence_enrollments").select("*").eq("status", "active").lte("next_at", new Date().toISOString())
    .order("next_at").limit(BATCH);
  if (company) q = q.eq("company_id", company);
  const { data: due, error } = await q;
  if (error) throw new Error(error.message);
  const seqIds = [...new Set((due ?? []).map((e) => e.sequence_id))];
  const { data: seqs } = seqIds.length ? await db.from("sequences").select("*").in("id", seqIds).eq("active", true) : { data: [] };
  const byId = new Map((seqs ?? []).map((s) => [s.id, s]));
  const queue = (due ?? []).filter((e) => byId.has(e.sequence_id));
  const stats = { sent: 0, failed: 0, skipped: 0, stopped: 0, done: 0, due: queue.length };
  const worker = async () => {
    while (queue.length) {
      const e = queue.shift()!;
      try { await processOne(e, byId.get(e.sequence_id), stats); }
      catch (err) { console.error("sequência: erro", e.id, (err as Error).message); }
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  console.log("sequências:", JSON.stringify(stats));
  return stats;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "use POST" }, 405);
  const input = await req.json().catch(() => ({}));
  try {
    if (await cronAuthorized(req)) return json(await runDue());
    const ctx = await crmCtx(req, input.company_id);
    if (!ctx) return json({ error: "não autorizado" }, 401);
    if (input.action === "run_now") return json(await runDue(ctx.company));
    return json({ error: "ação desconhecida" }, 400);
  } catch (e) {
    console.error(e);
    return json({ error: (e as Error).message }, 500);
  }
});
