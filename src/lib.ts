import { createClient } from "@supabase/supabase-js";

export const SUPABASE_URL = "https://utkdcbtjmkedpucjnbuz.supabase.co";
// Chave pública (publishable): pode ficar no navegador; o acesso é protegido por RLS.
export const SUPABASE_KEY = "sb_publishable_xb9WEsLRuJRLhd-tsuRmpw_80IkFNwj";

export const sb = createClient(SUPABASE_URL, SUPABASE_KEY);

export type Contact = {
  wa_id: string;
  name: string | null;
  saved_name: string | null;
  first_name?: string | null;
  tags: string[];
  bot_enabled: boolean;
  last_message_at: string | null;
  stage_id?: number | null;
  email?: string | null;
  company?: string | null;
  document?: string | null;
  city?: string | null;
  state?: string | null;
  deal_value?: number | null;
  owner_email?: string | null;
  marketing_opt_in?: boolean;
  opt_in_at?: string | null;
  opt_in_source?: string | null;
  opted_out?: boolean;
  source?: string | null;
  created_at?: string;
};

export const CONTACT_FIELDS =
  "wa_id, name, saved_name, first_name, tags, bot_enabled, last_message_at, stage_id, email, company, document, city, state, deal_value, owner_email, marketing_opt_in, opt_in_at, opt_in_source, opted_out, source, created_at";

export type Stage = { id: number; name: string; color: string; position: number; is_won: boolean; is_lost: boolean };

export type BusinessNumber = {
  phone_number_id: string; waba_id: string; display_phone_number: string | null; verified_name: string | null;
  mode: "cloud_api" | "coexistence"; active: boolean; business_id: string | null; quality_rating: string | null;
  messaging_limit: string | null; status: string | null; coexistence_synced_at: string | null; label: string | null;
  created_at: string;
};

export async function listNumbers(): Promise<BusinessNumber[]> {
  const { data } = await sb.rpc("list_business_numbers");
  return (data ?? []) as BusinessNumber[];
}

export async function listStages(): Promise<Stage[]> {
  const { data } = await sb.from("pipeline_stages").select("*").order("position");
  return (data ?? []) as Stage[];
}

export const brl = (v: number | null | undefined) =>
  (v ?? 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

/** Normaliza telefone brasileiro para o formato do WhatsApp (55 + DDD + número). */
export function normalizePhone(raw: string): string | null {
  let d = raw.replace(/\D/g, "");
  if (!d) return null;
  if (d.startsWith("00")) d = d.slice(2);
  if (d.length === 10 || d.length === 11) d = "55" + d;
  if (d.length < 12 || d.length > 15) return null;
  return d;
}

export type Message = {
  id: string;
  wa_id: string;
  direction: "in" | "out";
  source: "cloud_api" | "app" | "history";
  type: string | null;
  body: string | null;
  status: string | null;
  sent_at: string | null;
  sent_by: string | null;
  business_phone_number_id: string | null;
};

export type Source = {
  id: string;
  kind: "faq" | "link" | "file" | "text";
  title: string;
  question: string | null;
  answer: string | null;
  url: string | null;
  file_path: string | null;
  content: string | null;
  status: "pending" | "processing" | "ready" | "error";
  error: string | null;
  active: boolean;
  created_at: string;
};

export type BotSettings = {
  enabled: boolean;
  model: string;
  instructions: string;
  handoff_message: string;
  handoff_keywords: string[];
  human_pause_minutes?: number;
  marketing_price_brl?: number;
};

/** Chama uma Edge Function com o login do usuário. */
export async function callFn<T = any>(name: string, body: unknown): Promise<T> {
  const { data: { session } } = await sb.auth.getSession();
  const res = await fetch(`${SUPABASE_URL}/functions/v1/${name}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: SUPABASE_KEY,
      Authorization: `Bearer ${session?.access_token ?? ""}`,
    },
    body: JSON.stringify(body),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = out?.error;
    throw new Error(typeof err === "string" ? err : err?.message ?? `Erro ${res.status}`);
  }
  return out as T;
}

export const displayName = (c: Contact) => c.saved_name || c.name || formatPhone(c.wa_id);

export function formatPhone(n: string) {
  if (n.startsWith("55") && n.length >= 12) {
    const ddd = n.slice(2, 4), rest = n.slice(4);
    return `+55 (${ddd}) ${rest.slice(0, rest.length - 4)}-${rest.slice(-4)}`;
  }
  return `+${n}`;
}

export function timeLabel(iso: string | null) {
  if (!iso) return "";
  const d = new Date(iso), now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  return sameDay
    ? d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
}
