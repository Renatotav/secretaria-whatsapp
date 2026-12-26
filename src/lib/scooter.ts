import { prisma } from "./prisma";
import { todayBRT } from "./dates";
import { GEMINI_MIDIA } from "./openai";

// Diário da scooter (ANGIE AG11-4, LiFePO4 76,8 V / 30 Ah / 2304 Wh). O dono
// manda pelo WhatsApp a leitura do painel e a energia de cada carga (tomada
// Tapo); daqui sai o consumo real e quando recarregar com folga. Regra fixa,
// sem IA. Objetivo dele: nunca mais ficar sem bateria e empurrar a scooter.
//
//   "scooter 52 km 79v 6 barras"   → leitura do painel
//   "carreguei 1,8 kWh"             → carga (até o verde), com ou sem "com 52 km"
//   "scooter?" / "autonomia"        → situação
//   "calibrei o pneu 34 36"         → calibragem (aviso a cada 7 dias)
//   "... ontem" / "... dia 24"      → mesma coisa, com a data dita
//   "scooter foi ontem"             → muda a data da última leitura (foto mandada depois)

const BATTERY_WH = 2304;
/** Energia que dá para usar com segurança (o BMS corta antes do zero). */
const USABLE = 0.85;
/** Perda do carregador: a tomada mede mais do que entra na bateria. */
export const CHARGER_EFF = 0.88;
/** Autonomia de verdade no uso dele (30/11/2026: "coloca então autonomia 60 km"; a conta dá ~75 até zerar). */
export const AUTONOMIA_KM = 60;
/** Avisar quando sobrar menos da metade (pedido dele, 30/11). */
const SAFE_FRACTION = 0.5;
/** Calibrar os pneus de quanto em quanto tempo (pedido dele). */
/** Calibra no fim de semana (pedido dele): só lembra no sábado/domingo, com pelo menos estes dias desde a última. */
const TIRE_MIN_DAYS = 5;
const ddmm = (d: Date) => `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}`;

/** Dia da próxima calibragem: o primeiro sábado com pelo menos TIRE_MIN_DAYS desde a última (ou hoje, se já é fim de semana e passou o prazo). */
export function tireSchedule(lastAt: Date | null): { due: boolean; next: Date } {
  const today = todayBRT();
  const weekend = today.getDay() === 6 || today.getDay() === 0;
  const lastDay = lastAt ? new Date(lastAt.getTime() - 3 * 3600_000) : null;
  const last = lastDay ? new Date(lastDay.getUTCFullYear(), lastDay.getUTCMonth(), lastDay.getUTCDate(), 12) : null;
  const days = last ? Math.round((today.getTime() - last.getTime()) / 86_400_000) : Infinity;
  if (weekend && days >= TIRE_MIN_DAYS) return { due: true, next: today };
  const next = new Date(Math.max(today.getTime(), last ? last.getTime() + TIRE_MIN_DAYS * 86_400_000 : 0));
  while (next.getDay() !== 6) next.setDate(next.getDate() + 1);
  return { due: false, next };
}
/** Pressão certa dos pneus (pedido dele, 19/10/2026): dianteiro / traseiro. */
// 27/10/2026: a bomba dele marca 30, não 29.
export const TIRE_PSI = { front: 30, rear: 33 };

const NUM = "(\\d+(?:[.,]\\d+)?)";
const num = (s: string) => Number(s.replace(",", "."));
const fmt = (n: number, d = 0) => n.toLocaleString("pt-BR", { maximumFractionDigits: d, minimumFractionDigits: 0 });

// Fala de dinheiro é do financeiro ("paguei 120 no pneu da scooter").
const MONEY_RE = /r\$|\breais\b|\b(comprei|paguei|gastei|custou|pix)\b/i;
const VEHICLE_RE = /\b(scooter|moto|patinete|odo|od[oô]metro)\b/i;
const READING_START_RE = /^\s*(?:a\s+)?(?:scooter|moto|odo|od[oô]metro)\b/i;
const CHARGE_RE = /\b(carreguei|recarreguei|carga|carregou|carregando)\b/i;
const STATUS_RE = /^\s*(?:(?:como\s+(?:est[aá]|t[aá])\s+(?:a\s+)?)?(?:scooter|moto)|autonomia(?:\s+da\s+(?:scooter|moto))?|quanto\s+(?:ainda\s+)?(?:d[aá]|tenho)\s+(?:pra|para)\s+rodar)\s*\??\s*$/i;

function readingFrom(text: string) {
  const km = text.match(new RegExp(`${NUM}\\s*km\\b`, "i")) ?? text.match(new RegExp(`\\bodo(?:metro)?\\s*:?\\s*${NUM}`, "i"));
  const volts = text.match(new RegExp(`${NUM}\\s*v\\b`, "i"));
  const bars = text.match(/\b([0-6])\s*(?:\/\s*6|barras?|pauzinhos?|tracinhos?)\b/i);
  return {
    odo: km ? num(km[1]) : null,
    volts: volts && num(volts[1]) >= 50 && num(volts[1]) <= 95 ? num(volts[1]) : null,
    bars: bars ? Number(bars[1]) : null,
  };
}

