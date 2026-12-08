// Administração do WhatsApp pelo painel:
//  - connect_number: conclui o Cadastro Incorporado (troca o código por token, inscreve o app,
//    registra o número novo ou sincroniza a coexistência) e salva o número no CRM
//  - refresh_number: atualiza nome, qualidade e limite do número
//  - sync_templates: baixa os modelos de mensagem da Meta
//  - create_template: envia um modelo novo para aprovação
//  - coexistence_sync: dispara de novo a sincronização de contatos/histórico (até 24h após conectar)
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { crmCtx, db, graph, GRAPH, json, CORS, tokenFor } from "../_shared/wa.ts";

const APP_ID = Deno.env.get("WA_APP_ID") ?? "1476178584703008";
const APP_SECRET = Deno.env.get("WA_APP_SECRET") ?? "";

async function exchangeCode(code: string): Promise<string> {
  const url = `${GRAPH}/oauth/access_token?client_id=${APP_ID}&client_secret=${APP_SECRET}&code=${encodeURIComponent(code)}`;
  const res = await fetch(url);
  const out = await res.json();
  if (!res.ok || !out.access_token) throw new Error(out.error?.message ?? "não foi possível trocar o código por token");
  return out.access_token;
}

async function refreshNumber(phoneNumberId: string) {
  const token = await tokenFor(phoneNumberId);
  const info = await graph(
    `${phoneNumberId}?fields=display_phone_number,verified_name,quality_rating,status,platform_type,is_on_biz_app,whatsapp_business_manager_messaging_limit,throughput,name_status,new_name_status`,
    token,
  );
  const patch = {
    display_phone_number: info.display_phone_number,
    verified_name: info.verified_name,
    quality_rating: info.quality_rating,
    status: info.status,
    messaging_limit: info.whatsapp_business_manager_messaging_limit ?? info.throughput?.level ?? null,
    mode: info.is_on_biz_app ? "coexistence" : "cloud_api",
  };
  await db.from("wa_business_numbers").update(patch).eq("phone_number_id", phoneNumberId);
  // name_status: aprovação do nome de exibição (número +1 555 da Meta só envia com o nome aprovado — erro 131037)
  return { phone_number_id: phoneNumberId, ...patch, name_status: info.name_status ?? null, new_name_status: info.new_name_status ?? null };
}

async function coexistenceSync(phoneNumberId: string, token: string) {
  const results: Record<string, unknown> = {};
  for (const sync_type of ["smb_app_state_sync", "history"]) {
    try {
      results[sync_type] = await graph(`${phoneNumberId}/smb_app_data`, token, {
        method: "POST", body: { messaging_product: "whatsapp", sync_type },
      });
    } catch (e) {
      results[sync_type] = { error: (e as Error).message };
    }
  }
  await db.from("wa_business_numbers").update({ coexistence_synced_at: new Date().toISOString() })
    .eq("phone_number_id", phoneNumberId);
  return results;
}

