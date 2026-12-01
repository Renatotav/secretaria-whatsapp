import { NextResponse } from "next/server";
import { isAuthenticated } from "@/lib/auth";
import { withErrorHandling } from "@/lib/api-handler";
import { linhaDoTempo } from "@/lib/hoje";

export const dynamic = "force-dynamic";

/** Linha do tempo da aba Hoje (só o dono). */
export const GET = withErrorHandling(async (request: Request) => {
  if (!(await isAuthenticated(request))) return NextResponse.json({ error: "Não autorizado" }, { status: 401 });
  return NextResponse.json(await linhaDoTempo());
});
