// Administração do WhatsApp pelo painel:
//  - connect_number: conclui o Cadastro Incorporado (troca o código por token, inscreve o app,
//    registra o número novo ou sincroniza a coexistência) e salva o número no CRM
//  - refresh_number: atualiza nome, qualidade e limite do número
//  - sync_templates: baixa os modelos de mensagem da Meta
//  - create_template: envia um modelo novo para aprovação (cabeçalho texto/imagem/vídeo/documento/localização, botões)
//  - delete_template: exclui um modelo na Meta
//  - coexistence_sync: dispara de novo a sincronização de contatos/histórico (até 24h após conectar)
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { crmCtx, db, graph, GRAPH, json, CORS, SB_URL, tokenFor } from "../_shared/wa.ts";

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
    let url: string | null = `${waba}/message_templates?fields=id,name,language,category,status,components,quality_score,rejected_reason&limit=100`;
    const seen: string[] = [];
    while (url) {
      const page = await graph(url, token);
      const rows = (page.data ?? []).map((t: any) => ({
        id: t.id, company_id: company, waba_id: waba, name: t.name, language: t.language, category: t.category,
        status: t.status, components: t.components, quality: t.quality_score?.score ?? null,
        rejected_reason: t.rejected_reason ?? null, updated_at: new Date().toISOString(),
      }));
      seen.push(...rows.map((r: any) => r.id));
      if (rows.length) {
        const { error } = await db.from("wa_templates").upsert(rows, { onConflict: "id" });
        // banco sem a coluna rejected_reason (migração ainda não aplicada): grava sem ela
        if (error && /rejected_reason/.test(error.message)) {
          await db.from("wa_templates").upsert(rows.map(({ rejected_reason: _r, ...r }: any) => r), { onConflict: "id" });
        }
      }
      count += rows.length;
      const next: string | undefined = page.paging?.next;
      url = next ? next.replace(/^https:\/\/graph\.facebook\.com\/v[\d.]+\//, "") : null;
    }
    // modelos excluídos na Meta ficam marcados (campanhas antigas ainda apontam para eles)
    if (seen.length) await db.from("wa_templates").update({ status: "DELETED", updated_at: new Date().toISOString() })
      .eq("company_id", company).eq("waba_id", waba).neq("status", "DELETED").not("id", "in", `(${seen.join(",")})`);
  }
  return { synced: count, wabas: wabas.length };
}

const MEDIA_LIMIT: Record<string, { mb: number; types: string[] }> = {
  IMAGE: { mb: 5, types: ["image/jpeg", "image/png"] },
  VIDEO: { mb: 16, types: ["video/mp4", "video/3gpp"] },
  DOCUMENT: { mb: 100, types: ["application/pdf"] },
};

