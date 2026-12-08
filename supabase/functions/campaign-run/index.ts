// Fila de disparos (campanhas com modelos aprovados)
//  - {action:"start", campaign_id}    → monta o público e começa a enviar (usuário do painel)
//  - {action:"pause"|"resume"|"cancel", campaign_id}
//  - {action:"preview", audience}     → conta o público e estima o custo, sem enviar
//  - chamada do agendador (header x-cron-key) → inicia campanhas agendadas e continua as em andamento
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { CORS, crmCtx, db, graph, json, recordOutbound, SB_URL, SERVICE_KEY, tokenFor } from "../_shared/wa.ts";

const BATCH = 120;          // mensagens por execução
const CONCURRENCY = 8;      // envios simultâneos (bem abaixo do limite de 80/s da Cloud API)

type Audience = { stage_ids?: number[]; tags?: string[]; only_opt_in?: boolean; wa_ids?: string[]; list_ids?: string[] };

async function audienceContacts(company: string, a: Audience) {
  let q = db.from("wa_contacts").select("wa_id, name, saved_name, customer_name, first_name, company, city, opted_out, marketing_opt_in")
    .eq("company_id", company);
  // Listas de transmissão: o público é a soma dos membros (combinada com os demais filtros)
  let ids = a.wa_ids ?? [];
  if (a.list_ids?.length) {
    const { data: members } = await db.from("contact_list_members").select("wa_id").eq("company_id", company).in("list_id", a.list_ids).limit(50000);
    ids = [...new Set([...ids, ...(members ?? []).map((m) => m.wa_id)])];
    if (!ids.length) return { all: [], eligible: [], excluded_opt_out: 0, excluded_no_opt_in: 0 };
  }
  if (ids.length) q = q.in("wa_id", ids);
  if (a.stage_ids?.length) q = q.in("stage_id", a.stage_ids);
  if (a.tags?.length) q = q.overlaps("tags", a.tags);
  const { data, error } = await q.limit(20000);
  if (error) throw new Error(error.message);
  const all = data ?? [];
  const eligible = all.filter((c) => !c.opted_out && (!a.only_opt_in || c.marketing_opt_in));
  return { all, eligible, excluded_opt_out: all.filter((c) => c.opted_out).length,
           excluded_no_opt_in: a.only_opt_in ? all.filter((c) => !c.opted_out && !c.marketing_opt_in).length : 0 };
}

function fill(value: string, c: any) {
  const first = (c.customer_name || c.first_name || c.saved_name || c.name || "").split(" ")[0];
  return value
    .replaceAll("{{nome}}", first || "cliente")
    .replaceAll("{{nome_completo}}", c.customer_name || c.saved_name || c.name || "cliente")
    .replaceAll("{{empresa}}", c.company || "")
    .replaceAll("{{cidade}}", c.city || "");
}

function templatePayload(campaign: any, c: any) {
  const p = campaign.params ?? {};
  const components: any[] = [];
  if (p.header?.type === "image" && p.header.link) {
    components.push({ type: "header", parameters: [{ type: "image", image: { link: p.header.link } }] });
  } else if (p.header?.type === "text" && p.header.text) {
    components.push({ type: "header", parameters: [{ type: "text", text: fill(p.header.text, c) }] });
  }
  if (Array.isArray(p.body) && p.body.length) {
    components.push({ type: "body", parameters: p.body.map((v: string) => ({ type: "text", text: fill(v, c) || "-" })) });
  }
  return {
    messaging_product: "whatsapp", recipient_type: "individual", to: c.wa_id, type: "template",
    template: { name: campaign.template_name, language: { code: campaign.language },
                ...(components.length ? { components } : {}) },
  };
}