// "ontem", "anteontem", "dia 24", "dia 24/10" → meio-dia desse dia (horário de Brasília).
const DAY_RE = /\b(anteontem|ontem|dia\s+(\d{1,2})(?:\/(\d{1,2}))?|(domingo|segunda|ter[cç]a|quarta|quinta|sexta|s[aá]bado)(?:-feira)?)\b/i;
const SEMANA = ["domingo", "segunda", "terca", "quarta", "quinta", "sexta", "sabado"];
export function dayFrom(t: string): Date | null {
  const m = t.match(DAY_RE);
  if (!m) return null;
  const d = todayBRT();
  if (/^anteontem$/i.test(m[1])) d.setDate(d.getDate() - 2);
  else if (/^ontem$/i.test(m[1])) d.setDate(d.getDate() - 1);
  // "sexta" = a última sexta antes de hoje (1 a 7 dias atrás; 14/12/2026).
  else if (m[4]) d.setDate(d.getDate() - (((d.getDay() - SEMANA.indexOf(m[4].toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, ""))) + 6) % 7) - 1);
  else {
    const day = Number(m[2]), month = m[3] ? Number(m[3]) - 1 : d.getMonth();
    if (day < 1 || day > 31 || month > 11) return null;
    const x = new Date(d.getFullYear(), month, day, 12);
    // Dia no futuro = do mês (ou ano) passado: "dia 30" dito em 02/11 é 30/10.
    if (x > d) m[3] ? x.setFullYear(x.getFullYear() - 1) : x.setMonth(x.getMonth() - 1);
    return new Date(x.getTime() + 3 * 3_600_000);
  }
  return new Date(d.getTime() + 3 * 3_600_000);
}

