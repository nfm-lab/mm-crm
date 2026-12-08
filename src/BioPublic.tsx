import { useEffect, useState } from "react";
import { sb } from "./lib";

export type BioData = {
  title: string; description: string | null; avatar_url: string | null;
  bg_color: string; button_color: string; text_color: string;
  links: { id: string; label: string; url: string; icon: string | null }[];
};

/** Ícone automático pelo endereço (quando o botão não tem emoji próprio). */
export function autoIcon(url: string) {
  const u = url.toLowerCase();
  if (u.includes("wa.me") || u.includes("whatsapp")) return "💬";
  if (u.includes("instagram.com") || u.includes("ig.me")) return "📸";
  if (u.includes("facebook.com") || u.includes("m.me")) return "👍";
  if (u.includes("tiktok.com")) return "🎵";
  if (u.includes("youtube.com") || u.includes("youtu.be")) return "▶️";
  if (u.includes("maps.") || u.includes("goo.gl/maps") || u.includes("/maps")) return "📍";
  if (u.startsWith("mailto:")) return "✉️";
  if (u.startsWith("tel:")) return "📞";
  return "🔗";
}

/** Desenho da página (usado na página pública e na prévia do editor). */
export function BioView({ d, onClick }: { d: BioData; onClick?: (id: string, url: string) => void }) {
  return (
    <div style={{ minHeight: "100%", background: d.bg_color, color: d.text_color, padding: "40px 16px 28px", boxSizing: "border-box",
      display: "flex", flexDirection: "column", alignItems: "center", fontFamily: "system-ui, -apple-system, Segoe UI, Roboto, sans-serif" }}>
      <div style={{ width: "100%", maxWidth: 440, display: "flex", flexDirection: "column", alignItems: "center", gap: 12 }}>
        {d.avatar_url
          ? <img src={d.avatar_url} alt="" style={{ width: 96, height: 96, borderRadius: "50%", objectFit: "cover", border: `3px solid ${d.button_color}` }} />
          : <div style={{ width: 96, height: 96, borderRadius: "50%", background: d.button_color, color: "#fff", display: "grid", placeItems: "center", fontSize: 38, fontWeight: 700 }}>
              {(d.title || "?").trim().charAt(0).toUpperCase()}
            </div>}
        <h1 style={{ margin: "4px 0 0", fontSize: 21, textAlign: "center" }}>{d.title}</h1>
        {d.description && <p style={{ margin: 0, opacity: .8, textAlign: "center", whiteSpace: "pre-line", fontSize: 15 }}>{d.description}</p>}
        <div style={{ width: "100%", display: "grid", gap: 12, marginTop: 14 }}>
          {d.links.map((l) => (
            <a key={l.id} href={l.url} target="_blank" rel="noopener noreferrer"
              onClick={(e) => { if (onClick) { e.preventDefault(); onClick(l.id, l.url); } }}
              style={{ display: "flex", alignItems: "center", gap: 10, padding: "14px 18px", borderRadius: 14, background: d.button_color,
                color: "#fff", textDecoration: "none", fontWeight: 600, fontSize: 16, boxShadow: "0 2px 6px rgba(0,0,0,.12)" }}>
              <span style={{ width: 26, textAlign: "center" }}>{l.icon || autoIcon(l.url)}</span>
              <span style={{ flex: 1, textAlign: "center", marginRight: 26 }}>{l.label}</span>
            </a>
          ))}
          {!d.links.length && <p style={{ textAlign: "center", opacity: .6 }}>Nenhum link ainda.</p>}
        </div>
      </div>
    </div>
  );
}

/** Página pública do link na bio: nfm-lab.github.io/mm-crm/?l=<endereço> (ou /mm-crm/<endereço>). */
export default function BioPublic({ slug }: { slug: string }) {
  const [d, setD] = useState<BioData | null | undefined>(undefined);
  useEffect(() => {
    sb.rpc("bio_public", { p_slug: slug }).then(({ data }) => {
      setD((data as BioData | null) ?? null);
      if (data) document.title = (data as BioData).title;
    });
  }, [slug]);

  async function go(id: string, url: string) {
    // conta o clique (sem segurar a pessoa mais que 0,8 s) e abre o link
    await Promise.race([sb.rpc("bio_click", { p_link: id }), new Promise((r) => setTimeout(r, 800))]);
    location.href = url;
  }

  if (d === undefined) return <div style={{ padding: 40, textAlign: "center", fontFamily: "system-ui" }}>Carregando…</div>;
  if (d === null) return <div style={{ padding: 40, textAlign: "center", fontFamily: "system-ui" }}>Página não encontrada.</div>;
  return <div style={{ position: "fixed", inset: 0, overflowY: "auto" }}><BioView d={d} onClick={go} /></div>;
}
