import { useEffect, useState } from "react";
import QRCode from "qrcode";

/** QR code de um link, com botão para baixar em PNG (para imprimir em etiqueta, cartão, vitrine, stories). */
export default function QrCode({ url, name = "qrcode", size = 132 }: { url: string; name?: string; size?: number }) {
  const [img, setImg] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    QRCode.toDataURL(url, { width: 600, margin: 2, errorCorrectionLevel: "M" })
      .then((d) => { if (alive) setImg(d); }).catch(() => setImg(null));
    return () => { alive = false; };
  }, [url]);
  if (!img) return null;
  const file = `${name.replace(/[^\w-]+/g, "-").replace(/^-|-$/g, "") || "qrcode"}.png`;
  return (
    <div className="qr">
      <img src={img} alt={`QR code de ${url}`} width={size} height={size} />
      <a className="btn small-btn" href={img} download={file}>Baixar PNG</a>
    </div>
  );
}

/** Botão "QR" que abre o QR code do link logo abaixo. */
export function QrToggle({ url, name }: { url: string; name?: string }) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="btn small-btn" onClick={() => setOpen(!open)}>{open ? "Fechar QR" : "QR code"}</button>
    {open && <div style={{ flexBasis: "100%" }}><QrCode url={url} name={name} /></div>}
  </>;
}
