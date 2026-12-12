import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { isAuthenticated } from "@/lib/auth";
import { connectInstance, instanceState } from "@/lib/evolution";
import { withErrorHandling } from "@/lib/api-handler";

// Reconectar o WhatsApp pelo painel, sem a senha da Evolution (12/12/2026: caiu e ele só tinha o celular).
// GET = estado da conexão; POST = novo código de pareamento + QR.
async function base(request: Request, context: { params: Promise<{ instance: string }> }) {
  if (!(await isAuthenticated(request))) return { erro: NextResponse.json({ error: "Não autorizado" }, { status: 401 }) };
  const config = await prisma.agentConfig.findFirst({ select: { evolutionUrl: true, evolutionApiKey: true, ownerPhone: true } });
  if (!config?.evolutionUrl || !config.evolutionApiKey) return { erro: NextResponse.json({ error: "Configure a Evolution API primeiro" }, { status: 400 }) };
  return { config, instance: (await context.params).instance };
}

export const GET = withErrorHandling(async (request: Request, context: { params: Promise<{ instance: string }> }) => {
  const b = await base(request, context);
  if (b.erro) return b.erro;
  return NextResponse.json({ state: await instanceState(b.config.evolutionUrl, b.config.evolutionApiKey, b.instance) });
});

export const POST = withErrorHandling(async (request: Request, context: { params: Promise<{ instance: string }> }) => {
  const b = await base(request, context);
  if (b.erro) return b.erro;
  return NextResponse.json(await connectInstance(b.config.evolutionUrl, b.config.evolutionApiKey, b.instance, b.config.ownerPhone));
});