/** Comando da scooter, ou null se a mensagem não é sobre ela. */
export async function applyScooterCommand(text: string): Promise<string | null> {
  // "registra 120 km na scooter" = "scooter 120 km".
  const t = text.trim().replace(/[.!]+$/, "").replace(/^\s*(?:registra|anota|lan[cç]a|marca)\s+(.+?)\s+(?:na|da|pra|para\s+a)\s+(scooter|moto)\s*$/i, "scooter $1")
    // Só "178 km" (02/12: a resposta ao "manda em texto" virou diário): o único km que ele manda é o da scooter.
    .replace(/^\s*(\d{1,5}(?:[.,]\d)?)\s*km\s*$/i, "scooter $1 km");
  if (!t || t.length > 200 || (MONEY_RE.test(t) && !/^\s*tarifa\b/i.test(t))) return null;

  if (STATUS_RE.test(t)) return scooterStatus();

  // Tomada pelo WhatsApp: o vigia do servidor busca o comando e executa (uns 10 s).
  const plug = t.match(/^\s*(liga|ligar|desliga|desligar)\s+(?:a\s+)?tomada\b/i);
  const plugStatus = /^\s*(?:(?:a|e a)\s+)?tomada\s*\??\s*$|^\s*como\s+est[aá]\s+a\s+tomada\s*\??\s*$/i.test(t);
  if (plug || plugStatus) {
    const cmd = plugStatus ? "status" : /^lig/i.test(plug![1]) ? "on" : "off";
    const cfg = await prisma.agentConfig.findFirst({ select: { id: true } });
    if (!cfg) return null;
    await prisma.agentConfig.update({ where: { id: cfg.id }, data: { plugCommand: `${cmd}|${Date.now()}` } });
    return cmd === "status" ? "🔌 Vou olhar a tomada… (uns 10 s)" : `🔌 Ok, ${cmd === "on" ? "ligando" : "desligando"} a tomada… (uns 10 s)`;
  }

  // "tarifa da luz 0,92": R$/kWh para o custo das cargas.
  const tarifa = t.match(/^\s*tarifa\s+(?:da\s+)?(?:luz|energia)\s*:?\s*(?:r\$\s*)?(\d+[.,]\d+)\s*$/i);
  if (tarifa) {
    const v = num(tarifa[1]);
    if (!(v > 0.2 && v < 3)) return "⚡ Essa tarifa parece fora do normal (costuma ficar entre R$ 0,70 e R$ 1,20 por kWh). Manda de novo, ex: *tarifa da luz 0,92*.";
    const cfg = await prisma.agentConfig.findFirst({ select: { id: true } });
    if (cfg) await prisma.agentConfig.update({ where: { id: cfg.id }, data: { kwhPrice: v } });
    return `⚡ Tarifa anotada: R$ ${fmt(v, 2)} por kWh. Uso nas contas da scooter.\n\n${await scooterStatus()}`;
  }

  // "calibrei o pneu 34 36" / "calibrei os pneus" / "calibrei ontem" (dianteiro, traseiro).
  if (/\bcalibr(?:ei|ado|ados|ou|ar)\b/i.test(t) && (/\bpneus?\b/i.test(t) || DAY_RE.test(t) || /^\s*calibrei\s*$/i.test(t))) {
    const quando = dayFrom(t);
    const psi = [...t.replace(DAY_RE, " ").matchAll(/\b(\d{2})(?:[.,]\d)?\s*(?:psi|lb|libras)?\b/gi)].map((m) => Number(m[1])).filter((n) => n >= 20 && n <= 50);
    // Sem números ("calibrei os pneus"): é a pressão certa (TIRE_PSI).
    const front = psi[0] ?? TIRE_PSI.front;
    const rear = psi[1] ?? (psi[0] != null ? psi[0] : TIRE_PSI.rear);
    const at = quando ?? new Date();
    await prisma.scooterLog.create({ data: { kind: "pneu", at, psiFront: front, psiRear: rear, note: t.slice(0, 200) } });
    const when = `sábado ${ddmm(tireSchedule(at).next)}`;
    const off = front !== TIRE_PSI.front || rear !== TIRE_PSI.rear ? `\n⚠️ O certo é ${TIRE_PSI.front} PSI na frente e ${TIRE_PSI.rear} PSI atrás.` : "";
    return `🛞 Calibragem anotada${quando ? ` em ${ddmm(new Date(quando.getTime() - 3 * 3_600_000))}` : ""}: ${fmt(front)} PSI dianteiro / ${fmt(rear)} PSI traseiro.${off} Te lembro de calibrar de novo em ${when}.`;
  }

  // "scooter desfazer": apaga o último registro. "scooter corrigir 43 km": troca o ODO dele.
  if (/^\s*(?:scooter|moto)\s+(?:desfazer|apagar\s+(?:o\s+)?[uú]ltimo)\s*$/i.test(t)) {
    const last = await prisma.scooterLog.findFirst({ orderBy: { at: "desc" } });
    if (!last) return "🛵 Não há registro da scooter para desfazer.";
    await prisma.scooterLog.delete({ where: { id: last.id } });
    return `↩️ Apaguei o último registro da scooter (${last.kind === "carga" ? "carga" : last.kind === "pneu" ? "calibragem" : "leitura"} de ${last.at.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" })}).`;
  }
  // "scooter foi ontem" / "a leitura foi dia 24": a foto/vídeo era de outro dia.
  const moveu = t.match(/^\s*(?:a\s+)?(?:scooter|moto|leitura|odo|foto|v[ií]deo)\s+(?:foi|era|[eé])\s+(?:de\s+)?(.+)$/i);
  if (moveu && dayFrom(moveu[1])) {
    const last = await prisma.scooterLog.findFirst({ where: { kind: "leitura" }, orderBy: { createdAt: "desc" } });
    if (!last) return "🛵 Não há leitura da scooter para mudar a data.";
    const at = new Date(dayFrom(moveu[1])!.getTime() + 8 * 3_600_000); // 20h desse dia: é o uso do dia
    await prisma.scooterLog.update({ where: { id: last.id }, data: { at } });
    return `📅 A última leitura${last.odo != null ? ` (${fmt(last.odo, 1)} km)` : ""} agora é de ${ddmm(new Date(at.getTime() - 3 * 3_600_000))}.\n\n${await scooterStatus(true)}`;
  }

  const fix = t.match(new RegExp(`^\\s*(?:scooter|moto)\\s+corrigir\\s+${NUM}\\s*km\\s*$`, "i"));
  if (fix) {
    const last = await prisma.scooterLog.findFirst({ where: { odo: { not: null } }, orderBy: { at: "desc" } });
    if (!last) return "🛵 Não há leitura com ODO para corrigir.";
    await prisma.scooterLog.update({ where: { id: last.id }, data: { odo: num(fix[1]) } });
    return `✏️ Corrigido: o último ODO agora é ${fmt(num(fix[1]), 1)} km.\n\n${await scooterStatus(true)}`;
  }

  const kwh = t.match(new RegExp(`${NUM}\\s*kwh\\b`, "i"));
  if (kwh || (CHARGE_RE.test(t) && VEHICLE_RE.test(t))) {
    const r = readingFrom(t.replace(new RegExp(`${NUM}\\s*kwh\\b`, "i"), " "));
    const hours = t.match(new RegExp(`${NUM}\\s*(?:h\\b|horas?)`, "i"));
    const energy = kwh ? num(kwh[1]) : null;
    if (energy !== null && (energy <= 0 || energy > 4)) return "🛵 Esse valor de kWh parece errado (uma carga cheia fica perto de 2,6 kWh na tomada). Manda de novo, ex: *carreguei 1,8 kWh*.";
    return recordCharge({ kwh: energy, odo: r.odo, hours: hours ? num(hours[1]) : null, note: t.slice(0, 200) });
  }

  if (READING_START_RE.test(t)) {
    const r = readingFrom(t);
    if (r.odo === null && r.volts === null && r.bars === null) return null;
    const prev = await lastOdo();
    if (r.odo !== null && prev !== null && r.odo < prev) {
      return `🛵 O ODO ${fmt(r.odo, 1)} km é menor que o último que você mandou (${fmt(prev, 1)} km). Confere o número? Se o anterior estava errado, responda *scooter corrigir ${fmt(r.odo, 1)} km*.`;
    }
    const quando = dayFrom(t);
    await prisma.scooterLog.create({ data: { kind: "leitura", ...(quando ? { at: new Date(quando.getTime() + 8 * 3_600_000) } : {}), odo: r.odo, volts: r.volts, bars: r.bars, note: t.slice(0, 200) } });
    const parts = [r.odo !== null && `${fmt(r.odo, 1)} km`, r.volts !== null && `${fmt(r.volts, 1)} V`, r.bars !== null && `${r.bars}/6 barras`].filter(Boolean);
    return `🛵 Anotado: ${parts.join(" · ")}.\n\n${await scooterStatus(true)}`;
  }

  return null;
}

/**
 * Grava uma carga. Se já há uma carga nas últimas 12 h (ex: a tomada mandou o
 * kWh e depois ele digitou o ODO, ou o contrário), completa essa em vez de
 * criar outra — assim não conta a mesma carga duas vezes.
 */
