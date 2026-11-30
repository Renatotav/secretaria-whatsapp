import { NextResponse } from "next/server";
import { isAuthenticated } from "@/lib/auth";
import { withErrorHandling } from "@/lib/api-handler";
import { prisma } from "@/lib/prisma";
import { avisarNoCelular, chavePublica, desinscrever, inscrever, inscricoes } from "@/lib/push";

export const dynamic = "force-dynamic";

/** Chave pública para o celular se inscrever e quantos aparelhos já recebem os avisos (só o dono). */
export const GET = withErrorHandling(async (request: Request) => {
  if (!(await isAuthenticated(request))) return NextResponse.json({ error: "Não autorizado" }, { status: 401 });
  return NextResponse.json({ publicKey: await chavePublica(), aparelhos: (await inscricoes()).length });
});

/** { inscricao } liga os avisos neste aparelho; { teste: true } manda um aviso de teste. */
export const POST = withErrorHandling(async (request: Request) => {
  if (!(await isAuthenticated(request))) return NextResponse.json({ error: "Não autorizado" }, { status: 401 });
  const body = await request.json().catch(() => ({}));
  if (body?.teste) {
    const cfg = await prisma.agentConfig.findFirst({ select: { ownerPhone: true } });
    const zap = cfg?.ownerPhone ? `https://wa.me/${cfg.ownerPhone.replace(/\D/g, "")}` : undefined;
    const n = await avisarNoCelular("🔔 Teste da secretária\nToque aqui para abrir a conversa no WhatsApp.", zap);
    return NextResponse.json({ enviados: n });
  }
  const origem = new URL(request.url).origin.replace(/^http:/, "https:");
  if (!(await inscrever(body?.inscricao ?? {}, origem))) return NextResponse.json({ error: "Inscrição inválida." }, { status: 400 });
  return NextResponse.json({ ok: true });
});

export const DELETE = withErrorHandling(async (request: Request) => {
  if (!(await isAuthenticated(request))) return NextResponse.json({ error: "Não autorizado" }, { status: 401 });
  const body = await request.json().catch(() => ({}));
  if (typeof body?.endpoint === "string") await desinscrever(body.endpoint);
  return NextResponse.json({ ok: true });
});
