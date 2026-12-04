// Processa uma fonte da base de conhecimento (FAQ, texto, link ou arquivo)
// e divide o conteúdo em trechos pesquisáveis para o bot.
// Chamada pelo painel: POST { source_id }
// Secret: GEMINI_API_KEY (para ler PDFs e imagens)
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
const GEMINI_KEY = Deno.env.get("GEMINI_API_KEY") ?? "";
const db = createClient(SB_URL, SERVICE_KEY);

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (d: unknown, s = 200) =>
  new Response(JSON.stringify(d), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });

const MAX_CHARS = 200_000;

function encodeBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|noscript|svg|iframe|header|footer|nav)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6]|tr|section|article)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n\n")
    .trim();
}

function chunk(text: string, size = 1200, overlap = 150): string[] {
  const paras = text.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  const out: string[] = [];
  let cur = "";
  for (const p of paras) {
    if ((cur + "\n\n" + p).length > size && cur) {
      out.push(cur);
      cur = cur.slice(-overlap) + "\n\n" + p;
    } else {
      cur = cur ? cur + "\n\n" + p : p;
    }
    while (cur.length > size * 1.5) { out.push(cur.slice(0, size)); cur = cur.slice(size - overlap); }
  }
  if (cur.trim()) out.push(cur);
  return out;
}

async function geminiExtract(bytes: Uint8Array, mime: string): Promise<string> {
  if (!GEMINI_KEY) throw new Error("GEMINI_API_KEY não configurada");
  const { data: s } = await db.from("bot_settings").select("model").eq("id", 1).single();
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${s?.model || "gemini-flash-latest"}:generateContent`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": GEMINI_KEY },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [
          { inline_data: { mime_type: mime, data: encodeBase64(bytes) } },
          { text: "Transcreva todo o conteúdo útil deste arquivo como texto simples em português, mantendo títulos, listas, tabelas (como linhas de texto), preços e prazos. Não resuma e não comente." },
        ] }],
        generationConfig: { temperature: 0, maxOutputTokens: 30000 },
      }),
    },
  );
  const out = await res.json();
  if (!res.ok) throw new Error(`Gemini: ${out.error?.message ?? res.status}`);
  return (out.candidates?.[0]?.content?.parts ?? []).map((p: any) => p.text ?? "").join("");
}

async function extract(src: any): Promise<string> {
  switch (src.kind) {
    case "faq": return `Pergunta: ${src.question}\nResposta: ${src.answer}`;
    case "text": return src.content ?? "";
    case "link": {
      const res = await fetch(src.url, {
        headers: { "User-Agent": "Mozilla/5.0 (compatible; UmaBalaCRM/1.0)", "Accept-Language": "pt-BR,pt" },
        redirect: "follow",
      });
      if (!res.ok) throw new Error(`não consegui abrir o link (HTTP ${res.status})`);
      const type = res.headers.get("content-type") ?? "";
      if (type.includes("pdf")) return geminiExtract(new Uint8Array(await res.arrayBuffer()), "application/pdf");
      const body = await res.text();
      return type.includes("html") || body.trimStart().startsWith("<") ? htmlToText(body) : body;
    }
    case "file": {
      const { data, error } = await db.storage.from("kb-files").download(src.file_path);
      if (error || !data) throw new Error(`arquivo não encontrado: ${error?.message ?? ""}`);
      const name = (src.file_path as string).toLowerCase();
      const mime = data.type || "application/octet-stream";
      if (/\.(txt|md|csv|json)$/.test(name) || mime.startsWith("text/")) return await data.text();
      if (/\.(html?)$/.test(name)) return htmlToText(await data.text());
      if (name.endsWith(".pdf") || mime === "application/pdf") return geminiExtract(new Uint8Array(await data.arrayBuffer()), "application/pdf");
      if (mime.startsWith("image/")) return geminiExtract(new Uint8Array(await data.arrayBuffer()), mime);
      throw new Error("formato não suportado: use PDF, TXT, MD, CSV, HTML ou imagem");
    }
  }
  throw new Error(`tipo desconhecido: ${src.kind}`);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "use POST" }, 405);

  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (token !== SERVICE_KEY) {
    const user = createClient(SB_URL, ANON_KEY, { global: { headers: { Authorization: `Bearer ${token}` } } });
    const { data: ok } = await user.rpc("is_crm_user");
    if (!ok) return json({ error: "não autorizado" }, 401);
  }

  const { source_id } = await req.json().catch(() => ({}));
  if (!source_id) return json({ error: "source_id obrigatório" }, 400);
  const { data: src } = await db.from("kb_sources").select("*").eq("id", source_id).single();
  if (!src) return json({ error: "fonte não encontrada" }, 404);

  await db.from("kb_sources").update({ status: "processing", error: null }).eq("id", source_id);
  try {
    let text = (await extract(src)).replace(/\r/g, "").trim();
    if (!text) throw new Error("nenhum texto encontrado");
    if (text.length > MAX_CHARS) text = text.slice(0, MAX_CHARS);
    const pieces = chunk(text);
    await db.from("kb_chunks").delete().eq("source_id", source_id);
    const { error } = await db.from("kb_chunks").insert(pieces.map((content) => ({ source_id, content })));
    if (error) throw new Error(error.message);
    await db.from("kb_sources").update({
      status: "ready", content: text, updated_at: new Date().toISOString(),
    }).eq("id", source_id);
    return json({ ok: true, chars: text.length, chunks: pieces.length });
  } catch (e) {
    const msg = String((e as Error).message ?? e);
    await db.from("kb_sources").update({ status: "error", error: msg }).eq("id", source_id);
    return json({ error: msg }, 422);
  }
});
