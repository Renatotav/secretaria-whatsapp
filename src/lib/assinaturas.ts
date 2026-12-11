import { baseName, isInstallment, isRecurring } from "./finance-common";

type Linha = { description: string; category: string; subcategory: string; amount: number; date: Date; status: string };
export type Assinatura = { nome: string; categoria: string; valor: number; proximoMes: string; meses: { mes: string; valor: number; iof: number }[]; ultimo: { valor: number; mes: string } | null };

const mesDe = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
const cent = (v: number) => Math.round(v * 100) / 100;

const chave = (l: Linha) => baseName(l).replace(/\s*\(compra em [^)]*\)/, "").trim();
/** Quanto do valor do mês é IOF (já está dentro do total). */
const iofDe = (linhas: Linha[], nome: string, mes: string) =>
  cent(linhas.filter((l) => l.subcategory === "IOF" && mesDe(l.date) === mes && chave(l) === nome).reduce((a, l) => a + l.amount, 0));

/**
 * Assinaturas e contas que se repetem, para a aba Parcelas (pedido dele, 10/12/2026): o que ainda vai
 * cobrar em pelo menos 2 meses. Mesmo nome no mesmo mês soma (serviço + IOF). As parceladas já têm lugar próprio.
 */
export function assinaturasAtivas(linhas: Linha[]): Assinatura[] {
  const nomes = new Map<string, { categoria: string; maior: number; abertas: Map<string, number>; pagas: Map<string, number> }>();
  for (const l of linhas) {
    if (isInstallment(l.description)) continue;
    const k = chave(l);
    const g = nomes.get(k) ?? { categoria: "", maior: 0, abertas: new Map(), pagas: new Map() };
    const aberta = l.status !== "paid";
    if (aberta && !isRecurring(l)) continue;
    if (l.amount > g.maior) { g.maior = l.amount; g.categoria = l.category; }
    const m = aberta ? g.abertas : g.pagas;
    m.set(mesDe(l.date), (m.get(mesDe(l.date)) ?? 0) + l.amount);
    nomes.set(k, g);
  }
  return [...nomes]
    .filter(([, g]) => g.abertas.size >= 2)
    .map(([nome, g]) => {
      const proximoMes = [...g.abertas.keys()].sort()[0];
      const pago = [...g.pagas.keys()].sort().pop();
      return { nome, categoria: g.categoria, valor: cent(g.abertas.get(proximoMes)!), proximoMes, meses: [...g.abertas].map(([mes, v]) => ({ mes, valor: cent(v), iof: iofDe(linhas, nome, mes) })).sort((a, b) => a.mes.localeCompare(b.mes)), ultimo: pago ? { valor: cent(g.pagas.get(pago)!), mes: pago } : null };
    })
    .sort((a, b) => b.valor - a.valor);
}

/** Assinaturas já pagas no mês ("2026-12"), somando o IOF do mesmo nome: na aba Parcelas o que foi pago não some, fica marcado. */
export function assinaturasPagas(linhas: Linha[], mes: string): { nome: string; valor: number; iof: number }[] {
  const pagas = linhas.filter((l) => l.status === "paid" && mesDe(l.date) === mes && !isInstallment(l.description));
  const nomes = new Set(pagas.filter((l) => l.category === "Assinaturas").map(chave));
  return [...nomes].map((nome) => ({ nome, iof: iofDe(pagas, nome, mes), valor: cent(pagas.filter((l) => chave(l) === nome).reduce((a, l) => a + l.amount, 0)) }));
}
