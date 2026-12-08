// Instagram (Direct e comentários) e Facebook (Messenger e comentários da Página)
// Usado pelo whatsapp-webhook (eventos object=instagram|page) e pelas funções social-*.
import { db, graph } from "./wa.ts";

export type SocialAccount = {
  page_id: string; page_name: string | null; ig_user_id: string | null; ig_username: string | null; access_token: string;
  login: "facebook" | "unified"; linked_page_id?: string | null;
  bot_dm?: boolean; bot_comments?: "off" | "public" | "private"; company_id: string;
};

/** Chamadas ao bot (bot-reply) feitas pelo webhook; o webhook espera em segundo plano (EdgeRuntime.waitUntil). */
export const socialBotQueue: Promise<unknown>[] = [];
function triggerSocialBot(payload: Record<string, unknown>) {
  socialBotQueue.push(fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/bot-reply`, {
    method: "POST",
    headers: { Authorization: `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  }).then((r) => r.text()).then((t) => console.log("bot social", JSON.stringify(payload), t))
    .catch((e) => console.error("bot social falhou", e)));
}

/** Nó que envia Direct/resposta privada: no login unificado é a conta do Instagram; no login do Facebook, a Página. */
export const messagesNode = (acc: SocialAccount, channel: "instagram" | "messenger" | "facebook") =>
  acc.login === "unified" && channel === "instagram" ? acc.ig_user_id! : acc.page_id;

const iso = (t?: number | string | null) =>
  t == null ? new Date().toISOString() : typeof t === "number" ? new Date(t > 1e12 ? t : t * 1000).toISOString() : new Date(t).toISOString();

export async function accountBy(field: "page_id" | "ig_user_id", id: string): Promise<SocialAccount | null> {
  const { data } = await db.from("social_accounts").select("page_id, page_name, ig_user_id, ig_username, access_token, login, linked_page_id, bot_dm, bot_comments, company_id")
    .eq(field, id).eq("active", true).order("login", { ascending: false }).limit(1); // 'unified' antes de 'facebook'
  return (data?.[0] ?? null) as SocialAccount | null;
}

export const threadId = (channel: "instagram" | "messenger", pageId: string, userId: string) => `${channel}:${pageId}:${userId}`;

type Profile = { name?: string | null; username?: string | null; profile_pic?: string | null };
const clean = (p: Profile) => Object.fromEntries(Object.entries(p).filter(([, v]) => v)) as Profile;

/** Token da Página do Facebook ligada a esta conta do Instagram (login unificado). */
export async function linkedPageToken(acc: SocialAccount): Promise<{ pageId: string; token: string } | null> {
  if (acc.login !== "unified" || !acc.linked_page_id) return null;
  const { data } = await db.from("social_accounts").select("access_token").eq("page_id", acc.linked_page_id).maybeSingle();
  return data?.access_token ? { pageId: acc.linked_page_id, token: data.access_token } : null;
}

/** Perfil de quem mandou Direct no Instagram: token unificado → token da Página → conversations (só o @). */
export async function instagramProfile(acc: SocialAccount, igsid: string): Promise<Profile> {
  const errors: string[] = [];
  const ask = async (token: string) => {
    const p = await graph(`${igsid}?fields=name,username,profile_pic`, token);
    return clean({ name: p.name ?? null, username: p.username ?? null, profile_pic: p.profile_pic ?? null });
  };
  const page = await linkedPageToken(acc);
  const tries: [string, () => Promise<Profile>][] = [[acc.login === "unified" ? "unificado" : "pagina", () => ask(acc.access_token)]];
  if (page) tries.push(["pagina", () => ask(page.token)]);
  // conversations: participantes trazem ao menos o @
  const viaConversations = (node: string, token: string) => async () => {
    const r = await graph(`${node}/conversations?platform=instagram&user_id=${igsid}&fields=participants`, token);
    const who = (r.data?.[0]?.participants?.data ?? []).find((x: any) => String(x.id) === igsid);
    return clean({ username: who?.username ?? null, name: who?.name ?? null });
  };
  tries.push(["conversations", viaConversations(acc.login === "unified" ? acc.ig_user_id! : acc.page_id, acc.access_token)]);
  if (page) tries.push(["conversations-pagina", viaConversations(page.pageId, page.token)]);
  for (const [via, fn] of tries) {
    try {
      const p = await fn();
      if (p.name || p.username) { console.log("perfil instagram", igsid, "via", via, errors.length ? `(antes: ${errors.join(" | ")})` : ""); return p; }
      errors.push(`${via}: vazio`);
    } catch (e) { errors.push(`${via}: ${(e as Error).message}`); }
  }
  console.warn("perfil instagram indisponível", igsid, errors.join(" | "));
  return {};
}

