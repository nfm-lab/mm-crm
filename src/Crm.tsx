import { ChangeEvent, useEffect, useMemo, useState } from "react";
import ContactPanel from "./ContactPanel";
import { brl, Contact, CONTACT_FIELDS, displayName, formatPhone, getMe, listStages, listTags, normalizePhone, sb, Stage, Tag, timeLabel } from "./lib";

type View = "funil" | "lista";

export default function Crm() {
  const [stages, setStages] = useState<Stage[]>([]);
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [view, setView] = useState<View>("funil");
  const [search, setSearch] = useState("");
  const [tagFilter, setTagFilter] = useState("");
  const [optFilter, setOptFilter] = useState<"" | "sim" | "nao" | "saiu">("");
  const [open, setOpen] = useState<string | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);

  async function load() {
    const [st, { data }] = await Promise.all([
      listStages(),
      sb.from("wa_contacts").select(CONTACT_FIELDS).order("last_message_at", { ascending: false, nullsFirst: false }).limit(5000),
    ]);
    setStages(st);
    setContacts((data ?? []) as Contact[]);
  }
  useEffect(() => {
    load();
    const ch = sb.channel("crm-contacts")
      .on("postgres_changes", { event: "*", schema: "public", table: "wa_contacts" }, () => load())
      .subscribe();
    return () => { sb.removeChannel(ch); };
  }, []);

  const allTags = useMemo(() => [...new Set(contacts.flatMap((c) => c.tags ?? []))].sort(), [contacts]);
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return contacts.filter((c) => {
      if (q && !(displayName(c).toLowerCase().includes(q) || c.wa_id.includes(q.replace(/\D/g, "") || "§") ||
                 (c.company ?? "").toLowerCase().includes(q) || (c.city ?? "").toLowerCase().includes(q))) return false;
      if (tagFilter && !(c.tags ?? []).includes(tagFilter)) return false;
      if (optFilter === "sim" && !(c.marketing_opt_in && !c.opted_out)) return false;
      if (optFilter === "nao" && (c.marketing_opt_in || c.opted_out)) return false;
      if (optFilter === "saiu" && !c.opted_out) return false;
      return true;
    });
  }, [contacts, search, tagFilter, optFilter]);

  async function moveTo(waId: string, stageId: number) {
    setContacts((prev) => prev.map((c) => c.wa_id === waId ? { ...c, stage_id: stageId } : c));
    await sb.from("wa_contacts").update({ stage_id: stageId, updated_at: new Date().toISOString() }).eq("wa_id", waId);
  }

  const won = stages.find((s) => s.is_won);
  const stats = {
    total: contacts.length,
    optIn: contacts.filter((c) => c.marketing_opt_in && !c.opted_out).length,
    clientes: won ? contacts.filter((c) => c.stage_id === won.id).length : 0,
    pipeline: contacts.filter((c) => !stages.find((s) => s.id === c.stage_id)?.is_lost).reduce((n, c) => n + (c.deal_value ?? 0), 0),
  };

  return (
    <div className="crm-layout">
      <div className="page crm-page">
        <div className="row wrap">
          <div>
            <h1>CRM</h1>
            <p className="muted">Arraste os cards entre as etapas. Clique para abrir a ficha.</p>
          </div>
          <div className="row">
            <div className="seg">
              <button className={view === "funil" ? "active" : ""} onClick={() => setView("funil")}>Funil</button>
              <button className={view === "lista" ? "active" : ""} onClick={() => setView("lista")}>Lista</button>
            </div>
            <button className="btn" onClick={() => setImporting(true)}>Importar planilha</button>
          </div>
        </div>

        <div className="kpis">
          <div className="kpi"><span>Contatos</span><b>{stats.total}</b></div>
          <div className="kpi"><span>Aceitam promoções</span><b>{stats.optIn}</b></div>
          <div className="kpi"><span>Clientes</span><b>{stats.clientes}</b></div>
          <div className="kpi"><span>Em negociação</span><b>{brl(stats.pipeline)}</b></div>
        </div>

        <div className="filters">
          <input placeholder="Buscar nome, número, loja ou cidade" value={search} onChange={(e) => setSearch(e.target.value)} />
          <select value={tagFilter} onChange={(e) => setTagFilter(e.target.value)}>
            <option value="">Todas as etiquetas</option>
            {allTags.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
          <select value={optFilter} onChange={(e) => setOptFilter(e.target.value as typeof optFilter)}>
            <option value="">Consentimento: todos</option>
            <option value="sim">Aceitam promoções</option>
            <option value="nao">Sem consentimento</option>
            <option value="saiu">Pediram para sair</option>
          </select>
        </div>

        {view === "funil" ? (
          <div className="kanban">
            {stages.map((s) => {
              const cards = filtered.filter((c) => (c.stage_id ?? stages[0]?.id) === s.id);
              return (
                <div key={s.id} className={dragging ? "column droppable" : "column"}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={() => { if (dragging) moveTo(dragging, s.id); setDragging(null); }}>
                  <div className="column-head" style={{ borderColor: s.color }}>
                    <b>{s.name}</b><span className="count">{cards.length}</span>
                  </div>
                  <div className="muted small col-sum">{brl(cards.reduce((n, c) => n + (c.deal_value ?? 0), 0))}</div>
                  <div className="cards">
                    {cards.map((c) => (
                      <div key={c.wa_id} className="kcard" draggable
                        onDragStart={() => setDragging(c.wa_id)} onDragEnd={() => setDragging(null)}
                        onClick={() => setOpen(c.wa_id)}>
                        <b className="ellipsis">{displayName(c)}</b>
                        {c.company && <div className="small ellipsis">{c.company}</div>}
                        <div className="row small muted">
                          <span>{c.city ?? formatPhone(c.wa_id)}</span>
                          <span>{timeLabel(c.last_message_at)}</span>
                        </div>
                        <div className="chips">
                          {c.deal_value ? <span className="chip money">{brl(c.deal_value)}</span> : null}
                          {c.opted_out ? <span className="chip red">saiu</span> : c.marketing_opt_in ? <span className="chip green">opt-in</span> : null}
                          {(c.tags ?? []).slice(0, 3).map((t) => <span key={t} className="chip">{t}</span>)}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="card table-card">
            <table className="table">
              <thead><tr><th>Contato</th><th>Loja</th><th>Cidade</th><th>Etapa</th><th>Etiquetas</th><th>Promoções</th><th>Última msg</th></tr></thead>
              <tbody>
                {filtered.map((c) => {
                  const st = stages.find((s) => s.id === c.stage_id);
                  return (
                    <tr key={c.wa_id} onClick={() => setOpen(c.wa_id)}>
                      <td><b>{displayName(c)}</b><div className="muted small">{formatPhone(c.wa_id)}</div></td>
                      <td>{c.company ?? "—"}</td>
                      <td>{[c.city, c.state].filter(Boolean).join("/") || "—"}</td>
                      <td><span className="dot" style={{ background: st?.color }} /> {st?.name ?? "—"}</td>
                      <td>{(c.tags ?? []).join(", ") || "—"}</td>
                      <td>{c.opted_out ? "saiu" : c.marketing_opt_in ? "sim" : "—"}</td>
                      <td className="muted">{timeLabel(c.last_message_at)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {!filtered.length && <p className="muted pad">Nenhum contato com esses filtros.</p>}
          </div>
        )}
      </div>

      {open && (
        <div className="drawer">
          <ContactPanel waId={open} stages={stages} onChange={load} onClose={() => setOpen(null)} />
        </div>
      )}
      {importing && <ImportDialog onClose={() => { setImporting(false); load(); }} stages={stages} />}
    </div>
  );
}

function parseCsv(text: string): string[][] {
  const sep = (text.split("\n")[0].match(/;/g)?.length ?? 0) > (text.split("\n")[0].match(/,/g)?.length ?? 0) ? ";" : ",";
  const rows: string[][] = [];
  let row: string[] = [], cur = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) { row.push(cur); cur = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cur); cur = "";
      if (row.some((v) => v.trim())) rows.push(row);
      row = [];
    } else cur += ch;
  }
  row.push(cur);
  if (row.some((v) => v.trim())) rows.push(row);
  return rows;
}

const COLS: Record<string, string[]> = {
  phone: ["telefone", "celular", "whatsapp", "phone", "fone", "numero", "número"],
  name: ["nome", "name", "contato"],
  company: ["empresa", "loja", "razao social", "razão social", "company"],
  email: ["email", "e-mail"],
  city: ["cidade", "city"],
  state: ["uf", "estado", "state"],
  document: ["cnpj", "cpf", "documento"],
  tags: ["etiquetas", "tags", "etiqueta"],
};

function ImportDialog({ onClose, stages }: { onClose: () => void; stages: Stage[] }) {
  const [rows, setRows] = useState<string[][]>([]);
  const [optIn, setOptIn] = useState(false);
  const [tag, setTag] = useState("importado");
  const [stageId, setStageId] = useState<number | "">("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [catalog, setCatalog] = useState<Tag[]>([]);
  const [admin, setAdmin] = useState(false);
  useEffect(() => {
    listTags().then((t) => { setCatalog(t); if (!t.some((x) => x.name === "importado")) setTag(""); });
    getMe().then((m) => setAdmin(m?.role === "admin"));
  }, []);

  const header = rows[0]?.map((h) => h.trim().toLowerCase()) ?? [];
  const idx = (k: string) => header.findIndex((h) => COLS[k].includes(h));
  const phoneCol = idx("phone");

  function onFile(e: ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    if (!f) return;
    f.text().then((t) => setRows(parseCsv(t.replace(/^﻿/, ""))));
  }

  async function run() {
    setBusy(true);
    const now = new Date().toISOString();
    const records: Record<string, unknown>[] = [];
    let invalid = 0;
    const ignoredTags = new Set<string>();
    const known = new Set(catalog.map((t) => t.name));
    for (const r of rows.slice(1)) {
      const wa_id = normalizePhone(r[phoneCol] ?? "");
      if (!wa_id) { invalid++; continue; }
      const get = (k: string) => { const i = idx(k); return i >= 0 ? (r[i] ?? "").trim() || null : null; };
      let tags = [tag.trim().toLowerCase(), ...((get("tags") ?? "").split(/[,|]/).map((t) => t.trim().toLowerCase()))].filter(Boolean);
      if (!admin) { // atendentes só usam etiquetas do catálogo
        tags.filter((t) => !known.has(t)).forEach((t) => ignoredTags.add(t));
        tags = tags.filter((t) => known.has(t));
      }
      records.push({
        wa_id, saved_name: get("name"), company: get("company"), email: get("email"), city: get("city"),
        state: get("state"), document: get("document"), tags: [...new Set(tags)], source: "importação", updated_at: now,
        ...(stageId ? { stage_id: stageId } : {}),
        ...(optIn ? { marketing_opt_in: true, opt_in_at: now, opt_in_source: "importação" } : {}),
      });
    }
    let ok = 0, fail = 0;
    for (let i = 0; i < records.length; i += 500) {
      const { error } = await sb.from("wa_contacts").upsert(records.slice(i, i + 500), { onConflict: "wa_id" });
      if (error) fail += Math.min(500, records.length - i); else ok += Math.min(500, records.length - i);
    }
    setResult(`${ok} contatos importados/atualizados${invalid ? `, ${invalid} telefones inválidos ignorados` : ""}${fail ? `, ${fail} com erro` : ""}.${ignoredTags.size ? ` Etiquetas fora do catálogo ignoradas: ${[...ignoredTags].join(", ")}.` : ""}`);
    setBusy(false);
  }

  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal card" onClick={(e) => e.stopPropagation()}>
        <div className="row"><h2>Importar contatos</h2><button className="icon" onClick={onClose}>✕</button></div>
        <p className="muted small">Planilha CSV (exporte do Excel/Google Sheets). Colunas reconhecidas: <b>telefone</b> (obrigatória), nome, empresa/loja, email, cidade, uf, cnpj, etiquetas.</p>
        <input type="file" accept=".csv,text/csv" onChange={onFile} />
        {rows.length > 0 && (
          phoneCol < 0
            ? <div className="alert err">Não achei a coluna de telefone. Renomeie o cabeçalho para "telefone".</div>
            : <div className="alert ok">{rows.length - 1} linhas encontradas. Colunas: {header.join(", ")}</div>
        )}
        <div className="grid-2">
          {admin
            ? <label className="mini">Etiqueta para este lote<input value={tag} onChange={(e) => setTag(e.target.value)} list="import-tags" />
                <datalist id="import-tags">{catalog.map((t) => <option key={t.name} value={t.name} />)}</datalist></label>
            : <label className="mini">Etiqueta para este lote
                <select value={tag} onChange={(e) => setTag(e.target.value)}>
                  <option value="">Nenhuma</option>
                  {catalog.map((t) => <option key={t.name} value={t.name}>{t.name}</option>)}
                </select></label>}
          <label className="mini">Etapa do funil
            <select value={stageId} onChange={(e) => setStageId(e.target.value ? Number(e.target.value) : "")}>
              <option value="">Manter / padrão</option>
              {stages.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </label>
        </div>
        <label className="switch wrap-text">
          <input type="checkbox" checked={optIn} onChange={(e) => setOptIn(e.target.checked)} />
          <span>Confirmo que estes contatos autorizaram receber mensagens promocionais da empresa no WhatsApp</span>
        </label>
        <p className="muted small">Sem essa confirmação eles entram no CRM, mas ficam fora dos disparos marcados como "só quem aceitou".</p>
        {result && <div className="alert ok">{result}</div>}
        <div className="row end">
          <button className="btn" onClick={onClose}>Fechar</button>
          <button className="btn primary" disabled={busy || phoneCol < 0 || rows.length < 2} onClick={run}>{busy ? "Importando…" : "Importar"}</button>
        </div>
      </div>
    </div>
  );
}