async function syncTemplates(company: string) {
  const { data: nums } = await db.from("wa_business_numbers").select("waba_id").eq("company_id", company).eq("active", true);
  const wabas = [...new Set((nums ?? []).map((n) => n.waba_id))];
  let count = 0;
  for (const waba of wabas) {
    const token = await tokenFor(null, waba);
    let url: string | null = `${waba}/message_templates?fields=id,name,language,category,status,components,quality_score&limit=100`;
    while (url) {
      const page = await graph(url, token);
      const rows = (page.data ?? []).map((t: any) => ({
        id: t.id, company_id: company, waba_id: waba, name: t.name, language: t.language, category: t.category,
        status: t.status, components: t.components, quality: t.quality_score?.score ?? null,
        updated_at: new Date().toISOString(),
      }));
      if (rows.length) await db.from("wa_templates").upsert(rows, { onConflict: "id" });
      count += rows.length;
      const next: string | undefined = page.paging?.next;
      url = next ? next.replace(/^https:\/\/graph\.facebook\.com\/v[\d.]+\//, "") : null;
    }
  }
  return { synced: count, wabas: wabas.length };
}

function buildComponents(t: any) {
  const components: any[] = [];
  if (t.header_text) {
    const c: any = { type: "HEADER", format: "TEXT", text: t.header_text };
    if (/\{\{1\}\}/.test(t.header_text)) c.example = { header_text: [t.header_example || "Exemplo"] };
    components.push(c);
  } else if (t.header_image_url) {
    components.push({ type: "HEADER", format: "IMAGE", example: { header_url: [t.header_image_url] } });
  }
  const vars = [...new Set(((t.body as string).match(/\{\{(\d+)\}\}/g) ?? []))];
  const body: any = { type: "BODY", text: t.body };
  if (vars.length) body.example = { body_text: [vars.map((_, i) => t.body_examples?.[i] || `exemplo${i + 1}`)] };
  components.push(body);
  if (t.footer) components.push({ type: "FOOTER", text: t.footer });
  const buttons: any[] = [];
  for (const b of t.quick_replies ?? []) if (b) buttons.push({ type: "QUICK_REPLY", text: b });
  if (t.url_button?.text && t.url_button?.url) buttons.push({ type: "URL", text: t.url_button.text, url: t.url_button.url });
  if (buttons.length) components.push({ type: "BUTTONS", buttons });
  return components;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "use POST" }, 405);
  const input = await req.json().catch(() => ({}));
  const ctx = await crmCtx(req, input.company_id);
  if (!ctx) return json({ error: "não autorizado" }, 401);
  const { company } = ctx;
  // número/conta precisa ser da empresa selecionada
  const ownNumber = async (id?: string) => !!id && !!(await db.from("wa_business_numbers").select("phone_number_id")
    .eq("phone_number_id", id).eq("company_id", company).maybeSingle()).data;
  const ownWaba = async (id?: string) => !!id && !!(await db.from("wa_business_numbers").select("waba_id")
    .eq("waba_id", id).eq("company_id", company).limit(1).maybeSingle()).data;
  const denied = () => json({ error: "Número não pertence a esta empresa." }, 403);
  if (["register_number", "refresh_number", "coexistence_sync", "set_active", "get_automation", "set_automation"].includes(input.action) && !(await ownNumber(input.phone_number_id))) return denied();
  if (input.action === "create_template" && !(await ownWaba(input.template?.waba_id))) return denied();

  try {
    switch (input.action) {
      case "connect_number": {
        const { code, waba_id, phone_number_id, business_id, pin, label } = input;
        if (!code || !waba_id) return json({ error: "code e waba_id são obrigatórios" }, 400);
        const token = await exchangeCode(code);
        // Inscreve o app na conta para receber os webhooks
        await graph(`${waba_id}/subscribed_apps`, token, { method: "POST" });
        let phoneId = phone_number_id;
        if (!phoneId) {
          const list = await graph(`${waba_id}/phone_numbers?fields=id,display_phone_number`, token);
          phoneId = list.data?.[0]?.id;
        }
        if (!phoneId) return json({ ok: true, warning: "conta conectada sem número", waba_id });
        const info = await graph(`${phoneId}?fields=is_on_biz_app,platform_type,status,display_phone_number,verified_name`, token);
        const coexist = !!info.is_on_biz_app;
        const { data: prev } = await db.from("wa_business_numbers").select("company_id").eq("phone_number_id", phoneId).maybeSingle();
        if (prev && prev.company_id !== company) return json({ error: "Este número já está ligado a outra empresa do CRM." }, 409);
        await db.from("wa_business_numbers").upsert({
          company_id: company, phone_number_id: phoneId, waba_id, business_id: business_id ?? null, access_token: token,
          display_phone_number: info.display_phone_number, verified_name: info.verified_name,
          mode: coexist ? "coexistence" : "cloud_api", active: true, label: label ?? null,
        }, { onConflict: "phone_number_id" });
        const steps: Record<string, unknown> = { coexistence: coexist };
        if (coexist) {
          // Coexistência: NÃO registrar; sincronizar contatos e histórico (prazo de 24h)
          steps.sync = await coexistenceSync(phoneId, token);
        } else if (info.platform_type !== "CLOUD_API") {
          if (!/^\d{6}$/.test(pin ?? "")) {
            steps.register = "pendente: informe um PIN de 6 dígitos para ativar o número";
          } else {
            steps.register = await graph(`${phoneId}/register`, token, {
              method: "POST", body: { messaging_product: "whatsapp", pin },
            });
          }
        }
        steps.number = await refreshNumber(phoneId);
        return json({ ok: true, phone_number_id: phoneId, waba_id, ...steps });
      }
      case "register_number": {
        const { phone_number_id, pin } = input;
        if (!/^\d{6}$/.test(pin ?? "")) return json({ error: "PIN deve ter 6 dígitos" }, 400);
        const token = await tokenFor(phone_number_id);
        const out = await graph(`${phone_number_id}/register`, token, {
          method: "POST", body: { messaging_product: "whatsapp", pin },
        });
        return json({ ok: true, out, number: await refreshNumber(phone_number_id) });
      }
      case "refresh_number":
        return json(await refreshNumber(input.phone_number_id));
      case "coexistence_sync":
        return json(await coexistenceSync(input.phone_number_id, await tokenFor(input.phone_number_id)));
      case "set_active": {
        await db.from("wa_business_numbers").update({ active: !!input.active, label: input.label ?? undefined })
          .eq("phone_number_id", input.phone_number_id);
        return json({ ok: true });
      }
      case "sync_templates":
        return json(await syncTemplates(company));
      case "get_automation": {
        // Perguntas prontas (até 4) e mensagem de boas-vindas do número
        const r = await graph(`${input.phone_number_id}?fields=conversational_automation`, await tokenFor(input.phone_number_id));
        const a = r.conversational_automation ?? {};
        return json({ ok: true, prompts: a.prompts ?? [], enable_welcome_message: !!a.enable_welcome_message });
      }
      case "set_automation": {
        if (!ctx.admin) return json({ error: "Só o administrador altera as boas-vindas." }, 403);
        const prompts = ((input.prompts ?? []) as string[]).map((p) => String(p).trim()).filter(Boolean).slice(0, 4);
        if (prompts.some((p) => p.length > 80)) return json({ error: "Cada pergunta pode ter até 80 caracteres." }, 400);
        await graph(`${input.phone_number_id}/conversational_automation`, await tokenFor(input.phone_number_id), {
          method: "POST", body: { enable_welcome_message: !!input.enable_welcome_message, prompts },
        });
        return json({ ok: true });
      }
      case "create_template": {
        const t = input.template ?? {};
        if (!t.waba_id || !t.name || !t.body) return json({ error: "waba_id, name e body são obrigatórios" }, 400);
        const name = String(t.name).toLowerCase().normalize("NFD").replace(/[^\w]+/g, "_").replace(/^_|_$/g, "");
        const out = await graph(`${t.waba_id}/message_templates`, await tokenFor(null, t.waba_id), {
          method: "POST",
          body: { name, language: t.language || "pt_BR", category: t.category || "MARKETING", components: buildComponents(t) },
        });
        await syncTemplates(company);
        return json({ ok: true, ...out, name });
      }
      default:
        return json({ error: "ação desconhecida" }, 400);
    }
  } catch (e) {
    console.error(e);
    return json({ error: (e as Error).message, details: (e as any).details ?? null }, 500);
  }
});
