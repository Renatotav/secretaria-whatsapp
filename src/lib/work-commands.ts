import { distancia } from "./finance-taxonomy";
import { prisma } from "./prisma";
import { CAN_CLOSE_WHERE, podeConferir, upsertWorkTicket, workStats } from "./work";
import { normalizeTicketId } from "./work-privacy";
import { alertsFor } from "./work-sla";
import { findSituation, getSituations, setSituation } from "./work-situations";
import { answerWorkQuestion } from "./work-ask";
import { runWorkSkill } from "./work-ai";
import { requestEscalaSync } from "./work-sync";
import { buildWorkBriefing, missingFromSheet } from "./work";

// Comandos do trabalho pelo WhatsApp, por regra fixa (nada disso vai para a
// IA nem fica no histórico da conversa — dado do Tribunal não passa por ela).
// Sempre exigem a palavra "chamado" para não confundir com o financeiro:
//   "chamado 1234567 resolvido: reset de senha"
//   "chamado 1234567 virou redmine 4321"  /  "chamado 1234567 pendente"
//   "chamado 1234567"  /  "como está o chamado 1234567?"
//   "quantos chamados fechei hoje?" (hoje / semana / mês)
//   "chamados em aberto"  /  "chamados para encerrar" (Redmine já resolvido)

const TICKET = "([A-Za-z]?\\d{6,9})";
// "nº", "n.º", "n°", "no" antes do número; ponto final e texto livre depois do status.
const NUM = "(?:n[\\s.]*[ºo°]?\\.?\\s*)?";
const ACTION_RE = new RegExp(
  `^\\s*(?:o\\s+)?chamado\\s+${NUM}${TICKET}\\s*[,:-]?\\s*(?:foi\\s+|está\\s+|esta\\s+|ficou\\s+)?` +
    `(resolvido|fechado|encerrado|finalizado|pendente|aberto|reaberto|escalado|(?:virou|foi\\s+pro|foi\\s+para\\s+o|abri)\\s+(?:o\\s+)?redmine|redmine)\\b` +
    `(?:\\s*${NUM}(\\d{3,7})\\b)?\\s*(?:[,:.\\-–]?\\s*(.*?))?\\s*[.!]?\\s*$`,
  "is"
);
const RESOLVED_BY_ME_RE = new RegExp(`^\\s*(?:resolvi|fechei|encerrei|finalizei)\\s+(?:o\\s+)?chamado\\s+${NUM}${TICKET}\\b\\s*(?:[,:.\\-–]?\\s*(.*?))?\\s*[.!]?\\s*$`, "is");
const LOOKUP_RE = new RegExp(`^\\s*(?:(?:como\\s+(?:está|esta|tá|ta)|e\\s+o|status\\s+do|ver)\\s+)?(?:o\\s+)?chamado\\s+${NUM}${TICKET}\\s*[?.]?\\s*$`, "i");
const COUNT_RE = /^\s*quantos\s+chamados\b.*?\b(hoje|semana|m[eê]s)\b/i;
const TO_CLOSE_RE = /^\s*(?:quais\s+(?:os\s+)?|meus\s+)?chamados?\s+(?:para|pra|p\/)\s+(?:encerrar|fechar)\s*\??\s*$/i;
const OPEN_RE = /^\s*(?:quais\s+(?:os\s+)?|meus\s+|o\s+que\s+tenho\s+de\s+)?chamados?\s+(?:em\s+aberto|abertos|pendentes)\s*\??\s*$/i;

