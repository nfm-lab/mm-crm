// Instagram e Facebook (Messenger + comentários) pelo painel
//  Administrador: connect {user_token}          → Páginas do Facebook (Messenger + comentários) pelo login do Facebook
//                 connect_instagram {code}       → Instagram pela "API com login unificado" (Login do Facebook para Empresas)
//                 set_active {page_id, active} · disconnect {page_id} · backfill_profiles
//                 get/set_ice_breakers {page_id, questions} · get/set_menu {page_id, items:[{title, url?}]}
//  Equipe:        sync_comments {page_id} · send_dm {thread_id, text} · reply_comment {comment_id, text}
//                 private_reply {comment_id, text} · hide_comment {comment_id, hide} · mark_read {thread_id}
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { CORS, crmCtx, db, graph, GRAPH, json } from "../_shared/wa.ts";
import { accountBy, backfillProfiles, ensureThread, messagesNode, SocialAccount } from "../_shared/social.ts";

const APP_ID = Deno.env.get("WA_APP_ID") ?? "1476178584703008";
const APP_SECRET = Deno.env.get("WA_APP_SECRET") ?? "";
const PAGE_FIELDS = ["messages,message_echoes,messaging_postbacks,messaging_referrals,feed", "messages,message_echoes,messaging_postbacks,feed"];
const IG_FIELDS = ["messages,messaging_postbacks,messaging_referral,comments,live_comments", "messages,messaging_postbacks,comments,live_comments", "messages,comments", "messages"];

/** Conta já ligada a OUTRA empresa? (uma Página/Instagram pertence a uma empresa só) */
async function ownedElsewhere(pageId: string, company: string) {
  const { data } = await db.from("social_accounts").select("company_id").eq("page_id", pageId).maybeSingle();
  return !!data && data.company_id !== company;
}

/** Login unificado: troca o código pelo token e conecta as contas profissionais do Instagram autorizadas. */
async function connectInstagram(code: string, email: string, company: string) {
  const ex = await fetch(`${GRAPH}/oauth/access_token?client_id=${APP_ID}&client_secret=${encodeURIComponent(APP_SECRET)}` +
    `&code=${encodeURIComponent(code)}`).then((r) => r.json());
  if (!ex.access_token) throw new Error(ex.error?.message ?? "Não foi possível trocar o código do login por um token.");
  let token: string = ex.access_token;
  // Token de usuário do sistema de integração (não expira) ou token de usuário (troca pelo de 60 dias)
  const dbg = await graph(`debug_token?input_token=${encodeURIComponent(token)}`, `${APP_ID}|${APP_SECRET}`).catch(() => ({ data: {} }));
  const info = dbg.data ?? {};
  let expiresAt: string | null = info.expires_at ? new Date(info.expires_at * 1000).toISOString() : null;
  if ((info.type ?? "USER") === "USER") {
    const ll = await fetch(`${GRAPH}/oauth/access_token?grant_type=fb_exchange_token&client_id=${APP_ID}` +
      `&client_secret=${encodeURIComponent(APP_SECRET)}&fb_exchange_token=${encodeURIComponent(token)}`).then((r) => r.json());
    if (ll.access_token) {
      token = ll.access_token;
      expiresAt = ll.expires_in ? new Date(Date.now() + ll.expires_in * 1000).toISOString() : null;
    }
  }
  // Contas do Instagram autorizadas no login
  const fields = "id,username,name,profile_picture_url";
  let igs: any[] = (await graph(`me/assigned_instagram_accounts?fields=${fields}&limit=100`, token).catch(() => ({ data: [] }))).data ?? [];
  if (!igs.length) {
    const ids = new Set<string>();
    for (const g of info.granular_scopes ?? []) if (String(g.scope).startsWith("instagram")) for (const t of g.target_ids ?? []) ids.add(String(t));
    igs = (await Promise.all([...ids].map((id) => graph(`${id}?fields=${fields}`, token).catch(() => null)))).filter(Boolean);
  }
  const out: Record<string, unknown>[] = [];
  for (const ig of igs) {
    if (await ownedElsewhere(ig.id, company)) {
      out.push({ instagram: ig.username ?? ig.id, subscribed: false, warning: "Esta conta já está ligada a outra empresa do CRM." });
      continue;
    }
    let subscribed = false, warning: string | null = null;
    for (const f of IG_FIELDS) {
      try { await graph(`${ig.id}/subscribed_apps?subscribed_fields=${f}`, token, { method: "POST" }); subscribed = true; warning = null; break; }
      catch (e) { warning = (e as Error).message; }
    }
    // Página do Facebook ligada a este Instagram (para buscar perfis com o token da Página e mover o histórico)
    const linked = await linkedPage(ig.id, company);
    await db.from("social_accounts").update({ ig_user_id: null, ig_username: null }).eq("company_id", company).eq("ig_user_id", ig.id).neq("page_id", ig.id);
    await db.from("social_accounts").upsert({
      company_id: company, page_id: ig.id, page_name: ig.name ?? ig.username ?? null, ig_user_id: ig.id, ig_username: ig.username ?? null,
      picture_url: ig.profile_picture_url ?? null, access_token: token, subscribed, active: true, connected_by: email,
      login: "unified", token_expires_at: expiresAt, ...(linked ? { linked_page_id: linked } : {}),
    }, { onConflict: "page_id" });
    if (linked) {
      const { error } = await db.rpc("move_instagram_history", { old_page: linked, ig: ig.id });
      if (error) console.error("histórico do Instagram", linked, error.message);
    }
    console.log("instagram conectado", ig.id, "página ligada:", linked ?? "nenhuma");
    out.push({ instagram: ig.username ?? ig.id, subscribed, warning, linked_page: !!linked });
  }
  return { accounts: out, expires_at: expiresAt };
}

