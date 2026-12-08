import { useEffect, useState } from "react";
import { sb } from "./lib";

type Report = {
  runs: number; people: number; sent: number; clicks: number; stopped: number; webhook_ok: number; webhook_fail: number;
  steps: { step: number; sent: number; shown: number; clicks: number; collected: number }[];
  buttons: { step: number; label: string; clicks: number }[];
  collected: { label: string; total: number }[];
  daily: { day: string; runs: number; clicks: number }[];
};
const FIELD: Record<string, string> = {
  customer_name: "Nome", email: "E-mail", phone: "WhatsApp", document: "CNPJ/CPF", city: "Cidade", instagram: "@ do Instagram",
};
const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : "—");

/** Relatório de um fluxo: quantas vezes rodou, mensagens enviadas, cliques em cada botão e dados coletados. */
export default function FlowReport({ flow, onClose }: { flow: { id: string; name: string; steps: { text: string; buttons?: string[] }[] }; onClose: () => void }) {
  const [days, setDays] = useState(30);
  const [r, setR] = useState<Report | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    setR(null);
    sb.rpc("flow_report", { p_flow: flow.id, p_days: days }).then(({ data, error }) => {
      if (error) setErr(error.message); else setR(data as Report);
    });
  }, [flow.id, days]);

  const stepName = (i: number) => {
    const t = (flow.steps[i]?.text ?? "").trim();
    return `Mensagem ${i + 1}${t ? ` — “${t.slice(0, 40)}${t.length > 40 ? "…" : ""}”` : ""}`;
  };
  const withButtons = (r?.steps ?? []).filter((s) => s.shown > 0);

  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="card modal" style={{ width: "min(680px, 100%)" }} onClick={(e) => e.stopPropagation()}>
        <div className="row">
          <h2>📊 {flow.name}</h2>
          <button type="button" className="icon" onClick={onClose} title="Fechar">✕</button>
        </div>
        <div className="seg">
          {[7, 30, 90].map((d) => <button key={d} type="button" className={d === days ? "active" : ""} onClick={() => setDays(d)}>{d} dias</button>)}
        </div>
        {err && <div className="alert err slim">{err}</div>}
        {!r && !err && <p className="muted">Carregando…</p>}
        {r && <>
          <div className="kpis">
            <div className="kpi"><span>Disparos</span><b>{r.runs}</b><small>{r.people} pessoa{r.people === 1 ? "" : "s"}</small></div>
            <div className="kpi"><span>Mensagens enviadas</span><b>{r.sent}</b></div>
            <div className="kpi"><span>Cliques em botões</span><b>{r.clicks}</b>
              <small>{pct(r.clicks, withButtons.reduce((a, s) => a + s.shown, 0))} de quem viu botões</small></div>
            <div className="kpi"><span>Dados coletados</span><b>{r.collected.reduce((a, c) => a + c.total, 0)}</b></div>
          </div>
          {!r.runs && <p className="muted small">Nenhum disparo neste período. O relatório começa a contar a partir de 08/12/2026.</p>}

          {withButtons.length > 0 && <>
            <span className="mini-title">Cliques por botão</span>
            {withButtons.map((s) => {
              const btns = (flow.steps[s.step]?.buttons ?? []);
              const counts = new Map(r.buttons.filter((b) => b.step === s.step).map((b) => [b.label, b.clicks]));
              const labels = [...new Set([...btns, ...counts.keys()])];
              return (
                <div key={s.step} className="top-gap">
                  <div className="small"><b>{stepName(s.step)}</b> <span className="muted">· botões mostrados {s.shown}x</span></div>
                  {labels.map((l) => {
                    const n = counts.get(l) ?? 0;
                    return (
                      <div key={l} className="report-row small" title={`${n} clique${n === 1 ? "" : "s"} de ${s.shown}`}>
                        <span>{l}</span>
                        <div className="track"><div className="report-bar" style={{ width: `${s.shown ? Math.min(100, (n / s.shown) * 100) : 0}%` }} /></div>
                        <span className="right"><b>{n}</b> <span className="muted">{pct(n, s.shown)}</span></span>
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </>}

          {r.steps.length > 0 && <>
            <span className="mini-title top-gap">Por mensagem</span>
            <table className="table static small">
              <thead><tr><th>Mensagem</th><th className="right">Enviada</th><th className="right">Cliques</th><th className="right">Dados</th></tr></thead>
              <tbody>{r.steps.map((s) => (
                <tr key={s.step}><td>{stepName(s.step)}</td><td className="right">{s.sent}</td><td className="right">{s.clicks}</td><td className="right">{s.collected}</td></tr>
              ))}</tbody>
            </table>
            <p className="muted small">Quando o número cai de uma mensagem para a outra, as pessoas pararam ali (não responderam ou não tocaram no botão).</p>
          </>}

          {r.collected.length > 0 && <p className="small">Coletado: {r.collected.map((c) => `${FIELD[c.label] ?? c.label} ${c.total}`).join(" · ")}</p>}
          {(r.stopped > 0 || r.webhook_ok + r.webhook_fail > 0) && (
            <p className="muted small">
              {r.stopped > 0 && `Encerrado por condição: ${r.stopped}. `}
              {r.webhook_ok + r.webhook_fail > 0 && `Planilha/webhook: ${r.webhook_ok} ok, ${r.webhook_fail} com erro.`}
            </p>
          )}
        </>}
      </div>
    </div>
  );
}
