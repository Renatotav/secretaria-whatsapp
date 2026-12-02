import { NextResponse } from "next/server";
import { isAuthenticated, isAuthenticatedOuPersonal } from "@/lib/auth";
import { withErrorHandling } from "@/lib/api-handler";
import { applyCorpoCommand, corpoPainel } from "@/lib/corpo";
import { prisma } from "@/lib/prisma";
import { getProviderOpts } from "@/lib/owner-notify";
import { applyComidaCommand } from "@/lib/comida";
import { applyReceitaCommand } from "@/lib/receitas";

/** Dados da aba Corpo: pesos, meta, academia e besteira/delivery por semana. */
export const GET = withErrorHandling(async (request: Request) => {
  if (!(await isAuthenticatedOuPersonal(request))) {
    return NextResponse.json({ error: "Não autorizado" }, { status: 401 });
  }
  return NextResponse.json(await corpoPainel());
});

/** Registrar pelo painel (só o dono): peso ("peso 108,5") ou comida (o mesmo texto/dia inteiro do WhatsApp). */
export const POST = withErrorHandling(async (request: Request) => {
  if (!(await isAuthenticated(request))) return NextResponse.json({ error: "Não autorizado" }, { status: 401 });
  const body = await request.json().catch(() => ({}));
  if (typeof body?.comida === "string" && body.comida.trim().length >= 3) {
    const config = await prisma.agentConfig.findFirst();
    if (!config) return NextResponse.json({ error: "Sem configuração." }, { status: 500 });
    const t = body.comida.trim().slice(0, 1500);
    const opts = getProviderOpts(config);
    // Receita salva ("comi cuscuz") ou o dia/refeição em texto; sem "comi", trata como o que comeu.
    const resposta = (await applyReceitaCommand(/^\s*comi\b/i.test(t) ? t : `comi ${t}`, opts)) ?? (await applyComidaCommand(t, opts)) ?? (await applyComidaCommand(`comi ${t}`, opts));
    return NextResponse.json({ resposta: resposta ?? "Não entendi. Ex.: almoço: arroz e frango" });
  }
  const kg = Number(body?.peso);
  if (!(kg >= 30 && kg <= 300)) return NextResponse.json({ error: "Peso fora do normal." }, { status: 400 });
  const resposta = await applyCorpoCommand(`peso ${String(Math.round(kg * 10) / 10).replace(".", ",")}`);
  return NextResponse.json({ resposta });
});
