// Regras de prazo e alertas dos chamados — as mesmas da tela "Meus chamados"
// do escala (o dono montou lá): prazo pela fila/categoria, "URGENTE" pela
// última ação e "Redmine resolvido — confira". Sem banco: usado no painel
// (navegador), no WhatsApp e no servidor.
//
// Dois badges por chamado (decisão do dono, 09/10/2026):
//  1) DIAS — conta de quando o chamado chegou para ele ("recebido em"; sem
//     isso, da abertura): 🟢 · 🟡 · 🔴 pulsando a partir do prazo (5 dias).
//  2) SITUAÇÃO — escolhida por ele (lista editável no painel). Situação de
//     "aguardando retorno" (pauses) faz o badge de dias PARAR DE PULSAR: fica
//     vermelho fixo (🕒), porque a bola não está com ele. Os dias continuam.
//  Redmine não precisa de situação: a confirmação vem do banco do escala.

const SLA_RULES: { match: string; days: number }[] = [
  { match: "cadastro", days: 2 },
  { match: "migracao", days: 15 },
  { match: "orientacao", days: 5 },
  { match: "erro", days: 5 },
  { match: "falha", days: 5 },
];

const plain = (v: string) =>
  v
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9 ]/g, "");

/** Situação configurável. pulse: "nunca" | "sempre" | "apos:N" (N dias na situação) | "redmine" (Redmine resolvido). */
export interface Situation {
  key: string;
  emoji: string;
  name: string;
  color: string;
  pauses: boolean;
  pulse: string;
}

/** Lista inicial (o dono edita no painel). */
export const DEFAULT_SITUATIONS: Situation[] = [
  { key: "em-analise", emoji: "🔍", name: "Em análise", color: "#64748b", pauses: false, pulse: "nunca" },
  { key: "aguardando-usuario", emoji: "⏳", name: "Aguardando retorno do usuário", color: "#2563eb", pauses: true, pulse: "nunca" },
  { key: "aguardando-gestor", emoji: "👥", name: "Aguardando gestor/outra equipe", color: "#475569", pauses: true, pulse: "nunca" },
  { key: "retornar-usuario", emoji: "📞", name: "Retornar ao usuário", color: "#ea580c", pauses: false, pulse: "sempre" },
];

export interface SlaTicket {
  status: string;
  openedAt: string | Date | null;
  receivedAt?: string | Date | null;
  slaOverride?: number | null;
  queue?: string | null;
  errorType?: string | null;
  lastAction?: string | null;
  redmineStatus?: string | null;
  redmine?: string | null;
  escalaWhere?: string | null;
  redmineAck?: string | null;
  situation?: string | null;
  situationSince?: string | Date | null;
  pausedMs?: number | null;
}

/** Prazo em dias pela fila (ou tipo do erro); null = sem regra. */
export function slaDays(t: Pick<SlaTicket, "queue" | "errorType">): number | null {
  const text = plain(`${t.queue || ""} ${t.errorType || ""}`);
  for (const r of SLA_RULES) if (text.includes(r.match)) return r.days;
  return null;
}

export const isOpenStatus = (status: string) => status === "aberto" || status === "pendente";

const DAY = 86400_000;
const ms = (d: string | Date | null | undefined) => (d ? new Date(d).getTime() : NaN);

/** Dias com ele (só aberto/pendente), do "recebido em" (ou da abertura). */
export function daysOpen(t: SlaTicket): number | null {
  const start = ms(t.receivedAt) || ms(t.openedAt);
  if (!start || !isOpenStatus(t.status)) return null;
  return Math.max(0, Math.floor((Date.now() - start) / DAY));
}

/** Prazo usado na cor do badge quando a fila não tem regra (erro/falha = 5). */
export const DEFAULT_SLA = 5;

/** 🟢 dentro do prazo · 🟡 faltam 2 dias ou menos · 🔴 passou do prazo. */
export function ageColor(days: number | null, sla: number | null): "verde" | "amarelo" | "vermelho" | null {
  if (days === null) return null;
  const limit = sla ?? DEFAULT_SLA;
  return days >= limit ? "vermelho" : days >= limit - 2 ? "amarelo" : "verde";
}

/** Badge da situação: emoji, nome, cor, dias nela e se está pulsando agora. */
export function situationBadge(t: SlaTicket, situations: Situation[] = DEFAULT_SITUATIONS) {
  const sit = situations.find((s) => s.key === t.situation);
  if (!sit || !isOpenStatus(t.status)) return null;
  const days = t.situationSince ? Math.max(0, Math.floor((Date.now() - ms(t.situationSince)) / DAY)) : 0;
  const after = sit.pulse.match(/^apos:(\d+)$/);
  const pulsing =
    sit.pulse === "sempre" || (after ? days >= Number(after[1]) : false) || (sit.pulse === "redmine" && /^resolvid/i.test(t.redmineStatus || ""));
  return { ...sit, days, pulsing };
}