async function startCampaign(id: string) {
  const { data: camp } = await db.from("campaigns").select("*").eq("id", id).single();
  if (!camp) throw new Error("campanha não encontrada");
  if (!["draft", "scheduled", "paused"].includes(camp.status)) return camp;
  const { count } = await db.from("campaign_recipients").select("*", { count: "exact", head: true }).eq("campaign_id", id);
  if (!count) {
    const { all } = await audienceContacts(camp.company_id, camp.audience ?? {});
    const a: Audience = camp.audience ?? {};
    const rows = all.map((c) => ({
      campaign_id: id, company_id: camp.company_id, wa_id: c.wa_id,
      status: c.opted_out || (a.only_opt_in && !c.marketing_opt_in) ? "skipped" : "pending",
      error: c.opted_out ? "descadastrado" : (a.only_opt_in && !c.marketing_opt_in) ? "sem consentimento" : null,
    }));
    for (let i = 0; i < rows.length; i += 1000) {
      await db.from("campaign_recipients").upsert(rows.slice(i, i + 1000), { onConflict: "campaign_id,wa_id", ignoreDuplicates: true });
    }
  }
  await db.from("campaigns").update({ status: "running", started_at: camp.started_at ?? new Date().toISOString() }).eq("id", id);
  return { ...camp, status: "running" };
}

