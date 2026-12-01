// Linha do tempo da aba Hoje (01/12/2026, referência "Flow"/"Timeline"): o que pede atenção
// em cima e o dia em ordem de hora embaixo. Só leitura; cada item leva para a aba de origem.

import { prisma } from "./prisma";
import { todayBRT } from "./dates";
import { scooterNumbers } from "./scooter";

export type ItemDia = { hora: string | null; icone: string; titulo: string; detalhe?: string; href: string; feito?: boolean };

const DIA = 86_400_000;
const hhmm = (d: Date) => new Date(d.getTime() - 3 * 3600_000).toISOString().slice(11, 16);
const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

/** Hoje de Brasília em UTC: [00:00, 24:00). */
function hojeUtc(): [Date, Date] {
  const meioDia = todayBRT(); // 12:00 do dia de Brasília
  const ini = new Date(Date.UTC(meioDia.getFullYear(), meioDia.getMonth(), meioDia.getDate(), 3));
  return [ini, new Date(ini.getTime() + DIA)];
}

export async function linhaDoTempo(): Promise<{ atencao: ItemDia[]; dia: ItemDia[] }> {
  const [ini, fim] = hojeUtc();
  const ate3 = new Date(fim.getTime() + 3 * DIA);
  const [agenda, contas, cartao, gastos, corpo, series, diario, chamados, scooter] = await Promise.all([
    prisma.agendaItem.findMany({ where: { source: { not: "group" }, dueDate: { gte: ini, lt: fim } }, orderBy: { dueDate: "asc" } }),
    prisma.financeEntry.findMany({ where: { type: "expense", status: "pending", paymentMethod: { not: "cartão" }, date: { gte: ini, lt: ate3 } }, orderBy: { date: "asc" } }),
    prisma.financeEntry.groupBy({ by: ["date"], where: { type: "expense", status: "pending", paymentMethod: "cartão", date: { gte: ini, lt: ate3 } }, _sum: { amount: true } }),
    // Só o que ele gastou de verdade: previsões automáticas ("(previsto)", rolam às 03:40) ficam de fora.
    prisma.financeEntry.findMany({ where: { type: "expense", purchaseDate: { gte: ini, lt: fim }, NOT: { description: { contains: "(previsto)" } } }, orderBy: { createdAt: "asc" } }),
    prisma.corpoLog.findMany({ where: { kind: { in: ["peso", "comida", "cardio"] }, createdAt: { gte: ini, lt: fim } }, orderBy: { createdAt: "asc" } }),
    prisma.treinoSerie.findMany({ where: { createdAt: { gte: ini, lt: fim } }, orderBy: { createdAt: "asc" }, select: { createdAt: true } }),
    prisma.diaryEntry.findFirst({ where: { date: { gte: ini, lt: fim }, source: { not: "claude" } }, orderBy: { date: "desc" } }),
    prisma.workTicket.count({ where: { status: { in: ["aberto", "pendente"] } } }),
    scooterNumbers().catch(() => null),
  ]);

  const dataCurta = (d: Date) => (d < fim ? "hoje" : d < new Date(fim.getTime() + DIA) ? "amanhã" : new Date(d.getTime() - 3 * 3600_000).toISOString().slice(8, 10) + "/" + new Date(d.getTime() - 3 * 3600_000).toISOString().slice(5, 7));
  const atencao: ItemDia[] = [
    ...cartao.map((c) => ({ hora: null, icone: "💳", titulo: `Fatura do cartão ${dataCurta(c.date)}`, detalhe: brl(c._sum.amount ?? 0), href: "/finance" })),
    ...contas.map((c) => ({ hora: null, icone: "🧾", titulo: `${c.description || c.category} vence ${dataCurta(c.date)}`, detalhe: brl(c.amount), href: "/finance" })),
  ];
  if (scooter?.bateriaPct != null && scooter.bateriaPct < 0.5)
    atencao.push({ hora: null, icone: "🛵", titulo: "Scooter abaixo da metade", detalhe: `~${Math.round(scooter.bateriaPct * 100)}%, carregue hoje`, href: "/scooter" });
  if (chamados > 0) atencao.push({ hora: null, icone: "💼", titulo: `${chamados} chamado(s) aberto(s)`, href: "/work" });

  const dia: ItemDia[] = [
    ...agenda.map((a) => ({ hora: hhmm(a.dueDate!), icone: "📅", titulo: a.title, feito: a.done, href: "/agenda" })),
    ...gastos.map((g) => ({ hora: hhmm(g.createdAt), icone: "💸", titulo: g.description || g.category, detalhe: brl(g.amount), href: "/finance" })),
    ...corpo.map((c) => {
      const n = c.note.startsWith("{") ? (JSON.parse(c.note) as { texto?: string; atividade?: string; min?: number }) : {};
      return c.kind === "peso"
        ? { hora: hhmm(c.createdAt), icone: "⚖️", titulo: `Peso ${String(c.value).replace(".", ",")} kg`, href: "/corpo" }
        : c.kind === "cardio"
          ? { hora: hhmm(c.createdAt), icone: "🏃", titulo: `${n.atividade ?? "Cardio"}${n.min ? ` ${n.min} min` : ""}`, detalhe: `~${Math.round(c.value ?? 0)} kcal`, href: "/corpo" }
          : { hora: hhmm(c.createdAt), icone: "🍽️", titulo: n.texto || "Comida", detalhe: `~${Math.round(c.value ?? 0)} kcal`, href: "/corpo" };
    }),
    ...(series.length ? [{ hora: hhmm(series[0].createdAt), icone: "🏋️", titulo: `Treino: ${series.length} série(s)`, href: "/treino" }] : []),
    ...(diario ? [{ hora: hhmm(diario.createdAt), icone: "📓", titulo: "Diário do dia", detalhe: diario.mood || undefined, href: "/diary" }] : []),
  ].sort((a, b) => (a.hora ?? "").localeCompare(b.hora ?? ""));

  return { atencao, dia };
}