/** Descobre a Página do Facebook ligada a um Instagram: vínculo antigo no banco ou consulta com o token de cada Página. */
async function linkedPage(igId: string, company: string): Promise<string | null> {
  const { data: rows } = await db.from("social_accounts").select("page_id, ig_user_id, access_token, linked_page_id, login").eq("company_id", company);
  const known = (rows ?? []).find((r) => r.login === "facebook" && r.ig_user_id === igId)?.page_id
    ?? (rows ?? []).find((r) => r.page_id === igId)?.linked_page_id;
  if (known) return known;
  for (const r of (rows ?? []).filter((x) => x.login === "facebook")) {
    const p = await graph(`${r.page_id}?fields=instagram_business_account`, r.access_token).catch(() => null);
    if (p?.instagram_business_account?.id === igId) return r.page_id;
  }
  return null;
}

async function connect(userToken: string, email: string, company: string) {
  // Token de longa duração → tokens de Página que não expiram
  const ex = await fetch(`${GRAPH}/oauth/access_token?grant_type=fb_exchange_token&client_id=${APP_ID}` +
    `&client_secret=${encodeURIComponent(APP_SECRET)}&fb_exchange_token=${encodeURIComponent(userToken)}`).then((r) => r.json());
  const longToken = ex.access_token ?? userToken;
  const pages = await graph(
    "me/accounts?limit=100&fields=id,name,access_token,picture{url}",
    longToken,
  );
  const out: Record<string, unknown>[] = [];
  for (const p of pages.data ?? []) {
    if (await ownedElsewhere(p.id, company)) { out.push({ page: p.name, subscribed: false, warning: "Página já ligada a outra empresa do CRM." }); continue; }
    let subscribed = false, warning: string | null = null;
    for (const f of PAGE_FIELDS) {
      try { await graph(`${p.id}/subscribed_apps?subscribed_fields=${f}`, p.access_token, { method: "POST" }); subscribed = true; warning = null; break; }
      catch (e) { warning = (e as Error).message; }
    }
    // Só Facebook: o Instagram é conectado pelo login unificado (ig_user_id fica como está até essa conexão)
    await db.from("social_accounts").upsert({
      company_id: company, page_id: p.id, page_name: p.name, picture_url: p.picture?.data?.url ?? null,
      access_token: p.access_token, subscribed, active: true, connected_by: email, login: "facebook",
    }, { onConflict: "page_id" });
    const igOfPage = await graph(`${p.id}?fields=instagram_business_account`, p.access_token).catch(() => null);
    if (igOfPage?.instagram_business_account?.id) {
      await db.from("social_accounts").update({ linked_page_id: p.id })
        .eq("page_id", igOfPage.instagram_business_account.id).eq("login", "unified");
    }
    out.push({ page: p.name, subscribed, warning });
  }
  return out;
}

/** Traz comentários recentes (últimos posts do Instagram ou da Página). */
async function syncComments(acc: SocialAccount) {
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
  if (acc.login === "unified") return finishSync(rows); // sem Página do Facebook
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
  return finishSync(rows);
}

