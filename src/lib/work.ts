import { prisma } from "./prisma";
import { maskPersonalData, normalizeTicketId } from "./work-privacy";
import { alertsFor } from "./work-sla";
import { outlookMeetings, meetingsText } from "./outlook-calendar";
import { getSituations } from "./work-situations";

// Central do Atendente PJe: chamados do trabalho do Renato. Tudo que entra
// passa por maskPersonalData (CPF mascarado, sem telefone/e-mail). Para a IA
// (OpenRouter/Jev) só vai texto já mascarado: agrupar o erro e as skills.

export const WORK_STATUSES = ["aberto", "pendente", "resolvido", "escalado"] as const;
export type WorkStatus = (typeof WORK_STATUSES)[number];

export interface WorkTicketInput {
  ticketId: string;
  openedAt?: string | null;
  status?: string;
  errorType?: string;
  origin?: string;
  resolution?: string;
  redmine?: string;
  description?: string;
  /** Texto de abertura do Redmine (planilha) — modelo para a skill do Redmine. */
  redmineText?: string;
  /** Quando foi resolvido (importação de histórico). Sem isso, fechar agora = resolvido agora. */
  resolvedAt?: string | null;
  /** Quando chegou para ele (planilha). Só preenche se ainda estiver vazio — o ajuste manual vence. */
  receivedAt?: string | null;
  /** STATUS da planilha, como está lá (o Assyst mostra na coluna Alertas). */
  sheetStatus?: string;
}

/** Data válida e não futura (para não inventar "resolvido hoje" ao importar histórico). */
function pastDate(v: string | null | undefined): Date | null {
  if (!v) return null;
  const d = new Date(v);
  return isNaN(d.getTime()) || d.getTime() > Date.now() + 60_000 ? null : d;
}

const clean = (v: unknown, max = 2000) => (typeof v === "string" ? maskPersonalData(v.trim()).slice(0, max) : undefined);

/** Cria ou atualiza o chamado pelo número (chave comum de todo o ecossistema). */
/**
 * Onde estão os chamados que ainda não acabaram, pela planilha dele (a mesma
 * fila do Assyst): "na fila" = aguardando abertura de Redmine, pendente,
 * ou relógio parado (mesmo que a Central já tenha marcado resolvido); "atribuído
 * ao 1N" não conta: saiu da equipe dele;
 * "no 3º nível" = atribuído ao 3N (saiu da fila dele); "encerrar aqui" =
 * a planilha já diz ENCERRADO e a Central ainda está como aberto. Antes o
 * "em aberto" somava tudo (19) e a fila dele tinha 8.
 */
export async function queueSplit(): Promise<{ naFila: number; no3n: number; encerrarAqui: number }> {
  const rows = await prisma.workTicket.findMany({ select: { status: true, sheetStatus: true, escalaWhere: true } });
  let naFila = 0, no3n = 0, encerrarAqui = 0;
  // O escala manda (13/12/2026): fila = os que estão com ele lá; 3N = fila do Redmine. Sem cópia do escala, vale a planilha.
  if (rows.some((t) => t.escalaWhere)) {
    for (const t of rows) {
      if (t.status !== "aberto" && t.status !== "pendente") continue;
      if (t.escalaWhere === "fila") naFila++;
      else if (t.escalaWhere === "redmine") no3n++;
    }
    return { naFila, no3n, encerrarAqui };
  }
  for (const t of rows) {
    const st = (t.sheetStatus || "").toUpperCase();
    const aberto = t.status === "aberto" || t.status === "pendente";
    if (/AGUARD|PENDENT|REL[OÓ]GIO/.test(st) || (!st && aberto)) naFila++;
    else if (aberto && /^ATRIBU/.test(st) && /3N/.test(st)) no3n++;
    else if (aberto && /^ENCERRAD/.test(st)) encerrarAqui++;
  }
  return { naFila, no3n, encerrarAqui };
}

