// Lembrete de refeição (02/12/2026, ele: "tem que criar hábito pra mandar imagem ou falar alimentação").
// Depois de cada refeição, se ainda não registrou nada desde o começo dela, um toque curto (apita no celular).
// "para de lembrar refeição" desliga; "lembra das refeições" liga de novo.

import { prisma } from "./prisma";
import { registrar } from "./comida";
import { marcaPergunta } from "./pergunta-aberta";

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

type Padrao = { texto: string; kcal: number; prot: number; receita: string | null };
const PEND = "refeicao:pendente";

/**
 * "O de sempre" daquela refeição (02/12, ideia dele: "não seria mais fácil um aviso e eu dizendo comi?"):
 * o último registro feito na mesma faixa de horário nos últimos 10 dias; no café, sem histórico, a receita de mingau.
 */
async function padraoDa(slot: (typeof SLOTS)[number], agora: Date): Promise<Padrao | null> {
  const fimHora = slot.desdeHora + (slot.desdeHora === 5 ? 6 : 4);
  const recentes = await prisma.corpoLog.findMany({ where: { kind: "comida", createdAt: { gte: new Date(agora.getTime() - 10 * 86_400_000) } }, orderBy: { createdAt: "desc" }, take: 60 });
  // Primeiro pelo nome da refeição no texto ("almoço: …"; 03/12: o dia todo anotado à noite não achava nada pela hora).
  const ROTULO: Record<number, RegExp> = { 5: /^caf[eé]/i, 11: /^almo[cç]o/i, 15: /^lanche(?! antes| depois| pr[eé]| p[oó]s)/i, 18: /^(?:jantar|janta)/i };
  const nota = (c: { note: string | null }) => { try { return String((JSON.parse(c.note || "{}") as { texto?: string }).texto ?? ""); } catch { return ""; } };
  const naFaixa = recentes.find((c) => ROTULO[slot.desdeHora].test(nota(c)))
    ?? recentes.find((c) => { const h = new Date(c.createdAt.getTime() - 3 * 3600_000).getUTCHours(); return h >= slot.desdeHora && h < fimHora; });
  if (naFaixa) {
    const n = (() => { try { return JSON.parse(naFaixa.note || "{}") as { texto?: string; prot?: number; receita?: string }; } catch { return {}; } })();
    if (n.texto) return { texto: n.texto.replace(/^(?:café da manh[aã]|almoço|lanche[^:]*|jantar|noite):\s*/i, ""), kcal: naFaixa.value ?? 0, prot: n.prot ?? 0, receita: n.receita ?? null };
  }
  return null;
}

