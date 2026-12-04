import { useEffect, useState } from "react";
import { brl, sb } from "./lib";

type Day = { day: string; conversations: number; in: number; out: number; new_contacts: number };
type Dash = {
  since: string;
  contacts: { total: number; new: number; opt_in: number; opted_out: number; pipeline_value: number };
  messages: { in: number; out: number; bot: number; agent: number; campaign: number; app: number; conversations: number };
  service: { turns: number; answered: number; median_response_min: number | null; waiting_now: number; handoff: number };
  daily: Day[];
  stages: { id: number; name: string; color: string; count: number; value: number; is_won: boolean; is_lost: boolean }[];
  tags: { name: string; count: number; color: string | null }[];
  sources: { source: string; count: number }[];
  campaigns: { count: number; sent: number; delivered: number; read: number; failed: number; est_cost: number };
  social: { dm_threads: number; dm_in: number; comments: number; comments_pending: number };
  appointments_upcoming: number;
};

const n = (v: number | null | undefined) => (v ?? 0).toLocaleString("pt-BR");
const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : "—");
function minutes(v: number | null) {
  if (v == null) return "—";
  if (v < 60) return `${Math.round(v)} min`;
  if (v < 1440) return `${(v / 60).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} h`;
  return `${(v / 1440).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} dias`;
}
const dayLabel = (d: string) => new Date(d + "T12:00:00").toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });

export default function Dashboard({ go }: { go: (page: string) => void }) {
  const [days, setDays] = useState(30);
  const [d, setD] = useState<Dash | null>(null);
  const [err, setErr] = useState<string | null>(null);

  async function load() {
    const { data, error } = await sb.rpc("crm_dashboard", { period_days: days });
    if (error) setErr(error.message); else { setErr(null); setD(data as Dash); }
  }
  useEffect(() => {
    load();
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, [days]);

  return (
    <div className="page">
      <div className="row wrap">
        <div>
          <h1>Dashboard</h1>
          <p className="muted">Visão geral do atendimento, do funil e dos disparos. Atualiza a cada minuto.</p>
        </div>
        <div className="seg">
          {[7, 30, 90].map((v) => <button key={v} className={days === v ? "active" : ""} onClick={() => setDays(v)}>{v} dias</button>)}
        </div>
      </div>
      {err && <div className="alert err">{err}</div>}
      {!d ? <p className="muted">Carregando…</p> : (
        <div className="dash">
          <div className="kpis">
            <Kpi label="Conversas no período" value={n(d.messages.conversations)} hint={`${n(d.messages.in)} mensagens recebidas`} />
            <Kpi label="Aguardando resposta" value={n(d.service.waiting_now)} hint="última mensagem é do cliente" alert={d.service.waiting_now > 0} onClick={() => go("conversas")} />
            <Kpi label="Tempo de resposta (mediana)" value={minutes(d.service.median_response_min)} hint={`${pct(d.service.answered, d.service.turns)} respondidas em 24h`} />
            <Kpi label="Novos contatos" value={n(d.contacts.new)} hint={`${n(d.contacts.total)} no total`} />
            <Kpi label="Aceitam promoções" value={n(d.contacts.opt_in)} hint={`${pct(d.contacts.opt_in, d.contacts.total)} da base · ${n(d.contacts.opted_out)} saíram`} />
            <Kpi label="Em negociação" value={brl(d.contacts.pipeline_value)} hint="soma dos valores fora de “Perdido”" />
          </div>

          <div className="card">
            <div className="row"><h2>Conversas por dia</h2><span className="muted small">clientes diferentes que mandaram mensagem</span></div>
            <DailyBars data={d.daily} />
          </div>

          <div className="dash-grid">
            <div className="card">
              <div className="row"><h2>Funil</h2><button className="link" onClick={() => go("crm")}>abrir CRM</button></div>
              <HBars rows={d.stages.map((s) => ({ label: s.name, value: s.count, color: s.color, extra: s.value ? brl(s.value) : undefined }))} />
            </div>

            <div className="card">
              <h2>Quem respondeu</h2>
              <p className="muted small">{n(d.messages.out)} mensagens enviadas no período</p>
              <HBars rows={[
                { label: "Atendentes (painel)", value: d.messages.agent },
                { label: "Bot", value: d.messages.bot },
                { label: "App do celular", value: d.messages.app },
                { label: "Disparos", value: d.messages.campaign },
              ]} />
              <div className="muted small">{n(d.service.handoff)} contatos passados do bot para humano</div>
            </div>

            <div className="card">
              <div className="row"><h2>Disparos</h2><button className="link" onClick={() => go("disparos")}>abrir</button></div>
              {d.campaigns.count ? (
                <>
                  <div className="kpis compact">
                    <Kpi label="Campanhas" value={n(d.campaigns.count)} />
                    <Kpi label="Enviadas" value={n(d.campaigns.sent)} />
                    <Kpi label="Entregues" value={pct(d.campaigns.delivered, d.campaigns.sent)} />
                    <Kpi label="Lidas" value={pct(d.campaigns.read, d.campaigns.delivered)} />
                  </div>
                  <div className="muted small">{n(d.campaigns.failed)} falhas · custo estimado {brl(d.campaigns.est_cost)}</div>
                </>
              ) : <p className="muted small">Nenhuma campanha no período.</p>}
            </div>

            <div className="card">
              <div className="row"><h2>Instagram e Facebook</h2><button className="link" onClick={() => go("social")}>abrir</button></div>
              <div className="kpis compact">
                <Kpi label="Conversas no Direct/Messenger" value={n(d.social.dm_threads)} />
                <Kpi label="Comentários recebidos" value={n(d.social.comments)} />
                <Kpi label="Comentários sem resposta" value={n(d.social.comments_pending)} alert={d.social.comments_pending > 0} />
              </div>
            </div>

            <div className="card">
              <div className="row"><h2>Etiquetas mais usadas</h2><button className="link" onClick={() => go("contatos")}>contatos</button></div>
              {d.tags.length ? <HBars rows={d.tags.map((t) => ({ label: t.name, value: t.count }))} /> : <p className="muted small">Nenhuma etiqueta em uso.</p>}
            </div>

            <div className="card">
              <h2>Origem dos novos contatos</h2>
              {d.sources.length ? <HBars rows={d.sources.map((s) => ({ label: s.source, value: s.count }))} /> : <p className="muted small">Nenhum contato novo no período.</p>}
              <div className="muted small">{n(d.appointments_upcoming)} agendamentos futuros</div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function Kpi({ label, value, hint, alert, onClick }: { label: string; value: string; hint?: string; alert?: boolean; onClick?: () => void }) {
  return (
    <div className={`kpi${alert ? " kpi-alert" : ""}${onClick ? " clickable" : ""}`} onClick={onClick}>
      <span>{label}</span><b>{value}</b>{hint && <small className="muted">{hint}</small>}
    </div>
  );
}

/** Barras horizontais com rótulo e valor em texto (a cor nunca é a única pista). */
function HBars({ rows }: { rows: { label: string; value: number; color?: string; extra?: string }[] }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <div className="hbars">
      {rows.map((r) => (
        <div key={r.label} className="hbar" title={`${r.label}: ${n(r.value)}${r.extra ? ` · ${r.extra}` : ""}`}>
          <span className="hbar-label ellipsis">{r.label}</span>
          <span className="hbar-track"><span className="hbar-fill" style={{ width: `${(r.value / max) * 100}%`, background: r.color ?? "var(--brand)" }} /></span>
          <span className="hbar-val">{n(r.value)}{r.extra && <small className="muted"> · {r.extra}</small>}</span>
        </div>
      ))}
    </div>
  );
}

/** Colunas por dia com dica ao passar o mouse. */
function DailyBars({ data }: { data: Day[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...data.map((x) => x.conversations));
  const ticks = [max, Math.round(max / 2), 0].filter((v, i, a) => a.indexOf(v) === i);
  const h = hover != null ? data[hover] : null;
  const every = Math.ceil(data.length / 10);
  return (
    <div className="daily">
      <div className="daily-axis">{ticks.map((t) => <span key={t} style={{ bottom: `${(t / max) * 100}%` }}>{t}</span>)}</div>
      <div className="daily-plot" onMouseLeave={() => setHover(null)}>
        {ticks.map((t) => <div key={t} className="gridline" style={{ bottom: `${(t / max) * 100}%` }} />)}
        {data.map((x, i) => (
          <div key={x.day} className={`daily-col${hover === i ? " on" : ""}`} onMouseEnter={() => setHover(i)}>
            <div className="daily-bar" style={{ height: `${(x.conversations / max) * 100}%` }} />
            {i % every === 0 && <span className="daily-x">{dayLabel(x.day)}</span>}
          </div>
        ))}
        {h && hover != null && (
          <div className="tooltip" style={{ left: `${((hover + 0.5) / data.length) * 100}%` }}>
            <b>{new Date(h.day + "T12:00:00").toLocaleDateString("pt-BR", { weekday: "short", day: "2-digit", month: "2-digit" })}</b>
            <div>{n(h.conversations)} conversas</div>
            <div className="muted">{n(h.in)} recebidas · {n(h.out)} enviadas</div>
            <div className="muted">{n(h.new_contacts)} contatos novos</div>
          </div>
        )}
      </div>
    </div>
  );
}