export async function recordCharge(c: { kwh: number | null; odo?: number | null; hours?: number | null; note: string; at?: Date }): Promise<string> {
  const recent = await prisma.scooterLog.findFirst({ where: { kind: "carga", at: { gte: new Date(Date.now() - 12 * 3_600_000) } }, orderBy: { at: "desc" } });
  let odo = c.odo ?? null;
  let usedLast = false;
  if (odo === null && !recent?.odo) {
    odo = await lastOdo();
    usedLast = odo !== null;
  }
  const saved = recent
    ? await prisma.scooterLog.update({
        where: { id: recent.id },
        data: {
          kwh: c.kwh ?? recent.kwh,
          odo: c.odo ?? recent.odo ?? odo,
          hours: c.hours ?? recent.hours,
          note: `${recent.note} | ${c.note}`.slice(0, 400),
        },
      })
    : await prisma.scooterLog.create({ data: { kind: "carga", at: c.at ?? new Date(), odo, kwh: c.kwh, hours: c.hours ?? null, note: c.note } });
  const price = (await prisma.agentConfig.findFirst({ select: { kwhPrice: true } }))?.kwhPrice ?? 0.95;
  const head = `🔌 Carga ${recent ? "atualizada" : "anotada"}${saved.kwh != null ? `: ${fmt(saved.kwh, 2)} kWh (R$ ${fmt(saved.kwh * price, 2)})` : ""}${saved.hours != null ? ` em ${fmt(saved.hours, 1)} h` : ""}${saved.odo != null ? ` com ${fmt(saved.odo, 1)} km` : ""}.`;
  const tips = [
    saved.kwh == null && "💡 Quando puder, manda o kWh que a tomada mostrou (ex: *carreguei 1,8 kWh*) — é com ele que eu calculo o consumo real.",
    saved.odo == null && "💡 Me manda o ODO de agora (ex: *scooter 43 km*) para eu contar os km desde esta carga.",
    usedLast && `💡 Usei o último ODO que você mandou (${fmt(odo!, 1)} km). Se rodou depois disso, responda *scooter corrigir X km*.`,
  ].filter(Boolean);
  // Régua: compara a energia da carga com os km desde a carga anterior.
  let regua = "";
  if (saved.kwh != null) {
    const cargas = await prisma.scooterLog.findMany({ where: { kind: "carga" }, orderBy: { at: "asc" } });
    const i = cargas.findIndex((x) => x.id === saved.id), prev = i > 0 ? cargas[i - 1] : null;
    const cal = calibrarParada(cargas);
    const ciclos = cargas.slice(1).flatMap((b, j) => (b.kwh && b.odo != null && cargas[j].odo != null && b.odo > cargas[j].odo! ? [{ km: b.odo - cargas[j].odo!, kwh: b.kwh }] : []));
    const whKm = cal && cal.whKm > 0 ? cal.whKm : ciclos.length ? (ciclos.reduce((t, c) => t + c.kwh, 0) * 1000) / ciclos.reduce((t, c) => t + c.km, 0) : 0;
    regua = linhaReguaCarga(saved.kwh, whKm, prev?.odo != null && saved.odo != null ? saved.odo - prev.odo : null, prev ? (saved.at.getTime() - prev.at.getTime()) / 86_400_000 : 0);
  }
  return `${head}${regua ? `\n${regua}` : ""}${tips.length ? `\n${tips.join("\n")}` : ""}\n\n${await scooterStatus(true)}`;
}

/**
 * Régua da carga (26/12/2026, pedido dele): a energia que a tomada mediu, em km de uso
 * (Wh/km na tomada), comparada com os km que o ODO diz desde a carga anterior. A parte
 * "a mais" é o gasto parada (ou km sem anotar): é o que ajuda a separar os dois na conta.
 */
export function linhaReguaCarga(kwh: number, whKmTomada: number, kmRodados: number | null, dias: number): string {
  if (!(whKmTomada > 0)) return "";
  const km = (kwh * 1000) / whKmTomada;
  const base = `📏 Essa carga equivale a ~${fmt(km, 0)} km de uso (${fmt(whKmTomada, 0)} Wh/km na tomada)`;
  if (kmRodados == null || kmRodados < 0) return `${base}.`;
  const sobra = km - kmRodados;
  if (sobra < -Math.max(3, kmRodados * 0.15))
    return `${base}, mas o ODO diz ${fmt(kmRodados, 0)} km: entrou menos energia que o normal. Confere se o ODO está certo ou se a carga terminou cedo.`;
  const porDia = dias > 0 ? (Math.max(0, sobra) * whKmTomada) / dias : 0;
  return `${base}; o ODO diz ${fmt(kmRodados, 0)} km em ${fmt(dias, 0)} dia(s). ${sobra > Math.max(3, kmRodados * 0.15) ? `Os ~${fmt(sobra, 0)} km a mais foram gasto parada (~${fmt(porDia, 0)} Wh/dia) ou km sem anotar.` : "Bateu com o que rodou."}`;
}

async function lastOdo(): Promise<number | null> {
  const l = await prisma.scooterLog.findFirst({ where: { odo: { not: null } }, orderBy: { at: "desc" } });
  return l?.odo ?? null;
}

/** Consumo e autonomia com o que já foi registrado. */
/**
 * Dias de trabalho de scooter para a conta "economia vs Uber" (05/11/2026): cada dia vale
 * uma corrida inteira de Uber, e um intervalo entre leituras só conta os dias que os km
 * cobrem (1 km em 2 dias = nenhum). A ida e volta é a mediana dos dias úteis com leitura
 * no dia seguinte (padrão 6 km enquanto não houver 3 desses).
 */
