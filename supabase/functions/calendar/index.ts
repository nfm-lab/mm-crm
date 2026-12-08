// Google Agenda
//  GET  ?code&state            → retorno do login do Google (sem JWT: valida pelo state)
//  POST {action:"auth_url", return_to}     (admin) → link para conectar
//       {action:"list_calendars"} · {action:"set_calendar", calendar_id, calendar_name} (admin)
//       {action:"events", days} · {action:"slots", days} · {action:"book", start, wa_id?, title?, notes?}
//       {action:"cancel", appointment_id} · {action:"disconnect"} (admin)
// Secrets: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET
// URI de redirecionamento autorizada no Google Cloud: https://<ref>.supabase.co/functions/v1/calendar
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { CORS, crmCtx, db, json, SB_URL } from "../_shared/wa.ts";
import { bookSlot, freeSlots, gcal, GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, googleToken } from "../_shared/calendar.ts";

const REDIRECT_URI = `${SB_URL}/functions/v1/calendar`;
const SCOPES = "openid email https://www.googleapis.com/auth/calendar.readonly https://www.googleapis.com/auth/calendar.events";
const ALLOWED_RETURN = [/^https:\/\/nfm-lab\.github\.io\//, /^http:\/\/localhost(:\d+)?\//, /^http:\/\/127\.0\.0\.1(:\d+)?\//];

function back(returnTo: string, status: string) {
  const u = new URL(returnTo);
  u.searchParams.set("agenda", status);
  u.hash = "agenda";
  return new Response(null, { status: 302, headers: { Location: u.toString() } });
}

async function callback(url: URL) {
  const state = url.searchParams.get("state") ?? "";
  const { data: st } = await db.from("oauth_states").select("*").eq("state", state).maybeSingle();
  if (!st) return new Response("Link expirado. Volte ao painel e clique em Conectar de novo.", { status: 400 });
  await db.from("oauth_states").delete().eq("state", state);
  if (Date.now() - new Date(st.created_at).getTime() > 15 * 60_000) return back(st.return_to, "expirado");
  if (url.searchParams.get("error")) return back(st.return_to, "cancelado");

  const tok = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ code: url.searchParams.get("code") ?? "", client_id: GOOGLE_CLIENT_ID,
      client_secret: GOOGLE_CLIENT_SECRET, redirect_uri: REDIRECT_URI, grant_type: "authorization_code" }),
  }).then((r) => r.json());
  if (!tok.refresh_token) { console.error("google token", tok.error, tok.error_description); return back(st.return_to, "erro"); }
  let account: string | null = null;
  try { account = JSON.parse(atob(tok.id_token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).email ?? null; } catch { /* sem e-mail */ }
  await db.from("calendar_connections").upsert({
    company_id: st.company_id, provider: "google", account_email: account, refresh_token: tok.refresh_token, access_token: tok.access_token,
    token_expires_at: new Date(Date.now() + (tok.expires_in ?? 3600) * 1000).toISOString(),
    calendar_id: "primary", calendar_name: account, connected_by: st.email, connected_at: new Date().toISOString(),
  }, { onConflict: "company_id,provider" });
  return back(st.return_to, "ok");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const url = new URL(req.url);
  if (req.method === "GET") {
    try { return await callback(url); } catch (e) { console.error(e); return new Response("Erro ao conectar.", { status: 500 }); }
  }

  const input = await req.json().catch(() => ({}));
  const ctx = await crmCtx(req, input.company_id);
  if (!ctx) return json({ error: "não autorizado" }, 401);
  const { email, company, admin } = ctx;
  const onlyAdmin = () => json({ error: "Só o administrador pode fazer isso." }, 403);

  try {
    switch (input.action) {
      case "auth_url": {
        if (!admin) return onlyAdmin();
        if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET) {
          return json({ error: "Faltam os secrets GOOGLE_CLIENT_ID e GOOGLE_CLIENT_SECRET nas Edge Functions." }, 400);
        }
        const returnTo = String(input.return_to ?? "");
        if (!ALLOWED_RETURN.some((r) => r.test(returnTo))) return json({ error: "Endereço de retorno não permitido." }, 400);
        const state = crypto.randomUUID() + crypto.randomUUID();
        await db.from("oauth_states").delete().lt("created_at", new Date(Date.now() - 3600_000).toISOString());
        await db.from("oauth_states").insert({ state, email, return_to: returnTo, company_id: company });
        const q = new URLSearchParams({ client_id: GOOGLE_CLIENT_ID, redirect_uri: REDIRECT_URI, response_type: "code",
          scope: SCOPES, access_type: "offline", prompt: "consent", include_granted_scopes: "true", state });
        return json({ url: `https://accounts.google.com/o/oauth2/v2/auth?${q}` });
      }
      case "list_calendars": {
        const { token } = await googleToken(company);
        const r = await gcal("users/me/calendarList?minAccessRole=writer", token);
        return json({ calendars: (r.items ?? []).map((c: any) => ({ id: c.id, name: c.summaryOverride ?? c.summary, primary: !!c.primary })) });
      }
      case "set_calendar": {
        if (!admin) return onlyAdmin();
        await db.from("calendar_connections").update({ calendar_id: input.calendar_id, calendar_name: input.calendar_name ?? null }).eq("company_id", company).eq("provider", "google");
        return json({ ok: true });
      }
      case "events": {
        const { token, calendarId } = await googleToken(company);
        const days = Math.min(Number(input.days) || 7, 60);
        const q = new URLSearchParams({ timeMin: new Date().toISOString(), timeMax: new Date(Date.now() + days * 86400_000).toISOString(),
          singleEvents: "true", orderBy: "startTime", maxResults: "50" });
        const r = await gcal(`calendars/${encodeURIComponent(calendarId)}/events?${q}`, token);
        return json({ events: (r.items ?? []).map((e: any) => ({ id: e.id, title: e.summary ?? "(sem título)", start: e.start?.dateTime ?? e.start?.date,
          end: e.end?.dateTime ?? e.end?.date, all_day: !e.start?.dateTime, link: e.htmlLink })) });
      }
      case "slots":
        return json(await freeSlots(company, Number(input.days) || undefined));
      case "book": {
        if (!input.start) return json({ error: "Escolha o horário." }, 400);
        return json({ ok: true, appointment: await bookSlot(company, { start: input.start, wa_id: input.wa_id, title: input.title, notes: input.notes, by: email }) });
      }
      case "cancel": {
        const { data: a } = await db.from("appointments").select("*").eq("id", input.appointment_id).eq("company_id", company).single();
        if (!a) return json({ error: "Agendamento não encontrado." }, 404);
        if (a.google_event_id) {
          const { token, calendarId } = await googleToken(company);
          await gcal(`calendars/${encodeURIComponent(calendarId)}/events/${a.google_event_id}`, token, { method: "DELETE" }).catch(() => {});
        }
        await db.from("appointments").update({ status: "canceled" }).eq("id", a.id);
        return json({ ok: true });
      }
      case "disconnect": {
        if (!admin) return onlyAdmin();
        const { data: c } = await db.from("calendar_connections").select("refresh_token").eq("company_id", company).eq("provider", "google").maybeSingle();
        if (c) await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(c.refresh_token)}`, { method: "POST" }).catch(() => {});
        await db.from("calendar_connections").delete().eq("company_id", company).eq("provider", "google");
        return json({ ok: true });
      }
      default:
        return json({ error: "ação desconhecida" }, 400);
    }
  } catch (e) {
    console.error("calendar", input.action, (e as Error).message);
    return json({ error: (e as Error).message }, 400);
  }
});
