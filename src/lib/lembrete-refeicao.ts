// Lembrete de refeição (02/12/2026, ele: "tem que criar hábito pra mandar imagem ou falar alimentação").
// Depois de cada refeição, se ainda não registrou nada desde o começo dela, um toque curto (apita no celular).
// "para de lembrar refeição" desliga; "lembra das refeições" liga de novo.

import { prisma } from "./prisma";

const KEY = "lembrete:refeicao";
/** Hora do toque (BRT) e desde quando um registro de comida conta para aquela refeição. */
export const SLOTS = [
  { hhmm: "09:40", refeicao: "o café da manhã", desdeHora: 5 },
  { hhmm: "13:40", refeicao: "o almoço", desdeHora: 11 },
  { hhmm: "17:40", refeicao: "o lanche da tarde", desdeHora: 15 },
  { hhmm: "20:40", refeicao: "o jantar", desdeHora: 18 },
] as const;

async function desligado(): Promise<boolean> {
  const r = await prisma.flowState.findUnique({ where: { key: KEY } });
  return (r?.value as { off?: boolean } | null)?.off === true;
}

/** Texto do lembrete, ou null (desligado, ou já registrou essa refeição). `agora` em UTC. */
export async function lembreteRefeicao(slot: (typeof SLOTS)[number], agora = new Date()): Promise<string | null> {
  if (await desligado()) return null;
  const brt = new Date(agora.getTime() - 3 * 3600_000);
  const desde = new Date(Date.UTC(brt.getUTCFullYear(), brt.getUTCMonth(), brt.getUTCDate(), slot.desdeHora + 3));
  const ja = await prisma.corpoLog.count({ where: { kind: "comida", createdAt: { gte: desde } } });
  if (ja) return null;
  return `🍽️ E ${slot.refeicao}? Manda o que comeu (texto, áudio ou foto do prato) — ou uma receita salva: *comi mingau*.\n_Para não receber: *para de lembrar refeição*._`;
}

/** WhatsApp: liga/desliga. */
export async function applyLembreteRefeicaoCommand(text: string): Promise<string | null> {
  const t = text.trim().toLowerCase();
  const off = /^(?:para|pare|parar|desliga|chega)\s+(?:de\s+)?(?:lembrar|lembrete|avisar)\s+(?:d[aeo]s?\s+)?refei[cç](?:ão|ao|ões|oes)\.?$/.test(t);
  const on = /^(?:lembra|lembre|liga(?:r)?)\s+(?:d[aeo]s?\s+)?(?:lembrete\s+d[aeo]s?\s+)?refei[cç](?:ão|ao|ões|oes)\.?$/.test(t);
  if (!off && !on) return null;
  const value = { off };
  await prisma.flowState.upsert({ where: { key: KEY }, create: { key: KEY, value }, update: { value } });
  return off ? "🔕 Certo, não lembro mais das refeições. Para voltar: *lembra das refeições*." : "🔔 Combinado: depois de cada refeição, se você ainda não registrou, eu lembro.";
}
