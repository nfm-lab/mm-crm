import { createClient } from "@supabase/supabase-js";

export const SUPABASE_URL = "https://utkdcbtjmkedpucjnbuz.supabase.co";
// Chave pública (publishable): pode ficar no navegador; o acesso é protegido por RLS.
export const SUPABASE_KEY = "sb_publishable_xb9WEsLRuJRLhd-tsuRmpw_80IkFNwj";

export const sb = createClient(SUPABASE_URL, SUPABASE_KEY);

export type Contact = {
  wa_id: string;
  name: string | null;
  saved_name: string | null;
  customer_name?: string | null;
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
  alt_phone?: string | null;
  owner_email?: string | null;
  marketing_opt_in?: boolean;
  opt_in_at?: string | null;
  opt_in_source?: string | null;
  opted_out?: boolean;
  source?: string | null;
  created_at?: string;
};

export const CONTACT_FIELDS =
  "wa_id, name, saved_name, customer_name, first_name, tags, bot_enabled, last_message_at, stage_id, email, company, document, city, state, deal_value, owner_email, marketing_opt_in, opt_in_at, opt_in_source, opted_out, source, alt_phone, created_at";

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

/** "@loja", "loja" ou link do Instagram → "@loja" */
export function normalizeInstagram(raw: string): string | null {
  const m = raw.trim().replace(/^https?:\/\/(www\.)?instagram\.com\//i, "").replace(/[/?#].*$/, "").replace(/^@+/, "").replace(/\s+/g, "").toLowerCase();
  return m ? `@${m}` : null;
}

/** 14 dígitos → 00.000.000/0000-00 (outros valores voltam como digitados) */
export function formatCnpj(raw: string): string {
  const d = raw.replace(/\D/g, "");
  return d.length === 14 ? d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, "$1.$2.$3/$4-$5") : raw.trim();
}

export const displayName = (c: Pick<Contact, "wa_id" | "name" | "saved_name" | "customer_name">) =>
  c.customer_name || c.saved_name || c.name || formatPhone(c.wa_id);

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

/* ---------- Equipe, papéis e etiquetas ---------- */
export type Me = { email: string; name: string | null; role: "admin" | "agent"; is_owner: boolean; company_id: string; company_name: string | null };
let mePromise: Promise<Me | null> | null = null;
/** Usuário logado e papel (cacheado; chame resetMe() ao sair). */
export function getMe(): Promise<Me | null> {
  mePromise ??= Promise.resolve(sb.rpc("crm_me")).then(({ data }) => ((data as Me[] | null)?.[0] ?? null));
  return mePromise;
}
export const resetMe = () => { mePromise = null; };

/* ---------- Empresas (multiempresas num só banco) ---------- */
export type Company = { id: string; name: string; role: "admin" | "agent"; current: boolean; created_at: string };
export async function listCompanies(): Promise<Company[]> {
  const { data } = await sb.rpc("my_companies");
  return (data ?? []) as Company[];
}
/** Troca a empresa selecionada e recarrega o painel (todas as telas passam a ver só os dados dela). */
export async function switchCompany(id: string) {
  const { error } = await sb.rpc("set_current_company", { p_company: id });
  if (error) { alert(error.message); return; }
  resetMe();
  location.reload();
}

export type Tag = { name: string; color: string; description: string | null; created_by: string | null; created_at: string };
export async function listTags(): Promise<Tag[]> {
  const { data } = await sb.from("tags").select("*").order("name");
  return (data ?? []) as Tag[];
}
/** Cor de texto legível sobre a cor da etiqueta (fundo claro tingido). */
export const tagStyle = (color?: string | null) =>
  color ? { background: color + "1f", color, borderColor: color + "55" } : undefined;

export type ContactList = { id: string; name: string; description: string | null; created_by: string | null; created_at: string; members?: number };
export async function listContactLists(): Promise<ContactList[]> {
  const { data } = await sb.from("contact_lists").select("*, contact_list_members(count)").order("name");
  return (data ?? []).map((l: any) => ({ ...l, members: l.contact_list_members?.[0]?.count ?? 0 }));
}

/** Leva um público pronto para a tela de nova campanha. */
export function presetCampaignAudience(a: { list_ids?: string[]; tags?: string[] }) {
  sessionStorage.setItem("mmcrm:preset-audience", JSON.stringify(a));
  location.hash = "disparos";
}
export function takePresetAudience(): { list_ids?: string[]; tags?: string[] } | null {
  const raw = sessionStorage.getItem("mmcrm:preset-audience");
  if (!raw) return null;
  sessionStorage.removeItem("mmcrm:preset-audience");
  try { return JSON.parse(raw); } catch { return null; }
}

/** Baixa linhas como CSV (abre certo no Excel em português). */
export function downloadCsv(name: string, rows: (string | number | null | undefined)[][]) {
  const esc = (v: unknown) => { const s = v == null ? "" : String(v); return /[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const blob = new Blob(["﻿" + rows.map((r) => r.map(esc).join(";")).join("\n")], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

/* ---------- SDK da Meta (Embedded Signup e login das Páginas/Instagram) ---------- */
export const META_APP_ID = "1476178584703008";
const GRAPH_VERSION = "v27.0";

declare global {
  interface Window { FB?: any; fbAsyncInit?: () => void }
}

let fbPromise: Promise<any> | null = null;
export function loadFbSdk(): Promise<any> {
  return fbPromise ??= new Promise((resolve) => {
    if (window.FB) return resolve(window.FB);
    window.fbAsyncInit = () => {
      window.FB.init({ appId: META_APP_ID, autoLogAppEvents: true, xfbml: false, version: GRAPH_VERSION });
      resolve(window.FB);
    };
    const s = document.createElement("script");
    s.src = "https://connect.facebook.net/pt_BR/sdk.js";
    s.async = true; s.defer = true; s.crossOrigin = "anonymous";
    document.body.appendChild(s);
  });
}