async function finishSync(rows: Record<string, unknown>[]) {
  let n = 0;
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

/** Nó do perfil de mensagens: no login unificado, a conta do Instagram; no login do Facebook, a Página. */
const profileNode = (acc: SocialAccount) => acc.login === "unified" ? acc.ig_user_id! : acc.page_id;

async function accountOfComment(commentId: string, company: string) {
  const { data: c } = await db.from("social_comments").select("*").eq("id", commentId).eq("company_id", company).single();
  if (!c) throw new Error("Comentário não encontrado.");
  const acc = await accountBy("page_id", c.page_id);
  if (!acc) throw new Error("Conta desconectada ou desativada.");
  return { c, acc };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const input = await req.json().catch(() => ({}));
  const ctx = await crmCtx(req, input.company_id);
  if (!ctx) return json({ error: "não autorizado" }, 401);
  const { email, company, admin } = ctx;
  // conta da empresa selecionada (nunca de outra)
  const ownAccount = async (pageId: string) => {
    const acc = await accountBy("page_id", pageId);
    return acc && acc.company_id === company ? acc : null;
  };
  const now = new Date().toISOString();

  try {
    switch (input.action) {
      case "connect": {
        if (!admin) return json({ error: "Só o administrador conecta contas." }, 403);
        if (!input.user_token) return json({ error: "Falta o token do login da Meta." }, 400);
        return json({ ok: true, pages: await connect(input.user_token, email, company) });
      }
      case "connect_instagram": {
        if (!admin) return json({ error: "Só o administrador conecta contas." }, 403);
        if (!input.code) return json({ error: "Falta o código do login da Meta." }, 400);
        return json({ ok: true, ...(await connectInstagram(input.code, email, company)) });
      }
      case "backfill_profiles": {
        if (!admin) return json({ error: "Só o administrador pode fazer isso." }, 403);
        return json({ ok: true, ...(await backfillProfiles()) });
      }
      case "get_ice_breakers": {
        const acc = await ownAccount(input.page_id);
        if (!acc) return json({ error: "Conta não encontrada ou desativada." }, 404);
        const ig = acc.login === "unified";
        const r = await graph(`${profileNode(acc)}/messenger_profile?fields=ice_breakers${ig ? "&platform=instagram" : ""}`, acc.access_token);
        const ib = r.data?.[0]?.ice_breakers ?? [];
        // formato novo: [{call_to_actions:[{question,payload}], locale}]; antigo: [{question,payload}]
        const list = ib[0]?.call_to_actions ?? ib;
        return json({ ok: true, questions: list.map((q: any) => q.question).filter(Boolean) });
      }
      case "set_ice_breakers": {
        if (!admin) return json({ error: "Só o administrador altera as perguntas prontas." }, 403);
        const acc = await ownAccount(input.page_id);
        if (!acc) return json({ error: "Conta não encontrada ou desativada." }, 404);
        const ig = acc.login === "unified";
        const qs = ((input.questions ?? []) as string[]).map((q) => String(q).trim()).filter(Boolean).slice(0, 4);
        if (qs.some((q) => q.length > 80)) return json({ error: "Cada pergunta pode ter até 80 caracteres." }, 400);
        const node = `${profileNode(acc)}/messenger_profile`;
        if (!qs.length) {
          await graph(node, acc.access_token, { method: "DELETE", body: { fields: ["ice_breakers"], ...(ig ? { platform: "instagram" } : {}) } });
        } else {
          // o toque na pergunta chega como postback com o texto da pergunta (casa com fluxos de palavra-chave)
          await graph(node, acc.access_token, { method: "POST", body: {
            ...(ig ? { platform: "instagram" } : {}),
            ice_breakers: [{ locale: "default", call_to_actions: qs.map((q) => ({ question: q, payload: q.slice(0, 1000) })) }],
          } });
        }
        return json({ ok: true });
      }
      case "get_menu": {
        const acc = await ownAccount(input.page_id);
        if (!acc) return json({ error: "Conta não encontrada ou desativada." }, 404);
        const ig = acc.login === "unified";
        const r = await graph(`${profileNode(acc)}/messenger_profile?fields=persistent_menu${ig ? "&platform=instagram" : ""}`, acc.access_token);
        const menu = r.data?.[0]?.persistent_menu ?? [];
        const ctas = (menu.find((m: any) => m.locale === "default") ?? menu[0])?.call_to_actions ?? [];
        return json({ ok: true, items: ctas.map((c: any) => ({ title: c.title, url: c.type === "web_url" ? c.url : null })) });
      }
      case "set_menu": {
        // Menu fixo do Direct/Messenger: item com link abre o site; sem link, o toque vira mensagem com o título
        if (!admin) return json({ error: "Só o administrador altera o menu." }, 403);
        const acc = await ownAccount(input.page_id);
        if (!acc) return json({ error: "Conta não encontrada ou desativada." }, 404);
        const ig = acc.login === "unified";
        const items = ((input.items ?? []) as { title?: string; url?: string | null }[])
          .map((i) => ({ title: String(i.title ?? "").trim(), url: String(i.url ?? "").trim() })).filter((i) => i.title).slice(0, 20);
        if (items.some((i) => i.title.length > 30)) return json({ error: "Cada item do menu pode ter até 30 caracteres." }, 400);
        if (items.some((i) => i.url && !/^https:\/\//i.test(i.url))) return json({ error: "Links do menu precisam começar com https://" }, 400);
        const node = `${profileNode(acc)}/messenger_profile`;
        const plat = ig ? { platform: "instagram" } : {};
        if (!items.length) {
          await graph(node, acc.access_token, { method: "DELETE", body: { fields: ["persistent_menu"], ...plat } });
          return json({ ok: true });
        }
        const body = { ...plat, persistent_menu: [{ locale: "default", composer_input_disabled: false,
          call_to_actions: items.map((i) => i.url ? { type: "web_url", title: i.title, url: i.url } : { type: "postback", title: i.title, payload: i.title }) }] };
        try { await graph(node, acc.access_token, { method: "POST", body }); }
        catch (e) {
          // Messenger exige o botão "Começar" antes do menu
          if (ig || !/get.?started/i.test((e as Error).message)) throw e;
          await graph(node, acc.access_token, { method: "POST", body: { get_started: { payload: "Começar" } } });
          await graph(node, acc.access_token, { method: "POST", body });
        }
        return json({ ok: true });
      }
      case "set_active": {
        if (!admin) return json({ error: "Só o administrador altera contas." }, 403);
        await db.from("social_accounts").update({ active: !!input.active }).eq("company_id", company).eq("page_id", input.page_id);
        return json({ ok: true });
      }
      case "disconnect": {
        if (!admin) return json({ error: "Só o administrador desconecta contas." }, 403);
        const { data: a } = await db.from("social_accounts").select("access_token").eq("company_id", company).eq("page_id", input.page_id).single();
        if (!a) return json({ error: "Conta não encontrada." }, 404);
        await graph(`${input.page_id}/subscribed_apps`, a.access_token, { method: "DELETE" }).catch(() => {});
        await db.from("social_accounts").delete().eq("company_id", company).eq("page_id", input.page_id);
        return json({ ok: true });
      }
      case "sync_comments": {
        const acc = await ownAccount(input.page_id);
        if (!acc) return json({ error: "Conta não encontrada ou desativada." }, 404);
        return json({ ok: true, ...(await syncComments(acc)) });
      }
      case "send_dm": {
        const text = String(input.text ?? "").trim();
        if (!text) return json({ error: "Mensagem vazia." }, 400);
        const { data: t } = await db.from("social_threads").select("*").eq("id", input.thread_id).eq("company_id", company).single();
        if (!t) return json({ error: "Conversa não encontrada." }, 404);
        const acc = await ownAccount(t.page_id);
        if (!acc) return json({ error: "Conta desconectada ou desativada." }, 400);
        const r = await graph(`${messagesNode(acc, t.channel)}/messages`, acc.access_token, {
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
        await db.from("social_threads").update({ unread: 0 }).eq("company_id", company).eq("id", input.thread_id);
        return json({ ok: true });
      }
      case "reply_comment": {
        const text = String(input.text ?? "").trim();
        if (!text) return json({ error: "Resposta vazia." }, 400);
        const { c, acc } = await accountOfComment(input.comment_id, company);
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
        const { c, acc } = await accountOfComment(input.comment_id, company);
        const r = await graph(`${messagesNode(acc, c.channel)}/messages`, acc.access_token, {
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
        const { c, acc } = await accountOfComment(input.comment_id, company);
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
