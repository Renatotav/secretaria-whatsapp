import { prisma } from "./prisma";
import { generateDailySummary } from "./summarizer";
import { generateWeeklyReport } from "./weekly-report";
import { checkPendingReminders, checkDueReminders } from "./reminder";
import { sendTextWithTyping } from "./evolution";
import type { ProviderOptions } from "./openai";
import { SO_SALARIO, buildMonthClosing, sendMonthChart, buildBillsDue, buildDailyDigest, sendBudgetChart } from "./message-handlers";
import { airconAwayCheck, airconTick } from "./aircon";
import { outlookMeetings } from "./outlook-calendar";
import { checkWhatsapp } from "./health";
import { writePendingKb } from "./work-kb";
import { checkAlertRules } from "./work-alert-rules";
import { buildWeeklyWorkReport } from "./work-weekly";
import { rollForecasts } from "./forecast-roll";
import { stravaSync } from "./strava";
import { sendInvoiceBuddyReminder } from "./invoice-buddy";
import { dueContactReminders } from "./work-crm";
import { classifyPendingGroups } from "./work-groups";
import { avisoMetadeScooter, odoReminder } from "./scooter";
import { creditWarning } from "./ai-credit";
import { billsDueSpeech, notifyOwner } from "./message-handlers";
import { perguntarDiario } from "./diario-checkin";
import { SLOTS, lembreteRefeicao } from "./lembrete-refeicao";
import { avisoDaSemana } from "./semana-gastos";
import { applyMonthResultToReserve, invoiceEveSpeech, notifyAffordableWishes } from "./finance-commands";
import { pruneProcessedMessages, pruneContactMessages } from "./flow-state";
import { buildWorkBriefing, buildWorkNewAlerts, meetingTicketBrief } from "./work";
import { alexaFalar, falarPneus, falarResumoManha } from "./alexa";

