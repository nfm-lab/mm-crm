import { FormEvent, useState } from "react";
import { sb } from "./lib";

export default function Login() {
  const [mode, setMode] = useState<"entrar" | "criar">("entrar");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setMsg(null);
    if (mode === "entrar") {
      const { error } = await sb.auth.signInWithPassword({ email, password });
      if (error) setMsg({ kind: "err", text: error.message === "Invalid login credentials" ? "E-mail ou senha incorretos." : error.message });
    } else {
      const { data, error } = await sb.auth.signUp({
        email, password, options: { emailRedirectTo: location.origin + location.pathname },
      });
      if (error) setMsg({ kind: "err", text: error.message });
      else if (!data.session) setMsg({ kind: "ok", text: "Conta criada! Confirme pelo link que enviamos ao seu e-mail e depois entre aqui." });
    }
    setBusy(false);
  }

  return (
    <div className="center">
      <form className="card narrow" onSubmit={submit}>
        <h1 className="brand-lg">💬 MM CRM</h1>
        <p className="muted">{mode === "entrar" ? "Entre com seu e-mail e senha." : "Crie seu acesso ao painel."}</p>
        <label>E-mail
          <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" />
        </label>
        <label>Senha
          <input type="password" required minLength={8} value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete={mode === "entrar" ? "current-password" : "new-password"} />
        </label>
        {msg && <div className={msg.kind === "err" ? "alert err" : "alert ok"}>{msg.text}</div>}
        <button className="btn primary full" disabled={busy}>
          {busy ? "Aguarde…" : mode === "entrar" ? "Entrar" : "Criar conta"}
        </button>
        <button type="button" className="link" onClick={() => { setMode(mode === "entrar" ? "criar" : "entrar"); setMsg(null); }}>
          {mode === "entrar" ? "Primeiro acesso? Criar conta" : "Já tenho conta"}
        </button>
      </form>
    </div>
  );
}
