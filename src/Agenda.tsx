import { useEffect, useState } from "react";
import { callFn, getMe, Me, sb, SUPABASE_URL } from "./lib";

type Status = { provider: string; account_email: string | null; calendar_id: string | null; calendar_name: string | null; connected_by: string | null; connected_at: string };
type Settings = {
  bot_can_schedule: boolean; timezone: string; slot_minutes: number; buffer_minutes: number; min_notice_hours: number;
  max_days_ahead: number; hours: Record<string, [string, string][]>; event_title: string;
};
type Slot = { start: string; end: string };
type GEvent = { id: string; title: string; start: string; end: string; all_day: boolean; link: string };
type Appointment = { id: string; wa_id: string | null; title: string; start_at: string; end_at: string; status: string; created_by: string | null };

const WEEKDAYS = ["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"];
const RETURN_MSG: Record<string, { kind: "ok" | "err" | "warn"; text: string }> = {
  ok: { kind: "ok", text: "Google Agenda conectado!" },
  cancelado: { kind: "warn", text: "Conexão cancelada na janela do Google." },
  expirado: { kind: "warn", text: "O link expirou. Clique em Conectar de novo." },
  erro: { kind: "err", text: "O Google não devolveu a autorização. Tente de novo (marque todas as permissões)." },
};
const fmt = (iso: string, opts: Intl.DateTimeFormatOptions) => new Date(iso).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", ...opts });

