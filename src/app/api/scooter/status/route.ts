import { NextResponse } from "next/server";
import { timingSafeEqual } from "crypto";
import { prisma } from "@/lib/prisma";
import { notePonte } from "@/lib/health";
import { notifyOwner } from "@/lib/message-handlers";

// Aviso do vigia da tomada (servidor): a ponte até a tomada de casa caiu ou
// voltou, ou o estado da tomada mudou. Mesma chave do fim de carga (deviceToken).
async function authorized(request: Request): Promise<boolean> {
  const cfg = await prisma.agentConfig.findFirst({ select: { deviceToken: true } });
  const expected = cfg?.deviceToken || "";
  const sent = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  return expected.length >= 32 && sent.length === expected.length && timingSafeEqual(Buffer.from(sent), Buffer.from(expected));
}

export async function POST(request: Request) {
  if (!(await authorized(request))) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const body = await request.json().catch(() => ({}));
  const minutos = Math.max(0, Math.round(Number(body.minutes) || 0));
  // Estado da tomada (ligada/desligada e watts) para a aba Scooter: só guarda, sem aviso.
  if (body.state === "plug") {
    const plugState = JSON.stringify({ on: !!body.on, power: Math.max(0, Number(body.power) || 0), at: new Date().toISOString() });
    await prisma.agentConfig.updateMany({ data: { plugState } });
    return NextResponse.json({ ok: true });
  }
  let msg = "";
  if (body.state === "down") {
    // "ponte": o vigia testou o roteador de casa pela ponte (17/12/2026). true = é a tomada; false = é o Fire TV.
    msg =
      body.ponte === true
        ? `⚠️ A tomada da scooter não responde há ${minutos} min, mas a ponte (Fire TV) está ok. A tomada saiu do Wi-Fi ou travou: abra o app Tapo; se não aparecer online, tire da parede e ligue de novo.`
        : body.ponte === false
          ? `⚠️ A ponte da tomada (Fire TV) caiu há ${minutos} min: nem o roteador de casa responde. O Fire TV está ligado e no Wi-Fi?`
          : `⚠️ A ponte da tomada da scooter caiu há ${minutos} min — não consigo ler a tomada. O Fire TV está ligado e no Wi-Fi? (Se a tomada mudou de IP, me avise.)`;
  } else if (body.state === "up") {
    msg = `✅ A ponte da tomada voltou${minutos ? ` (ficou ${minutos} min fora)` : ""}. Já estou vigiando as cargas de novo.`;
  } else return NextResponse.json({ error: "state deve ser down ou up" }, { status: 400 });
  await notePonte(body.state);
  const config = await prisma.agentConfig.findFirst();
  if (config) await notifyOwner(config, msg);
  return NextResponse.json({ ok: true });
}