/** Garante a conversa e preenche nome/@/foto quando ainda faltam (na criação ou na próxima mensagem). */
export async function ensureThread(acc: SocialAccount, channel: "instagram" | "messenger", userId: string) {
  const id = threadId(channel, acc.page_id, userId);
  const { data } = await db.from("social_threads").select("id, name, username").eq("id", id).maybeSingle();
  if (data && (data.name || data.username)) return id;
  let profile: Profile = {};
  if (channel === "instagram") profile = await instagramProfile(acc, userId);
  else {
    try {
      const p = await graph(`${userId}?fields=first_name,last_name,profile_pic`, acc.access_token);
      profile = clean({ name: [p.first_name, p.last_name].filter(Boolean).join(" ") || null, profile_pic: p.profile_pic ?? null });
    } catch (e) { console.warn("perfil messenger indisponível", userId, (e as Error).message); }
  }
  if (!data) {
    await db.from("social_threads").upsert({ id, channel, page_id: acc.page_id, user_id: userId, ...profile }, { onConflict: "id", ignoreDuplicates: true });
  } else if (Object.keys(profile).length) {
    await db.from("social_threads").update(profile).eq("id", id);
  }
  return id;
}

/** Preenche o perfil das conversas do Instagram que estão sem nome e sem @. */
export async function backfillProfiles() {
  const { data } = await db.from("social_threads").select("id, page_id, user_id").eq("channel", "instagram").is("name", null).is("username", null).limit(200);
  let filled = 0;
  for (const t of data ?? []) {
    const acc = await accountBy("page_id", t.page_id);
    if (!acc) continue;
    const p = await instagramProfile(acc, t.user_id);
    if (Object.keys(p).length) { await db.from("social_threads").update(p).eq("id", t.id); filled++; }
  }
  return { checked: data?.length ?? 0, filled };
}

const ATT_LABEL: Record<string, string> = { story_mention: "mencionou você no story", image: "imagem", video: "vídeo",
  audio: "áudio", file: "arquivo", share: "compartilhamento", ig_reel: "reel", reel: "reel", sticker: "figurinha" };
function attachmentsText(atts: any[] | undefined) {
  if (!atts?.length) return null;
  return atts.map((a) => `[${ATT_LABEL[a.type] ?? a.type ?? "anexo"}]`).join(" ");
}

/** ref de um link ig.me/m.me (?ref=...), venha como evento próprio, dentro da mensagem ou do postback. */
const refOf = (ev: any): string | null => ev.referral?.ref ?? ev.message?.referral?.ref ?? ev.postback?.referral?.ref ?? null;

/** Um evento de mensagem (Direct do Instagram ou Messenger). */
async function handleMessaging(acc: SocialAccount, channel: "instagram" | "messenger", ev: any) {
  const msg = ev.message;
  const ownId = channel === "instagram" ? acc.ig_user_id : acc.page_id;
  const ref = refOf(ev);
  // toque numa pergunta pronta (ice breaker) ou no menu: vira mensagem com o texto do botão
  if (!msg?.mid && ev.postback && ev.sender?.id && ev.sender.id !== ownId && (ev.postback.title || ev.postback.payload)) {
    const tid = await ensureThread(acc, channel, ev.sender.id);
    const at = iso(ev.timestamp);
    const id = ev.postback.mid ?? `postback:${ev.sender.id}:${ev.timestamp ?? Date.now()}`;
    const body = String(ev.postback.title || ev.postback.payload);
    await db.from("social_messages").upsert({ id, thread_id: tid, direction: "in", body, sent_at: at, payload: ev },
      { onConflict: "id", ignoreDuplicates: true });
    const { data: t } = await db.from("social_threads").select("unread").eq("id", tid).single();
    await db.from("social_threads").update({ last_message_at: at, last_inbound_at: at, unread: (t?.unread ?? 0) + 1 }).eq("id", tid);
    triggerSocialBot({ mode: "social_dm", thread_id: tid, mid: id, trigger: ref ? "ref" : "message", ref });
    return;
  }
  if (!msg?.mid) {
    // pessoa abriu a conversa por um link ig.me/m.me com ?ref= (sem mensagem): aciona o fluxo do ref
    if (ref && ev.sender?.id && ev.sender.id !== ownId) {
      const tid = await ensureThread(acc, channel, ev.sender.id);
      const at = iso(ev.timestamp);
      await db.from("social_threads").update({ last_message_at: at, last_inbound_at: at }).eq("id", tid);
      triggerSocialBot({ mode: "social_dm", thread_id: tid, trigger: "ref", ref });
    }
    return; // leituras, reações e postbacks ficam só no evento bruto
  }
  const echo = !!msg.is_echo || ev.sender?.id === ownId;
  const userId = echo ? ev.recipient?.id : ev.sender?.id;
  if (!userId) return;
  const tid = await ensureThread(acc, channel, userId);
  const at = iso(ev.timestamp);
  const body = msg.text ?? attachmentsText(msg.attachments) ?? (msg.is_deleted ? "[mensagem apagada]" : "[mensagem]");
  // Mensagens enviadas pelo painel já foram gravadas com o mesmo mid: não sobrescreve quem enviou
  await db.from("social_messages").upsert({
    id: msg.mid, thread_id: tid, direction: echo ? "out" : "in", body, attachments: msg.attachments ?? null,
    sent_by: echo ? "app" : null, sent_at: at, payload: ev,
  }, { onConflict: "id", ignoreDuplicates: true });
  const { data: t } = await db.from("social_threads").select("unread").eq("id", tid).single();
  await db.from("social_threads").update(echo
    ? { last_message_at: at, unread: 0 }
    : { last_message_at: at, last_inbound_at: at, unread: (t?.unread ?? 0) + 1 }).eq("id", tid);
  // aciona sempre: Respostas prontas funcionam mesmo com a IA desligada (o bot-reply decide)
  if (echo) return;
  const storyMention = (msg.attachments ?? []).some((a: any) => a.type === "story_mention");
  const trigger = ref ? "ref" : storyMention ? "story_mention" : msg.reply_to?.story ? "story_reply" : "message";
  if (msg.text || trigger !== "message") triggerSocialBot({ mode: "social_dm", thread_id: tid, mid: msg.mid, trigger, ref });
}

