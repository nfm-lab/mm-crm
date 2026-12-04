// Instagram (Direct e comentários) e Facebook (Messenger e comentários da Página)
// Usado pelo whatsapp-webhook (eventos object=instagram|page) e pelas funções social-*.
import { db, graph } from "./wa.ts";

export type SocialAccount = {
  page_id: string; page_name: string | null; ig_user_id: string | null; ig_username: string | null; access_token: string;
  login: "facebook" | "unified";
};

/** Nó que envia Direct/resposta privada: no login unificado é a conta do Instagram; no login do Facebook, a Página. */
export const messagesNode = (acc: SocialAccount, channel: "instagram" | "messenger" | "facebook") =>
  acc.login === "unified" && channel === "instagram" ? acc.ig_user_id! : acc.page_id;

const iso = (t?: number | string | null) =>
  t == null ? new Date().toISOString() : typeof t === "number" ? new Date(t > 1e12 ? t : t * 1000).toISOString() : new Date(t).toISOString();

export async function accountBy(field: "page_id" | "ig_user_id", id: string): Promise<SocialAccount | null> {
  const { data } = await db.from("social_accounts").select("page_id, page_name, ig_user_id, ig_username, access_token, login")
    .eq(field, id).eq("active", true).order("login", { ascending: false }).limit(1); // 'unified' antes de 'facebook'
  return (data?.[0] ?? null) as SocialAccount | null;
}

export const threadId = (channel: "instagram" | "messenger", pageId: string, userId: string) => `${channel}:${pageId}:${userId}`;

/** Garante a conversa; na primeira vez busca nome/usuário do perfil (melhor esforço). */
export async function ensureThread(acc: SocialAccount, channel: "instagram" | "messenger", userId: string) {
  const id = threadId(channel, acc.page_id, userId);
  const { data } = await db.from("social_threads").select("id").eq("id", id).maybeSingle();
  if (!data) {
    let profile: Record<string, string | null> = {};
    try {
      if (channel === "instagram") {
        const p = await graph(`${userId}?fields=name,username,profile_pic`, acc.access_token);
        profile = { name: p.name ?? null, username: p.username ?? null, profile_pic: p.profile_pic ?? null };
      } else {
        const p = await graph(`${userId}?fields=first_name,last_name,profile_pic`, acc.access_token);
        profile = { name: [p.first_name, p.last_name].filter(Boolean).join(" ") || null, profile_pic: p.profile_pic ?? null };
      }
    } catch (e) { console.warn("perfil indisponível", userId, (e as Error).message); }
    await db.from("social_threads").upsert({ id, channel, page_id: acc.page_id, user_id: userId, ...profile }, { onConflict: "id", ignoreDuplicates: true });
  }
  return id;
}

function attachmentsText(atts: any[] | undefined) {
  if (!atts?.length) return null;
  return atts.map((a) => `[${a.type ?? "anexo"}]`).join(" ");
}

/** Um evento de mensagem (Direct do Instagram ou Messenger). */
async function handleMessaging(acc: SocialAccount, channel: "instagram" | "messenger", ev: any) {
  const msg = ev.message;
  if (!msg?.mid) return; // leituras, reações e postbacks ficam só no evento bruto
  const ownId = channel === "instagram" ? acc.ig_user_id : acc.page_id;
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
