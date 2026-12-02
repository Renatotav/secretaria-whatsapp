import { NextResponse } from "next/server";
import { isAuthenticated, isAuthenticatedOuPersonal } from "@/lib/auth";
import { withErrorHandling } from "@/lib/api-handler";
import { prisma } from "@/lib/prisma";
import { getProviderOpts } from "@/lib/owner-notify";
import { apagarReceita, comiReceita, listarReceitas, salvarReceita } from "@/lib/receitas";
import { METAS_DIA } from "@/lib/nutricao";

export const dynamic = "force-dynamic";

/** Minhas receitas (dono e personal veem e cadastram; só o dono registra "comi" e apaga). */
export const GET = withErrorHandling(async (request: Request) => {
  if (!(await isAuthenticatedOuPersonal(request))) return NextResponse.json({ error: "Não autorizado" }, { status: 401 });
  return NextResponse.json({ receitas: await listarReceitas(), metas: METAS_DIA });
});

const POR_DIA = 10;
let cota = { dia: "", n: 0 };
function cotaPersonal(): boolean {
  const dia = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);
  if (cota.dia !== dia) cota = { dia, n: 0 };
  return ++cota.n <= POR_DIA;
}

export const POST = withErrorHandling(async (request: Request) => {
  if (!(await isAuthenticatedOuPersonal(request))) return NextResponse.json({ error: "Não autorizado" }, { status: 401 });
  const b = await request.json().catch(() => ({}));
  if (b?.acao === "comi") {
    if (!(await isAuthenticated(request))) return NextResponse.json({ error: "Só o dono registra o que comeu." }, { status: 403 });
    const r = (await listarReceitas()).find((x) => x.id === String(b.id));
    if (!r) return NextResponse.json({ error: "Receita não encontrada." }, { status: 404 });
    await comiReceita(r, Math.min(10, Math.max(0.25, Number(b.porcoes) || 1)));
    return NextResponse.json({ ok: true });
  }
  const dono = await isAuthenticated(request);
  if (b?.acao === "apagar") {
    if (!dono) return NextResponse.json({ error: "Só o dono apaga receitas." }, { status: 403 });
    await apagarReceita(String(b.id));
    return NextResponse.json({ ok: true });
  }
  // O personal cadastra (ajuda na dieta), com teto por dia: cada leitura usa a IA (crédito do dono).
  if (!dono && !cotaPersonal()) return NextResponse.json({ error: "Limite de receitas novas de hoje atingido. Amanhã libera." }, { status: 429 });
  const texto = String(b?.texto ?? "").trim();
  if (texto.length < 30) return NextResponse.json({ error: "Cole a receita com os ingredientes e o modo de preparo." }, { status: 400 });
  const config = await prisma.agentConfig.findFirst();
  if (!config) return NextResponse.json({ error: "Sem configuração." }, { status: 500 });
  try {
    return NextResponse.json({ receita: await salvarReceita(texto, getProviderOpts(config)) });
  } catch {
    return NextResponse.json({ error: "Não consegui ler essa receita. Confira se tem os ingredientes com quantidades." }, { status: 422 });
  }
});