async function saveComment(row: Record<string, unknown>) {
  await db.from("social_comments").upsert(row, { onConflict: "id" });
  // resposta pública feita fora do painel marca o comentário original como respondido
  if (row.direction === "out" && row.parent_id) {
    await db.from("social_comments").update({ replied: true }).eq("id", row.parent_id as string);
  }
}

/** Processa um POST do webhook com object = "instagram" ou "page". */
export async function handleSocialWebhook(body: any) {
  const isIg = body.object === "instagram";
  for (const entry of body.entry ?? []) {
    await db.from("wa_webhook_events").insert({ field: `${body.object}`, payload: entry });
    try {
      const acc = await accountBy(isIg ? "ig_user_id" : "page_id", String(entry.id));
      if (!acc) { console.warn("conta social não conectada", body.object, entry.id); continue; }

      for (const ev of entry.messaging ?? []) await handleMessaging(acc, isIg ? "instagram" : "messenger", ev);

      for (const ch of entry.changes ?? []) {
        const v = ch.value ?? {};
        if (isIg && (ch.field === "comments" || ch.field === "live_comments")) {
          const own = v.from?.id === acc.ig_user_id;
          await saveComment({
            id: v.id, channel: "instagram", page_id: acc.page_id, media_id: v.media?.id ?? null,
            parent_id: v.parent_id ?? null, from_id: v.from?.id ?? null, from_name: v.from?.username ?? null,
            body: v.text ?? null, direction: own ? "out" : "in", sent_by: own ? "app" : null,
            created_at: iso(entry.time), payload: v,
          });
          if (v.media?.id && !own) await fillMedia(acc, v.media.id).catch(() => {});
          if (!own && !v.parent_id && v.text) triggerSocialBot({ mode: "social_comment", comment_id: v.id });
        }
        if (!isIg && ch.field === "feed" && v.item === "comment") {
          if (v.verb === "remove") { await db.from("social_comments").update({ hidden: true }).eq("id", v.comment_id); continue; }
          if (v.verb !== "add" && v.verb !== "edited") continue;
          const own = v.from?.id === acc.page_id;
          await saveComment({
            id: v.comment_id, channel: "facebook", page_id: acc.page_id, media_id: v.post_id ?? null,
            media_permalink: v.post?.permalink_url ?? null,
            parent_id: v.parent_id && v.parent_id !== v.post_id ? v.parent_id : null,
            from_id: v.from?.id ?? null, from_name: v.from?.name ?? null, body: v.message ?? null,
            direction: own ? "out" : "in", sent_by: own ? "app" : null, created_at: iso(v.created_time ?? entry.time), payload: v,
          });
          const top = !v.parent_id || v.parent_id === v.post_id;
          if (!own && top && v.verb === "add" && v.message) {
            triggerSocialBot({ mode: "social_comment", comment_id: v.comment_id });
          }
        }
      }
    } catch (e) {
      console.error("erro social", body.object, e);
    }
  }
}

/** Legenda e link do post do Instagram (para mostrar no painel). */
export async function fillMedia(acc: SocialAccount, mediaId: string) {
  const { data } = await db.from("social_comments").select("id").eq("media_id", mediaId).not("media_permalink", "is", null).limit(1);
  if (data?.length) {
    const { data: one } = await db.from("social_comments").select("media_caption, media_permalink").eq("media_id", mediaId).not("media_permalink", "is", null).limit(1).single();
    await db.from("social_comments").update(one!).eq("media_id", mediaId).is("media_permalink", null);
    return;
  }
  const m = await graph(`${mediaId}?fields=caption,permalink`, acc.access_token);
  await db.from("social_comments").update({ media_caption: m.caption ?? null, media_permalink: m.permalink ?? null }).eq("media_id", mediaId);
}
