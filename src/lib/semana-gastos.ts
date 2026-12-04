// Teto da semana fora do VR (04/12/2026, ele: "preciso não gastar muito esse mês", "sim" para o aviso).
// Gasto do dia a dia de segunda a domingo (sem VR, contas fixas, parcelas e previstos) contra um teto
// (R$ 100 por padrão). Avisa uma vez ao passar de 80% e uma ao passar do teto, no fim do dia.

import { prisma } from "./prisma";
import { brl } from "./format";

const TETO = "semana:teto";
const AVISO = "semana:aviso";

/** Entra na conta da semana? Fica de fora VR, conta fixa, parcela, previsto/recorrente e pagamento de fatura. */
export function gastoDoDiaADia(e: { description: string; category: string; paymentMethod: string; account: string }): boolean {
  if (e.paymentMethod === "ticket" || /\b(vr|vale|ticket)\b/i.test(e.account)) return false;
  if (/parcela\s+\d+\s*\/\s*\d+|\((previsto|recorrente)\)/i.test(e.description)) return false;
  return !["Assinaturas", "Moradia", "Desconto / Ajuste", "Transferência"].includes(e.category) && !/\bfatura\b/i.test(e.description);
}

async function teto(): Promise<number | null> {
  const r = await prisma.flowState.findUnique({ where: { key: TETO } });
  const v = (r?.value as { valor?: number | null } | undefined)?.valor;
  return v === undefined ? 100 : v;
}

/** Segunda-feira 00:00 de Brasília (em UTC) da semana de `agora`. */
function inicioDaSemana(agora: Date): Date {
  const brt = new Date(agora.getTime() - 3 * 3600_000);
  const dias = (brt.getUTCDay() + 6) % 7;
  return new Date(Date.UTC(brt.getUTCFullYear(), brt.getUTCMonth(), brt.getUTCDate() - dias, 3));
}

export async function gastoDaSemana(agora = new Date()): Promise<{ total: number; teto: number | null; desde: Date }> {
  const desde = inicioDaSemana(agora);
  const itens = await prisma.financeEntry.findMany({
    where: { type: "expense", OR: [{ purchaseDate: { gte: desde } }, { purchaseDate: null, date: { gte: desde, lte: agora } }] },
    select: { amount: true, description: true, category: true, paymentMethod: true, account: true },
  });
  const total = itens.filter(gastoDoDiaADia).reduce((t, e) => t + e.amount, 0);
  return { total: Math.round(total * 100) / 100, teto: await teto(), desde };
}

/** Aviso do fim do dia (scheduler, 20:30): só uma vez por nível (80% e 100%) em cada semana. */
export async function avisoDaSemana(agora = new Date()): Promise<string | null> {
  const { total, teto: t, desde } = await gastoDaSemana(agora);
  if (!t || total < 0.8 * t) return null;
  const nivel = total >= t ? 100 : 80;
  const semana = desde.toISOString().slice(0, 10);
  const r = await prisma.flowState.findUnique({ where: { key: AVISO } });
  const v = r?.value as { semana?: string; nivel?: number } | undefined;
  if (v?.semana === semana && (v.nivel ?? 0) >= nivel) return null;
  const value = { semana, nivel };
  await prisma.flowState.upsert({ where: { key: AVISO }, create: { key: AVISO, value }, update: { value } });
  return nivel === 100
    ? `🟠 *Semana:* ${brl(total)} fora do VR, passou do combinado de ${brl(t)}. Até domingo, o que der para segurar ajuda a fechar janeiro no azul.`
    : `🟡 *Semana:* ${brl(total)} de ${brl(t)} fora do VR. Sobram ${brl(t - total)} até domingo.`;
}

/** "teto da semana 150", "como está minha semana?", "desliga o aviso da semana". ("quanto gastei essa semana" já é o resumo da semana.) */
export async function applySemanaCommand(text: string): Promise<string | null> {
  const t = text.trim();
  const novo = t.match(/^\s*teto\s+(?:da|na)\s+semana\s+(?:de\s+)?(?:r\$\s*)?(\d+(?:[.,]\d{1,2})?)\s*$/i);
  if (novo) {
    const valor = Number(novo[1].replace(",", "."));
    await prisma.flowState.upsert({ where: { key: TETO }, create: { key: TETO, value: { valor } }, update: { value: { valor } } });
    return `✅ Teto da semana fora do VR: *${brl(valor)}*. Aviso quando passar de 80% e do teto.`;
  }
  if (/^\s*(?:desliga|para|tira)\s+(?:o\s+)?aviso\s+da\s+semana\s*$/i.test(t)) {
    await prisma.flowState.upsert({ where: { key: TETO }, create: { key: TETO, value: { valor: null } }, update: { value: { valor: null } } });
    return "🔕 Aviso da semana desligado. Para ligar de novo: *teto da semana 100*.";
  }
  if (/^\s*(?:como\s+(?:est[aá]|t[aá])\s+)?(?:a\s+)?minha\s+semana\s*\??\s*$/i.test(t)) {
    const { total, teto: v } = await gastoDaSemana();
    return `🧾 Fora do VR, desde segunda: *${brl(total)}*${v ? ` de ${brl(v)} (sobram ${brl(Math.max(0, v - total))})` : ""}.\n_Não conta VR, contas fixas, parcelas nem previstos._`;
  }
  return null;
}
