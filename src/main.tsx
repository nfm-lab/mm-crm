import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Session } from "@supabase/supabase-js";
import { Company, getMe, listCompanies, Me, resetMe, sb, switchCompany } from "./lib";
import Login from "./Login";
import Conversas from "./Conversas";
import TreinarBot from "./TreinarBot";
import Crm from "./Crm";
import Disparos from "./Disparos";
import Numeros from "./Numeros";
import Dashboard from "./Dashboard";
import Contatos from "./Contatos";
import Agenda from "./Agenda";
import Social from "./Social";
import Equipe from "./Equipe";
import Fluxos from "./Fluxos";
import Bio from "./Bio";
import BioPublic from "./BioPublic";
import Empresas from "./Empresas";
import "./style.css";

type Page = "dashboard" | "conversas" | "social" | "crm" | "contatos" | "disparos" | "agenda" | "bot" | "fluxos" | "bio" | "numeros" | "equipe" | "empresas";
const PAGES: { id: Page; label: string; icon: string; adminOnly?: boolean; ownerOnly?: boolean }[] = [
  { id: "dashboard", label: "Dashboard", icon: "📊" },
  { id: "conversas", label: "Chat ao vivo", icon: "💬" },
  { id: "social", label: "Instagram e Facebook", icon: "📸" },
  { id: "crm", label: "CRM", icon: "📇" },
  { id: "contatos", label: "Contatos", icon: "👥" },
  { id: "disparos", label: "Disparos", icon: "📣" },
  { id: "agenda", label: "Agenda", icon: "📅" },
  { id: "fluxos", label: "Respostas prontas", icon: "⚡" },
  { id: "bio", label: "Link na bio", icon: "🔗" },
  { id: "bot", label: "Treinar bot", icon: "🤖" },
  { id: "numeros", label: "Números", icon: "📱" },
  { id: "equipe", label: "Equipe", icon: "🔑", adminOnly: true },
  { id: "empresas", label: "Empresas", icon: "🏢", ownerOnly: true },
];

function App() {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [allowed, setAllowed] = useState<boolean | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  const [companies, setCompanies] = useState<Company[]>([]);
  const [page, setPage] = useState<Page>(() => {
    const h = location.hash.replace("#", "") as Page;
    return PAGES.some((p) => p.id === h) ? h : "dashboard";
  });

  useEffect(() => {
    sb.auth.getSession().then(({ data }) => setSession(data.session));
    const { data: sub } = sb.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => sub.subscription.unsubscribe();
  }, []);

  useEffect(() => {
    resetMe();
    if (!session) { setAllowed(null); setMe(null); return; }
    sb.rpc("is_crm_user").then(({ data }) => setAllowed(!!data));
    getMe().then(setMe);
    listCompanies().then(setCompanies);
  }, [session]);

  useEffect(() => { if (location.hash.replace("#", "") !== page) location.hash = page; }, [page]);
  useEffect(() => {
    const on = () => { const h = location.hash.replace("#", "") as Page; if (PAGES.some((p) => p.id === h)) setPage(h); };
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);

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
        {companies.length > 1 ? (
          <select className="company-select" value={me?.company_id ?? ""} onChange={(e) => switchCompany(e.target.value)} title="Empresa">
            {companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        ) : me?.company_name && <div className="company-name muted small" title="Empresa">{me.company_name}</div>}
        {PAGES.filter((p) => (!p.adminOnly || me?.role === "admin") && (!p.ownerOnly || me?.is_owner)).map((p) => (
          <button key={p.id} className={page === p.id ? "nav active" : "nav"} onClick={() => setPage(p.id)}>
            <span className="nav-icon">{p.icon}</span><span className="nav-label">{p.label}</span>
          </button>
        ))}
        <div className="grow" />
        <div className="user muted" title={session.user.email}>{session.user.email}{me && <div>{me.role === "admin" ? "Administrador" : "Atendente"}</div>}</div>
        <button className="nav" onClick={() => sb.auth.signOut()}>Sair</button>
      </nav>
      <main className="main">
        {page === "dashboard" && <Dashboard go={(p) => setPage(p as Page)} />}
        {page === "conversas" && <Conversas />}
        {page === "social" && <Social />}
        {page === "contatos" && <Contatos />}
        {page === "agenda" && <Agenda />}
        {page === "equipe" && <Equipe />}
        {page === "crm" && <Crm />}
        {page === "disparos" && <Disparos />}
        {page === "bot" && <TreinarBot />}
        {page === "fluxos" && <Fluxos />}
        {page === "numeros" && <Numeros />}
        {page === "bio" && <Bio />}
        {page === "empresas" && <Empresas />}
      </main>
    </div>
  );
}

// Página pública do link na bio (?l=<endereço>): não pede login
const bioSlug = new URLSearchParams(location.search).get("l");
createRoot(document.getElementById("root")!).render(
  <React.StrictMode>{bioSlug ? <BioPublic slug={bioSlug} /> : <App />}</React.StrictMode>,
);
