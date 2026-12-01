import { NextResponse } from "next/server";
import { isAuthenticated } from "@/lib/auth";
import { withErrorHandling } from "@/lib/api-handler";
import { cardLimitData } from "@/lib/finance-reports";

export const dynamic = "force-dynamic";

/** "Livre para gastar" do topo do Dinheiro: a mesma conta do "pode gastar no cartão até…" do WhatsApp. */
export const GET = withErrorHandling(async (request: Request) => {
  if (!(await isAuthenticated(request))) return NextResponse.json({ error: "Não autorizado" }, { status: 401 });
  const { left, close, days, month, note, vales } = await cardLimitData();
  return NextResponse.json({ livre: left, ate: close.toISOString(), dias: days, mes: month, estimado: !!note, vales });
});
