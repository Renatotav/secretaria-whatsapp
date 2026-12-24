import { prisma } from "./prisma";
import { brl } from "./format";
import { insight } from "./work-insight";
import { buildWeeklyWorkReport } from "./work-weekly";
import { answerWorkQuestion, describe, planFor, rowsFor } from "./work-ask";
import { ERROR_GROUPS } from "./work-groups";
import { alertsFor, classificaPlanilha, redminesParados, statusDaPlanilha } from "./work-sla";
import { sheetStatusText } from "./work-import";
import { scooterStatus } from "./scooter";
import { upsertWorkTicket, workStats } from "./work";
import { aplicarEventosEmail } from "./work-email";

// Ferramentas da secretária para o app do Claude (conector MCP, quase tudo só leitura; sincronizar_planilha e email_do_chamado gravam na Central;
// a única exceção é avisar o dono no WhatsApp, em conferir_planilha).
// Chamados: só o que já está mascarado (CPF/telefone/e-mail saem ao gravar).

type Args = Record<string, unknown>;
export interface Ferramenta {
  name: string;
  description: string;
  inputSchema: { type: "object"; properties: Record<string, unknown>; required?: string[] };
  run: (a: Args) => Promise<string>;
  /** Faz algo além de ler (ex.: manda WhatsApp para o dono). */
  escreve?: boolean;
}

const normId = (v: unknown) => String(v ?? "").trim().toUpperCase().replace(/\s+/g, "").slice(0, 20);
/** "dd/mm/aaaa" → ISO ao meio-dia de Brasília; outro formato = null. */
const dataBR = (v: unknown) => {
  const m = String(v ?? "").match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
  return m ? new Date(Date.UTC(m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]), Number(m[2]) - 1, Number(m[1]), 15)).toISOString() : null;
};
const dia = (d: Date | null | undefined) => (d ? new Date(d.getTime() - 3 * 3600_000).toISOString().slice(0, 10).split("-").reverse().join("/") : "—");
const str = (v: unknown, max = 300) => String(v ?? "").trim().slice(0, max);
function mesRange(mes?: string) {
  const brt = new Date(Date.now() - 3 * 3600_000);
  const m = /^(\d{4})-(\d{2})$/.exec(mes || "");
  const ano = m ? Number(m[1]) : brt.getUTCFullYear();
  const mm = m ? Number(m[2]) - 1 : brt.getUTCMonth();
  return { de: new Date(Date.UTC(ano, mm, 1, 3)), ate: new Date(Date.UTC(ano, mm + 1, 1, 3)), rotulo: `${String(mm + 1).padStart(2, "0")}/${ano}` };
}

