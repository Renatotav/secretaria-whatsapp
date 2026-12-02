// QR code da NFC-e lido direto da foto (02/12/2026): o comprovante do VR com o rodapé da nota era lido
// como "pagamento" e nunca chegava à SEFAZ. Com o QR, a chave de 44 dígitos é certa (sem depender da IA).

import sharp from "sharp";
import jsQR from "jsqr";

/** Chave da NFC-e (44 dígitos) pelo QR da foto; null se não houver QR de nota. */
export async function chaveDoQr(base64: string): Promise<string | null> {
  try {
    const buf = Buffer.from(base64, "base64");
    // Foto grande de celular: tenta numa largura média e, se não achar, numa maior (QR pequeno no rodapé).
    for (const largura of [1200, 2000]) {
      const { data, info } = await sharp(buf).rotate().resize({ width: largura, withoutEnlargement: true }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      const qr = jsQR(new Uint8ClampedArray(data.buffer, data.byteOffset, data.length), info.width, info.height);
      const chave = qr?.data.match(/(?<!\d)\d{44}(?!\d)/)?.[0];
      if (chave) return chave;
      if (qr) return null; // achou um QR, mas não é de nota
    }
  } catch {
    // imagem que a sharp não abre: segue o caminho normal
  }
  return null;
}
