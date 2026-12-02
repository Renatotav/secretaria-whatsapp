import { NextResponse } from "next/server";
import { isAuthenticated, isAuthenticatedOuPersonal } from "@/lib/auth";
import { withErrorHandling } from "@/lib/api-handler";
import { prisma } from "@/lib/prisma";
import { getProviderOpts } from "@/lib/owner-notify";
import { cardapioSalvo, gerarCardapio, preferenciasCardapio } from "@/lib/cardapio-vr";
import { METAS_DIA } from "@/lib/nutricao";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/** Cardápio da semana no VR (dono e personal). */
export const GET = withErrorHandling(async (request: Request) => {
  if (!(await isAuthenticatedOuPersonal(request))) return NextResponse.json({ error: "Não autorizado" }, { status: 401 });
  return NextResponse.json({ cardapio: await cardapioSalvo(), metas: METAS_DIA, preferencias: await preferenciasCardapio() });
});

// Montar de novo usa a IA (crédito do dono): o personal pode, até 3 vezes por dia.
let cota = { dia: "", n: 0 };

export const POST = withErrorHandling(async (request: Request) => {
  if (!(await isAuthenticatedOuPersonal(request))) return NextResponse.json({ error: "Não autorizado" }, { status: 401 });
  if (!(await isAuthenticated(request))) {
    const dia = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);
    if (cota.dia !== dia) cota = { dia, n: 0 };
    if (++cota.n > 3) return NextResponse.json({ error: "Já montou 3 cardápios hoje. Amanhã libera." }, { status: 429 });
  }
  const b = await request.json().catch(() => ({}));
  const config = await prisma.agentConfig.findFirst();
  if (!config) return NextResponse.json({ error: "Sem configuração." }, { status: 500 });
  try {
    return NextResponse.json({ cardapio: await gerarCardapio(getProviderOpts(config), String(b?.pedido ?? "").slice(0, 200)) });
  } catch {
    return NextResponse.json({ error: "Não consegui montar o cardápio agora. Tente de novo." }, { status: 502 });
  }
});