export const FERRAMENTAS: Ferramenta[] = [
  {
    name: "perguntar_chamados",
    description: "Pergunta livre sobre os chamados de trabalho do Renato (suporte do PJe): contagens, tempo médio, listas, agrupamentos por grupo de erro, mês, semana. Ex.: 'quantos de MNI eu fechei em setembro?'. A conta é feita no banco.",
    inputSchema: { type: "object", properties: { pergunta: { type: "string", description: "A pergunta em português" } }, required: ["pergunta"] },
    run: async (a) => {
      const q = str(a.pergunta, 500);
      const p = await planFor(q);
      if (!p || !p.entendi) return "Não entendi como pergunta sobre os chamados.";
      const [resp, rows] = await Promise.all([answerWorkQuestion(q, p), rowsFor(p)]);
      return `${(resp || "").replace(/\*/g, "")}\nCritério: ${describe(p)}\nChamados: ${rows.slice(0, 40).map((t) => `${t.ticketId} (${t.status}${t.errorGroup ? ", " + t.errorGroup : ""})`).join("; ")}`;
    },
  },
  {
    name: "resumo_trabalho",
    description: "Resumo atual do trabalho: hoje, semana e mês (registrados, resolvidos, viraram Redmine), em aberto, urgentes, atrasados, grupos de erro do mês e o relatório da semana passada.",
    inputSchema: { type: "object", properties: {} },
    run: async () => {
      const s = await workStats();
      const linha = (n: string, c: { registrados: number; resolvidos: number; escalados: number }) => `${n}: ${c.registrados} registrados, ${c.resolvidos} resolvidos, ${c.escalados} viraram Redmine`;
      return [
        linha("Hoje", s.hoje),
        linha("Semana", s.semana),
        linha("Mês", s.mes),
        `Na fila dele: ${s.emAberto} (+${s.no3n} com o 3º nível) · urgentes: ${s.urgentes} · atrasados: ${s.atrasados} · Redmine resolvido para conferir: ${s.paraEncerrar.length}`,
        `Grupos do mês: ${(s.gruposDoMes || []).map((g) => `${g.name} ${g.n}`).join(", ")}`,
        `Tipos do mês: ${s.tiposDoMes.map((g) => `${g.name} ${g.n}`).join(", ")}`,
        "",
        (await buildWeeklyWorkReport()).replace(/\*/g, "") || "Semana passada sem movimento.",
      ].join("\n");
    },
  },
  {
    name: "conferir_planilha",
    description:
      "Confere as linhas da planilha de chamados com a Central e diz o TIPO de cada diferença: 'real' (precisa atenção), 'esperado' (planilha ATRIBUÍDO AO 3N/1N e Central já fechada = saiu da mão dele, não avisar) ou 'falta_na_central'. Mande TODAS as linhas (número e STATUS como estão; nunca as colunas de descrição). Com avisar=true, manda no WhatsApp do Renato só se houver diferença real ou falta.",
    inputSchema: {
      type: "object",
      properties: {
        linhas: { type: "array", items: { type: "object", properties: { numero: { type: "string" }, status: { type: "string" } }, required: ["numero"] }, description: "Linhas da planilha" },
        avisar: { type: "boolean", description: "Mandar no WhatsApp se houver diferença real ou chamado faltando" },
      },
      required: ["linhas"],
    },
    run: async (a) => {
      const linhas = (Array.isArray(a.linhas) ? a.linhas : []).slice(0, 2000) as Args[];
      const ids = [...new Set(linhas.map((l) => normId(l.numero)).filter((n) => /^[A-Z]?\d{5,}$/.test(n)))];
      if (!ids.length) return "Nenhum número de chamado válido nas linhas.";
      const tickets = await prisma.workTicket.findMany({ where: { ticketId: { in: ids } }, select: { ticketId: true, status: true, escalaWhere: true } });
      const porId = new Map(tickets.map((t) => [t.ticketId, t]));
      const statusDe = new Map(linhas.map((l) => [normId(l.numero), sheetStatusText(l.status)]));
      const r = ids.map((id) => classificaPlanilha(id, statusDe.get(id) || "", porId.get(id)));
      const de = (t: string) => r.filter((x) => x.tipo === t);
      const reais = de("real"), faltam = de("falta_na_central"), esperados = de("esperado");
      const texto = [
        `🔎 *Planilha × Central* — ${ids.length} chamado(s): ${reais.length + faltam.length ? `${reais.length} diferença(s) real(is), ${faltam.length} faltando` : "nada para conferir ✅"}${esperados.length ? ` (${esperados.length} esperada(s): saíram da mão dele)` : ""}`,
        ...reais.map((x) => `⚠️ ${x.numero}: ${x.motivo}`),
        faltam.length ? `➕ Faltam na Central: ${faltam.map((x) => x.numero).join(", ")} (use sincronizar_planilha)` : "",
      ].filter(Boolean).join("\n");
      if (a.avisar === true && reais.length + faltam.length) {
        const config = await prisma.agentConfig.findFirst();
        if (config) await (await import("./message-handlers")).notifyOwner(config, texto);
      }
      return `${texto}\n\nDetalhe (JSON): ${JSON.stringify(r.filter((x) => x.tipo !== "ok"))}`;
    },
    escreve: true,
  },
  {
    name: "sincronizar_planilha",
    description:
      "Leva para a Central o que está na planilha, para o Renato não digitar duas vezes. Cria os chamados que faltam e grava, nos que já existem, o STATUS da planilha e o nº do Redmine (só se a Central ainda não tem). NUNCA reabre nem fecha um chamado que já existe. Não mande descrição nem a abertura do Redmine (têm dados de usuários). gravar=false só mostra o que mudaria.",
    inputSchema: {
      type: "object",
      properties: {
        linhas: {
          type: "array",
          items: {
            type: "object",
            properties: {
              numero: { type: "string" },
              status: { type: "string", description: "STATUS da planilha como está" },
              abertura: { type: "string", description: "DATA DA ABERTURA (dd/mm/aaaa)" },
              tipo_erro: { type: "string", description: "TIPO DO ERRO" },
              redmine: { type: "string", description: "Nº REDMINE (pode ter mais de um)" },
            },
            required: ["numero", "status"],
          },
        },
        gravar: { type: "boolean", description: "true = grava; false = só mostra" },
      },
      required: ["linhas", "gravar"],
    },
    run: async (a) => {
      const linhas = (Array.isArray(a.linhas) ? a.linhas : []).slice(0, 2000) as Args[];
      const gravar = a.gravar === true;
      const criados: string[] = [], atualizados: string[] = [], erros: string[] = [];
      let semMudanca = 0;
      for (const l of linhas) {
        const id = normId(l.numero);
        if (!/^[A-Z]?\d{6,9}$/.test(id)) continue;
        const sheet = sheetStatusText(l.status);
        const redmine = String(l.redmine ?? "").match(/\d{5,7}/g)?.join(", ") ?? "";
        const t = await prisma.workTicket.findUnique({ where: { ticketId: id }, select: { sheetStatus: true, redmine: true } });
        try {
          if (!t) {
            criados.push(`${id} (${sheet.toLowerCase() || "sem status"})`);
            if (gravar) {
              const abertura = dataBR(l.abertura);
              await upsertWorkTicket(
                { ticketId: id, receivedAt: abertura, openedAt: abertura, sheetStatus: sheet, errorType: str(l.tipo_erro, 200) || undefined, redmine: redmine || undefined, status: statusDaPlanilha(sheet) },
                "planilha"
              );
            }
          } else if (t.sheetStatus !== sheet || (redmine && !t.redmine)) {
            atualizados.push(`${id}${t.sheetStatus !== sheet ? ` (planilha: ${sheet.toLowerCase()})` : ""}${redmine && !t.redmine ? ` (Redmine ${redmine})` : ""}`);
            if (gravar) await prisma.workTicket.update({ where: { ticketId: id }, data: { sheetStatus: sheet, ...(redmine && !t.redmine ? { redmine } : {}) } });
          } else semMudanca++;
        } catch (err) {
          erros.push(`${id}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      return [
        `${gravar ? "✅ Gravado na Central" : "👀 Só mostrando (gravar=false)"}: ${criados.length} novo(s), ${atualizados.length} atualizado(s), ${semMudanca} sem mudança.`,
        criados.length ? `Novos: ${criados.join(", ")}` : "",
        atualizados.length ? `Atualizados: ${atualizados.join(", ")}` : "",
        erros.length ? `Erros: ${erros.slice(0, 10).join("; ")}` : "",
      ].filter(Boolean).join("\n");
    },
    escreve: true,
  },
  {
    name: "email_do_chamado",
    description:
      "Leva para a Central o que os e-mails do CATI no Outlook do Renato dizem, para ele ver na extensão quem escreveu por último. Mande SÓ número, tipo, data/hora e quem: NUNCA o texto do e-mail (tem CPF, telefone e e-mail do usuário). " +
      "Tipos: 'designado' (assunto 'Um incidente (ref.N) foi designado a você') e 'mais_informacoes' (assunto 'Chamado Nº: ref.N recebeu mais informações'). " +
      "quem (só em mais_informacoes): 'renato' se o bloco 'Descrição das informações adicionadas' tem a identificação 'Equipe de Suporte do PJe'; senão 'usuario'. " +
      "Repetir o mesmo e-mail não muda nada. Nunca fecha, reabre nem apaga chamado. Use gravar=false para conferir antes.",
    inputSchema: {
      type: "object",
      properties: {
        eventos: {
          type: "array",
          items: {
            type: "object",
            properties: {
              numero: { type: "string", description: "Número do chamado (ex.: 2240931; 'ref.' é ignorado)" },
              tipo: { type: "string", enum: ["designado", "mais_informacoes"] },
              quando: { type: "string", description: "Data e hora do e-mail, horário de Brasília: dd/mm/aaaa hh:mm" },
              quem: { type: "string", enum: ["renato", "usuario"], description: "Só em mais_informacoes" },
            },
            required: ["numero", "tipo", "quando"],
          },
        },
        gravar: { type: "boolean", description: "true = grava; false = só mostra" },
      },
      required: ["eventos", "gravar"],
    },
    run: async (a) => aplicarEventosEmail((Array.isArray(a.eventos) ? a.eventos : []) as Args[], a.gravar === true),
    escreve: true,
  },
  {
    name: "redmines_parados",
    description:
      "Redmines dos chamados do Renato que estão sem mudança há X dias (padrão 30): usa a última alteração do Redmine e a última movimentação na fila do 3N, das telas do escala (tão atual quanto a última importação lá). Ignora Redmine já resolvido.",
    inputSchema: { type: "object", properties: { dias: { type: "number", description: "Dias sem mudança (padrão 30)" } } },
    run: async (a) => {
      const dias = Math.min(365, Math.max(1, Math.round(Number(a.dias) || 30)));
      const l = await prisma.workTicket.findMany({
        where: { OR: [{ escalaWhere: "redmine" }, { status: { in: ["aberto", "pendente", "escalado"] }, NOT: { redmine: "" } }] },
        select: { ticketId: true, status: true, redmine: true, redmineStatus: true, redmineChangedAt: true, escalaMovedAt: true, sheetStatus: true },
      });
      const r = redminesParados(l, dias);
      const fmt = (x: (typeof r.parados)[number]) => `• ${x.numero}${x.redmine ? ` · Redmine ${x.redmine}` : " · sem nº de Redmine"}${x.situacao ? ` (${x.situacao})` : ""} · ${x.dias_sem_mudar} dias sem mudar (desde ${x.ultima_mudanca})`;
      return [
        `🐢 Redmines parados há ${dias}+ dias: ${r.parados.length}${r.semData.length ? ` · ${r.semData.length} sem data no escala` : ""}`,
        ...r.parados.map(fmt),
        r.semData.length ? `Sem data (não aparecem nas telas de Redmine do escala): ${r.semData.join(", ")}` : "",
        `\nDetalhe (JSON): ${JSON.stringify(r)}`,
      ].filter(Boolean).join("\n");
    },
  },
  {
    name: "chamado",
    description: "Tudo de um chamado pelo número (ex.: 2163697 ou R2484992): status e de onde veio, onde está no escala (fila dele, 3N ou sumiu), STATUS da planilha, Redmine com situação e última mudança, o que precisa conferir, anotações do Renato, histórico de situações (dias em cada uma), tipo, grupo, descrição e resolução.",
    inputSchema: { type: "object", properties: { numero: { type: "string" } }, required: ["numero"] },
    run: async (a) => {
      const id = str(a.numero, 20).toUpperCase().replace(/\s+/g, "");
      const t = await prisma.workTicket.findUnique({ where: { ticketId: id } });
      if (!t) return `Chamado ${id} não está na Central.`;
      const al = alertsFor(t);
      const hist = await prisma.workSituationLog.findMany({ where: { ticketId: id }, orderBy: { at: "asc" }, take: 30 });
      const ONDE: Record<string, string> = { fila: "na fila dele", redmine: "com o 3N (Redmine)", sumiu: "sumiu das listas do escala — conferir" };
      const ORIGEM: Record<string, string> = { extensao: "extensão do Assyst", escala: "escala", planilha: "planilha", painel: "painel" };
      const conferir = [al.canClose && "Redmine resolvido — conferir se resolveu mesmo", al.sumiu && "sumiu do escala", al.no3n && "está com o 3N"].filter(Boolean);
      const ultRedmine = [t.redmineChangedAt && `Redmine mudou em ${dia(t.redmineChangedAt)}`, t.escalaMovedAt && `fila do 3N mexeu em ${dia(t.escalaMovedAt)}`].filter(Boolean).join(" · ");
      return [
        `Chamado ${t.ticketId} — ${t.status}${t.sheetStatus ? ` (planilha: ${t.sheetStatus})` : ""}`,
        `Registrado por: ${ORIGEM[t.source] || t.source}${t.resolvedAt ? ` · fechado na Central em ${dia(t.resolvedAt)}` : ""}`,
        t.escalaWhere && `Escala: ${ONDE[t.escalaWhere] || t.escalaWhere}`,
        ultRedmine && `Última mudança: ${ultRedmine}`,
        conferir.length ? `⚠️ Conferir: ${conferir.join("; ")}` : "",
        t.notes && `Anotações do Renato: ${t.notes.slice(0, 1500)}`,
        hist.length ? `Histórico: ${hist.map((h, i) => `${h.situation} (${dia(h.at)}, ${Math.max(0, Math.floor(((hist[i + 1]?.at.getTime() ?? Date.now()) - h.at.getTime()) / 86400_000))} dia(s))`).join(" → ")}` : "",
        `Aberto: ${dia(t.openedAt)} · chegou: ${dia(t.receivedAt)} · fechado: ${dia(t.resolvedAt)}${al.days !== null ? ` · ${al.days} dia(s) com ele` : ""}`,
        t.errorType && `Tipo: ${t.errorType}`,
        t.errorGroup && `Grupo: ${t.errorGroup}`,
        t.queue && `Fila: ${t.queue}`,
        t.redmine && `Redmine: ${t.redmine}${t.redmineStatus ? ` (${t.redmineStatus})` : ""}`,
        t.description && `Descrição: ${t.description.slice(0, 800)}`,
        t.resolution && `Resolução: ${t.resolution.slice(0, 800)}`,
      ]
        .filter(Boolean)
        .join("\n");
    },
  },
  {
    name: "como_resolvi",
    description: "Como o Renato resolveu chamados de um grupo de erro (ex.: 'MNI / integração', 'Peticionamento / protocolo', 'Migração SAJ → PJe'): números do mês e as últimas resoluções escritas por ele.",
    inputSchema: { type: "object", properties: { grupo: { type: "string" } }, required: ["grupo"] },
    run: async (a) => {
      const g0 = str(a.grupo, 80).toLowerCase();
      const g = Object.keys(ERROR_GROUPS).find((x) => x.toLowerCase() === g0) ?? Object.keys(ERROR_GROUPS).find((x) => x.toLowerCase().includes(g0));
      if (!g) return `Grupo não encontrado. Grupos: ${Object.keys(ERROR_GROUPS).join(", ")}`;
      const d = await insight("grupo", g);
      return [
        `${g} no mês: ${d.total} chamado(s), ${d.fechados} fechados, ${d.abertos} em aberto, ${d.redmine} viraram Redmine.`,
        ...d.resolucoes.map((r) => `• ${r.ticketId} (${dia(r.quando ? new Date(r.quando) : null)}): ${r.texto}`),
      ].join("\n");
    },
  },
  {
    name: "financeiro_mes",
    description: "Financeiro pessoal do Renato num mês (padrão: o atual): entradas, saídas, pago e a pagar, e gastos por categoria. mes no formato AAAA-MM.",
    inputSchema: { type: "object", properties: { mes: { type: "string", description: "AAAA-MM (opcional)" } } },
    run: async (a) => {
      const { de, ate, rotulo } = mesRange(str(a.mes, 7));
      const e = await prisma.financeEntry.findMany({ where: { date: { gte: de, lt: ate } }, select: { type: true, amount: true, status: true, category: true } });
      const soma = (f: (x: (typeof e)[number]) => boolean) => e.filter(f).reduce((s, x) => s + x.amount, 0);
      const cats: Record<string, number> = {};
      for (const x of e) if (x.type === "expense") cats[x.category || "Outros"] = (cats[x.category || "Outros"] || 0) + x.amount;
      return [
        `Financeiro ${rotulo}:`,
        `Entradas: ${brl(soma((x) => x.type === "income"))} · Saídas: ${brl(soma((x) => x.type === "expense"))}`,
        `Saídas pagas: ${brl(soma((x) => x.type === "expense" && x.status === "paid"))} · a pagar: ${brl(soma((x) => x.type === "expense" && x.status === "pending"))}`,
        "Por categoria: " + Object.entries(cats).sort((x, y) => y[1] - x[1]).slice(0, 12).map(([c, v]) => `${c} ${brl(v)}`).join(" · "),
      ].join("\n");
    },
  },
  {
    name: "gastos",
    description: "Lista lançamentos do financeiro pessoal com filtros: período (de/ate AAAA-MM-DD, pela data em que o dinheiro sai), categoria, texto na descrição, forma de pagamento.",
    inputSchema: {
      type: "object",
      properties: { de: { type: "string" }, ate: { type: "string" }, categoria: { type: "string" }, texto: { type: "string" }, pagamento: { type: "string" } },
    },
    run: async (a) => {
      const de = /^\d{4}-\d{2}-\d{2}$/.test(str(a.de)) ? new Date(`${str(a.de)}T00:00:00-03:00`) : mesRange().de;
      const ate = /^\d{4}-\d{2}-\d{2}$/.test(str(a.ate)) ? new Date(new Date(`${str(a.ate)}T00:00:00-03:00`).getTime() + 86400_000) : mesRange().ate;
      const rows = await prisma.financeEntry.findMany({
        where: {
          date: { gte: de, lt: ate },
          ...(str(a.categoria) ? { category: { contains: str(a.categoria), mode: "insensitive" as const } } : {}),
          ...(str(a.texto) ? { description: { contains: str(a.texto), mode: "insensitive" as const } } : {}),
          ...(str(a.pagamento) ? { paymentMethod: { contains: str(a.pagamento), mode: "insensitive" as const } } : {}),
        },
        orderBy: { date: "asc" },
        take: 80,
        select: { date: true, purchaseDate: true, description: true, amount: true, type: true, category: true, paymentMethod: true, status: true },
      });
      if (!rows.length) return "Nenhum lançamento com esses filtros.";
      const total = rows.reduce((s, x) => s + (x.type === "expense" ? x.amount : -x.amount), 0);
      return [
        `${rows.length} lançamento(s) — saldo de saídas: ${brl(total)}`,
        ...rows.map((x) => `${dia(x.date)}${x.purchaseDate ? ` (compra ${dia(x.purchaseDate)})` : ""} · ${x.type === "income" ? "+" : "-"}${brl(x.amount)} · ${x.description} · ${x.category} · ${x.paymentMethod} · ${x.status === "paid" ? "pago" : "a pagar"}`),
      ].join("\n");
    },
  },
  {
    name: "agenda",
    description: "Compromissos e lembretes da agenda pessoal nos próximos dias (padrão 7).",
    inputSchema: { type: "object", properties: { dias: { type: "number" } } },
    run: async (a) => {
      const n = Math.min(60, Math.max(1, Number(a.dias) || 7));
      const itens = await prisma.agendaItem.findMany({ where: { done: false, dueDate: { gte: new Date(Date.now() - 86400_000), lt: new Date(Date.now() + n * 86400_000) } }, orderBy: { dueDate: "asc" }, take: 50 });
      if (!itens.length) return `Nada na agenda nos próximos ${n} dias.`;
      return itens.map((i) => `${i.dueDate ? new Date(i.dueDate.getTime() - 3 * 3600_000).toISOString().slice(0, 16).replace("T", " ") : "sem data"} · ${i.title}`).join("\n");
    },
  },
  {
    name: "scooter",
    description: "Situação da scooter elétrica: km desde a carga, folga até recarregar, consumo, pneus.",
    inputSchema: { type: "object", properties: {} },
    run: async () => {
      return (await scooterStatus()).replace(/\*/g, "");
    },
  },
];

/** "mcp chave" (gera/troca a chave do conector) · "mcp desliga". null = não é isso. */
export async function applyMcpCommand(text: string): Promise<string | null> {
  const m = text.trim().match(/^\s*mcp\s+(chave|nova\s+chave|desliga|desligar)\s*$/i);
  if (!m) return null;
  const cfg = await prisma.agentConfig.findFirst({ select: { id: true } });
  if (!cfg) return null;
  if (/^desl/i.test(m[1])) {
    await prisma.agentConfig.update({ where: { id: cfg.id }, data: { mcpToken: "" } });
    return "🔌 Conector do Claude desligado. Para religar: *mcp chave*.";
  }
  const { randomBytes } = await import("crypto");
  const chave = randomBytes(24).toString("base64url");
  await prisma.agentConfig.update({ where: { id: cfg.id }, data: { mcpToken: chave } });
  return `🔌 Nova chave do conector do Claude criada (a anterior parou de valer).\nNo claude.ai (só aceita endereço): Configurações › Conectores › Adicionar conector personalizado › o endereço do seu painel + /api/mcp/${chave}\nNo Claude Code/Desktop (mais seguro, a chave não fica no registro do servidor): endereço do painel + /api/mcp, com o cabeçalho Authorization: Bearer ${chave}`;
}