/** Envia o arquivo de exemplo do cabeçalho pela Resumable Upload API e devolve o "header_handle" que a Meta exige. */
async function headerHandle(mediaUrl: string, format: string, token: string): Promise<string> {
  // só baixa arquivos do próprio Storage do CRM (o painel envia para o bucket flow-media)
  if (!String(mediaUrl ?? "").startsWith(`${SB_URL}/storage/v1/object/public/flow-media/`))
    throw new Error("Envie o arquivo de exemplo do cabeçalho pelo painel (botão de enviar arquivo).");
  const res = await fetch(mediaUrl);
  if (!res.ok) throw new Error(`Não foi possível baixar o arquivo de exemplo do cabeçalho (${res.status}).`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  const lim = MEDIA_LIMIT[format];
  const type = (res.headers.get("content-type") ?? "").split(";")[0].trim()
    || (format === "IMAGE" ? "image/jpeg" : format === "VIDEO" ? "video/mp4" : "application/pdf");
  if (lim && !lim.types.includes(type)) throw new Error(`Formato ${type} não aceito no cabeçalho. Use ${lim.types.join(" ou ")}.`);
  if (lim && bytes.length > lim.mb * 1024 * 1024) throw new Error(`O arquivo do cabeçalho passa de ${lim.mb} MB.`);
  const name = decodeURIComponent(mediaUrl.split("?")[0].split("/").pop() || "exemplo").slice(-100);
  const start = await fetch(`${GRAPH}/${APP_ID}/uploads?file_name=${encodeURIComponent(name)}&file_length=${bytes.length}&file_type=${encodeURIComponent(type)}`, {
    method: "POST", headers: { Authorization: `OAuth ${token}` },
  });
  const s = await start.json().catch(() => ({}));
  if (!start.ok || !s.id) throw new Error(s.error?.error_user_msg || s.error?.message || "A Meta recusou o envio do arquivo de exemplo.");
  const up = await fetch(`${GRAPH}/${s.id}`, {
    method: "POST", headers: { Authorization: `OAuth ${token}`, file_offset: "0" }, body: bytes,
  });
  const u = await up.json().catch(() => ({}));
  if (!up.ok || !u.h) throw new Error(u.error?.error_user_msg || u.error?.message || "A Meta não devolveu o identificador do arquivo de exemplo.");
  return u.h;
}

const varsIn = (s: string) => (s.match(/\{\{(\d+)\}\}/g) ?? []).map((v) => Number(v.replace(/\D/g, "")));

/** Conferência mínima no servidor (o painel faz a completa, com mensagens detalhadas). */
function checkTemplate(t: any): string | null {
  const body = String(t.body ?? "");
  if (!body.trim()) return "Escreva o texto da mensagem.";
  if (body.length > 1024) return "O texto passou de 1024 caracteres.";
  const v = [...new Set(varsIn(body))].sort((a, b) => a - b);
  if (v.some((n, i) => n !== i + 1)) return "As variáveis precisam ser sequenciais: {{1}}, {{2}}, {{3}}…";
  if (/^\{\{\d+\}\}/.test(body.trim()) || /\{\{\d+\}\}$/.test(body.trim())) return "As variáveis não podem estar no início nem no fim do texto.";
  if (/\}\}\s*\{\{/.test(body)) return "Duas variáveis não podem ficar coladas.";
  if ((t.footer ?? "").length > 60) return "O rodapé pode ter até 60 caracteres.";
  if ((t.header?.text ?? t.header_text ?? "").length > 60) return "O cabeçalho pode ter até 60 caracteres.";
  const b: any[] = t.buttons ?? [];
  if (b.length > 10) return "No máximo 10 botões.";
  if (b.filter((x) => x.type === "URL").length > 2) return "No máximo 2 botões de link.";
  if (b.filter((x) => x.type === "PHONE_NUMBER").length > 1) return "No máximo 1 botão de ligar.";
  if (b.filter((x) => x.type === "COPY_CODE").length > 1) return "No máximo 1 botão de copiar código.";
  return null;
}

async function buildComponents(t: any, token: string) {
  const components: any[] = [];
  // formato novo: t.header = {format, text, example, media_url}; legado: header_text / header_image_url
  const h = t.header ?? (t.header_text ? { format: "TEXT", text: t.header_text, example: t.header_example }
    : t.header_image_url ? { format: "IMAGE", media_url: t.header_image_url } : null);
  if (h?.format === "TEXT" && h.text) {
    const c: any = { type: "HEADER", format: "TEXT", text: h.text };
    if (/\{\{1\}\}/.test(h.text)) c.example = { header_text: [h.example || "Exemplo"] };
    components.push(c);
  } else if (["IMAGE", "VIDEO", "DOCUMENT"].includes(h?.format)) {
    components.push({ type: "HEADER", format: h.format, example: { header_handle: [await headerHandle(h.media_url, h.format, token)] } });
  } else if (h?.format === "LOCATION") {
    components.push({ type: "HEADER", format: "LOCATION" });
  }
  const vars = [...new Set(varsIn(t.body))];
  const body: any = { type: "BODY", text: t.body };
  if (vars.length) body.example = { body_text: [vars.map((_, i) => t.body_examples?.[i] || `exemplo${i + 1}`)] };
  components.push(body);
  if (t.footer) components.push({ type: "FOOTER", text: t.footer });
  const raw: any[] = t.buttons ?? [
    ...(t.quick_replies ?? []).filter(Boolean).map((text: string) => ({ type: "QUICK_REPLY", text })),
    ...(t.url_button?.text && t.url_button?.url ? [{ type: "URL", ...t.url_button }] : []),
  ];
  // respostas rápidas precisam ficar juntas: vão antes dos outros botões
  const ordered = [...raw.filter((b) => b.type === "QUICK_REPLY"), ...raw.filter((b) => b.type !== "QUICK_REPLY")];
  const buttons = ordered.map((b) => {
    if (b.type === "URL") return { type: "URL", text: b.text, url: b.url, ...(/\{\{1\}\}/.test(b.url) ? { example: [b.example || b.url.replace("{{1}}", "exemplo")] } : {}) };
    if (b.type === "PHONE_NUMBER") return { type: "PHONE_NUMBER", text: b.text, phone_number: b.phone_number };
    if (b.type === "COPY_CODE") return { type: "COPY_CODE", example: b.example };
    return { type: "QUICK_REPLY", text: b.text };
  });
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
  if (input.action === "delete_template" && !(await ownWaba(input.waba_id))) return denied();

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
        const name = String(t.name).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9_]+/g, "_").replace(/^_|_$/g, "");
        const bad = checkTemplate(t);
        if (bad) return json({ error: bad }, 400);
        const token = await tokenFor(null, t.waba_id);
        const category = t.category || "MARKETING";
        // período de validade (TTL): marketing 12 h–30 dias, utilidade 30 s–12 h
        const ttl = Number(t.message_send_ttl_seconds) || 0;
        const [tmin, tmax] = category === "UTILITY" ? [30, 43200] : [43200, 2592000];
        if (ttl && (ttl < tmin || ttl > tmax)) return json({ error: "Período de validade fora do permitido para a categoria." }, 400);
        const tpl = { name, language: t.language || "pt_BR", category, components: await buildComponents(t, token) };
        let out: any;
        let warning: string | undefined;
        try {
          out = await graph(`${t.waba_id}/message_templates`, token, { method: "POST", body: ttl ? { ...tpl, message_send_ttl_seconds: ttl } : tpl });
        } catch (e) {
          // a Meta pode recusar a validade personalizada (ex.: marketing fora da Marketing Messages API):
          // tenta sem ela; se o problema for outro, a 2ª tentativa falha com o mesmo erro
          if (!ttl) throw e;
          out = await graph(`${t.waba_id}/message_templates`, token, { method: "POST", body: tpl });
          warning = `a Meta não aceitou o período de validade nesta conta (${(e as Error).message}); o modelo foi criado sem ele.`;
        }
        await syncTemplates(company);
        return json({ ok: true, ...out, name, ...(warning ? { warning } : {}) });
      }
      case "delete_template": {
        if (!ctx.admin) return json({ error: "Só administradores podem excluir modelos." }, 403);
        if (!input.name) return json({ error: "name é obrigatório" }, 400);
        const q = new URLSearchParams({ name: String(input.name), ...(input.template_id ? { hsm_id: String(input.template_id) } : {}) });
        await graph(`${input.waba_id}/message_templates?${q}`, await tokenFor(null, input.waba_id), { method: "DELETE" });
        if (input.template_id) await db.from("wa_templates").update({ status: "DELETED", updated_at: new Date().toISOString() })
          .eq("id", input.template_id).eq("company_id", company);
        return json({ ok: true });
      }
      default:
        return json({ error: "ação desconhecida" }, 400);
    }
  } catch (e) {
    console.error(e);
    return json({ error: (e as Error).message, details: (e as any).details ?? null }, 500);
  }
});
