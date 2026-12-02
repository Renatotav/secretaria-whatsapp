import { NextResponse } from "next/server";
import { isAuthenticated } from "@/lib/auth";
import { withErrorHandling } from "@/lib/api-handler";
import { cardLimitData } from "@/lib/finance-reports";
import { prisma } from "@/lib/prisma";
import { creditCardBillDate, todayBRT } from "@/lib/dates";

export const dynamic = "force-dynamic";

/** "Livre para gastar" do topo do Dinheiro: a mesma conta do "pode gastar no cartão até…" do WhatsApp. */
export const GET = withErrorHandling(async (request: Request) => {
  if (!(await isAuthenticated(request))) return NextResponse.json({ error: "Não autorizado" }, { status: 401 });
  const { left, close, days, month, note, vales } = await cardLimitData();
  // O que mais pesa no mês da conta (02/12: dezembro −R$ 1.363 = moradia, mercado no cartão, scooter): top 3 categorias.
  const config = await prisma.agentConfig.findFirst({ select: { creditCardDueDay: true, creditCardBestDay: true } });
  const bill = creditCardBillDate(todayBRT(), config?.creditCardDueDay || 10, config?.creditCardBestDay || 5);
  const porCategoria = await prisma.financeEntry.groupBy({
    by: ["category"],
    where: { type: "expense", date: { gte: new Date(bill.getFullYear(), bill.getMonth(), 1), lt: new Date(bill.getFullYear(), bill.getMonth() + 1, 1) }, NOT: { OR: ["VR", "ticket", "vale"].map((w) => ({ account: { contains: w, mode: "insensitive" as const } })) } },
    _sum: { amount: true },
  });
  const pesa = porCategoria.map((c) => ({ categoria: c.category || "Outros", valor: Math.round((c._sum.amount ?? 0) * 100) / 100 })).sort((a, b) => b.valor - a.valor).slice(0, 3);
  return NextResponse.json({ livre: left, ate: close.toISOString(), dias: days, mes: month, estimado: !!note, vales, pesa });
});
