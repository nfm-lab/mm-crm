import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Session } from "@supabase/supabase-js";
import { sb } from "./lib";
import Login from "./Login";
import Conversas from "./Conversas";
import TreinarBot from "./TreinarBot";
import "./style.css";

type Page = "conversas" | "bot";

function App() {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [allowed, setAllowed] = useState<boolean | null>(null);
  const [page, setPage] = useState<Page>(() =>
    (location.hash.replace("#", "") as Page) === "bot" ? "bot" : "conversas");

  useEffect(() => {
    sb.auth.getSession().then(({ data }) => setSession(data.session));
    const { data: sub } = sb.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => sub.subscription.unsubscribe();
  }, []);

  useEffect(() => {
    if (!session) { setAllowed(null); return; }
    sb.rpc("is_crm_user").then(({ data }) => setAllowed(!!data));
  }, [session]);

  useEffect(() => { location.hash = page; }, [page]);

  if (session === undefined) return <div className="center muted">Carregando…</div>;
  if (!session) return <Login />;
  if (allowed === null) return <div className="center muted">Verificando acesso…</div>;
  if (!allowed) {
    return (
      <div className="center">
        <div className="card narrow">
          <h2>Acesso não liberado</h2>
          <p className="muted">
            O e-mail <b>{session.user.email}</b> ainda não está autorizado no CRM.
            Peça para um administrador incluí-lo na lista de usuários.
          </p>
          <button className="btn" onClick={() => sb.auth.signOut()}>Sair</button>
        </div>
      </div>
    );
  }

  return (
    <div className="app">
      <nav className="sidebar">
        <div className="brand">💬 <span>MM CRM</span></div>
        <button className={page === "conversas" ? "nav active" : "nav"} onClick={() => setPage("conversas")}>
          Conversas
        </button>
        <button className={page === "bot" ? "nav active" : "nav"} onClick={() => setPage("bot")}>
          Treinar bot
        </button>
        <div className="grow" />
        <div className="user muted" title={session.user.email}>{session.user.email}</div>
        <button className="nav" onClick={() => sb.auth.signOut()}>Sair</button>
      </nav>
      <main className="main">{page === "conversas" ? <Conversas /> : <TreinarBot />}</main>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<React.StrictMode><App /></React.StrictMode>);
