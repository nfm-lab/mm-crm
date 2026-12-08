// Utilitários compartilhados pelas Edge Functions do MM CRM
import { createClient, SupabaseClient } from "npm:@supabase/supabase-js@2";

export const SB_URL = Deno.env.get("SUPABASE_URL")!;
export const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
export const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
export const GRAPH_VERSION = Deno.env.get("WA_GRAPH_VERSION") ?? "v27.0";
export const GRAPH = `https://graph.facebook.com/${GRAPH_VERSION}`;
export const db: SupabaseClient = createClient(SB_URL, SERVICE_KEY);

export const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-key",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
export const json = (d: unknown, s = 200) =>
  new Response(JSON.stringify(d), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
export const digits = (s?: string | null) => (s ?? "").replace(/\D/g, "");

/** Confere se a chamada vem de um usuário autorizado do painel. Retorna o e-mail ou null. */
export async function crmUser(req: Request): Promise<string | null> {
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return null;
  if (token === SERVICE_KEY) return "service";
  const user = createClient(SB_URL, ANON_KEY, { global: { headers: { Authorization: `Bearer ${token}` } } });
  const { data: ok } = await user.rpc("is_crm_user");
  if (!ok) return null;
  const { data } = await user.auth.getUser(token);
  return data.user?.email ?? "?";
}

/** Contexto de quem chama: e-mail, empresa selecionada no painel e se é administrador dela.
 * Chamadas internas (service_role) usam a empresa passada no corpo (company_id) ou a padrão. */
export type Ctx = { email: string; company: string; admin: boolean };
export async function crmCtx(req: Request, bodyCompany?: string | null): Promise<Ctx | null> {
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return null;
  if (token === SERVICE_KEY) return { email: "service", company: bodyCompany || await defaultCompany(), admin: true };
  const user = createClient(SB_URL, ANON_KEY, { global: { headers: { Authorization: `Bearer ${token}` } } });
  const { data } = await user.rpc("crm_me");
  const me = Array.isArray(data) ? data[0] : data;
  if (!me?.email || !me.company_id) return null;
  return { email: me.email, company: me.company_id, admin: me.role === "admin" || !!me.is_owner };
}

/** O usuário do painel é administrador da empresa selecionada? (service_role conta como administrador) */
export async function isAdmin(email: string | null, req?: Request): Promise<boolean> {
  if (!email) return false;
  if (email === "service") return true;
  if (req) return !!(await crmCtx(req))?.admin;
  const { data } = await db.from("crm_users").select("email, role, is_owner");
  return !!data?.some((u) => u.email.toLowerCase() === email.toLowerCase() && (u.role === "admin" || u.is_owner));
}

let defCompany: string | null = null;
/** Empresa padrão (a primeira, criada na migração para multiempresas). */
export async function defaultCompany(): Promise<string> {
  if (!defCompany) {
    const { data } = await db.from("internal_settings").select("value").eq("key", "default_company").single();
    defCompany = data?.value as string;
  }
  return defCompany!;
}

const numCompany = new Map<string, string>();
/** Empresa dona de um número de WhatsApp (phone_number_id); sem número, a empresa padrão. */
export async function companyOfNumber(phoneNumberId?: string | null): Promise<string> {
  if (!phoneNumberId) return defaultCompany();
  if (!numCompany.has(phoneNumberId)) {
    const { data } = await db.from("wa_business_numbers").select("company_id").eq("phone_number_id", phoneNumberId).maybeSingle();
    if (!data?.company_id) return defaultCompany();
    numCompany.set(phoneNumberId, data.company_id);
  }
  return numCompany.get(phoneNumberId)!;
}

/** Token da Meta para um número: o salvo na conexão ou o token geral do app. */
export async function tokenFor(phoneNumberId?: string | null, wabaId?: string | null): Promise<string> {
  let q = db.from("wa_business_numbers").select("access_token");
  if (phoneNumberId) q = q.eq("phone_number_id", phoneNumberId);
  else if (wabaId) q = q.eq("waba_id", wabaId);
  else return Deno.env.get("WA_ACCESS_TOKEN") ?? "";
  const { data } = await q.limit(1);
  return data?.[0]?.access_token || Deno.env.get("WA_ACCESS_TOKEN") || "";
}

export async function graph(path: string, token: string, init: { method?: string; body?: unknown } = {}) {
  const res = await fetch(`${GRAPH}/${path}`, {
    method: init.method ?? "GET",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = out?.error ?? {};
    const err = new Error(e.error_user_msg || e.message || `Graph ${res.status}`) as Error & { code?: number; details?: unknown };
    err.code = e.code;
    err.details = e;
    throw err;
  }
  return out;
}

/** Grava (ou completa) uma mensagem enviada, sem sobrescrever status já recebido pelo webhook. */
export async function recordOutbound(row: {
  id: string; wa_id: string; type: string; body: string | null; payload: unknown;
  business_phone_number_id: string; sent_by: string | null; status?: string;
}) {
  const now = new Date().toISOString();
  const company_id = await companyOfNumber(row.business_phone_number_id);
  await db.from("wa_contacts").upsert({ company_id, wa_id: row.wa_id, last_message_at: now, updated_at: now }, { onConflict: "company_id,wa_id" });
  const full = { ...row, company_id, direction: "out", source: "cloud_api", sent_at: now };
  const { data } = await db.from("wa_messages")
    .upsert({ ...full, status: row.status ?? "accepted" }, { onConflict: "id", ignoreDuplicates: true }).select("id");
  if (!data?.length) {
    await db.from("wa_messages").update({
      type: row.type, body: row.body, payload: row.payload, sent_at: now,
      business_phone_number_id: row.business_phone_number_id, sent_by: row.sent_by,
    }).eq("id", row.id);
  }
}
