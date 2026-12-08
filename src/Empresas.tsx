import { FormEvent, useEffect, useState } from "react";
import { Company, getMe, listCompanies, Me, sb, switchCompany } from "./lib";

/** Empresas (clientes da agência): cada uma tem números, contas, contatos, bot e equipe próprios no mesmo banco. */
export default function Empresas() {
  const [me, setMe] = useState<Me | null>(null);
  const [list, setList] = useState<Company[]>([]);
  const [name, setName] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = () => listCompanies().then(setList);
  useEffect(() => { getMe().then(setMe); load(); }, []);

  async function create(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    const { data, error } = await sb.rpc("create_company", { p_name: name.trim() });
    setBusy(false);
    if (error) return setMsg({ kind: "err", text: error.message });
    setMsg({ kind: "ok", text: `Empresa “${name.trim()}” criada. Abrindo…` });
    await switchCompany(data as string);
  }
  async function rename(c: Company) {
    const { error } = await sb.rpc("rename_company", { p_company: c.id, p_name: editName.trim() });
    if (error) return setMsg({ kind: "err", text: error.message });
    setEditing(null);
    if (c.current) location.reload(); else load();
  }

  if (me && !me.is_owner) return <div className="page"><h1>Empresas</h1><p className="muted">Só a dona da agência gerencia as empresas.</p></div>;

  return (
    <div className="page">
      <h1>Empresas</h1>
      <p className="muted">
        Cada empresa (cliente da agência) tem seus próprios números de WhatsApp, contas do Instagram/Facebook, contatos, funil,
        etiquetas, campanhas, bot, respostas prontas, agenda, link na bio e equipe. Troque de empresa pelo seletor no menu.
      </p>
      {msg && <div className={`alert ${msg.kind}`}>{msg.text}</div>}
      <div className="grid2">
        <div className="card table-card">
          <table className="table static">
            <thead><tr><th>Empresa</th><th>Criada em</th><th></th></tr></thead>
            <tbody>
              {list.map((c) => (
                <tr key={c.id}>
                  <td>
                    {editing === c.id ? (
                      <div className="row">
                        <input value={editName} onChange={(e) => setEditName(e.target.value)} autoFocus />
                        <button className="btn small-btn primary" onClick={() => rename(c)} disabled={!editName.trim()}>Salvar</button>
                        <button className="btn small-btn" onClick={() => setEditing(null)}>Cancelar</button>
                      </div>
                    ) : (
                      <><b>{c.name}</b>{c.current && <span className="badge">aberta agora</span>}</>
                    )}
                  </td>
                  <td className="muted small">{new Date(c.created_at).toLocaleDateString("pt-BR")}</td>
                  <td className="actions-cell">
                    {editing !== c.id && <button className="btn small-btn" onClick={() => { setEditing(c.id); setEditName(c.name); }}>Renomear</button>}
                    {!c.current && <button className="btn small-btn primary" onClick={() => switchCompany(c.id)}>Abrir</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <form className="card" onSubmit={create}>
          <h2>Nova empresa</h2>
          <p className="muted small">
            Cria a empresa com funil padrão, bot desligado e você como administradora. Depois conecte o número
            (Números), as contas (Instagram e Facebook) e adicione a equipe do cliente (Equipe).
          </p>
          <label className="mini">Nome<input required value={name} onChange={(e) => setName(e.target.value)} placeholder="Ex.: Qual é o Rolê SP" /></label>
          <div className="row end"><button className="btn primary" disabled={busy}>{busy ? "Criando…" : "Criar empresa"}</button></div>
        </form>
      </div>
    </div>
  );
}
