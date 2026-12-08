// Google Agenda: tokens, horários livres e criação de eventos (painel hoje; bot no futuro)
import { db } from "./wa.ts";

export const GOOGLE_CLIENT_ID = Deno.env.get("GOOGLE_CLIENT_ID") ?? "";
export const GOOGLE_CLIENT_SECRET = Deno.env.get("GOOGLE_CLIENT_SECRET") ?? "";
const GCAL = "https://www.googleapis.com/calendar/v3";

export type SchedulingSettings = {
  bot_can_schedule: boolean; timezone: string; slot_minutes: number; buffer_minutes: number;
  min_notice_hours: number; max_days_ahead: number; hours: Record<string, [string, string][]>; event_title: string;
};

/** Access token válido (renova com o refresh token quando faltar menos de 1 min). */
export async function googleToken(company: string): Promise<{ token: string; calendarId: string }> {
  const { data: c } = await db.from("calendar_connections").select("*").eq("company_id", company).eq("provider", "google").maybeSingle();
  if (!c) throw new Error("Google Agenda não conectado.");
  if (c.access_token && c.token_expires_at && new Date(c.token_expires_at).getTime() - Date.now() > 60_000) {
    return { token: c.access_token, calendarId: c.calendar_id ?? "primary" };
  }
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: GOOGLE_CLIENT_ID, client_secret: GOOGLE_CLIENT_SECRET,
      refresh_token: c.refresh_token, grant_type: "refresh_token" }),
  }).then((x) => x.json());
  if (!r.access_token) throw new Error(`Google recusou renovar o acesso (${r.error ?? "erro"}). Conecte a agenda de novo.`);
  await db.from("calendar_connections").update({
    access_token: r.access_token, token_expires_at: new Date(Date.now() + (r.expires_in ?? 3600) * 1000).toISOString(),
  }).eq("company_id", company).eq("provider", "google");
  return { token: r.access_token, calendarId: c.calendar_id ?? "primary" };
}

export async function gcal(path: string, token: string, init: { method?: string; body?: unknown } = {}) {
  const res = await fetch(`${GCAL}/${path}`, {
    method: init.method ?? "GET",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  if (res.status === 204) return {};
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(out?.error?.message ?? `Google Agenda ${res.status}`);
  return out;
}

export async function schedulingSettings(company: string): Promise<SchedulingSettings> {
  const { data } = await db.from("scheduling_settings").select("*").eq("company_id", company).single();
  return data as SchedulingSettings;
}

/** Diferença (ms) entre o horário local no fuso e UTC naquele instante. */
function tzOffset(ms: number, tz: string) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - ms;
}
/** "2026-12-04" + "09:30" no fuso → instante UTC (ms) */
function zoned(day: string, hhmm: string, tz: string) {
  const [y, m, d] = day.split("-").map(Number), [h, mi] = hhmm.split(":").map(Number);
  const guess = Date.UTC(y, m - 1, d, h, mi);
  return guess - tzOffset(guess - tzOffset(guess, tz), tz);
}
function localDay(ms: number, tz: string) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
}

/** Horários livres segundo as regras de disponibilidade e os compromissos da agenda. */
export async function freeSlots(company: string, days?: number, limit = 300) {
  const s = await schedulingSettings(company);
  const { token, calendarId } = await googleToken(company);
  const tz = s.timezone;
  const from = Date.now() + s.min_notice_hours * 3600_000;
  const to = Date.now() + Math.min(days ?? s.max_days_ahead, s.max_days_ahead) * 86400_000;
  const fb = await gcal("freeBusy", token, {
    method: "POST",
    body: { timeMin: new Date(Date.now()).toISOString(), timeMax: new Date(to).toISOString(), timeZone: tz, items: [{ id: calendarId }] },
  });
  const busy: [number, number][] = (fb.calendars?.[calendarId]?.busy ?? [])
    .map((b: { start: string; end: string }) => [Date.parse(b.start), Date.parse(b.end)]);
  const slotMs = s.slot_minutes * 60_000, buf = s.buffer_minutes * 60_000;
  const slots: { start: string; end: string }[] = [];
  for (let t = Date.now(); t <= to + 86400_000 && slots.length < limit; t += 86400_000) {
    const day = localDay(t, tz);
    const weekday = new Date(`${day}T12:00:00Z`).getUTCDay();
    for (const [a, b] of s.hours[String(weekday)] ?? []) {
      const end = zoned(day, b, tz);
      for (let st = zoned(day, a, tz); st + slotMs <= end && slots.length < limit; st += slotMs) {
        if (st < from || st > to) continue;
        const clash = busy.some(([bs, be]) => st - buf < be && st + slotMs + buf > bs);
        if (!clash) slots.push({ start: new Date(st).toISOString(), end: new Date(st + slotMs).toISOString() });
      }
    }
  }
  return { timezone: tz, slot_minutes: s.slot_minutes, slots };
}

/** Cria o evento na agenda e registra em appointments. */
export async function bookSlot(company: string, input: { start: string; minutes?: number; wa_id?: string | null; title?: string; notes?: string; by: string }) {
  const s = await schedulingSettings(company);
  const { token, calendarId } = await googleToken(company);
  const start = new Date(input.start);
  const end = new Date(start.getTime() + (input.minutes ?? s.slot_minutes) * 60_000);
  let nome = "cliente", phone = "";
  if (input.wa_id) {
    const { data: c } = await db.from("wa_contacts").select("customer_name, saved_name, name, wa_id").eq("company_id", company).eq("wa_id", input.wa_id).maybeSingle();
    nome = c?.customer_name || c?.saved_name || c?.name || input.wa_id;
    phone = `+${input.wa_id}`;
  }
  const title = (input.title || s.event_title).replaceAll("{{nome}}", nome);
  const ev = await gcal(`calendars/${encodeURIComponent(calendarId)}/events`, token, {
    method: "POST",
    body: {
      summary: title,
      description: [input.notes, phone && `WhatsApp: ${phone}`, `Agendado pelo MM CRM (${input.by})`].filter(Boolean).join("\n"),
      start: { dateTime: start.toISOString(), timeZone: s.timezone },
      end: { dateTime: end.toISOString(), timeZone: s.timezone },
    },
  });
  const { data } = await db.from("appointments").insert({
    company_id: company, wa_id: input.wa_id ?? null, title, start_at: start.toISOString(), end_at: end.toISOString(),
    google_event_id: ev.id, created_by: input.by,
  }).select("*").single();
  return data;
}