/** Texto do lembrete, ou null (desligado, ou já registrou essa refeição). `agora` em UTC. */
export async function lembreteRefeicao(slot: (typeof SLOTS)[number], agora = new Date()): Promise<string | null> {
  if (await desligado()) return null;
  const brt = new Date(agora.getTime() - 3 * 3600_000);
  // Almoço sem registro na hora do lanche/jantar (05/12: o "sim" do almoço, dado às 19h, caiu no cuscuz): pergunta o almoço.
  if (slot.desdeHora >= 15) {
    const dia = new Date(Date.UTC(brt.getUTCFullYear(), brt.getUTCMonth(), brt.getUTCDate(), 3));
    const hoje = await prisma.corpoLog.findMany({ where: { kind: "comida", createdAt: { gte: dia } }, select: { createdAt: true, note: true } });
    const almocou = hoje.some((c) => /"texto":"almo[cç]o/i.test(c.note ?? "") || (!/"texto":"caf[eé]/i.test(c.note ?? "") && (() => { const h = new Date(c.createdAt.getTime() - 3 * 3600_000).getUTCHours(); return h >= 11 && h < 15; })()));
    // Só uma vez por dia (08/12: perguntou o almoço às 13h40, 17h40 e 20h40 sem resposta).
    const hojeKey = brt.toISOString().slice(0, 10);
    const ja = await prisma.flowState.findUnique({ where: { key: "refeicao:almoco-perguntado" } });
    if (!almocou && (ja?.value as { dia?: string } | null)?.dia !== hojeKey) slot = SLOTS[1];
  }
  const desde = new Date(Date.UTC(brt.getUTCFullYear(), brt.getUTCMonth(), brt.getUTCDate(), slot.desdeHora + 3));
  // Café anotado tarde (06/12: corrigido às 12h30) não conta como almoço.
  const depois = await prisma.corpoLog.findMany({ where: { kind: "comida", createdAt: { gte: desde } }, select: { note: true } });
  const ja = depois.filter((c) => !(slot.desdeHora >= 11 && /"texto":"caf[eé]/i.test(c.note ?? ""))).length;
  if (ja) return null;
  const p = await padraoDa(slot, agora);
  if (p) {
    const value = { at: agora.getTime(), padrao: p };
    await prisma.flowState.upsert({ where: { key: PEND }, create: { key: PEND, value }, update: { value } });
    await marcaPergunta("refeicao");
    if (slot.desdeHora === 11) {
      const value = { dia: brt.toISOString().slice(0, 10) };
      await prisma.flowState.upsert({ where: { key: "refeicao:almoco-perguntado" }, create: { key: "refeicao:almoco-perguntado", value }, update: { value } });
    }
    const nome = slot.refeicao.replace(/^o\s+/, "");
    return `🍽️ *${nome[0].toUpperCase()}${nome.slice(1)}: foi o de sempre?*\n${p.texto.slice(0, 100)} (~${Math.round(p.kcal)} kcal)\nResponda *sim* ou *não*. Se não, mande só o que foi diferente.\n_Para não receber: *para de lembrar refeição*._`;
  }
  return `🍽️ E ${slot.refeicao}? Manda o que comeu (texto, áudio ou foto do prato) — ou uma receita salva: *comi mingau*.\n_Para não receber: *para de lembrar refeição*._`;
}

export const SIM_RE = /^\s*(?:sim|s|isso|foi|foi\s+sim|comi|comi\s+sim|sim,?\s+comi|comi\s+o\s+de\s+sempre|o\s+de\s+sempre)\s*[.!]?\s*$/i;
export const NAO_RE = /^\s*(?:n[aã]o|n|nao\s+comi|n[aã]o\s+foi)\s*[.!]?\s*$/i;

/**
 * Resposta ao lembrete até 3 h depois (02/12, ele: "comeu isso? sim ou não?"). "sim"/"comi" registra o de sempre;
 * "não" pede só o que mudou. "sim" só vale se ele não mandou nada depois do lembrete (senão é de outra pergunta, ex.: compra).
 */
export async function applyComiPadrao(text: string): Promise<string | null> {
  const sim = SIM_RE.test(text), nao = NAO_RE.test(text);
  if (!sim && !nao) return null;
  const r = await prisma.flowState.findUnique({ where: { key: PEND } });
  const v = r?.value as { at: number; padrao: Padrao } | undefined;
  if (!v || Date.now() - v.at > 3 * 3600_000) return null;
  // A mensagem atual ainda não foi gravada aqui; se ele mandou outra depois do lembrete, o "sim" é de outra coisa.
  const depois = await prisma.message.count({ where: { role: "user", conversation: { source: "self" }, createdAt: { gt: new Date(v.at) } } });
  if (depois > 0 && !/comi|sempre/i.test(text)) return null;
  await prisma.flowState.deleteMany({ where: { key: PEND } });
  if (nao) return "Certo. O que foi então? Mande só o que comeu (ex.: *2 ovos e café*) — eu anoto.";
  await registrar(v.padrao.texto, v.padrao.kcal, v.padrao.prot);
  return `✅ Anotei: *${v.padrao.texto.slice(0, 80)}* · ~${Math.round(v.padrao.kcal)} kcal · ${Math.round(v.padrao.prot)} g de proteína.`;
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

/**
 * "Não, comi mingau" respondendo o lembrete (04/12 foi para o diário): devolve o que ele comeu para seguir o caminho da comida.
 * Só até 3 h depois do lembrete; limpa a pergunta.
 */
export async function oQueComeuNoLugar(text: string): Promise<string | null> {
  const m = text.match(/^\s*n[aã]o\b[\s,.!;:-]+([\s\S]{3,})$/i);
  if (!m || /^\s*(?:sei|quero|precisa|lembr|fui|deu|tive)\b/i.test(m[1])) return null;
  const r = await prisma.flowState.findUnique({ where: { key: PEND } });
  const v = r?.value as { at: number } | undefined;
  if (!v || Date.now() - v.at > 3 * 3600_000) return null;
  await prisma.flowState.deleteMany({ where: { key: PEND } });
  const resto = m[1].trim();
  return /^(?:comi|almocei|jantei|lanchei|tomei)\b/i.test(resto) ? resto : `comi ${resto}`;
}