/** Marca do Redmine no momento do "encaminhar de novo". */
export const redmineAckKey = (t: Pick<SlaTicket, "redmine" | "redmineStatus">) => `${t.redmine || ""}|${t.redmineStatus || ""}`;

export function alertsFor(t: SlaTicket, situations: Situation[] = DEFAULT_SITUATIONS) {
  const days = daysOpen(t);
  const sla = t.slaOverride ?? slaDays(t);
  const sit = situationBadge(t, situations);
  const paused = !!sit?.pauses;
  return {
    days,
    sla,
    color: ageColor(days, sla),
    /** Aguardando retorno (🕒): o badge de dias não pulsa (vermelho fica fixo). */
    paused,
    /** Badge de dias pulsando: vermelho e não está aguardando retorno. */
    pulsing: !paused && days !== null && days >= (sla ?? DEFAULT_SLA),
    overdue: !paused && days !== null && sla !== null && days >= sla,
    urgent: isOpenStatus(t.status) && (t.lastAction || "") === "Solicitação de Urgência",
    // "Redmine resolvido — confira" (12/12/2026: resolvido no Redmine nem sempre resolveu): só os que estão com ele
    // (os da fila do 3N só acompanham) e some quando ele manda "encaminhar de novo" até o Redmine mudar.
    canClose: isOpenStatus(t.status) && /^resolvid/i.test(t.redmineStatus || "") && t.escalaWhere !== "redmine" && (t.redmineAck || "") !== redmineAckKey(t),
    /** Aberto aqui, mas em nenhuma lista do escala: talvez já encerrado no Assyst — conferir. */
    sumiu: isOpenStatus(t.status) && t.escalaWhere === "sumiu",
    /** Saiu da fila dele: está com o 3N / Redmine (só acompanhar). */
    no3n: isOpenStatus(t.status) && t.escalaWhere === "redmine",
    situation: sit,
  };
}

/**
 * Planilha × Central (13/12/2026): "esperado" = planilha ATRIBUÍDO AO 3N/1N e Central já fechada (ele marcou na
 * extensão quando passou adiante: saiu da mão dele). "real" = precisa ele olhar. sheet = STATUS sem emoji.
 */
export function classificaPlanilha(numero: string, sheet: string, c: { status: string; escalaWhere?: string | null } | undefined) {
  const r = (tipo: "ok" | "esperado" | "real" | "falta_na_central", motivo = "") => ({ numero, planilha: sheet, central: c?.status ?? null, onde_no_escala: c?.escalaWhere || null, tipo, motivo });
  if (!c) return r("falta_na_central", "não está na Central");
  const fechada = c.status === "resolvido" || c.status === "escalado";
  const encerrado = /^ENCERRAD/.test(sheet), atribuido = /^ATRIBU/.test(sheet);
  if (encerrado && !fechada) return r("real", "encerrado na planilha, aberto na Central");
  if (atribuido && fechada) return r("esperado", "saiu da mão dele (planilha: com outra equipe; Central: fechado)");
  if (atribuido && c.escalaWhere === "fila") return r("real", "a planilha diz que saiu, mas no escala ainda está com ele");
  if (sheet && !encerrado && !atribuido && fechada) return r("real", `aberto na planilha (${sheet.toLowerCase()}), fechado na Central`);
  return r("ok");
}

/** Status de um chamado NOVO vindo da planilha (os que já existem não mudam de status por ela). */
export function statusDaPlanilha(sheet: string): "aberto" | "resolvido" | "escalado" {
  if (/^ENCERRAD/.test(sheet)) return "resolvido";
  if (/^ATRIBU.*3N/.test(sheet)) return "escalado";
  if (/^ATRIBU/.test(sheet)) return "resolvido";
  return "aberto";
}

/**
 * Redmines sem mudança há `dias` (13/12/2026): última mudança = a mais nova entre a alteração do Redmine
 * e a movimentação na fila do 3N (as duas do escala). Redmine já resolvido não entra.
 */
export function redminesParados(
  l: { ticketId: string; redmine: string; redmineStatus: string; redmineChangedAt: Date | null; escalaMovedAt: Date | null }[],
  dias: number,
  agora = Date.now()
) {
  const parados: { numero: string; redmine: string; situacao: string; dias_sem_mudar: number; ultima_mudanca: string }[] = [];
  const semData: string[] = [];
  for (const t of l) {
    if (/resolvid|fechad|rejeitad|cancelad/i.test(t.redmineStatus || "")) continue;
    const ult = Math.max(t.redmineChangedAt?.getTime() ?? 0, t.escalaMovedAt?.getTime() ?? 0);
    if (!ult) { semData.push(t.ticketId); continue; }
    const d = Math.floor((agora - ult) / 86400_000);
    if (d >= dias)
      parados.push({ numero: t.ticketId, redmine: t.redmine, situacao: t.redmineStatus, dias_sem_mudar: d, ultima_mudanca: new Date(ult - 3 * 3600_000).toISOString().slice(0, 10).split("-").reverse().join("/") });
  }
  return { parados: parados.sort((a, b) => b.dias_sem_mudar - a.dias_sem_mudar), semData };
}