export function diasDeScooter(leituras: { at: Date; odo: number }[], mesAtual: string) {
  const diaBrt = (d: Date) => new Date(d.getTime() - 3 * 3600_000).toISOString().slice(0, 10);
  const meio = (d: Date) => new Date(`${diaBrt(d)}T12:00:00Z`);
  const trechos: { km: number; uteis: number; mes: boolean }[] = [];
  const umDia: number[] = [];
  for (let i = 1; i < leituras.length; i++) {
    const km = leituras[i].odo - leituras[i - 1].odo;
    if (km <= 0) continue;
    let uteis = 0;
    for (const d = meio(leituras[i - 1].at); d < meio(leituras[i].at); ) {
      d.setUTCDate(d.getUTCDate() + 1);
      if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) uteis++;
    }
    trechos.push({ km, uteis, mes: diaBrt(leituras[i].at).slice(0, 7) === mesAtual });
    const dow = meio(leituras[i - 1].at).getUTCDay();
    // Leitura num dia útil e a seguinte no dia útil seguinte: esse km é um dia de ida e volta.
    if (dow >= 1 && dow <= 4 && (meio(leituras[i].at).getTime() - meio(leituras[i - 1].at).getTime()) / 86_400_000 === 1) umDia.push(km);
  }
  umDia.sort((a, b) => a - b);
  const kmIdaVolta = umDia.length >= 3 ? umDia[Math.floor(umDia.length / 2)] : 6;
  let dias = 0, diasMes = 0, kmTotal = 0, kmMes = 0;
  for (const t of trechos) {
    // Rodada no mesmo dia ou no fim de semana conta 1 dia, se os km derem.
    const n = Math.min(Math.max(1, t.uteis), Math.round(t.km / kmIdaVolta));
    dias += n;
    kmTotal += t.km;
    if (t.mes) { diasMes += n; kmMes += t.km; }
  }
  return { kmIdaVolta, dias, diasMes, kmTotal, kmMes };
}

type Ciclo = { km: number; dias: number; kwh: number };
/** Mínimos quadrados de kWh = km × porKm + dias × porDia (sem constante). */
function ajusta(ciclos: Ciclo[]): { porKm: number; porDia: number } | null {
  let kk = 0, kd = 0, dd = 0, ke = 0, de = 0;
  for (const c of ciclos) { kk += c.km * c.km; kd += c.km * c.dias; dd += c.dias * c.dias; ke += c.km * c.kwh; de += c.dias * c.kwh; }
  const det = kk * dd - kd * kd;
  return Math.abs(det) < 1e-9 ? null : { porKm: (ke * dd - kd * de) / det, porDia: (kk * de - kd * ke) / det };
}

/**
 * Gasto de rodar × gasto parada (08/11/2026): cada carga repõe km × X + dias × Y
 * (alarme e segurança ficam ligados). Não exige semana parada: basta a rotina
 * variar um pouco. "Pronto" = 6+ ciclos, erro de no máximo 6% em cada um e
 * números estáveis: tirar qualquer uma das cargas muda X em até 15% e Y em até
 * 25%, e as que sobram ainda têm intervalos 3+ dias diferentes.
 */
export function calibrarParada(cargas: { at: Date; kwh: number | null; odo: number | null }[]) {
  const ciclos: Ciclo[] = [];
  for (let i = 1; i < cargas.length; i++) {
    const a = cargas[i - 1], b = cargas[i];
    if (a.odo == null || b.odo == null || !b.kwh || b.odo <= a.odo) continue;
    ciclos.push({ km: b.odo - a.odo, dias: (b.at.getTime() - a.at.getTime()) / 86_400_000, kwh: b.kwh });
  }
  if (ciclos.length < 3) return null;
  const f = ajusta(ciclos);
  if (!f) return null;
  const erroMax = Math.max(...ciclos.map((c) => Math.abs(c.km * f.porKm + c.dias * f.porDia - c.kwh) / c.kwh));
  // Tirando qualquer carga, as outras ainda precisam variar 3+ dias de intervalo: com todas
  // iguais, Y sai certo só por sorte.
  const estavel = ciclos.length >= 4 && ciclos.every((_, i) => {
    const resto = ciclos.filter((__, j) => j !== i);
    const g = ajusta(resto);
    return !!g && Math.max(...resto.map((c) => c.dias)) - Math.min(...resto.map((c) => c.dias)) >= 3 && Math.abs(g.porKm - f.porKm) <= Math.abs(f.porKm) * 0.15 && Math.abs(g.porDia - f.porDia) <= Math.max(Math.abs(f.porDia), 0.02) * 0.25;
  });
  const pronto = ciclos.length >= 6 && estavel && erroMax <= 0.06 && f.porKm > 0 && f.porDia >= 0;
  return { whKm: f.porKm * 1000, whDia: f.porDia * 1000, erroMax, ciclos: ciclos.length, estavel, pronto };
}

/** Uma linha para a mensagem da carga e para o painel. */
export function linhaCalibracao(c: ReturnType<typeof calibrarParada>): string {
  if (!c) return "";
  const falta = [c.ciclos < 6 ? `falta ${6 - c.ciclos} carga(s)` : "", !c.estavel ? "falta mais uma carga com intervalo diferente das outras" : "", c.erroMax > 0.06 ? "erro acima de 6%" : ""].filter(Boolean).join("; ");
  return `🔬 Gasto parada × rodando (${c.ciclos} cargas): ~${fmt(c.whKm)} Wh/km rodando + ~${fmt(c.whDia)} Wh/dia parada, erro até ${fmt(c.erroMax * 100)}%. ${
    c.pronto ? "Confirmado: já dá para usar na conta da bateria." : `Ainda calibrando${falta ? ` (${falta})` : ""}. Mande o ODO no dia da carga.`}`;
}

