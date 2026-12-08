// A última pergunta que a secretária fez (07/12/2026, ele: "ela se embaralha"). Várias perguntas ficavam abertas ao
// mesmo tempo (compra esperando "sim", lembrete de refeição, contas, diário) e o "sim"/"não" caía na errada.
// Regra: uma resposta curta (sim/não/número) responde só a ÚLTIMA pergunta feita — a que está na tela dele.

import { prisma } from "./prisma";

export type TipoPergunta = "refeicao" | "compra" | "nota" | "gastoAlto" | "valor" | "duvida" | "contas" | "diario" | "correcao" | "serie";
const KEY = "pergunta:ultima";

/** Marca a pergunta que acabou de ser feita (fecha as anteriores para respostas curtas). */
export async function marcaPergunta(tipo: TipoPergunta): Promise<void> {
  const value = { tipo, at: Date.now() };
  await prisma.flowState.upsert({ where: { key: KEY }, create: { key: KEY, value }, update: { value } }).catch(() => {});
}

/** Esta pergunta é a última feita? Sem registro (ou com mais de 12 h), vale como antes. */
export async function ehDaUltima(tipo: TipoPergunta): Promise<boolean> {
  const r = await prisma.flowState.findUnique({ where: { key: KEY } }).catch(() => null);
  const v = r?.value as { tipo?: string; at?: number } | undefined;
  if (!v?.tipo || !v.at || Date.now() - v.at > 12 * 3600_000) return true;
  return v.tipo === tipo;
}