const STATUS_LABEL: Record<string, string> = { aberto: "aberto", pendente: "pendente", resolvido: "resolvido ✅", escalado: "virou Redmine 🔁" };
const fmtDate = (d: Date | null) => (d ? d.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" }) : "");

function statusFrom(word: string): string {
  const w = word.toLowerCase();
  if (/redmine|escalado/.test(w)) return "escalado";
  if (/pendente/.test(w)) return "pendente";
  if (/aberto|reaberto/.test(w)) return "aberto";
  return "resolvido";
}

async function describeTicket(rawId: string): Promise<string> {
  const id = normalizeTicketId(rawId);
  const digits = id.replace(/^[A-Z]/, "");
  const t =
    (await prisma.workTicket.findUnique({ where: { ticketId: id } })) ??
    (/^[A-Z]/.test(id)
      ? null
      : (await prisma.workTicket.findMany({ where: { ticketId: { endsWith: digits } } })).find((r) => r.ticketId.replace(/^[A-Z]/, "") === digits) ?? null);
  if (!t) return `💼 O chamado *${id}* ainda não está na Central. Para registrar: "chamado ${id} resolvido".`;
  const lines = [`💼 *Chamado ${t.ticketId}* — ${STATUS_LABEL[t.status] ?? t.status}`];
  if (t.errorType) lines.push(`Tipo: ${t.errorType}`);
  if (t.origin) lines.push(`Origem: usuário ${t.origin}`);
  if (t.openedAt) lines.push(`Aberto em ${fmtDate(t.openedAt)}`);
  if (t.resolvedAt) lines.push(`${t.status === "escalado" ? "Escalado" : "Resolvido"} em ${fmtDate(t.resolvedAt)}`);
  if (t.redmine) lines.push(`Redmine: ${t.redmine}${t.redmineStatus ? ` (${t.redmineStatus})` : ""}`);
  if ((t.status === "aberto" || t.status === "pendente") && /^resolvid/i.test(t.redmineStatus)) lines.push("✅ Redmine resolvido: pode encerrar no Assyst.");
  if (t.resolution) lines.push(`Resolução: ${t.resolution.length > 300 ? t.resolution.slice(0, 300) + "…" : t.resolution}`);
  return lines.join("\n");
}

/** Responde ao comando do trabalho, ou null se a mensagem não é um deles. */
// Assunto de processo/PJe (23/12: "distribuído errado… declínio de competência" sem a palavra PJe caiu na conversa).
// Só termos que não aparecem na vida pessoal (23/12: "juntar dinheiro", "juiz de paz", "competência da fatura" iam para os manuais).
const TRABALHO = new RegExp(
  "\\b(pje|processos?|tarefas?|transi[cç][aãoõ]|peti[cç][aãoõ]|intima[cç]|expedientes?|per[ií]cias?|peritos?|plant[aã]o|decl[ií]nio|compet[eê]ncia|precat[oó]ria|autua[cç]|redistribu|distribu[ií]d|sigilo|cejusc|mandados?|alvar[aá]|tr[aâ]nsito em julgado|decurso|magistrad|desembargador|minist[eé]rio p[uú]blico|juntada|habeas|e-?carta|sae|siper|julgamento|ac[oó]rd[aã]o|senten[cç]a|despacho|minuta)\\b",
  "i",
);
// Assunto de dinheiro, diário, comida ou agenda nunca vai para os manuais sem o prefixo "manual:".
const PESSOAL = /\b(gast|pagu|pagar|pago|dinheiro|fatura|conta|cart[aã]o|pix|reais|r\$|comprar|compra|sal[aá]rio|vale|vr|meta|humor|di[aá]rio|comi|peso|treino|lembrete|agenda|consulta|m[eé]dico|dentista)/i;


/** "manual: …", "manual …", "pje: …", "📘 …" → a pergunta; senão null. */
export function perguntaManual(msg: string): string | null {
  const m = msg.match(/^\s*(?:📘\s*|(?:manual|manuais|pje)\s*[:,\-–]\s*|(?:manual|manuais)\s+)([\s\S]{8,})$/i);
  if (m) return m[1].trim();
  // Sem prefixo: fala de PJe e é pergunta → também vai (23/12: "Onde agendo a perícia no PJe?" caiu na conversa, que leu "agenda").
  const t = msg.trim();
  const pergunta = /\?\s*$/.test(t) || /^(como|onde|qual|quais|quando|quem|o que|por ?que|pq|d[aá] pra|tem como|pode|preciso|consigo)\b/i.test(t);
  if (t.length >= 12 && pergunta && TRABALHO.test(t) && !PESSOAL.test(t)) return t;
  return null;
}

export async function applyWorkCommand(text: string): Promise<string | null> {
  const msg = text.trim();
  // "manual: como vincular o MP no plantão?" / "pje …": o 📘 Manuais do PJe direto no WhatsApp, sem a extensão (23/12).
  const duvida = perguntaManual(msg);
  if (duvida) {
    try {
      return (await runWorkSkill("manual", duvida)).text;
    } catch (err) {
      return `⚠️ Não consegui consultar os manuais agora: ${err instanceof Error ? err.message : "erro"}`;
    }
  }

  // "atualizar escala": pede a cópia agora (o vigia do servidor roda em até 1 min).
  if (/^\s*(?:atualiz(?:ar|a)\s+(?:o\s+)?escala|sincroniz(?:ar|a)\s+(?:o\s+)?escala)\s*\.?\s*$/i.test(msg)) {
    await requestEscalaSync();
    return "🔄 Pedido feito: em até 1 minuto eu copio do escala e te aviso o que mudou.";
  }

  // "atualiza a extensão": a Central confere a versão nova em até 2 min e se atualiza.
  if (pedeAtualizarExtensao(msg)) {
    const cfg = await prisma.agentConfig.findFirst({ select: { id: true } });
    if (cfg) await prisma.agentConfig.update({ where: { id: cfg.id }, data: { extUpdateAt: new Date() } });
    const r = await prisma.extRelease.findFirst({ orderBy: { createdAt: "desc" }, select: { version: true } });
    return `🔄 Pedido feito: em até 2 minutos a extensão confere${r ? ` (a mais nova é a ${r.version})` : ""} e se atualiza sozinha. Se o Chrome perguntar da pasta, escolha *Permitir sempre*.`;
  }

  // "o que falta na planilha?": fechados na Central que a planilha ainda não tem.
  if (/^\s*(?:o\s+)?que\s+falta\s+(?:na|lan[cç]ar\s+na)\s+planilha\s*\??\s*$|^\s*faltando\s+na\s+planilha\s*\??\s*$/i.test(msg)) {
    const f = await missingFromSheet();
    if (!f.length) return "📋 Nada faltando: todo chamado seu fechado desde o começo da planilha já está nela (pela última importação).";
    return `📋 *Faltam na planilha* (${f.length}): ${f.map((t) => t.ticketId).join(", ")}\nNo computador: ⚡ › *📋 Faltando na planilha* copia todas as linhas de uma vez. Depois de colar, importe a planilha de novo para a lista zerar.`;
  }

  // "como está meu trabalho?" / "resumo do trabalho": o briefing das 8h na hora.
  if (/^\s*(?:como\s+(?:est[aá]|t[aá])\s+(?:o\s+)?meu\s+trabalho|resumo\s+do\s+trabalho|briefing(?:\s+do\s+trabalho)?)\s*\??\s*$/i.test(msg)) {
    const s = await workStats();
    return (await buildWorkBriefing()) || `💼 Nada pedindo ação agora. ${s.emAberto} chamado(s) na sua fila (+${s.no3n} com o 3º nível), nenhum urgente, atrasado ou com Redmine resolvido. 👍`;
  }
  const isQuestion = /\?\s*$/.test(msg) || /^(?:quant[oa]s?|qual|quais|como|m[eé]dia|tempo|em\s+qu[ea]l)\b/i.test(msg);
  if (!/chamado/i.test(msg)) {
    // Pergunta livre sobre o trabalho sem a palavra "chamado" ("qual meu tempo médio de MNI?").
    if (isQuestion && /\b(?:trabalho|redmine|mni|resolvi|fechei|atendi)/i.test(msg)) {
      return answerWorkQuestion(msg).catch(() => null);
    }
    return null;
  }

  let m = msg.match(ACTION_RE);
  const mine = m ? null : msg.match(RESOLVED_BY_ME_RE);
  if (m || mine) {
    const id = normalizeTicketId((m ?? mine)![1]);
    const status = m ? statusFrom(m[2]) : "resolvido";
    const redmine = m?.[3];
    const raw = (m ? m[4] : mine![2])?.trim();
    // "resolvido hoje" / "resolvi agora": a palavra solta não é resolução.
    const note = raw && !/^(hoje|agora|ontem|já|ja|ok|pronto)$/i.test(raw) ? raw : undefined;
    const before = await prisma.workTicket.findUnique({ where: { ticketId: id }, select: { status: true } });
    const saved = await upsertWorkTicket(
      {
        ticketId: id,
        status,
        ...(redmine ? { redmine } : {}),
        ...(note ? { resolution: note } : {}),
      },
      "whatsapp"
    );
    if (saved.status !== status) {
      return `💼 O chamado *${id}* já está como *${STATUS_LABEL[saved.status] ?? saved.status}* — pelo WhatsApp o status só anda para frente. Para voltar, use a aba Trabalho do painel.`;
    }
    const s = await workStats();
    const what = status === "escalado" ? `virou Redmine${saved.redmine ? ` *${saved.redmine}*` : ""} 🔁` : status === "resolvido" ? "resolvido ✅" : status;
    return [
      `💼 Chamado *${id}* ${before ? "" : "registrado e "}${what}.`,
      `Hoje: ${s.hoje.resolvidos} resolvido(s) · ${s.hoje.escalados} Redmine · ${s.emAberto} na sua fila (+${s.no3n} com o 3º nível).`,
    ].join("\n");
  }

  // "chamado 1234567 aguardando usuário" / "chamado 1234567 sem situação"
  const sm = msg.match(new RegExp(`^\\s*(?:o\\s+)?chamado\\s+${TICKET}\\s*[,:-]?\\s*(?:est[aá]\\s+|fica\\s+|ficou\\s+)?(.{3,60}?)\\s*\\.?$`, "i"));
  if (sm) {
    const clear = /^(sem situa[cç][aã]o|limpar situa[cç][aã]o|nenhuma)$/i.test(sm[2].trim());
    const sit = clear ? null : await findSituation(sm[2]);
    if (clear || sit) {
      const id = normalizeTicketId(sm[1]);
      if (!(await prisma.workTicket.findUnique({ where: { ticketId: id }, select: { id: true } }))) await upsertWorkTicket({ ticketId: id }, "whatsapp");
      await setSituation(id, sit?.key ?? "");
      return sit
        ? `💼 Chamado *${id}*: ${sit.emoji} ${sit.name}${sit.pauses ? " · 🕒 aguardando retorno (o badge de dias para de pulsar)" : ""}.`
        : `💼 Chamado *${id}* sem situação.`;
    }
  }

  if ((m = msg.match(LOOKUP_RE))) return describeTicket(m[1]);

  if ((m = msg.match(COUNT_RE))) {
    const s = await workStats();
    const key = m[1].toLowerCase().startsWith("h") ? "hoje" : m[1].toLowerCase().startsWith("s") ? "semana" : "mes";
    const p = s[key];
    const label = key === "hoje" ? "Hoje" : key === "semana" ? "Nesta semana" : "Neste mês";
    return `💼 ${label}: *${p.resolvidos}* resolvido(s), *${p.escalados}* para o Redmine e ${p.registrados} chamado(s) aberto(s). Na sua fila: ${s.emAberto} (+${s.no3n} com o 3º nível).`;
  }

  if (TO_CLOSE_RE.test(msg)) {
    const list = podeConferir(await prisma.workTicket.findMany({ where: CAN_CLOSE_WHERE, orderBy: { openedAt: "asc" }, select: { ticketId: true, redmine: true, openedAt: true, status: true, redmineStatus: true, redmineAck: true, escalaWhere: true } }));
    if (!list.length) return "💼 Nenhum chamado com Redmine resolvido para conferir. 👍";
    return [
      `💼 *${list.length} para conferir* (o Redmine diz resolvido — veja se resolveu mesmo):`,
      ...list.map((t) => `• *${t.ticketId}* — Redmine #${t.redmine}`),
      `Resolveu: "chamado ${list[0].ticketId} resolvido". Não resolveu: "Encaminhar de novo" no painel.`,
    ].join("\n");
  }

  if (OPEN_RE.test(msg)) {
    const situations = await getSituations();
    const open = await prisma.workTicket.findMany({
      where: { status: { in: ["aberto", "pendente"] } },
      orderBy: [{ openedAt: "asc" }],
      take: 15,
    });
    if (!open.length) return "💼 Nenhum chamado em aberto. 🎉";
    const total = await prisma.workTicket.count({ where: { status: { in: ["aberto", "pendente"] } } });
    // Mesma ordem e alertas do escala: urgente, Redmine resolvido, atrasado.
    const rank = (a: ReturnType<typeof alertsFor>) => (a.urgent ? 0 : a.canClose ? 1 : a.overdue ? 2 : 3);
    const lines = open
      .map((t) => ({ t, a: alertsFor(t, situations) }))
      .sort((x, y) => rank(x.a) - rank(y.a))
      .map(
        ({ t, a }) =>
          `• ${a.urgent ? "🚨 *URGENTE* " : ""}*${t.ticketId}*${a.overdue ? ` ⚠ ${a.days}d` : ""}${t.status === "pendente" ? " (pendente)" : ""}${t.errorType ? ` — ${t.errorType}` : ""}${t.openedAt ? ` · desde ${fmtDate(t.openedAt)}` : ""}${a.paused ? " 🕒" : ""}${a.situation ? ` · ${a.situation.emoji} ${a.situation.name}${a.situation.days ? ` ${a.situation.days}d` : ""}` : ""}${a.canClose ? " · ⚡ Redmine resolvido, confira" : ""}${a.sumiu ? " · 🔎 sumiu do escala, confira" : ""}${a.no3n ? " · 📮 com o 3N" : ""}`
      );
    return [`💼 *${total} chamado(s) em aberto*${total > open.length ? ` (os ${open.length} mais antigos)` : ""}:`, ...lines].join("\n");
  }

  // Pergunta livre (a IA só monta os filtros; a conta é feita no banco).
  if (isQuestion) {
    const r = await answerWorkQuestion(msg).catch(() => null);
    if (r) return r;
  }

  // Começou com "chamado <nº>" e nada acima entendeu: responde aqui (não vai
  // para a IA nem para o histórico — dado do Tribunal).
  if (new RegExp(`^\\s*(?:o\\s+)?chamado\\s+${NUM}${TICKET}\\b`, "i").test(msg)) {
    return '💼 Não entendi o comando do chamado. Exemplos: "chamado 1234567 resolvido: o que foi feito", "chamado 1234567 virou redmine 4321", "chamado 1234567 aguardando retorno", "como está o chamado 1234567?".';
  }

  return null;
}

/** "atualiza a extensão", e também "atualizar exrtensão" (16/11 a letra a mais virou conversa com a IA). */
export function pedeAtualizarExtensao(msg: string): boolean {
  const w = msg.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z\s]/g, "").split(/\s+/).filter((x) => x && !["a", "o", "do", "da"].includes(x));
  if (w.length < 2 || w.length > 3 || distancia(w[0].slice(0, 7), "atualiz") > 1) return false;
  return distancia(w[1], "extensao") <= 2 || distancia(w[1], "central") <= 1;
}