export async function scooterNumbers() {
  const logs = await prisma.scooterLog.findMany({ orderBy: { at: "asc" } });
  if (!logs.length) return null;
  const charges = logs.filter((l) => l.kind === "carga");
  // Ciclo = de uma carga (até o verde) à seguinte: a energia da 2ª repõe o que os km gastaram.
  const cycles: { km: number; whKm: number }[] = [];
  for (let i = 1; i < charges.length; i++) {
    const a = charges[i - 1], b = charges[i];
    if (a.odo === null || b.odo === null || b.kwh === null) continue;
    const km = b.odo - a.odo;
    if (km >= 5) cycles.push({ km, whKm: (b.kwh * 1000 * CHARGER_EFF) / km });
  }
  const recent = cycles.slice(-4);
  // Com 3+ cargas, a conta que separa km de gasto parada (01/12: a média simples dava ~44 Wh/km, o real ~32 na tomada).
  const calib = calibrarParada(charges);
  const whKm = calib && calib.whKm > 0 ? calib.whKm * CHARGER_EFF : recent.length ? recent.reduce((s, c) => s + c.whKm * c.km, 0) / recent.reduce((s, c) => s + c.km, 0) : null;
  const rangeKm = AUTONOMIA_KM;
  const lastCharge = charges.at(-1) ?? null;
  const odoNow = [...logs].reverse().find((l) => l.odo !== null)?.odo ?? null;
  const kmSince = lastCharge?.odo != null && odoNow !== null ? Math.max(0, odoNow - lastCharge.odo) : null;
  // Parada também gasta (~43 Wh/dia em 30/11): vira "km" gastos sem rodar, pela conta das cargas.

  const kmParada = calib && calib.whKm > 0 && lastCharge ? ((Date.now() - lastCharge.at.getTime()) / 86_400_000) * (calib.whDia / calib.whKm) : 0;
  // Folga até a metade da bateria (quem lê faz safeKm - kmSince): já desconta o que gastou parada.
  const safeKm = rangeKm * SAFE_FRACTION - kmParada;
  const bateriaPct = kmSince != null ? Math.max(0, Math.min(1, 1 - (kmSince + kmParada) / rangeKm)) : null;
  const daysSince = lastCharge ? Math.floor((Date.now() - lastCharge.at.getTime()) / 86_400_000) : null;
  const lastReading = [...logs].reverse().find((l) => l.kind === "leitura") ?? null;
  const lastTire = [...logs].reverse().find((l) => l.kind === "pneu") ?? null;
  const tireDays = lastTire ? Math.floor((Date.now() - lastTire.at.getTime()) / 86_400_000) : null;
  const tire = tireSchedule(lastTire?.at ?? null);
  const price = (await prisma.agentConfig.findFirst({ select: { kwhPrice: true } }))?.kwhPrice ?? 0.95;
  const inicioMes = new Date(Date.now() - 3 * 3600_000);
  const mesKwh = charges
    .filter((c) => c.kwh != null && new Date(c.at.getTime() - 3 * 3600_000).getUTCMonth() === inicioMes.getUTCMonth() && new Date(c.at.getTime() - 3 * 3600_000).getUTCFullYear() === inicioMes.getUTCFullYear())
    .reduce((s, c) => s + (c.kwh ?? 0), 0);
  // Custo por km pelo que a TOMADA mediu (é o que aparece na conta de luz).
  const custoKm = whKm ? (whKm / CHARGER_EFF / 1000) * price : null;
  return { whKm, rangeKm, safeKm, bateriaPct, kmParada, measured: recent.length, kmSince, daysSince, odoNow, lastCharge, lastReading, lastTire, tireDays, tireDue: tire.due, tireNext: tire.next, price, mesKwh, custoKm };
}

