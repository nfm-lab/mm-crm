import { RefObject, useEffect, useRef, useState } from "react";

/** Emojis mais usados em atendimento e vendas, por grupo (sem dependência externa). */
const GROUPS: { label: string; icon: string; list: string }[] = [
  { label: "Rostos", icon: "😀", list: "😀 😃 😄 😁 😆 😅 😂 🤣 🙂 😉 😊 😇 🥰 😍 🤩 😘 😋 😜 🤪 😎 🤓 🧐 🤗 🤭 🤔 🤫 😐 😶 🙄 😏 😬 😌 😴 😷 🤒 🥳 🥺 😢 😭 😤 😡 🤯 😳 😱 😨 😰 🙃 🫠 🫡" },
  { label: "Gestos", icon: "👍", list: "👍 👎 👌 🤌 ✌️ 🤞 🤟 🤙 👈 👉 👆 👇 ☝️ ✋ 👋 🖐️ 👏 🙌 🫶 👐 🤝 🙏 💪 ✍️ 💅 👀 🫰 🤲" },
  { label: "Corações", icon: "❤️", list: "❤️ 🧡 💛 💚 💙 💜 🖤 🤍 🤎 💖 💗 💓 💞 💕 💘 💝 💯 ✨ ⭐ 🌟 💫 🔥 💥 🎉 🎊 🎁 🏆 🥇" },
  { label: "Moda e compras", icon: "🛍️", list: "🛍️ 👗 👚 👕 👖 🩳 👔 🧥 🥻 👙 👘 🩱 👠 👡 👢 👟 👞 🧢 👒 🎀 👜 👛 💍 💎 🕶️ 🧣 🧤 🧦 💄 🪞 🏷️" },
  { label: "Negócios", icon: "💰", list: "💰 💵 💳 🧾 📦 🚚 🚛 ✈️ 🏬 🏪 🏢 📈 📉 📊 🗓️ 📅 ⏰ ⏳ 📍 🗺️ 📞 📱 💬 📩 📧 📝 📌 🔗 📢 📣 🔔 🆕 🆓 🔝 ✅ ☑️ ✔️ ❌ ⚠️ ❗ ❓ ➡️ ⬅️ ⬆️ ⬇️ 🔄 ▶️ ⏸️" },
  { label: "Natureza e comida", icon: "🌸", list: "🌸 🌺 🌻 🌹 🌷 💐 🌿 🍀 🌴 🌞 🌙 ⛅ 🌈 ❄️ ☀️ 🌊 🍓 🍒 🍉 🍍 🥥 🍫 🍰 🎂 🍾 🥂 ☕ 🍹" },
];

/** Insere um texto na posição do cursor de um campo e devolve o valor novo (o foco e o cursor ficam depois do texto). */
export function insertAtCursor(el: HTMLTextAreaElement | HTMLInputElement | null, value: string, insert: string): string {
  if (!el) return value + insert;
  const start = el.selectionStart ?? value.length;
  const end = el.selectionEnd ?? value.length;
  const next = value.slice(0, start) + insert + value.slice(end);
  requestAnimationFrame(() => { el.focus(); const pos = start + insert.length; el.setSelectionRange(pos, pos); });
  return next;
}

/** Envolve a seleção com marcadores de formatação do WhatsApp (*negrito*, _itálico_, ~tachado~, ```código```). */
export function wrapSelection(el: HTMLTextAreaElement | HTMLInputElement | null, value: string, mark: string): string {
  if (!el) return value + mark + mark;
  const start = el.selectionStart ?? value.length;
  const end = el.selectionEnd ?? value.length;
  const sel = value.slice(start, end);
  const next = value.slice(0, start) + mark + sel + mark + value.slice(end);
  requestAnimationFrame(() => {
    el.focus();
    if (sel) el.setSelectionRange(start, end + mark.length * 2);
    else el.setSelectionRange(start + mark.length, start + mark.length);
  });
  return next;
}

/** Botão 😊 que abre uma grade de emojis; onPick recebe o emoji escolhido. */
export default function EmojiPicker({ onPick, disabled, up = true }: { onPick: (emoji: string) => void; disabled?: boolean; up?: boolean }) {
  const [open, setOpen] = useState(false);
  const [group, setGroup] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", esc); };
  }, [open]);
  return (
    <div className="emoji-wrap" ref={box}>
      <button type="button" className="icon emoji-btn" title="Emoji" disabled={disabled} onClick={() => setOpen(!open)}>😊</button>
      {open && (
        <div className={`emoji-pop ${up ? "up" : "down"}`} role="dialog" aria-label="Escolher emoji">
          <div className="emoji-tabs">
            {GROUPS.map((g, i) => (
              <button type="button" key={g.label} title={g.label} className={i === group ? "sel" : ""} onClick={() => setGroup(i)}>{g.icon}</button>
            ))}
          </div>
          <div className="emoji-grid">
            {GROUPS[group].list.split(" ").map((e) => (
              <button type="button" key={e} onClick={() => onPick(e)}>{e}</button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/** Atalho: seletor ligado a um campo (insere no cursor). */
export function EmojiFor({ field, value, setValue, disabled, up }: {
  field: RefObject<HTMLTextAreaElement | HTMLInputElement | null>; value: string; setValue: (v: string) => void; disabled?: boolean; up?: boolean;
}) {
  return <EmojiPicker disabled={disabled} up={up} onPick={(e) => setValue(insertAtCursor(field.current, value, e))} />;
}