let lastSummaryDate = "";
let lastWeeklyDate = "";
let lastFinanceReminderDate = "";
let lastMonthClosingDate = "";
let lastWishCheckDate = "";
let lastReminderHour = -1;
let lastWorkBriefDate = "";
const meetingWarned = new Set<string>(); // reuniões do Outlook já avisadas
/** "06:50" + 10 → "07:00". */
const somaMin = (hhmm: string, min: number) => { const t = Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5)) + min; return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`; };
let lastMorningDate = "";
let lastTireDate = "";
let lastSalaryNudgeDate = "";
let lastCreditWarnDate = "";
let lastForecastRollDate = "";
let lastBuddyInvoiceDate = "";
let lastInvoiceEveDate = "";
let lastWorkAlertSlot = "";
let lastEscalaSync: number | null = null; // fim da última cópia do escala já vista
let lastCheckinSlot = "";
let lastRefeicaoSlot = ""; // "2026-12-02 13:40": lembrete de refeição já conferido // "2026-11-27 manha": pergunta do diário já feita
let lastSemanaSlot = ""; // dia em que o aviso da semana já foi conferido (20:30)
let lastAnsweredRequest = 0; // pedido do botão já respondido ("nada novo" sai uma vez só)

let ticking = false; // uma volta por vez: se a anterior ainda roda, pula esta
let dbPushChecked = false; // start.sh deixa /tmp/db-push-falhou quando recusou mudar as tabelas

// "Já fiz hoje" de cada rotina, guardado no banco (FlowState "scheduler:flags"):
// um deploy na hora de um aviso não manda o aviso de novo. Lido a cada volta
// (a versão nova e a antiga convivem uns segundos durante o deploy).
const FLAGS_KEY = "scheduler:flags";
let flagsJson = "";
async function loadFlags(): Promise<void> {
  const row = await prisma.flowState.findUnique({ where: { key: FLAGS_KEY } });
  if (!row) return;
  const f = row.value as Record<string, unknown>;
  if (f.lastSummaryDate !== undefined) lastSummaryDate = f.lastSummaryDate as typeof lastSummaryDate;
  if (f.lastWeeklyDate !== undefined) lastWeeklyDate = f.lastWeeklyDate as typeof lastWeeklyDate;
  if (f.lastFinanceReminderDate !== undefined) lastFinanceReminderDate = f.lastFinanceReminderDate as typeof lastFinanceReminderDate;
  if (f.lastMonthClosingDate !== undefined) lastMonthClosingDate = f.lastMonthClosingDate as typeof lastMonthClosingDate;
  if (f.lastWishCheckDate !== undefined) lastWishCheckDate = f.lastWishCheckDate as typeof lastWishCheckDate;
  if (f.lastReminderHour !== undefined) lastReminderHour = f.lastReminderHour as typeof lastReminderHour;
  if (f.lastWorkBriefDate !== undefined) lastWorkBriefDate = f.lastWorkBriefDate as typeof lastWorkBriefDate;
  if (f.lastMorningDate !== undefined) lastMorningDate = f.lastMorningDate as typeof lastMorningDate;
  if (f.lastTireDate !== undefined) lastTireDate = f.lastTireDate as typeof lastTireDate;
  if (f.lastSalaryNudgeDate !== undefined) lastSalaryNudgeDate = f.lastSalaryNudgeDate as typeof lastSalaryNudgeDate;
  if (f.lastCreditWarnDate !== undefined) lastCreditWarnDate = f.lastCreditWarnDate as typeof lastCreditWarnDate;
  if (f.lastForecastRollDate !== undefined) lastForecastRollDate = f.lastForecastRollDate as typeof lastForecastRollDate;
  if (f.lastBuddyInvoiceDate !== undefined) lastBuddyInvoiceDate = f.lastBuddyInvoiceDate as typeof lastBuddyInvoiceDate;
  if (f.lastInvoiceEveDate !== undefined) lastInvoiceEveDate = f.lastInvoiceEveDate as typeof lastInvoiceEveDate;
  if (f.lastWorkAlertSlot !== undefined) lastWorkAlertSlot = f.lastWorkAlertSlot as typeof lastWorkAlertSlot;
  if (f.lastEscalaSync !== undefined) lastEscalaSync = f.lastEscalaSync as typeof lastEscalaSync;
  if (f.lastRefeicaoSlot !== undefined) lastRefeicaoSlot = f.lastRefeicaoSlot as typeof lastRefeicaoSlot;
  if (f.lastCheckinSlot !== undefined) lastCheckinSlot = f.lastCheckinSlot as typeof lastCheckinSlot;
  if (f.lastAnsweredRequest !== undefined) lastAnsweredRequest = f.lastAnsweredRequest as typeof lastAnsweredRequest;
  flagsJson = JSON.stringify({ lastSummaryDate, lastWeeklyDate, lastFinanceReminderDate, lastMonthClosingDate, lastWishCheckDate, lastReminderHour, lastWorkBriefDate, lastMorningDate, lastTireDate, lastSalaryNudgeDate, lastCreditWarnDate, lastForecastRollDate, lastBuddyInvoiceDate, lastInvoiceEveDate, lastWorkAlertSlot, lastEscalaSync, lastAnsweredRequest, lastCheckinSlot, lastRefeicaoSlot });
}
async function saveFlags(): Promise<void> {
  const json = JSON.stringify({ lastSummaryDate, lastWeeklyDate, lastFinanceReminderDate, lastMonthClosingDate, lastWishCheckDate, lastReminderHour, lastWorkBriefDate, lastMorningDate, lastTireDate, lastSalaryNudgeDate, lastCreditWarnDate, lastForecastRollDate, lastBuddyInvoiceDate, lastInvoiceEveDate, lastWorkAlertSlot, lastEscalaSync, lastAnsweredRequest, lastCheckinSlot, lastRefeicaoSlot });
  if (json === flagsJson) return;
  const value = JSON.parse(json);
  await prisma.flowState.upsert({ where: { key: FLAGS_KEY }, create: { key: FLAGS_KEY, value }, update: { value } });
  flagsJson = json;
}

export function startScheduler(): void {
  setInterval(async () => {
    if (ticking) return;
    ticking = true;
    try {
      await loadFlags().catch((err) => console.error("[agendador] não leu as marcas do banco", err));
      const config = await prisma.agentConfig.findFirst();
      if (!config) return;

      if (!dbPushChecked && config.ownerPhone) {
        dbPushChecked = true;
        const { existsSync } = await import("node:fs");
        if (existsSync("/tmp/db-push-falhou")) {
          await sendTextWithTyping(config.evolutionUrl, config.evolutionApiKey, config.instanceId, config.ownerPhone,
            "⚠️ *Atualização do banco recusada.* A versão nova queria mudar as tabelas de um jeito que apagaria dados, então eu não mudei. Estou no ar com o banco como estava; peça ao Claude para olhar.", 20, 5).catch(() => {});
        }
      }

      const now = new Date();
      const brtMillis = now.getTime() - (3 * 60 * 60 * 1000);
      const brtDate = new Date(brtMillis);

      const hhmm = `${String(brtDate.getUTCHours()).padStart(2, "0")}:${String(brtDate.getUTCMinutes()).padStart(2, "0")}`;
      const todayDate = brtDate.toISOString().split("T")[0];
      const isSunday = brtDate.getUTCDay() === 0;
      const currentHour = brtDate.getUTCHours();

      const providerOpts: ProviderOptions = {
        aiProvider: config.aiProvider,
        openaiApiKey: config.openaiApiKey,
        openaiModel: config.openaiModel,
        groqApiKey: config.groqApiKey,
        groqModel: config.groqModel,
        openrouterApiKey: config.openrouterApiKey,
        openrouterModel: config.openrouterModel,
      };
      const evolutionConfig = {
        evolutionUrl: config.evolutionUrl,
        evolutionApiKey: config.evolutionApiKey,
        instanceId: config.instanceId,
      };

      // Daily summary
      // Usa lógica `>=` em vez de `===` para evitar pular o minuto se o servidor estiver lento
      if (hhmm >= config.summaryTime && lastSummaryDate !== todayDate) {
        lastSummaryDate = todayDate;
        const groups = await prisma.groupConfig.findMany({ where: { active: true } });
        for (const group of groups) {
          try {
            await generateDailySummary(
              group.groupJid,
              group.groupName,
              group.focus,
              config.ownerName,
              config.ownerRole,
              config.ownerPhone,
              providerOpts,
              evolutionConfig
            );
          } catch (err) {
            console.error(`Erro ao gerar resumo para o grupo ${group.groupName}:`, err);
          }
        }

        // Resumo do SEU dia (gastos, tetos, previsão, VR, o que vence amanhã).
        // Fica salvo na aba "Resumos Diários"; um por dia (confere no banco,
        // então um reinício depois do horário não manda de novo).
        try {
          // Só conta como "já enviado" o resumo feito a partir do horário
          // agendado: um "Gerar Resumo Agora" no meio do dia não pula o da noite.
          const [sh, sm] = config.summaryTime.split(":").map(Number);
          const scheduledUtc = new Date(`${todayDate}T00:00:00Z`);
          scheduledUtc.setUTCHours(sh + 3, sm, 0, 0);
          const already = await prisma.dailySummary.findFirst({ where: { groupJid: "self", date: todayDate, createdAt: { gte: scheduledUtc } } });
          if (!already && config.ownerPhone) {
            const text = await buildDailyDigest();
            await prisma.dailySummary.create({ data: { groupJid: "self", groupName: "Seu dia", date: todayDate, summary: text, sentAt: new Date() } });
            await sendTextWithTyping(
              evolutionConfig.evolutionUrl,
              evolutionConfig.evolutionApiKey,
              evolutionConfig.instanceId,
              config.ownerPhone,
              text,
              20,
              5
            );
            await sendBudgetChart(config); // gráfico dos tetos
          }
        } catch (err) {
          console.error("Erro ao enviar o resumo do dia:", err);
        }
      }

      // Weekly report (Sundays)
      if (isSunday && hhmm >= config.weeklyTime && lastWeeklyDate !== todayDate) {
        lastWeeklyDate = todayDate;
        try {
          await generateWeeklyReport(
            config.ownerName,
            config.ownerRole,
            config.ownerPhone,
            providerOpts,
            evolutionConfig
          );
        } catch (err) {
          console.error(`Erro ao gerar relatório semanal:`, err);
        }
      }

      // Lembretes do CRM do WhatsApp Web ("retornar para fulano às 10h").
      if (config.ownerPhone) {
        try {
          for (const msg of await dueContactReminders())
            await sendTextWithTyping(evolutionConfig.evolutionUrl, evolutionConfig.evolutionApiKey, evolutionConfig.instanceId, config.ownerPhone, msg, 20, 5);
        } catch (err) {
          console.error("Erro nos lembretes de contato:", err);
        }
      }

      // Base de conhecimento: resolvido com resolução vira artigo (2 por minuto).
      try {
        await writePendingKb(2);
      } catch (err) {
        console.error("Erro na base de conhecimento:", err);
      }

      // Grupo do erro dos chamados com texto (Jev, poucos por minuto).
      try {
        await classifyPendingGroups(5);
      } catch (err) {
        console.error("Erro ao agrupar chamados:", err);
      }

      // Trabalho (Central do Atendente): briefing às 08:00 em dia útil e, logo
      // depois de cada atualização do escala (11h e 16h), só as novidades.
      const weekday = brtDate.getUTCDay() >= 1 && brtDate.getUTCDay() <= 5;
      // Janela 08:00–08:59 (se o minuto exato passar com o servidor ocupado, não perde o dia).
      if (weekday && hhmm >= "08:00" && hhmm < "09:00" && lastWorkBriefDate !== todayDate && config.workBriefDate !== todayDate && config.ownerPhone) {
        lastWorkBriefDate = todayDate;
        let sent = false;
        try {
          const msg = await buildWorkBriefing(true);
          if (msg) await sendTextWithTyping(evolutionConfig.evolutionUrl, evolutionConfig.evolutionApiKey, evolutionConfig.instanceId, config.ownerPhone, msg, 20, 5);
          sent = true;
          // Segunda: logo depois, o relatório da semana que passou.
          if (brtDate.getUTCDay() === 1) {
            try {
              const semana = await buildWeeklyWorkReport();
              if (semana) await sendTextWithTyping(evolutionConfig.evolutionUrl, evolutionConfig.evolutionApiKey, evolutionConfig.instanceId, config.ownerPhone, semana, 20, 5);
            } catch (err) {
              console.error("Erro no relatório semanal do trabalho:", err);
            }
          }
          // Só marca o dia depois de enviar: se o ENVIO falhar, tenta de novo no próximo minuto da janela.
          await prisma.agentConfig.update({ where: { id: config.id }, data: { workBriefDate: todayDate } });
        } catch (err) {
          if (!sent) lastWorkBriefDate = "";
          console.error("Erro no briefing do trabalho:", err);
        }
      }
      // Saiu de casa com o ar ligado (a cada 10 min, depois de 30 min fora): avisa uma vez.
      if (hhmm.endsWith("5") && config.ownerPhone) {
        try {
          const aviso = await airconAwayCheck();
          if (aviso) await sendTextWithTyping(evolutionConfig.evolutionUrl, evolutionConfig.evolutionApiKey, evolutionConfig.instanceId, config.ownerPhone, aviso, 10, 2);
        } catch (err) {
          console.error("[ar] aviso de saída falhou:", err);
        }
      }
      // Rodou (a tomada carregou) e não mandou o ODO: lembra às 20h, uma vez por carga.
      // Janela de 30 min (o odoReminder só avisa uma vez por carga): um reinício às 20:00 não perde o dia.
      if (hhmm >= "20:00" && hhmm < "20:30" && config.ownerPhone) {
        try {
          const aviso = await odoReminder();
          if (aviso) await sendTextWithTyping(evolutionConfig.evolutionUrl, evolutionConfig.evolutionApiKey, evolutionConfig.instanceId, config.ownerPhone, aviso, 10, 2);
        } catch (err) {
          console.error("[scooter] lembrete de ODO falhou:", err);
        }
      }
      // Strava (relógio dele): atividades novas de hora em hora, sem avisar (aparecem na aba Corpo).
      if (hhmm.endsWith(":35")) {
        try {
          const r = await stravaSync();
          if (r.novas.length) console.log(`[strava] ${r.novas.length} atividade(s) nova(s)`);
        } catch (err) {
          console.error("[strava] sync falhou:", err);
        }
      }
      // Ar-condicionado (SmartThings): lê o contador de energia de hora em hora;
      // a chave permanente se renova aqui; se ela (ou a colada, de 24 h) venceu, avisa uma vez.
      if (hhmm.endsWith(":05") && config.ownerPhone) {
        try {
          const aviso = await airconTick();
          if (aviso) await sendTextWithTyping(evolutionConfig.evolutionUrl, evolutionConfig.evolutionApiKey, evolutionConfig.instanceId, config.ownerPhone, aviso, 10, 2);
        } catch (err) {
          console.error("[ar] leitura falhou:", err);
        }
      }
      // Reunião do Outlook: aviso no WhatsApp 10 min antes (as escondidas com
      // "ignorar reunião" não avisam). Uma vez por reunião; a agenda vem do cache de 15 min.
      if (config.ownerPhone) {
        try {
          const nowMin = Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
          for (const m of (await outlookMeetings()) ?? []) {
            if (m.allDay || !m.start) continue;
            const falta = Number(m.start.slice(0, 2)) * 60 + Number(m.start.slice(3, 5)) - nowMin;
            const key = `${todayDate} ${m.start} ${m.title}`;
            if (falta < 1 || falta > 10 || meetingWarned.has(key)) continue;
            meetingWarned.add(key);
            // Reunião sobre um chamado/Redmine: junta o resumo dele e como resolveu parecidos.
            const brief = await meetingTicketBrief(m.title).catch(() => "");
            await sendTextWithTyping(evolutionConfig.evolutionUrl, evolutionConfig.evolutionApiKey, evolutionConfig.instanceId, config.ownerPhone, `⏰ Em ${falta} min: *${m.title}* (${m.start}${m.end ? `–${m.end}` : ""})`, 10, 2);
            // Resumo do chamado numa mensagem à parte: segurar e copiar para colar no Teams.
            if (brief) await sendTextWithTyping(evolutionConfig.evolutionUrl, evolutionConfig.evolutionApiKey, evolutionConfig.instanceId, config.ownerPhone, brief.replace(/\*/g, ""), 5, 1);
          }
          // Limpa só os avisos de outros dias (os de hoje seguram a repetição).
          if (meetingWarned.size > 200) for (const k of meetingWarned) if (!k.startsWith(todayDate)) meetingWarned.delete(k);
        } catch (err) {
          console.error("[outlook] aviso de reunião falhou:", err);
        }
      }
      // Alertas logo depois de cada cópia do escala (agendada às 11h/16h ou
      // pedida pelo botão "Atualizar do escala"). Na 1ª volta só memoriza.
      const syncedAt = config.workSyncedAt ? config.workSyncedAt.getTime() : 0;
      const justSynced = lastEscalaSync !== null && syncedAt > lastEscalaSync;
      const requestedAt = config.workSyncRequested ? config.workSyncRequested.getTime() : 0;
      const askedByHim = justSynced && requestedAt > lastAnsweredRequest && syncedAt - requestedAt < 15 * 60_000 && syncedAt >= requestedAt;
      if (askedByHim) lastAnsweredRequest = requestedAt;
      lastEscalaSync = syncedAt;
      const workSlot = justSynced ? `sync ${syncedAt}` : hhmm === "11:10" || hhmm === "16:10" ? `${todayDate} ${hhmm}` : "";
      if (workSlot && lastWorkAlertSlot !== workSlot && config.ownerPhone) {
        lastWorkAlertSlot = workSlot;
        try {
          const fresh = await buildWorkNewAlerts();
          // Alertas que ele definiu ("alerta MNI passar de 5 na semana"…).
          const dele = await checkAlertRules().catch(() => "");
          const juntos = [fresh, dele].filter(Boolean).join("\n\n");
          const msg = juntos || (askedByHim ? "🔄 Escala atualizado. Nada novo nos seus chamados. 👍" : "");
          if (msg) await sendTextWithTyping(evolutionConfig.evolutionUrl, evolutionConfig.evolutionApiKey, evolutionConfig.instanceId, config.ownerPhone, msg, 20, 5);
        } catch (err) {
          console.error("Erro nos alertas do trabalho:", err);
        }
      }

      // Resumo da manhã na Alexa (seg–sex, no horário de "alexa bom dia", padrão 06:50).
      const wd = brtDate.getUTCDay();
      // Até 10 min depois do horário (lastMorningDate segura a repetição): um reinício no minuto exato não perde o dia.
      if (wd >= 1 && wd <= 5 && config.alexaMorning && hhmm >= config.alexaMorning && hhmm < somaMin(config.alexaMorning, 10) && lastMorningDate !== todayDate) {
        lastMorningDate = todayDate;
        try {
          await falarResumoManha();
        } catch (err) {
          console.error("[alexa] resumo da manhã falhou", err);
        }
      }

      // Sábado/domingo 09:00: dia de calibrar os pneus (só se venceu o prazo).
      if ((wd === 6 || wd === 0) && hhmm === "09:00" && lastTireDate !== todayDate) {
        lastTireDate = todayDate;
        try {
          await falarPneus();
        } catch (err) {
          console.error("[alexa] aviso dos pneus falhou", err);
        }
      }

      // Scooter abaixo da metade (30/11, pedido dele): confere às 7:00 e 18:00, avisa uma vez por carga.
      if ((hhmm === "07:00" || hhmm === "18:00") && config.ownerPhone) {
        try {
          const aviso = await avisoMetadeScooter();
          if (aviso) await notifyOwner(config, aviso);
        } catch (err) {
          console.error("[scooter] aviso da metade falhou", err);
        }
      }

      // Lembrete de refeição (02/12): só se ainda não registrou aquela refeição.
      const slotRef = SLOTS.find((x) => x.hhmm === hhmm);
      if (slotRef && lastRefeicaoSlot !== `${todayDate} ${hhmm}` && config.ownerPhone) {
        lastRefeicaoSlot = `${todayDate} ${hhmm}`;
        try {
          const msg = await lembreteRefeicao(slotRef, now);
          if (msg) await notifyOwner(config, msg);
        } catch (err) {
          console.error("[refeição] lembrete falhou", err);
        }
      }

      // Teto da semana fora do VR (04/12, pedido dele): aviso no fim do dia, uma vez por nível.
      if (hhmm === "20:30" && lastSemanaSlot !== todayDate && config.ownerPhone) {
        lastSemanaSlot = todayDate;
        try {
          const msg = await avisoDaSemana(now);
          if (msg) await notifyOwner(config, msg);
        } catch (err) {
          console.error("[semana] aviso falhou", err);
        }
      }

      // Perguntas do diário (27/11, pedido dele): 7:50 como começa, 21:50 como terminou.
      const checkin = hhmm === "07:50" ? "manha" : hhmm === "21:50" ? "noite" : null;
      if (checkin && lastCheckinSlot !== `${todayDate} ${checkin}` && config.ownerPhone) {
        lastCheckinSlot = `${todayDate} ${checkin}`;
        try {
          await notifyOwner(config, await perguntarDiario(checkin, now));
        } catch (err) {
          console.error("[diário] pergunta falhou", err);
        }
      }

      // Dia do salário (18:00): se o previsto venceu e ele ainda não mandou "recebi",
      // pergunta — com o valor real eu refaço a conta do mês (até 3 dias).
      if (hhmm === "18:00" && lastSalaryNudgeDate !== todayDate && config.ownerPhone) {
        lastSalaryNudgeDate = todayDate;
        try {
          const fim = new Date(brtDate.getUTCFullYear(), brtDate.getUTCMonth(), brtDate.getUTCDate(), 23, 59);
          const sal = await prisma.financeEntry.findFirst({
            where: { type: "income", category: "Salário", ...SO_SALARIO, status: "pending", date: { lte: fim, gte: new Date(fim.getTime() - 3 * 86400000) } },
            orderBy: { date: "asc" },
          });
          if (sal) {
            await notifyOwner(config, `💰 Era dia do salário. Já caiu? Me manda *recebi X de salário* (o valor que entrou de verdade) que eu faço o check-up do mês: quanto sobra depois das contas e quanto ainda cabe no cartão.`);
          }
        } catch (err) {
          console.error("[salário] lembrete falhou", err);
        }
      }

      // 03:40: previsões fixas (aluguel, salário, VR, contas, assinaturas) sempre 12 meses à frente.
      if (hhmm === "03:40" && lastForecastRollDate !== todayDate) {
        lastForecastRollDate = todayDate;
        try {
          const r = await rollForecasts();
          if (r.criados) console.log(`[previsões] ${r.criados} mês(es) novo(s) em ${r.series} série(s)`);
        } catch (err) {
          console.error("[previsões] renovação falhou", err);
        }
        await pruneProcessedMessages().catch((err) => console.error("[webhook] limpeza dos ids falhou", err));
        await pruneContactMessages().catch((err) => console.error("[lgpd] limpeza das mensagens dos contatos falhou", err));
      }

      // Saúde: WhatsApp (Evolution) conectado? A cada 5 min.
      if (brtDate.getUTCMinutes() % 5 === 0) {
        await checkWhatsapp(config).catch((err) => console.error("[saúde] checagem falhou", err));
      }

      // Crédito da IA (OpenRouter): confere 3x por dia; abaixo de US$ 2 avisa (1x por dia).
      if ((hhmm === "08:30" || hhmm === "13:30" || hhmm === "19:00") && lastCreditWarnDate !== todayDate && config.ownerPhone) {
        try {
          const aviso = await creditWarning();
          if (aviso) {
            lastCreditWarnDate = todayDate;
            await notifyOwner(config, aviso);
          }
        } catch (err) {
          console.error("[crédito IA] conferência falhou", err);
        }
      }

      // Véspera da fatura (19:30): a Alexa avisa o valor (fora de casa, guarda para o "cheguei").
      if (hhmm === "19:30" && lastInvoiceEveDate !== todayDate) {
        lastInvoiceEveDate = todayDate;
        try {
          const fala = await invoiceEveSpeech();
          if (fala) {
            await alexaFalar(fala);
          }
        } catch (err) {
          console.error("[alexa] véspera da fatura falhou", err);
        }
      }

      // 09:00: aviso das faturas (C6 e Santander) também para o irmão, no dia do vencimento.
      if (hhmm === "09:00" && lastBuddyInvoiceDate !== todayDate) {
        lastBuddyInvoiceDate = todayDate;
        try {
          if (await sendInvoiceBuddyReminder()) console.log("[faturas] aviso enviado ao irmão");
        } catch (err) {
          console.error("[faturas] aviso ao irmão falhou", err);
        }
      }

      // Contas vencendo (09:00): vencidas e as que vencem em até 3 dias, com a
      // fatura do cartão numa linha só. Nada vencendo = nenhuma mensagem.
      if (hhmm === "09:00" && lastFinanceReminderDate !== todayDate && config.ownerPhone) {
        lastFinanceReminderDate = todayDate;
        try {
          const msg = await buildBillsDue("reminder");
          // A Alexa fala só o que vence hoje/amanhã ou já venceu (frase curta).
          try {
            const fala = await billsDueSpeech();
            if (fala) await alexaFalar(fala);
          } catch (err) {
            console.error("[alexa] aviso de contas falhou", err);
          }
          if (msg) {
            await sendTextWithTyping(
              evolutionConfig.evolutionUrl,
              evolutionConfig.evolutionApiKey,
              evolutionConfig.instanceId,
              config.ownerPhone,
              msg,
              20,
              5
            );
          }
        } catch (err) {
          console.error("Erro ao enviar lembrete de contas:", err);
        }
      }

      // Fechamento do mês anterior (todo dia 1º, 09:05)
      if (brtDate.getUTCDate() === 1 && hhmm >= "09:05" && lastMonthClosingDate !== todayDate && config.ownerPhone) {
        lastMonthClosingDate = todayDate;
        try {
          const last = new Date(Date.UTC(brtDate.getUTCFullYear(), brtDate.getUTCMonth() - 1, 1));
          const msg =
            (await buildMonthClosing(last.getUTCFullYear(), last.getUTCMonth())) +
            (await applyMonthResultToReserve(last.getUTCFullYear(), last.getUTCMonth()));
          await sendTextWithTyping(
            evolutionConfig.evolutionUrl,
            evolutionConfig.evolutionApiKey,
            evolutionConfig.instanceId,
            config.ownerPhone,
            msg,
            20,
            5
          );
          await sendMonthChart(config, last.getUTCFullYear(), last.getUTCMonth());
        } catch (err) {
          console.error("Erro ao enviar fechamento do mês:", err);
        }
      }

      // Lista de desejos (09:10): avisa o desejo que passou a caber — no
      // máximo um aviso por item por mês (gravado no próprio item).
      if (hhmm >= "09:10" && lastWishCheckDate !== todayDate && config.ownerPhone) {
        lastWishCheckDate = todayDate;
        try {
          await notifyAffordableWishes(config);
        } catch (err) {
          console.error("Erro ao conferir a lista de desejos:", err);
        }
      }

      // Lembretes pessoais com data/hora: confere a cada ciclo.
      await checkDueReminders(config.ownerPhone, evolutionConfig);

      // Hourly reminders
      if (currentHour !== lastReminderHour) {
        lastReminderHour = currentHour;
        await checkPendingReminders(config.ownerPhone, config.reminderHours, evolutionConfig);
      }
    } catch {
      // scheduler errors are non-fatal
    } finally {
      await saveFlags().catch((err) => console.error("[agendador] não gravou as marcas", err));
      ticking = false;
    }
  }, 60_000);
}