export async function scooterStatus(short = false): Promise<string> {
  const n = await scooterNumbers();
  if (!n) return "🛵 Ainda não tenho registros da scooter. Manda a leitura do painel (ex: *scooter 43 km 79v 6 barras*) e, quando carregar, *carreguei 1,8 kWh*.";
  const lines: string[] = [];
  if (n.kmSince !== null) {
    const left = n.safeKm - n.kmSince;
    const icon = left <= 0 ? "🔴" : left <= 8 ? "🟡" : "🟢";
    lines.push(
      left <= 0
        ? `${icon} *Bateria abaixo da metade* (~${fmt((n.bateriaPct ?? 0) * 100)}%): ${fmt(n.kmSince)} km desde a carga. Carregue hoje.`
        : `${icon} Bateria ~${fmt((n.bateriaPct ?? 1) * 100)}% · ${fmt(n.kmSince)} km desde a carga · folga de ${fmt(left)} km até a metade.`
    );
  } else if (!n.lastCharge) {
    lines.push("🔌 Ainda sem carga registrada: na próxima, manda *carreguei X kWh* (com o ODO, se lembrar).");
  }
  if (n.daysSince !== null && n.daysSince >= 7) lines.push(`📅 Faz ${n.daysSince} dias da última carga.`);
  if (n.lastTire) lines.push(tireLine(n.lastTire, n.tireDays ?? 0, n.tireDue, n.tireNext));
  if (!short) {
    lines.push(
      n.whKm
        ? `⚡ Autonomia: ~${fmt(n.rangeKm)} km com a bateria cheia (no seu uso). Parada, ela gasta um pouco por dia, e isso já entra na folga.`
        : `⚡ Autonomia: ~${fmt(n.rangeKm)} km com a bateria cheia (no seu uso).`
    );
    if (n.custoKm) {
      lines.push(`💰 Custo: R$ ${fmt(n.custoKm * 100, 2)} a cada 100 km · este mês R$ ${fmt(n.mesKwh * n.price, 2)} (${fmt(n.mesKwh, 2)} kWh, já entra na conta de luz) · tarifa R$ ${fmt(n.price, 2)}/kWh`);
    }
    if (n.lastReading) {
      const r = n.lastReading;
      const bits = [r.odo != null && `${fmt(r.odo, 1)} km`, r.volts != null && `${fmt(r.volts, 1)} V`, r.bars != null && `${r.bars}/6`].filter(Boolean);
      lines.push(`📟 Última leitura: ${bits.join(" · ")} (${r.at.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" })}).`);
    }
  } else if (!n.whKm) {
    lines.push(`(margem calculada com ~${fmt(n.rangeKm)} km de autonomia)`);
  }
  return `🛵 *Scooter*\n${lines.join("\n")}`;
}

/** Linha do resumo do dia (só quando já há registros e algo a dizer). */
function tireLine(t: { at: Date; psiFront: number | null; psiRear: number | null }, days: number, due: boolean, next: Date): string {
  const d = t.at.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit" });
  const psi = t.psiFront != null ? ` (${fmt(t.psiFront)} diant. / ${fmt(t.psiRear ?? t.psiFront)} tras. PSI)` : "";
  return due
    ? `🛞 *Calibre os pneus hoje* (${TIRE_PSI.front} frente / ${TIRE_PSI.rear} atrás): a última foi em ${d}${psi}, há ${days} dias.`
    : `🛞 Pneus calibrados em ${d}${psi} · próxima no sábado ${ddmm(next)} (${TIRE_PSI.front}/${TIRE_PSI.rear} PSI).`;
}

export async function scooterDigestLine(): Promise<string> {
  const n = await scooterNumbers().catch(() => null);
  if (!n) return "";
  const tireDue = n.lastTire && n.tireDue ? tireLine(n.lastTire, n.tireDays ?? 0, true, n.tireNext) : "";
  if (n.kmSince === null && (n.daysSince ?? 0) < 7) return tireDue;
  const parts: string[] = [];
  if (n.kmSince !== null) {
    const left = n.safeKm - n.kmSince;
    parts.push(left <= 0 ? `🔴 recarregue hoje (${fmt(n.kmSince)} km desde a carga)` : `${left <= 8 ? "🟡" : "🟢"} folga de ~${fmt(left)} km (${fmt(n.kmSince)} km desde a carga)`);
  }
  if (n.daysSince !== null && n.daysSince >= 7) parts.push(`${n.daysSince} dias da última carga`);
  return `🛵 Scooter: ${parts.join(" · ")}${tireDue ? `\n${tireDue}` : ""}`;
}

/**
 * Vídeo do painel (inicialização): o ODO aparece por poucos segundos, por isso
 * vídeo e não foto. O Gemini assiste ao vídeo inteiro e devolve os números.
 */
