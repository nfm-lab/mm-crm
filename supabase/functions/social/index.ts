// Instagram e Facebook (Messenger + comentários) pelo painel
//  Administrador: connect {user_token} · set_active {page_id, active} · disconnect {page_id}
//  Equipe:        sync_comments {page_id} · send_dm {thread_id, text} · reply_comment {comment_id, text}
//                 private_reply {comment_id, text} · hide_comment {comment_id, hide} · mark_read {thread_id}
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { CORS, crmUser, db, graph, GRAPH, isAdmin, json } from "../_shared/wa.ts";
import { accountBy, ensureThread, SocialAccount } from "../_shared/social.ts";

const APP_ID = Deno.env.get("WA_APP_ID") ?? "1476178584703008";
const APP_SECRET = Deno.env.get("WA_APP_SECRET") ?? "";
const PAGE_FIELDS = "messages,message_echoes,messaging_postbacks,feed";

async function connect(userToken: string, email: string) {
  // Token de longa duração → tokens de Página que não expiram
  const ex = await fetch(`${GRAPH}/oauth/access_token?grant_type=fb_exchange_token&client_id=${APP_ID}` +
    `&client_secret=${encodeURIComponent(APP_SECRET)}&fb_exchange_token=${encodeURIComponent(userToken)}`).then((r) => r.json());
  const longToken = ex.access_token ?? userToken;
  const pages = await graph(
    "me/accounts?limit=100&fields=id,name,access_token,picture{url},instagram_business_account{id,username,profile_picture_url}",
    longToken,
  );
  const out = [];
  for (const p of pages.data ?? []) {
    const ig = p.instagram_business_account;
    let subscribed = false, warning: string | null = null;
    try {
      await graph(`${p.id}/subscribed_apps?subscribed_fields=${PAGE_FIELDS}`, p.access_token, { method: "POST" });
      subscribed = true;
    } catch (e) { warning = (e as Error).message; }
    await db.from("social_accounts").upsert({
      page_id: p.id, page_name: p.name, ig_user_id: ig?.id ?? null, ig_username: ig?.username ?? null,
      picture_url: ig?.profile_picture_url ?? p.picture?.data?.url ?? null,
      access_token: p.access_token, subscribed, active: true, connected_by: email,
    }, { onConflict: "page_id" });
    out.push({ page: p.name, instagram: ig?.username ?? null, subscribed, warning });
  }
  return out;
}

/** Traz comentários recentes (últimos posts do Instagram e da Página). */
async function syncComments(acc: SocialAccount) {
  let n = 0;
  const rows: Record<string, unknown>[] = [];
  if (acc.ig_user_id) {
    const media = await graph(`${acc.ig_user_id}/media?limit=15&fields=id,caption,permalink,` +
      "comments.limit(50){id,text,username,timestamp,from,replies.limit(20){id,text,username,timestamp,from}}", acc.access_token);
    for (const m of media.data ?? []) {
      for (const c of m.comments?.data ?? []) {
        const push = (x: any, parent: string | null) => {
          const own = x.from?.id === acc.ig_user_id || x.username === acc.ig_username;
          rows.push({ id: x.id, channel: "instagram", page_id: acc.page_id, media_id: m.id, media_caption: m.caption ?? null,
            media_permalink: m.permalink ?? null, parent_id: parent, from_id: x.from?.id ?? null, from_name: x.username ?? null,
            body: x.text ?? null, direction: own ? "out" : "in", created_at: x.timestamp, payload: x });
        };
        push(c, null);
        for (const r of c.replies?.data ?? []) push(r, c.id);
      }
    }
  }
  const posts = await graph(`${acc.page_id}/published_posts?limit=15&fields=id,message,permalink_url,` +
    "comments.limit(50).filter(stream){id,message,from,created_time,parent{id}}", acc.access_token).catch(() => ({ data: [] }));
  for (const p of posts.data ?? []) {
    for (const c of p.comments?.data ?? []) {
      const own = c.from?.id === acc.page_id;
      rows.push({ id: c.id, channel: "facebook", page_id: acc.page_id, media_id: p.id, media_caption: p.message ?? null,
        media_permalink: p.permalink_url ?? null, parent_id: c.parent?.id ?? null, from_id: c.from?.id ?? null,
        from_name: c.from?.name ?? null, body: c.message ?? null, direction: own ? "out" : "in", created_at: c.created_time, payload: c });
    }
  }
  // Não sobrescreve o que o painel já marcou (respondido, oculto, resolvido)
  const { data: existing } = await db.from("social_comments").select("id").in("id", rows.map((r) => r.id as string));
  const known = new Set((existing ?? []).map((e) => e.id));
  const fresh = rows.filter((r) => !known.has(r.id as string));
  if (fresh.length) { await db.from("social_comments").upsert(fresh, { onConflict: "id" }); n = fresh.length; }
  // comentários do cliente que já têm resposta nossa
  const answered = rows.filter((r) => r.direction === "out" && r.parent_id).map((r) => r.parent_id as string);
  if (answered.length) await db.from("social_comments").update({ replied: true }).in("id", answered);
  return { imported: n, seen: rows.length };
}