export async function upsertWorkTicket(input: WorkTicketInput, source: "painel" | "extensao" | "whatsapp" | "escala" | "planilha" | "email") {
  const ticketId = normalizeTicketId(input.ticketId);
  if (!/^[A-Z]?\d{6,9}$/.test(ticketId)) throw new Error("Número de chamado inválido");
  let status = WORK_STATUSES.includes(input.status as WorkStatus) ? (input.status as WorkStatus) : undefined;
  const origin = input.origin && ["externo", "interno"].includes(input.origin.toLowerCase()) ? input.origin.toLowerCase() : undefined;
  const before = await prisma.workTicket.findUnique({ where: { ticketId } });
  // Status só anda para frente quando vem de importação: Redmine é o fim da
  // linha; resolvido não volta para aberto. No painel, ele pode mudar à mão.
  if (status && before && source !== "painel") {
    const rank: Record<string, number> = { aberto: 0, pendente: 1, resolvido: 2, escalado: 3 };
    if ((rank[status] ?? 0) < (rank[before.status] ?? 0)) status = undefined;
  }
  const closing = status && (status === "resolvido" || status === "escalado") && before?.status !== status;
  const data = {
    ...(input.openedAt ? { openedAt: new Date(input.openedAt) } : {}),
    ...(pastDate(input.receivedAt) && !before?.receivedAt ? { receivedAt: pastDate(input.receivedAt)! } : {}),
    ...(status ? { status } : {}),
    ...(clean(input.errorType, 200) !== undefined ? { errorType: clean(input.errorType, 200) } : {}),
    ...(origin !== undefined ? { origin } : {}),
    ...(clean(input.resolution) !== undefined ? { resolution: clean(input.resolution) } : {}),
    ...(clean(input.redmine, 50) !== undefined ? { redmine: clean(input.redmine, 50) } : {}),
    ...(clean(input.description, 8000) !== undefined ? { description: clean(input.description, 8000) } : {}),
    ...(clean(input.redmineText, 8000) ? { redmineText: clean(input.redmineText, 8000) } : {}),
    ...(input.sheetStatus !== undefined ? { sheetStatus: clean(input.sheetStatus, 60) ?? "" } : {}),
    ...(closing ? { resolvedAt: pastDate(input.resolvedAt) ?? new Date() } : {}),
  };
  const saved = await prisma.workTicket.upsert({
    where: { ticketId },
    create: { ticketId, source, ...data },
    // Texto novo = grupo do erro recalculado pelo agendador.
    update: { ...data, ...(data.description !== undefined || data.errorType !== undefined ? { errorGroup: "" } : {}) },
  });
  return saved;
}

/**
 * Fechados na Central que a planilha ainda não conhece: o STATUS da planilha só
 * chega pela importação, então sem ele = sem linha lá. Só os que foram dele
 * (chegaram para ele ou ele registrou: o escala traz também os da equipe) e
 * desde o começo da planilha atual (o 1º encerrado que ela tem).
 */
export async function missingFromSheet() {
  const first = await prisma.workTicket.findFirst({ where: { NOT: { sheetStatus: "" }, resolvedAt: { not: null } }, orderBy: { resolvedAt: "asc" }, select: { resolvedAt: true } });
  const since = new Date(Math.max(first?.resolvedAt?.getTime() ?? 0, Date.now() - 60 * 86400_000));
  return prisma.workTicket.findMany({
    where: {
      status: { in: ["resolvido", "escalado"] },
      sheetStatus: "",
      resolvedAt: { gte: since },
      OR: [{ receivedAt: { not: null } }, { source: { in: ["extensao", "painel", "whatsapp"] } }],
    },
    orderBy: { resolvedAt: "asc" },
    take: 50,
    select: { ticketId: true, status: true, origin: true, errorType: true, resolution: true, redmine: true, redmineText: true, description: true, receivedAt: true, openedAt: true, resolvedAt: true },
  });
}

/**
 * Reunião sobre um chamado ("Redmine 123456", "chamado 1234567", "S1234567"):
 * resumo do chamado e como ele resolveu parecidos, para o aviso antes da reunião.
 */
