import { useEffect, useRef, useState } from "react";
import { BusinessNumber, callFn, listNumbers, loadFbSdk } from "./lib";

const CONFIG_ID = "1055425900923382";

type Session = { waba_id?: string; phone_number_id?: string; business_id?: string; event?: string };

const QUALITY: Record<string, string> = { GREEN: "Alta", YELLOW: "Média", RED: "Baixa", UNKNOWN: "Sem dados" };

const NAME_STATUS: Record<string, string> = {
  APPROVED: "aprovado", AVAILABLE_WITHOUT_REVIEW: "ainda não analisado pela Meta (número +1 555 só envia com o nome aprovado)", PENDING_REVIEW: "em análise",
  DECLINED: "recusado", EXPIRED: "expirado", NONE: "não enviado para análise", NON_EXISTS: "não enviado para análise",
};

export default function Numeros() {
  const [numbers, setNumbers] = useState<BusinessNumber[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [log, setLog] = useState<{ kind: "ok" | "err" | "warn"; text: string }[]>([]);
  const session = useRef<Session>({});

  const load = () => listNumbers().then(setNumbers);
  useEffect(() => {
    load();
    loadFbSdk();
    const onMsg = (event: MessageEvent) => {
      if (!/facebook\.com$/.test(new URL(event.origin).hostname)) return;
      try {
        const data = typeof event.data === "string" ? JSON.parse(event.data) : event.data;
        if (data?.type !== "WA_EMBEDDED_SIGNUP") return;
        if (String(data.event).startsWith("FINISH")) session.current = { ...data.data, event: data.event };
        else if (data.event === "CANCEL") session.current = { event: "CANCEL", ...data.data };
        else if (data.event === "ERROR") setLog((l) => [{ kind: "err", text: `Meta: ${data.data?.error_message ?? "erro no cadastro"}` }, ...l]);
      } catch { /* mensagens que não são do cadastro */ }
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, []);

  const add = (kind: "ok" | "err" | "warn", text: string) => setLog((l) => [{ kind, text }, ...l]);

  async function connect(coexistence: boolean) {
    setBusy("connect");
    session.current = {};
    const FB = await loadFbSdk();
    FB.login((resp: any) => {
      const code = resp?.authResponse?.code;
      if (!code) {
        add("warn", session.current.event === "CANCEL" ? "Cadastro cancelado na janela da Meta." : "A janela foi fechada sem concluir.");
        setBusy(null);
        return;
      }
      (async () => {
        const s = session.current;
        if (!s.waba_id) { add("err", "A Meta não informou a conta do WhatsApp. Tente de novo."); setBusy(null); return; }
        let pin: string | undefined;
        if (!coexistence) {
          pin = window.prompt("Crie um PIN de 6 dígitos para a verificação em duas etapas do número (guarde-o):") ?? undefined;
        }
        try {
          const r = await callFn("wa-admin", { action: "connect_number", code, waba_id: s.waba_id, phone_number_id: s.phone_number_id, business_id: s.business_id, pin });
          if (r.coexistence) add("ok", `Número ${r.number?.display_phone_number ?? ""} conectado em coexistência. Sincronização de contatos e histórico iniciada — mantenha o app WhatsApp Business aberto no celular.`);
          else if (typeof r.register === "string") add("warn", `Número conectado, mas falta ativar: ${r.register}`);
          else add("ok", `Número ${r.number?.display_phone_number ?? ""} conectado e ativo na API.`);
          if (r.warning) add("warn", r.warning);
        } catch (e) { add("err", (e as Error).message); }
        setBusy(null);
        load();
      })();
    }, {
      config_id: CONFIG_ID,
      response_type: "code",
      override_default_response_type: true,
      extras: coexistence
        ? { setup: {}, featureType: "whatsapp_business_app_onboarding", sessionInfoVersion: "3", version: "v4" }
        : { setup: {}, sessionInfoVersion: "3", version: "v4" },
    });
  }

  async function action(n: BusinessNumber, act: string, extra: Record<string, unknown> = {}) {
    setBusy(n.phone_number_id + act);
    try {
      const r = await callFn("wa-admin", { action: act, phone_number_id: n.phone_number_id, ...extra });
      if (act === "coexistence_sync") add("ok", `Sincronização pedida: ${JSON.stringify(r)}`);
      else if (act === "register_number") add("ok", "Número registrado na API.");
      else if (act === "refresh_number") {
        const label = (v?: string | null) => (v ? NAME_STATUS[v] ?? v : null);
        const name = label(r?.name_status), pending = label(r?.new_name_status);
        add(r?.name_status === "APPROVED" ? "ok" : "err",
          `Atualizado. Nome de exibição "${r?.verified_name ?? ""}": ${name ?? "status não informado pela Meta"}` +
          (pending && r?.new_name_status !== "NONE" ? ` · nome novo: ${pending}` : ""));
      }
      else add("ok", "Atualizado.");
    } catch (e) { add("err", (e as Error).message); }
    setBusy(null);
    load();
  }

  return (
    <div className="page">
      <h1>Números de WhatsApp</h1>
      <p className="muted">Conecte os números que o CRM vai atender. Cada número conectado aqui recebe mensagens no painel, responde pelo bot e pode fazer disparos.</p>

      <div className="grid2 top">
        <div className="card connect-card">
          <h2>Conectar um número</h2>
          <div className="option">
            <div>
              <b>Já uso o app WhatsApp Business</b>
              <p className="muted small">Coexistência: o número continua no celular e passa a funcionar também no CRM. Contatos e até 6 meses de conversas são importados. O app no celular precisa estar atualizado e aberto.</p>
            </div>
            <button className="btn primary" disabled={!!busy} onClick={() => connect(true)}>Conectar app Business</button>
          </div>
          <div className="option">
            <div>
              <b>Número novo só para a API</b>
              <p className="muted small">Número que não está em nenhum WhatsApp (chip novo, fixo ou número virtual da Meta). Ele passa a funcionar só pelo CRM. Você vai criar um PIN de 6 dígitos.</p>
            </div>
            <button className="btn" disabled={!!busy} onClick={() => connect(false)}>Conectar número novo</button>
          </div>
          <p className="muted small">Abre a janela oficial da Meta. Escolha o portfólio empresarial do cliente (não o da agência dona do app) e siga os passos.</p>
        </div>

        <div className="card">
          <h2>Registro</h2>
          {!log.length && <p className="muted small">As mensagens da conexão aparecem aqui.</p>}
          {log.map((l, i) => <div key={i} className={`alert ${l.kind} slim0`}>{l.text}</div>)}
        </div>
      </div>

      <div className="card table-card">
        <table className="table">
          <thead><tr><th>Número</th><th>Modo</th><th>Status</th><th>Qualidade</th><th>Limite</th><th></th></tr></thead>
          <tbody>
            {numbers.map((n) => (
              <tr key={n.phone_number_id} className={n.active ? "" : "inactive-row"}>
                <td><b>{n.verified_name ?? "—"}</b><div className="muted small">{n.display_phone_number} · conta {n.waba_id}</div></td>
                <td>{n.mode === "coexistence" ? "App + API" : "Só API"}{n.mode === "coexistence" && n.coexistence_synced_at && <div className="muted small">sincronizado {new Date(n.coexistence_synced_at).toLocaleString("pt-BR")}</div>}</td>
                <td>{n.status ?? "—"}</td>
                <td><span className={`q q-${n.quality_rating}`}>{QUALITY[n.quality_rating ?? "UNKNOWN"] ?? n.quality_rating}</span></td>
                <td className="small">{n.messaging_limit ?? "—"}</td>
                <td className="actions-cell">
                  <button className="btn small-btn" disabled={!!busy} onClick={() => action(n, "refresh_number")}>Atualizar</button>
                  {n.status && n.status !== "CONNECTED" && n.mode !== "coexistence" && (
                    <button className="btn small-btn" disabled={!!busy} onClick={() => {
                      const pin = window.prompt("PIN de 6 dígitos da verificação em duas etapas:");
                      if (pin) action(n, "register_number", { pin });
                    }}>Ativar (PIN)</button>
                  )}
                  {n.mode === "coexistence" && <button className="btn small-btn" disabled={!!busy} onClick={() => action(n, "coexistence_sync")}>Sincronizar</button>}
                  <button className="btn small-btn" disabled={!!busy} onClick={() => action(n, "set_active", { active: !n.active })}>{n.active ? "Desativar" : "Ativar"}</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!numbers.length && <p className="muted pad">Nenhum número conectado.</p>}
      </div>
    </div>
  );
}