async function accountOfComment(commentId: string) {
  const { data: c } = await db.from("social_comments").select("*").eq("id", commentId).single();
  if (!c) throw new Error("Comentário não encontrado.");
  const acc = await accountBy("page_id", c.page_id);
  if (!acc) throw new Error("Conta desconectada ou desativada.");
  return { c, acc };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const email = await crmUser(req);
  if (!email) return json({ error: "não autorizado" }, 401);
  const input = await req.json().catch(() => ({}));
  const admin = await isAdmin(email);
  const now = new Date().toISOString();

  try {
    switch (input.action) {
      case "connect": {
        if (!admin) return json({ error: "Só o administrador conecta contas." }, 403);
        if (!input.user_token) return json({ error: "Falta o token do login da Meta." }, 400);
        return json({ ok: true, pages: await connect(input.user_token, email) });
      }
      case "set_active": {
        if (!admin) return json({ error: "Só o administrador altera contas." }, 403);
        await db.from("social_accounts").update({ active: !!input.active }).eq("page_id", input.page_id);
        return json({ ok: true });
      }
      case "disconnect": {
        if (!admin) return json({ error: "Só o administrador desconecta contas." }, 403);
        const { data: a } = await db.from("social_accounts").select("access_token").eq("page_id", input.page_id).single();
        if (a) await graph(`${input.page_id}/subscribed_apps`, a.access_token, { method: "DELETE" }).catch(() => {});
        await db.from("social_accounts").delete().eq("page_id", input.page_id);
        return json({ ok: true });
      }
      case "sync_comments": {
        const acc = await accountBy("page_id", input.page_id);
        if (!acc) return json({ error: "Conta não encontrada ou desativada." }, 404);
        return json({ ok: true, ...(await syncComments(acc)) });
      }
      case "send_dm": {
        const text = String(input.text ?? "").trim();
        if (!text) return json({ error: "Mensagem vazia." }, 400);
        const { data: t } = await db.from("social_threads").select("*").eq("id", input.thread_id).single();
        if (!t) return json({ error: "Conversa não encontrada." }, 404);
        const acc = await accountBy("page_id", t.page_id);
        if (!acc) return json({ error: "Conta desconectada ou desativada." }, 400);
        const r = await graph(`${acc.page_id}/messages`, acc.access_token, {
          method: "POST",
          body: { recipient: { id: t.user_id }, messaging_type: "RESPONSE", message: { text } },
        });
        if (r.message_id) {
          await db.from("social_messages").upsert({ id: r.message_id, thread_id: t.id, direction: "out", body: text,
            sent_by: `agent:${email}`, sent_at: now, payload: r }, { onConflict: "id" });
        }
        await db.from("social_threads").update({ last_message_at: now, unread: 0 }).eq("id", t.id);
        return json({ ok: true, id: r.message_id });
      }
      case "mark_read": {
        await db.from("social_threads").update({ unread: 0 }).eq("id", input.thread_id);
        return json({ ok: true });
      }
      case "reply_comment": {
        const text = String(input.text ?? "").trim();
        if (!text) return json({ error: "Resposta vazia." }, 400);
        const { c, acc } = await accountOfComment(input.comment_id);
        const target = c.parent_id ?? c.id; // no Instagram/Facebook a resposta fica no comentário principal
        const r = c.channel === "instagram"
          ? await graph(`${target}/replies`, acc.access_token, { method: "POST", body: { message: text } })
          : await graph(`${target}/comments`, acc.access_token, { method: "POST", body: { message: text } });
        if (r.id) {
          await db.from("social_comments").upsert({ id: r.id, channel: c.channel, page_id: c.page_id, media_id: c.media_id,
            media_caption: c.media_caption, media_permalink: c.media_permalink, parent_id: target,
            from_id: c.channel === "instagram" ? acc.ig_user_id : acc.page_id,
            from_name: c.channel === "instagram" ? acc.ig_username : acc.page_name, body: text, direction: "out",
            sent_by: `agent:${email}`, created_at: now }, { onConflict: "id" });
        }
        await db.from("social_comments").update({ replied: true }).eq("id", c.id);
        return json({ ok: true, id: r.id });
      }
      case "private_reply": {
        // Resposta no Direct/Messenger a partir do comentário (1 por comentário, até 7 dias depois)
        const text = String(input.text ?? "").trim();
        if (!text) return json({ error: "Mensagem vazia." }, 400);
        const { c, acc } = await accountOfComment(input.comment_id);
        const r = await graph(`${acc.page_id}/messages`, acc.access_token, {
          method: "POST", body: { recipient: { comment_id: c.id }, message: { text } },
        });
        await db.from("social_comments").update({ private_replied: true }).eq("id", c.id);
        if (r.recipient_id && r.message_id) {
          const channel = c.channel === "instagram" ? "instagram" : "messenger";
          const tid = await ensureThread(acc, channel, r.recipient_id);
          await db.from("social_messages").upsert({ id: r.message_id, thread_id: tid, direction: "out", body: text,
            sent_by: `agent:${email}`, sent_at: now, payload: { ...r, from_comment: c.id } }, { onConflict: "id" });
          await db.from("social_threads").update({ last_message_at: now }).eq("id", tid);
        }
        return json({ ok: true });
      }
      case "hide_comment": {
        const { c, acc } = await accountOfComment(input.comment_id);
        const hide = input.hide !== false;
        await graph(`${c.id}?hide=${hide}`, acc.access_token, { method: "POST" });
        await db.from("social_comments").update({ hidden: hide }).eq("id", c.id);
        return json({ ok: true });
      }
      default:
        return json({ error: "ação desconhecida" }, 400);
    }
  } catch (e) {
    const err = e as Error & { code?: number };
    console.error("social", input.action, err.message);
    return json({ error: err.message, code: err.code }, 400);
  }
});