export async function meetingTicketBrief(title: string): Promise<string> {
  const ids = [...new Set((title.toUpperCase().match(/\b[RS]?\d{7}\b/g) ?? []))];
  const redmines = [...new Set((title.match(/\bredmine\s*(?:n[º°.]*\s*)?#?\s*(\d{5,6})\b|#(\d{5,6})\b/gi) ?? []).map((m) => m.replace(/\D/g, "")))];
  if (!ids.length && !redmines.length) return "";
  const t = await prisma.workTicket.findFirst({
    where: { OR: [...(ids.length ? [{ ticketId: { in: ids } }] : []), ...redmines.map((r) => ({ redmine: { contains: r } }))] },
    orderBy: { updatedAt: "desc" },
  });
  if (!t) return "";
  const lines = [`📂 Chamado *${t.ticketId}* · ${t.status}${t.sheetStatus ? ` (planilha: ${t.sheetStatus.toLowerCase()})` : ""}${t.redmine ? ` · Redmine ${t.redmine}${t.redmineStatus ? ` (${t.redmineStatus})` : ""}` : ""}`];
  if (t.errorGroup || t.errorType) lines.push(`🏷️ ${t.errorGroup || t.errorType}`);
  if (t.description) lines.push(`📝 ${t.description.replace(/\s+/g, " ").slice(0, 220)}${t.description.length > 220 ? "…" : ""}`);
  if (t.resolution) lines.push(`✅ ${t.resolution.replace(/\s+/g, " ").slice(0, 200)}${t.resolution.length > 200 ? "…" : ""}`);
  if (t.errorGroup) {
    const parecidos = await prisma.workTicket.findMany({
      where: { errorGroup: t.errorGroup, status: "resolvido", NOT: [{ ticketId: t.ticketId }, { resolution: "" }] },
      orderBy: { resolvedAt: "desc" },
      take: 2,
      select: { ticketId: true, resolution: true },
    });
    for (const p of parecidos) lines.push(`💡 ${p.ticketId}: ${p.resolution.replace(/\s+/g, " ").slice(0, 140)}${p.resolution.length > 140 ? "…" : ""}`);
  }
  return lines.join("\n");
}

/** Início do dia/semana/mês no horário de Brasília (em UTC, para comparar com o banco). */
function periodStarts() {
  const brt = new Date(Date.now() - 3 * 3600_000);
  const day = new Date(Date.UTC(brt.getUTCFullYear(), brt.getUTCMonth(), brt.getUTCDate(), 3));
  const week = new Date(day.getTime() - ((brt.getUTCDay() + 6) % 7) * 86400_000);
  const month = new Date(Date.UTC(brt.getUTCFullYear(), brt.getUTCMonth(), 1, 3));
  return { day, week, month };
}

/**
 * Chamados ainda abertos com ele cujo Redmine diz resolvido (vem do escala): conferir antes de encerrar.
 * O filtro do "encaminhar de novo" (redmineAck) é feito depois, com alertsFor/podeConferir.
 */
export const CAN_CLOSE_WHERE = {
  status: { in: ["aberto", "pendente"] },
  redmineStatus: { startsWith: "Resolvid", mode: "insensitive" as const },
  NOT: { escalaWhere: "redmine" },
};
export const podeConferir = <T extends { status: string; openedAt: Date | null; redmine: string; redmineStatus: string; redmineAck: string; escalaWhere: string }>(l: T[]) =>
  l.filter((t) => alertsFor(t).canClose);

/** Urgentes (última ação "Solicitação de Urgência") e atrasados (passou do prazo da fila). */
async function openAlerts() {
  const situations = await getSituations();
  const open = await prisma.workTicket.findMany({ where: { status: { in: ["aberto", "pendente"] } } });
  const a = open.map((t) => alertsFor(t, situations));
  return { urgentes: a.filter((x) => x.urgent).length, atrasados: a.filter((x) => x.overdue).length };
}

export async function workStats() {
  const starts = periodStarts();
  // "Registrados" pela data de ABERTURA do chamado (importado do escala ou da
  // extensão); sem data de abertura, pela data em que entrou aqui.
  const count = async (since: Date) => ({
    registrados: await prisma.workTicket.count({ where: { OR: [{ openedAt: { gte: since } }, { openedAt: null, createdAt: { gte: since } }] } }),
    resolvidos: await prisma.workTicket.count({ where: { status: "resolvido", resolvedAt: { gte: since } } }),
    escalados: await prisma.workTicket.count({ where: { status: "escalado", resolvedAt: { gte: since } } }),
  });
  const monthTickets = await prisma.workTicket.findMany({
    where: { OR: [{ openedAt: { gte: starts.month } }, { openedAt: null, createdAt: { gte: starts.month } }, { resolvedAt: { gte: starts.month } }] },
    select: { ticketId: true, errorType: true, origin: true, errorGroup: true },
  });
  // Sem tipo = não está na planilha (o tipo vem de lá): diz o porquê em vez de "(sem)".
  const vazio = (t: { ticketId: string }, key: string) =>
    key === "errorType" ? (/^[RS]/i.test(t.ticketId) ? "Requisição/serviço (R/S)" : "Fora da planilha") : "(sem)";
  const tally = (key: "errorType" | "origin" | "errorGroup") =>
    Object.entries(monthTickets.reduce<Record<string, number>>((acc, t) => {
      const nome = t[key] || vazio(t, key);
      acc[nome] = (acc[nome] || 0) + 1;
      return acc;
    }, {}))
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([name, n]) => ({ name, n }));
  return {
    hoje: await count(starts.day),
    semana: await count(starts.week),
    mes: await count(starts.month),
    ...(await (async () => { const q = await queueSplit(); return { emAberto: q.naFila, no3n: q.no3n, encerrarAqui: q.encerrarAqui }; })()),
    tiposDoMes: tally("errorType"),
    origemDoMes: tally("origin"),
    gruposDoMes: tally("errorGroup").filter((g) => g.name !== "(sem)" && g.name !== "Sem grupo"),
    ...(await openAlerts()),
    paraEncerrar: podeConferir(await prisma.workTicket.findMany({
      where: CAN_CLOSE_WHERE,
      orderBy: { openedAt: "asc" },
      select: { ticketId: true, redmine: true, openedAt: true, status: true, redmineStatus: true, redmineAck: true, escalaWhere: true },
    })),
  };
}

/** Linha do resumo das 21h (vazia se não houve chamado hoje). */
export async function workDigestLine(): Promise<string> {
  const s = await workStats();
  const toClose = s.paraEncerrar.length ? ` · ✅ ${s.paraEncerrar.length} com Redmine resolvido para conferir (${s.paraEncerrar.map((t) => t.ticketId).join(", ")})` : "";
  if (s.hoje.registrados + s.hoje.resolvidos + s.hoje.escalados === 0 && !toClose) return "";
  return `💼 Trabalho: ${s.hoje.registrados} chamado(s) hoje · ${s.hoje.resolvidos} resolvido(s) · ${s.hoje.escalados} Redmine · ${s.emAberto} em aberto${toClose}`;
}

/**
 * Bloco "💼 Trabalho" do relatório de domingo: resolvidos por dia da semana
 * (barrinha), Redmines e tipos de erro mais comuns. Só números — nada daqui
 * vai para a IA. `monday` = segunda da semana (data local, meio-dia).
 */
export async function workWeekSection(monday: Date): Promise<string> {
  const start = new Date(Date.UTC(monday.getFullYear(), monday.getMonth(), monday.getDate(), 3)); // 00:00 BRT
  const end = new Date(start.getTime() + 7 * 86400_000);
  const closed = await prisma.workTicket.findMany({
    where: { status: { in: ["resolvido", "escalado"] }, resolvedAt: { gte: start, lt: end } },
    select: { status: true, resolvedAt: true, errorType: true, errorGroup: true },
  });
  const opened = await prisma.workTicket.count({
    where: { OR: [{ openedAt: { gte: start, lt: end } }, { openedAt: null, createdAt: { gte: start, lt: end } }] },
  });
  const fila = await queueSplit();
  const emAberto = fila.naFila;
  if (closed.length === 0 && opened === 0) return "";

  const days = ["Seg", "Ter", "Qua", "Qui", "Sex", "Sáb", "Dom"];
  const perDay = new Array(7).fill(0);
  for (const t of closed) perDay[Math.floor((t.resolvedAt!.getTime() - start.getTime()) / 86400_000)]++;
  const max = Math.max(...perDay, 1);
  const bars = days
    .map((d, i) => ({ d, n: perDay[i] }))
    .filter(({ n }, i) => n > 0 || i < 5) // fim de semana só aparece se teve chamado
    .map(({ d, n }) => `${d} ${"▓".repeat(Math.round((n / max) * 8)) || "·"} ${n}`);

  const resolvidos = closed.filter((t) => t.status === "resolvido").length;
  const escalados = closed.length - resolvidos;
  const types = Object.entries(
    closed.reduce<Record<string, number>>((acc, t) => (t.errorType ? ((acc[t.errorType] = (acc[t.errorType] || 0) + 1), acc) : acc), {})
  )
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3);
  const best = perDay.indexOf(Math.max(...perDay));

  return [
    `\n💼 *Trabalho na semana:* ${resolvidos} resolvido(s) · ${escalados} Redmine · ${opened} aberto(s) · ${emAberto} na sua fila (+${fila.no3n} com o 3º nível)`,
    "```",
    ...bars,
    "```",
    closed.length ? `🏆 Melhor dia: ${days[best]} (${perDay[best]})` : "",
    types.length ? `🔎 Erros mais comuns: ${types.map(([t, n]) => `${t} (${n})`).join(" · ")}` : "",
    (() => {
      const g = Object.entries(
        closed.reduce<Record<string, number>>((acc, t) => (t.errorGroup && t.errorGroup !== "Sem grupo" ? ((acc[t.errorGroup] = (acc[t.errorGroup] || 0) + 1), acc) : acc), {})
      )
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3);
      return g.length ? `🗂️ Grupos: ${g.map(([n, c]) => `${n} (${c})`).join(" · ")}` : "";
    })(),
  ]
    .filter(Boolean)
    .join("\n");
}

/** Situação atual dos alertas (mesmas regras do escala). */
export async function workAlertsNow() {
  const situations = await getSituations();
  const open = await prisma.workTicket.findMany({ where: { status: { in: ["aberto", "pendente"] } }, orderBy: { openedAt: "asc" } });
  const rows = open.map((t) => ({ t, a: alertsFor(t, situations) }));
  return {
    total: open.length,
    urgentes: rows.filter((r) => r.a.urgent).map((r) => r.t.ticketId),
    atrasados: rows.filter((r) => r.a.overdue).map((r) => ({ id: r.t.ticketId, dias: r.a.days ?? 0 })),
    encerrar: rows.filter((r) => r.a.canClose).map((r) => ({ id: r.t.ticketId, redmine: r.t.redmine })),
    sumiu: rows.filter((r) => r.a.sumiu).map((r) => r.t.ticketId),
    // Situação pulsando = hora de agir (cobrar o usuário, retornar…).
    cobrar: rows
      .filter((r) => r.a.situation?.pulsing && r.a.situation.pulse !== "redmine")
      .map((r) => ({ id: r.t.ticketId, sit: `${r.a.situation!.emoji} ${r.a.situation!.name}`, dias: r.a.situation!.days })),
  };
}

const list = (ids: string[], max = 8) => ids.slice(0, max).join(", ") + (ids.length > max ? ` e mais ${ids.length - max}` : "");

/** Briefing das 8h (dias úteis): vazio quando não há nada pedindo ação. */
const alertKeys = (a: Awaited<ReturnType<typeof workAlertsNow>>) => [
  ...a.urgentes.map((id) => `U:${id}`),
  ...a.atrasados.map((x) => `A:${x.id}`),
  ...a.encerrar.map((x) => `E:${x.id}`),
  ...a.cobrar.map((x) => `C:${x.id}`),
  ...a.sumiu.map((id) => `S:${id}`),
];

export async function buildWorkBriefing(markAsSent = false): Promise<string> {
  const a = await workAlertsNow();
  // O briefing das 8h conta como aviso: às 11h10 só vem o que mudou depois dele.
  if (markAsSent) await prisma.agentConfig.updateMany({ data: { workAlerted: JSON.stringify(alertKeys(a)) } });
  // Reuniões do Outlook (se a agenda estiver ligada): vêm mesmo sem chamado pendente.
  const reunioes = (await outlookMeetings()) ?? [];
  const semChamado = !a.urgentes.length && !a.atrasados.length && !a.encerrar.length && !a.cobrar.length && !a.sumiu.length;
  if (semChamado && !reunioes.length) return "";
  if (semChamado) return `💼 *Bom dia! Reuniões hoje:*\n${meetingsText(reunioes)}`;
  return [
    "💼 *Bom dia! Seu trabalho hoje:*",
    reunioes.length ? `📅 Reuniões:\n${meetingsText(reunioes)}` : "",
    a.urgentes.length ? `🚨 ${a.urgentes.length} urgente(s): ${list(a.urgentes)}` : "",
    a.atrasados.length ? `⚠ ${a.atrasados.length} passou(aram) do prazo: ${list(a.atrasados.map((x) => `${x.id} (${x.dias}d)`))}` : "",
    a.encerrar.length ? `⚡ ${a.encerrar.length} com Redmine resolvido para conferir: ${list(a.encerrar.map((x) => x.id))}` : "",
    a.cobrar.length ? `🔔 Hora de agir: ${list(a.cobrar.map((x) => `${x.id} (${x.sit} · ${x.dias}d)`), 6)}` : "",
    a.sumiu.length ? `🔎 Sumiram do escala (confira se já foram encerrados): ${list(a.sumiu)}` : "",
    `📂 ${a.total} em aberto no total.`,
  ]
    .filter(Boolean)
    .join("\n");
}

/** Depois da atualização do escala: avisa só o que é novo desde o último aviso. */
export async function buildWorkNewAlerts(): Promise<string> {
  const a = await workAlertsNow();
  const now = alertKeys(a);
  const config = await prisma.agentConfig.findFirst({ select: { id: true, workAlerted: true } });
  if (!config) return "";
  let before: string[] = [];
  try {
    before = JSON.parse(config.workAlerted || "[]");
  } catch {}
  const fresh = now.filter((k) => !before.includes(k));
  // Guarda a situação atual: o que saiu da lista pode voltar a ser avisado.
  await prisma.agentConfig.update({ where: { id: config.id }, data: { workAlerted: JSON.stringify(now) } });
  if (!fresh.length) return "";
  const pick = (p: string) => fresh.filter((k) => k.startsWith(p)).map((k) => k.slice(2));
  const u = pick("U:"), at = pick("A:"), e = pick("E:"), c = pick("C:"), sm = pick("S:");
  return [
    "💼 *Novidade nos seus chamados* (atualização do escala):",
    u.length ? `🚨 Urgente: ${list(u)}` : "",
    at.length ? `⚠ Passou do prazo: ${list(at.map((id) => `${id} (${a.atrasados.find((x) => x.id === id)?.dias ?? "?"}d)`))}` : "",
    e.length ? `⚡ Redmine resolvido — confira: ${list(e)}` : "",
    c.length ? `🔔 Hora de agir: ${list(c.map((id) => { const x = a.cobrar.find((y) => y.id === id); return x ? `${id} (${x.sit})` : id; }))}` : "",
    sm.length ? `🔎 Sumiu do escala — confira: ${list(sm)}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

/** Painel: resolvidos/Redmine por dia nos últimos 30 dias e tempo médio de resolução. */
export async function workProductivity() {
  const since = new Date(Date.now() - 30 * 86400_000);
  const closed = await prisma.workTicket.findMany({
    where: { status: { in: ["resolvido", "escalado"] }, resolvedAt: { gte: since } },
    select: { status: true, openedAt: true, receivedAt: true, resolvedAt: true, tmrHours: true },
  });
  const key = (d: Date) => new Date(d.getTime() - 3 * 3600_000).toISOString().slice(0, 10); // dia em Brasília
  const days: { dia: string; resolvidos: number; redmine: number }[] = [];
  for (let i = 29; i >= 0; i--) days.push({ dia: key(new Date(Date.now() - i * 86400_000)), resolvidos: 0, redmine: 0 });
  for (const t of closed) {
    const d = days.find((x) => x.dia === key(t.resolvedAt!));
    if (d) t.status === "resolvido" ? d.resolvidos++ : d.redmine++;
  }
  // Mesmo número do painel de produtividade: TMR exclusivo do escala (tempo com ele).
  const withTmr = closed.filter((t) => t.tmrHours !== null && t.tmrHours !== undefined);
  const spans = withTmr.length
    ? withTmr.map((t) => t.tmrHours!)
    : closed.filter((t) => (t.receivedAt ?? t.openedAt) && t.resolvedAt! > (t.receivedAt ?? t.openedAt)!).map((t) => (t.resolvedAt!.getTime() - (t.receivedAt ?? t.openedAt)!.getTime()) / 3600_000);
  const tmrHoras = spans.length ? Math.round((spans.reduce((a, b) => a + b, 0) / spans.length) * 10) / 10 : null;
  return { dias: days, total: closed.length, tmrHoras };
}