export default function Agenda() {
  const [me, setMe] = useState<Me | null>(null);
  const [status, setStatus] = useState<Status | null | undefined>(undefined);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [calendars, setCalendars] = useState<{ id: string; name: string; primary: boolean }[]>([]);
  const [slots, setSlots] = useState<Slot[] | null>(null);
  const [events, setEvents] = useState<GEvent[] | null>(null);
  const [appts, setAppts] = useState<Appointment[]>([]);
  const [msg, setMsg] = useState<{ kind: "ok" | "err" | "warn"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const admin = me?.role === "admin";

  async function load() {
    const [{ data: st }, { data: s }, { data: a }] = await Promise.all([
      sb.rpc("calendar_status"),
      sb.from("scheduling_settings").select("*").eq("id", 1).single(),
      sb.from("appointments").select("*").eq("status", "confirmed").gte("start_at", new Date().toISOString()).order("start_at").limit(50),
    ]);
    const conn = ((st ?? []) as Status[])[0] ?? null;
    setStatus(conn);
    setSettings(s as Settings);
    setAppts((a ?? []) as Appointment[]);
    if (conn) {
      callFn("calendar", { action: "events", days: 7 }).then((r) => setEvents(r.events)).catch((e) => setMsg({ kind: "err", text: e.message }));
      callFn("calendar", { action: "slots", days: 7 }).then((r) => setSlots(r.slots)).catch(() => setSlots(null));
    }
  }

  useEffect(() => {
    getMe().then(setMe);
    // retorno do login do Google: ?agenda=ok#agenda
    const params = new URLSearchParams(location.search);
    const back = params.get("agenda");
    if (back) {
      setMsg(RETURN_MSG[back] ?? null);
      params.delete("agenda");
      history.replaceState(null, "", location.pathname + (params.toString() ? `?${params}` : "") + location.hash);
    }
    load();
  }, []);

  useEffect(() => {
    if (admin && status) callFn("calendar", { action: "list_calendars" }).then((r) => setCalendars(r.calendars)).catch(() => {});
  }, [admin, status?.account_email]);

  async function connect() {
    setBusy(true); setMsg(null);
    try {
      const r = await callFn("calendar", { action: "auth_url", return_to: location.origin + location.pathname });
      location.href = r.url;
    } catch (e) { setMsg({ kind: "err", text: (e as Error).message }); setBusy(false); }
  }
  async function act(action: string, extra: Record<string, unknown> = {}, ok?: string) {
    setBusy(true);
    try { await callFn("calendar", { action, ...extra }); if (ok) setMsg({ kind: "ok", text: ok }); await load(); }
    catch (e) { setMsg({ kind: "err", text: (e as Error).message }); }
    setBusy(false);
  }
  async function saveSettings(p: Partial<Settings>) {
    if (!settings) return;
    const next = { ...settings, ...p };
    setSettings(next);
    const { error } = await sb.from("scheduling_settings").update({ ...p, updated_at: new Date().toISOString() }).eq("id", 1);
    if (error) setMsg({ kind: "err", text: error.message });
    else if (status) callFn("calendar", { action: "slots", days: 7 }).then((r) => setSlots(r.slots)).catch(() => {});
  }
  function setDay(day: number, ranges: [string, string][]) {
    if (!settings) return;
    const hours = { ...settings.hours };
    if (ranges.length) hours[String(day)] = ranges; else delete hours[String(day)];
    saveSettings({ hours });
  }

  const slotsByDay = (slots ?? []).reduce<Record<string, Slot[]>>((acc, s) => {
    const k = fmt(s.start, { weekday: "short", day: "2-digit", month: "2-digit" });
    (acc[k] ??= []).push(s);
    return acc;
  }, {});

  return (
    <div className="page">
      <h1>Agenda</h1>
      <p className="muted">Conecte uma agenda para o CRM consultar horários livres e marcar atendimentos — base para o bot agendar sozinho pelo WhatsApp.</p>
      {msg && <div className={`alert ${msg.kind}`}>{msg.text}</div>}

      <div className="grid2">
        <div className="stack">
          <div className="card">
            <div className="row"><h2>Google Agenda</h2>{status && <span className="badge ready">conectada</span>}</div>
            {status === undefined ? <p className="muted">Carregando…</p> : status ? (
              <>
                <p>Conta <b>{status.account_email ?? "Google"}</b> · conectada por {(status.connected_by ?? "").split("@")[0]} em {new Date(status.connected_at).toLocaleDateString("pt-BR")}</p>
                {admin ? (
                  <label className="mini">Agenda usada para os agendamentos
                    <select value={status.calendar_id ?? "primary"} disabled={busy}
                      onChange={(e) => act("set_calendar", { calendar_id: e.target.value, calendar_name: calendars.find((c) => c.id === e.target.value)?.name }, "Agenda alterada.")}>
                      {!calendars.some((c) => c.id === status.calendar_id) && <option value={status.calendar_id ?? "primary"}>{status.calendar_name ?? "Principal"}</option>}
                      {calendars.map((c) => <option key={c.id} value={c.id}>{c.name}{c.primary ? " (principal)" : ""}</option>)}
                    </select>
                  </label>
                ) : <p className="muted small">Agenda: {status.calendar_name ?? status.calendar_id}</p>}
                {admin && <div className="row end">
                  <button className="btn small-btn" disabled={busy} onClick={connect}>Reconectar</button>
                  <button className="btn small-btn danger" disabled={busy} onClick={() => confirm("Desconectar a agenda? O bot não poderá mais agendar.") && act("disconnect", {}, "Agenda desconectada.")}>Desconectar</button>
                </div>}
              </>
            ) : admin ? (
              <>
                <p className="muted">Use a agenda do Google da empresa (Gmail ou Google Workspace). O CRM só lê horários ocupados e cria/cancela os eventos que ele mesmo marcar.</p>
                <div className="row end"><button className="btn primary" disabled={busy} onClick={connect}>Conectar Google Agenda</button></div>
                <details>
                  <summary className="small">Primeira vez? Configuração no Google Cloud (gratuita)</summary>
                  <ol className="plain small">
                    <li>No Google Cloud Console, crie um projeto e ative a <b>Google Calendar API</b>.</li>
                    <li>Em <b>Tela de consentimento OAuth</b>, escolha “Externo” e adicione o e-mail da agenda como usuário de teste.</li>
                    <li>Em <b>Credenciais → Criar ID do cliente OAuth</b> (Aplicativo da Web), autorize o redirecionamento:<br /><code>{SUPABASE_URL}/functions/v1/calendar</code></li>
                    <li>Salve o ID e a chave secreta nos secrets das Edge Functions do Supabase como <code>GOOGLE_CLIENT_ID</code> e <code>GOOGLE_CLIENT_SECRET</code>.</li>
                  </ol>
                </details>
              </>
            ) : <p className="muted">Nenhuma agenda conectada. Peça ao administrador para conectar.</p>}
          </div>

          {settings && (
            <div className="card">
              <h2>Disponibilidade</h2>
              <p className="muted small">Horários em que o bot pode oferecer atendimento (fuso {settings.timezone}). Compromissos já marcados na agenda ficam de fora automaticamente.</p>
              <div className="hours">
                {WEEKDAYS.map((label, d) => {
                  const ranges = settings.hours[String(d)] ?? [];
                  return (
                    <div key={d} className="hours-row">
                      <label className="switch"><input type="checkbox" disabled={!admin} checked={ranges.length > 0}
                        onChange={(e) => setDay(d, e.target.checked ? [["09:00", "18:00"]] : [])} /><span>{label}</span></label>
                      <div className="hours-ranges">
                        {ranges.map((r, i) => (
                          <span key={i} className="range">
                            <input type="time" disabled={!admin} value={r[0]} onChange={(e) => setDay(d, ranges.map((x, j) => j === i ? [e.target.value, x[1]] : x))} />
                            <span>às</span>
                            <input type="time" disabled={!admin} value={r[1]} onChange={(e) => setDay(d, ranges.map((x, j) => j === i ? [x[0], e.target.value] : x))} />
                            {admin && ranges.length > 1 && <button className="icon" title="Remover intervalo" onClick={() => setDay(d, ranges.filter((_, j) => j !== i))}>✕</button>}
                          </span>
                        ))}
                        {admin && ranges.length > 0 && <button className="link small" onClick={() => setDay(d, [...ranges, ["14:00", "18:00"]])}>+ intervalo</button>}
                        {!ranges.length && <span className="muted small">fechado</span>}
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="grid-2">
                <NumField label="Duração de cada atendimento (min)" value={settings.slot_minutes} disabled={!admin} onSave={(v) => saveSettings({ slot_minutes: v })} />
                <NumField label="Intervalo entre atendimentos (min)" value={settings.buffer_minutes} disabled={!admin} onSave={(v) => saveSettings({ buffer_minutes: v })} />
                <NumField label="Antecedência mínima (horas)" value={settings.min_notice_hours} disabled={!admin} onSave={(v) => saveSettings({ min_notice_hours: v })} />
                <NumField label="Agendar até quantos dias à frente" value={settings.max_days_ahead} disabled={!admin} onSave={(v) => saveSettings({ max_days_ahead: v })} />
              </div>
              <label className="mini">Título do evento na agenda (use {"{{nome}}"})
                <input defaultValue={settings.event_title} disabled={!admin} onBlur={(e) => e.target.value.trim() && e.target.value !== settings.event_title && saveSettings({ event_title: e.target.value.trim() })} />
              </label>
              <label className="switch wrap-text">
                <input type="checkbox" disabled={!admin || !status} checked={settings.bot_can_schedule} onChange={(e) => saveSettings({ bot_can_schedule: e.target.checked })} />
                <span>Permitir que o bot ofereça horários e agende pelo WhatsApp <span className="badge">em breve</span></span>
              </label>
              {!admin && <p className="muted small">Só o administrador altera a disponibilidade.</p>}
            </div>
          )}
        </div>

        <div className="stack">
          <div className="card">
            <div className="row"><h2>Horários livres (próximos 7 dias)</h2>{status && <button className="link small" onClick={load}>atualizar</button>}</div>
            {!status ? <p className="muted small">Conecte a agenda para ver os horários.</p>
              : slots === null ? <p className="muted small">Carregando…</p>
              : !slots.length ? <p className="muted small">Nenhum horário livre com as regras atuais.</p>
              : Object.entries(slotsByDay).map(([day, list]) => (
                <div key={day} className="slot-day">
                  <div className="mini-title">{day}</div>
                  <div className="chips">{list.map((s) => <span key={s.start} className="chip green">{fmt(s.start, { hour: "2-digit", minute: "2-digit" })}</span>)}</div>
                </div>
              ))}
            <p className="muted small">É isso que o bot vai oferecer aos clientes quando o agendamento for ativado.</p>
          </div>

          <div className="card">
            <h2>Próximos compromissos na agenda</h2>
            {!status ? <p className="muted small">—</p> : events === null ? <p className="muted small">Carregando…</p> : !events.length ? <p className="muted small">Nada nos próximos 7 dias.</p> : (
              <ul className="sources">
                {events.map((e) => (
                  <li key={e.id}>
                    <span className="grow"><b>{e.title}</b><div className="muted small">
                      {e.all_day ? `${new Date(e.start + "T12:00:00").toLocaleDateString("pt-BR")} · dia todo` : `${fmt(e.start, { weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })} – ${fmt(e.end, { hour: "2-digit", minute: "2-digit" })}`}
                    </div></span>
                    {e.link && <a href={e.link} target="_blank" rel="noreferrer" className="small">abrir</a>}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="card">
            <h2>Agendados pelo CRM</h2>
            {!appts.length ? <p className="muted small">Nenhum agendamento futuro feito pelo CRM.</p> : (
              <ul className="sources">
                {appts.map((a) => (
                  <li key={a.id}>
                    <span className="grow"><b>{a.title}</b><div className="muted small">{fmt(a.start_at, { weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })} · por {(a.created_by ?? "").split("@")[0]}</div></span>
                    <button className="btn small-btn danger" disabled={busy} onClick={() => confirm("Cancelar este agendamento? O evento sai da agenda.") && act("cancel", { appointment_id: a.id }, "Agendamento cancelado.")}>Cancelar</button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function NumField({ label, value, disabled, onSave }: { label: string; value: number; disabled: boolean; onSave: (v: number) => void }) {
  return (
    <label className="mini">{label}
      <input type="number" min={0} defaultValue={value} disabled={disabled}
        onBlur={(e) => { const v = Number(e.target.value); if (Number.isFinite(v) && v !== value) onSave(v); }} />
    </label>
  );
}
