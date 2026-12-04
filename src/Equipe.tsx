import { FormEvent, useEffect, useState } from "react";
import { getMe, Me, sb } from "./lib";

type User = { email: string; name: string | null; role: "admin" | "agent"; created_at: string };

/** Equipe: quem acessa o painel e com qual papel (só o administrador vê). */
export default function Equipe() {
  const [me, setMe] = useState<Me | null>(null);
  const [users, setUsers] = useState<User[]>([]);
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [role, setRole] = useState<"agent" | "admin">("agent");
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const load = () => sb.from("crm_users").select("*").order("created_at").then(({ data }) => setUsers((data ?? []) as User[]));
  useEffect(() => { getMe().then(setMe); load(); }, []);

  async function add(e: FormEvent) {
    e.preventDefault();
    const { error } = await sb.from("crm_users").insert({ email: email.trim().toLowerCase(), name: name.trim() || null, role });
    if (error) return setMsg({ kind: "err", text: error.code === "23505" ? "Esse e-mail já está na equipe." : error.message });
    setMsg({ kind: "ok", text: `Pronto! Peça para ${email.trim()} abrir o painel e clicar em “Primeiro acesso? Criar conta” com este e-mail.` });
    setEmail(""); setName(""); setRole("agent");
    load();
  }
  async function update(u: User, p: Partial<User>) {
    const { error } = await sb.from("crm_users").update(p).eq("email", u.email);
    if (error) setMsg({ kind: "err", text: error.message }); else load();
  }
  async function remove(u: User) {
    if (!confirm(`Tirar o acesso de ${u.email} ao painel?`)) return;
    const { error } = await sb.from("crm_users").delete().eq("email", u.email);
    if (error) setMsg({ kind: "err", text: error.message }); else load();
  }

  if (me && me.role !== "admin") return <div className="page"><h1>Equipe</h1><p className="muted">Só o administrador gerencia a equipe.</p></div>;
  const admins = users.filter((u) => u.role === "admin").length;

  return (
    <div className="page">
      <h1>Equipe</h1>
      <p className="muted">Quem pode entrar no painel. <b>Administradores</b> criam etiquetas, conectam contas e agenda e gerenciam a equipe; <b>atendentes</b> atendem e usam as etiquetas padrão.</p>
      {msg && <div className={`alert ${msg.kind}`}>{msg.text}</div>}
      <div className="grid2">
        <div className="card table-card">
          <table className="table static">
            <thead><tr><th>Pessoa</th><th>Papel</th><th></th></tr></thead>
            <tbody>
              {users.map((u) => {
                const self = u.email.toLowerCase() === me?.email.toLowerCase();
                return (
                  <tr key={u.email}>
                    <td><b>{u.name ?? u.email.split("@")[0]}</b>{self && <span className="badge">você</span>}<div className="muted small">{u.email}</div></td>
                    <td>
                      <select value={u.role} disabled={self && admins <= 1} onChange={(e) => update(u, { role: e.target.value as User["role"] })}>
                        <option value="agent">Atendente</option>
                        <option value="admin">Administrador</option>
                      </select>
                    </td>
                    <td className="actions-cell">{!self && <button className="btn small-btn danger" onClick={() => remove(u)}>Remover</button>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <form className="card" onSubmit={add}>
          <h2>Adicionar pessoa</h2>
          <label className="mini">E-mail<input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></label>
          <label className="mini">Nome<input value={name} onChange={(e) => setName(e.target.value)} /></label>
          <label className="mini">Papel
            <select value={role} onChange={(e) => setRole(e.target.value as User["role"])}>
              <option value="agent">Atendente</option>
              <option value="admin">Administrador</option>
            </select>
          </label>
          <div className="row end"><button className="btn primary">Adicionar</button></div>
        </form>
      </div>
    </div>
  );
}
