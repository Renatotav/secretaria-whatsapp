import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { ROTINAS_PRONTAS } from "@/lib/rotinas-prontas";
import { isAuthenticatedOuPersonal } from "@/lib/auth";
import { withErrorHandling } from "@/lib/api-handler";
import { limpaItens, registrarSerie, resumoSessao, treinoAba } from "@/lib/treino-guiado";
import { GRUPOS } from "@/lib/exercicios";

export const dynamic = "force-dynamic";

/** Aba Treino: tudo de uma vez (rotina de hoje com sugestões, rotinas, biblioteca, estatísticas). */
export const GET = withErrorHandling(async (request: Request) => {
  if (!(await isAuthenticatedOuPersonal(request))) return NextResponse.json({ error: "Não autorizado" }, { status: 401 });
  return NextResponse.json(await treinoAba(new URL(request.url).searchParams.get("rotina")));
});

/** Ações: serie | apagarSerie | finalizar | salvarRotina | apagarRotina | criarExercicio. */
export const POST = withErrorHandling(async (request: Request) => {
  if (!(await isAuthenticatedOuPersonal(request))) return NextResponse.json({ error: "Não autorizado" }, { status: 401 });
  const b = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  switch (b.acao) {
    case "serie":
      if (typeof b.exercicio !== "string") return NextResponse.json({ error: "Falta o exercício." }, { status: 400 });
      return NextResponse.json(await registrarSerie({ sessaoId: b.sessaoId as string | null, exercicio: b.exercicio, ordem: Number(b.ordem) || 1, reps: b.reps as number, kg: b.kg as number, segundos: b.segundos as number, rir: b.rir as number }));
    case "rir": {
      // "Como foi?": fácil (3), ok (1), no limite (0).
      const rir = Math.min(5, Math.max(0, Math.round(Number(b.rir))));
      await prisma.treinoSerie.updateMany({ where: { id: String(b.id), sessaoId: { not: null } }, data: { rir } });
      return NextResponse.json({ ok: true });
    }
    case "apagarSerie":
      await prisma.treinoSerie.deleteMany({ where: { id: String(b.id), sessaoId: { not: null } } });
      return NextResponse.json({ ok: true });
    case "finalizar":
      return NextResponse.json({ resumo: await resumoSessao(String(b.sessaoId)) });
    case "salvarRotina": {
      const nome = String(b.nome ?? "").trim().slice(0, 60);
      const itens = limpaItens(b.itens);
      const dia = b.dia === null || b.dia === "" || b.dia === undefined ? null : Math.min(6, Math.max(0, Number(b.dia)));
      if (!nome || !itens.length) return NextResponse.json({ error: "Dê um nome e coloque pelo menos um exercício." }, { status: 400 });
      const data = { nome, dia, itens: itens as unknown as object };
      const r = b.id ? await prisma.rotina.update({ where: { id: String(b.id) }, data }) : await prisma.rotina.create({ data });
      return NextResponse.json({ id: r.id });
    }
    case "rotinasProntas": {
      // Só cria as que ainda não existem com o mesmo nome (dois toques não duplicam).
      const ja = new Set((await prisma.rotina.findMany({ where: { ativa: true }, select: { nome: true } })).map((r) => r.nome));
      let n = 0;
      for (const r of ROTINAS_PRONTAS) if (!ja.has(r.nome)) { await prisma.rotina.create({ data: { nome: r.nome, dia: r.dia, itens: r.itens as unknown as object } }); n++; }
      return NextResponse.json({ criadas: n });
    }
    case "apagarRotina":
      await prisma.rotina.update({ where: { id: String(b.id) }, data: { ativa: false } });
      return NextResponse.json({ ok: true });
    case "criarExercicio": {
      const nome = String(b.nome ?? "").trim().replace(/\s+/g, " ").slice(0, 60);
      const grupo = GRUPOS.includes(b.grupo as never) ? String(b.grupo) : "";
      if (nome.length < 3 || !grupo) return NextResponse.json({ error: "Escreva o nome e escolha o grupo muscular." }, { status: 400 });
      await prisma.exercicioProprio.upsert({ where: { nome }, create: { nome, grupo, equipamento: String(b.equipamento ?? "") }, update: { grupo } });
      return NextResponse.json({ ok: true });
    }
  }
  return NextResponse.json({ error: "Ação desconhecida." }, { status: 400 });
});
