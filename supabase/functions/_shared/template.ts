// Monta os componentes de envio de um modelo aprovado a partir dos parâmetros guardados pelo painel
// (campaigns.params e sequences.steps[].params). Usado por campaign-run e sequence-run.
//   header: image | video | document (link, filename) | text (text) | location (latitude, longitude, name, address)
//   body: valores das variáveis {{1}}, {{2}}… (aceitam {{nome}}, {{empresa}}, {{cidade}})
//   buttons: [{index, sub_type: "url" | "copy_code", value}] — final do link dinâmico ou código do cupom

export type TplParams = {
  header?: {
    type: "image" | "video" | "document" | "text" | "location"; link?: string; text?: string; filename?: string;
    latitude?: string | number; longitude?: string | number; name?: string; address?: string;
  };
  body?: string[];
  buttons?: { index: number; sub_type: "url" | "copy_code"; value: string }[];
};

export function templateComponents(p: TplParams | null | undefined, fill: (v: string) => string): any[] {
  const components: any[] = [];
  const h = p?.header;
  if (h?.type === "image" || h?.type === "video" || h?.type === "document") {
    if (h.link) {
      const media: Record<string, string> = { link: h.link };
      if (h.type === "document" && h.filename) media.filename = h.filename;
      components.push({ type: "header", parameters: [{ type: h.type, [h.type]: media }] });
    }
  } else if (h?.type === "text" && h.text) {
    components.push({ type: "header", parameters: [{ type: "text", text: fill(h.text) || "-" }] });
  } else if (h?.type === "location" && h.latitude != null && h.longitude != null) {
    components.push({ type: "header", parameters: [{ type: "location", location: {
      latitude: String(h.latitude), longitude: String(h.longitude),
      ...(h.name ? { name: h.name } : {}), ...(h.address ? { address: h.address } : {}),
    } }] });
  }
  if (Array.isArray(p?.body) && p!.body!.length) {
    components.push({ type: "body", parameters: p!.body!.map((v) => ({ type: "text", text: fill(v) || "-" })) });
  }
  for (const b of p?.buttons ?? []) {
    if (!b?.value) continue;
    if (b.sub_type === "url") {
      components.push({ type: "button", sub_type: "url", index: String(b.index), parameters: [{ type: "text", text: fill(b.value) }] });
    } else if (b.sub_type === "copy_code") {
      components.push({ type: "button", sub_type: "copy_code", index: String(b.index), parameters: [{ type: "coupon_code", coupon_code: b.value }] });
    }
  }
  return components;
}