async function processBatch(id: string): Promise<{ sent: number; failed: number; remaining: number }> {
  const { data: camp } = await db.from("campaigns").select("*").eq("id", id).single();
  if (!camp || camp.status !== "running") return { sent: 0, failed: 0, remaining: 0 };
  const token = await tokenFor(camp.phone_number_id);
  const { data: pend } = await db.from("campaign_recipients").select("wa_id").eq("campaign_id", id).eq("status", "pending").limit(BATCH);
  const ids = (pend ?? []).map((r) => r.wa_id);
  if (!ids.length) {
    await db.from("campaigns").update({ status: "done", finished_at: new Date().toISOString() }).eq("id", id);
    return { sent: 0, failed: 0, remaining: 0 };
  }
  const { data: contacts } = await db.from("wa_contacts").select("wa_id, name, saved_name, customer_name, first_name, company, city, opted_out")
    .eq("company_id", camp.company_id).in("wa_id", ids);
  let sent = 0, failed = 0;
  const queue = [...(contacts ?? [])];
  async function worker() {
    while (queue.length) {
      const c = queue.shift()!;
      if (c.opted_out) {
        await db.from("campaign_recipients").update({ status: "skipped", error: "descadastrado" }).eq("campaign_id", id).eq("wa_id", c.wa_id);
        continue;
      }
      const payload = templatePayload(camp, c);
      try {
        const out = await graph(`${camp.phone_number_id}/messages`, token, { method: "POST", body: payload });
        const mid = out.messages?.[0]?.id;
        await recordOutbound({ id: mid, wa_id: c.wa_id, type: "template", body: `[modelo] ${camp.template_name}`,
          payload, business_phone_number_id: camp.phone_number_id, sent_by: `campaign:${id}` });
        await db.from("campaign_recipients").update({ status: "sent", message_id: mid, sent_at: new Date().toISOString(), error: null })
          .eq("campaign_id", id).eq("wa_id", c.wa_id);
        sent++;
      } catch (e) {
        const err = e as Error & { code?: number };
        const msg = err.code === 131049 ? "limite de marketing por pessoa (Meta)" : err.message;
        await db.from("campaign_recipients").update({ status: "failed", error: msg, sent_at: new Date().toISOString() })
          .eq("campaign_id", id).eq("wa_id", c.wa_id);
        failed++;
        // Erros de conta/token/modelo: pausa a campanha em vez de queimar o público inteiro
        if ([190, 200, 10, 132000, 132001, 132005, 132007, 132015, 132016, 131031, 368].includes(err.code ?? -1)) {
          await db.from("campaigns").update({ status: "paused" }).eq("id", id);
          queue.length = 0;
        }
      }
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  const { count } = await db.from("campaign_recipients").select("*", { count: "exact", head: true })
    .eq("campaign_id", id).eq("status", "pending");
  if (!count) {
    await db.from("campaigns").update({ status: "done", finished_at: new Date().toISOString() }).eq("id", id).eq("status", "running");
  }
  return { sent, failed, remaining: count ?? 0 };
}

/** Continua o envio em segundo plano chamando a própria função. */
function continueLater(id: string) {
  EdgeRuntime.waitUntil((async () => {
    const { data } = await db.from("internal_settings").select("value").eq("key", "cron_key").single();
    await fetch(`${SB_URL}/functions/v1/campaign-run`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-cron-key": data?.value ?? "", Authorization: `Bearer ${SERVICE_KEY}` },
      body: JSON.stringify({ action: "continue", campaign_id: id }),
    }).catch((e) => console.error("continuação falhou", e));
  })());
}

async function cronAuthorized(req: Request) {
  const key = req.headers.get("x-cron-key");
  if (!key) return false;
  const { data } = await db.from("internal_settings").select("value").eq("key", "cron_key").single();
  return !!data?.value && data.value === key;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "use POST" }, 405);
  const input = await req.json().catch(() => ({}));

  try {
    // Agendador / continuação automática
    if (await cronAuthorized(req)) {
      if (input.action === "continue" && input.campaign_id) {
        const r = await processBatch(input.campaign_id);
        if (r.remaining > 0) continueLater(input.campaign_id);
        return json(r);
      }
      const now = new Date().toISOString();
      const { data: due } = await db.from("campaigns").select("id").eq("status", "scheduled").lte("scheduled_at", now);
      for (const c of due ?? []) { await startCampaign(c.id); continueLater(c.id); }
      // Retoma campanhas "running" paradas (ex.: queda da função) há mais de 2 minutos
      const { data: running } = await db.from("campaigns").select("id").eq("status", "running");
      for (const c of running ?? []) {
        const { data: last } = await db.from("campaign_recipients").select("sent_at").eq("campaign_id", c.id)
          .not("sent_at", "is", null).order("sent_at", { ascending: false }).limit(1);
        const lastAt = last?.[0]?.sent_at ? new Date(last[0].sent_at).getTime() : 0;
        if (Date.now() - lastAt > 120_000) continueLater(c.id);
      }
      return json({ started: due?.length ?? 0 });
    }

    const ctx = await crmCtx(req, input.company_id);
    if (!ctx) return json({ error: "não autorizado" }, 401);
    const id = input.campaign_id;
    if (id) {
      const { data: own } = await db.from("campaigns").select("id").eq("id", id).eq("company_id", ctx.company).maybeSingle();
      if (!own) return json({ error: "campanha não encontrada nesta empresa" }, 404);
    }

    switch (input.action) {
      case "preview": {
        const { all, eligible, excluded_opt_out, excluded_no_opt_in } = await audienceContacts(ctx.company, input.audience ?? {});
        const { data: s } = await db.from("bot_settings").select("marketing_price_brl").eq("company_id", ctx.company).maybeSingle();
        const price = Number(s?.marketing_price_brl ?? 0.3217);
        const isMarketing = (input.category ?? "MARKETING") === "MARKETING";
        return json({ total: all.length, eligible: eligible.length, excluded_opt_out, excluded_no_opt_in,
                      price, est_cost: isMarketing ? +(eligible.length * price).toFixed(2) : null });
      }
      case "start": {
        await startCampaign(id);
        const r = await processBatch(id);
        if (r.remaining > 0) continueLater(id);
        return json({ ok: true, ...r });
      }
      case "pause":
        await db.from("campaigns").update({ status: "paused" }).eq("id", id).eq("status", "running");
        return json({ ok: true });
      case "resume": {
        await db.from("campaigns").update({ status: "running" }).eq("id", id).eq("status", "paused");
        const r = await processBatch(id);
        if (r.remaining > 0) continueLater(id);
        return json({ ok: true, ...r });
      }
      case "cancel":
        await db.from("campaigns").update({ status: "canceled", finished_at: new Date().toISOString() }).eq("id", id);
        await db.from("campaign_recipients").update({ status: "skipped", error: "campanha cancelada" })
          .eq("campaign_id", id).eq("status", "pending");
        return json({ ok: true });
      default:
        return json({ error: "ação desconhecida" }, 400);
    }
  } catch (e) {
    console.error(e);
    return json({ error: (e as Error).message }, 500);
  }
});