export async function readScooterVideo(base64: string, mimetype: string, caption = ""): Promise<string> {
  const config = await prisma.agentConfig.findFirst({ select: { openrouterApiKey: true } });
  if (!config?.openrouterApiKey) return "⚠️ Sem chave do OpenRouter para ler o vídeo. Manda em texto: *scooter 50 km 79v 6 barras*.";
  const prompt =
    "Vídeo do painel de uma scooter elétrica ANGIE (sistema 72 V, bateria LiFePO4) sendo ligada. Na sequência de inicialização aparece primeiro \"72V\" " +
    "(nominal, IGNORE), depois o ODO (km total, número inteiro de 5 dígitos com zeros à esquerda; leia todos os dígitos, um por um, inclusive o primeiro diferente de zero — o caractere GRANDE no meio é a marcha \"P\" (estacionado; parece um 2) ou a velocidade: NÃO junte com o ODO) por alguns segundos, e então a tela normal com a tensão real (ex: 79.5V), a velocidade e o " +
    "indicador de bateria com até 6 barras. Leia: o ODO, a tensão real (nunca 72) e quantas barras estão acesas. Se não for o painel de uma scooter, " +
    'diga painel=false. Responda SÓ JSON: {"painel":true|false,"odo":number|null,"volts":number|null,"barras":number|null,"trip":number|null}';
  const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${config.openrouterApiKey}`, "content-type": "application/json" },
    body: JSON.stringify({
      model: GEMINI_MIDIA,
      temperature: 0,
      // O 3.8 pensa antes de responder: pensamento curto e espaço para o JSON não sair vazio.
      reasoning: { effort: "low" },
      max_tokens: 2000,
      messages: [{ role: "user", content: [{ type: "text", text: prompt }, { type: "video_url", video_url: { url: `data:${mimetype || "video/mp4"};base64,${base64}` } }] }],
    }),
    signal: AbortSignal.timeout(90_000),
  });
  if (!res.ok) throw new Error(`OpenRouter ${res.status}`);
  const data = await res.json();
  const txt: string = data.choices?.[0]?.message?.content ?? "";
  let r: { painel?: boolean; odo?: number | null; volts?: number | null; barras?: number | null };
  try {
    r = JSON.parse(txt.match(/\{[\s\S]*\}/)?.[0] ?? "{}");
  } catch {
    r = {};
  }
  if (r.painel === false) return "🎥 Não reconheci o painel da scooter nesse vídeo. Se era ele, grava de perto a hora de ligar.";
  let odo = Number(r.odo);
  const volts = Number(r.volts);
  const barras = Number(r.barras);
  if (!(odo > 0)) {
    const extra = volts > 50 ? ` Vi ${fmt(volts, 1)} V${barras >= 0 && barras <= 6 ? ` e ${barras}/6 barras` : ""}.` : "";
    return `🎥 Não consegui ver o ODO no vídeo.${extra} Me manda o km em texto: *scooter 50 km*.`;
  }
  const last = await lastOdo();
  const ajuste = corrigeOdo(odo, last);
  let virgula = "";
  if (ajuste.odo !== odo) {
    virgula = `\n(Li "${fmt(odo, 0)}" — entendi ${fmt(ajuste.odo, 0)} km; ${ajuste.motivo}. Se não for, mande *scooter corrigir X km*.)`;
    odo = ajuste.odo;
  }
  if (last !== null && (odo < last || odo > last + 400)) {
    return `🎥 Li ODO ${fmt(odo, 1)} km, mas o último registrado é ${fmt(last, 1)} km. Parece leitura errada — confere e manda em texto: *scooter X km*.`;
  }
  const partes = [`scooter ${odo} km`, volts > 50 && volts < 95 ? `${volts}v` : "", barras >= 0 && barras <= 6 ? `${barras} barras` : ""].filter(Boolean).join(" ");
  const out = await applyScooterCommand(partes);
  return `🎥 Li no vídeo: ${partes.replace("scooter ", "")}${caption.trim() ? ` (${caption.trim().slice(0, 60)})` : ""}.${virgula}\n\n${out ?? ""}`.trim();
}

/**
 * Leitura do ODO no vídeo que não cabe depois do último registro, com o erro de sempre:
 * - grudou o caractere grande do painel (o "P" de estacionado, que parece um 2): "00090" + "P" virou 902 (23/10/2026)
 *   → tirar o último dígito cabe entre o último ODO e +400 km;
 * - perdeu o primeiro dígito: 143 lido como 43 (11/11/2026) → só um dígito na frente cabe até +100 km do último.
 * Fora disso, devolve o mesmo número (e quem chama recusa a leitura).
 */
export function corrigeOdo(odo: number, last: number | null): { odo: number; motivo: string } {
  if (last === null) return { odo, motivo: "" };
  const semUltimo = Math.floor(odo / 10);
  if (odo > last + 400 && semUltimo >= last && semUltimo <= last + 400) return { odo: semUltimo, motivo: "o último número era do outro mostrador" };
  if (odo < last) {
    const casa = 10 ** String(Math.trunc(odo)).length;
    const cabem = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((d) => d * casa + odo).filter((v) => v >= last && v <= last + 100);
    if (cabem.length === 1) return { odo: cabem[0], motivo: "o primeiro dígito não apareceu no vídeo" };
  }
  return { odo, motivo: "" };
}

/** Teve carga nas últimas 30 h e nenhuma leitura de ODO desde a carga anterior: pede o ODO (uma vez por carga). */
export async function odoReminder(): Promise<string | null> {
  const [carga, anterior] = await prisma.scooterLog.findMany({ where: { kind: "carga" }, orderBy: { at: "desc" }, take: 2 });
  if (!carga || carga.at.getTime() < Date.now() - 30 * 3_600_000) return null;
  const leitura = await prisma.scooterLog.findFirst({ where: { kind: "leitura", at: { gt: anterior?.at ?? new Date(0) } } });
  if (leitura) return null;
  const key = "scooter:odo-lembrado";
  const ja = await prisma.flowState.findUnique({ where: { key } });
  if ((ja?.value as { id?: string } | null)?.id === carga.id) return null;
  await prisma.flowState.upsert({ where: { key }, create: { key, value: { id: carga.id } }, update: { value: { id: carga.id } } });
  return "🛵 A scooter carregou, mas não tenho o ODO desde a carga anterior. Manda o km do painel (ex: *scooter 101 km*) para a previsão de recarga ficar certa.";
}

/** Aviso proativo (30/11): uma vez por carga, quando a bateria estimada passa para menos da metade. */
export async function avisoMetadeScooter(): Promise<string | null> {
  const n = await scooterNumbers();
  if (!n?.lastCharge || n.bateriaPct == null || n.bateriaPct >= 0.5) return null;
  const KEY = "scooter:aviso-metade";
  const ja = await prisma.flowState.findUnique({ where: { key: KEY } });
  if ((ja?.value as { carga?: string } | null)?.carga === n.lastCharge.id) return null;
  await prisma.flowState.upsert({ where: { key: KEY }, create: { key: KEY, value: { carga: n.lastCharge.id } }, update: { value: { carga: n.lastCharge.id } } });
  return `🛵 A bateria da scooter passou da metade: ~${fmt(n.bateriaPct * 100)}% (~${fmt(n.rangeKm * n.bateriaPct)} km até zerar). Carrega quando puder.`;
}
