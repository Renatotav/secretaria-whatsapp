import { prisma } from "./prisma";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { brl } from "./format";

// Gasto do ar-condicionado (Samsung, pelo SmartThings). SÓ LEITURA: lê o
// contador total de energia do aparelho de hora em hora; daí sai kWh e R$ por
// dia e por mês. Chave: a permanente (`oauth`, autorizada uma vez no botão da aba
// Ar, renova sozinha). Sem ela, a colada no WhatsApp ("chave smartthings <chave>"),
// que vence em 24 h (regra da Samsung). Como o contador é total, o que gastou com a
// chave vencida entra na conta na leitura seguinte (dividido entre os dias).

const KEY = "smartthings";
type Cfg = {
  token?: string;
  deviceId?: string;
  /** 1ª leitura (Wh do contador) de cada dia, horário de Brasília: "AAAA-MM-DD" → Wh. */
  days?: Record<string, number>;
  last?: { at: string; wh: number; w: number | null };
  expiredWarned?: boolean;
  /** Quando a Samsung recusou por cota (HTTP 402/429): bloqueio temporário, a chave está ok (18/12/2026). */
  quotaAt?: string;
  /** Última tentativa durante o bloqueio: tenta de novo só a cada 6 h (tentar toda hora pode manter o bloqueio; 26/12/2026). */
  quotaTry?: string;
  /** Contas da Enel (casa toda), do print do site: referência "AAAA-MM", kWh e R$. */
  enel?: { ref: string; kwh: number; valor: number }[];
  /**
   * Ponto de partida tirado do app SmartThings (prints dele): no contador `wh`, o mês
   * `mes` já tinha `mesKwh` e o dia `dia` já tinha `diaKwh`. Medição daqui em diante soma.
   */
  base?: { wh: number; mes: string; mesKwh: number; dia: string; diaKwh: number };
  /** Gasto do ar por mês, do gráfico "Histórico › Mensal" do app SmartThings (print dele). */
  arMeses?: { ref: string; kwh: number }[];
  /** Gasto por semana, do "Histórico › Semanal" do app (prints dele): datas AAAA-MM-DD. */
  arSemanas?: { de: string; ate: string; kwh: number }[];
  /** kWh de um dia, do "Histórico › Diário" do app (prints dele): preenche dias em que a chave estava vencida. */
  arDias?: Record<string, number>;
  /**
   * Chave permanente: app "só API" na conta Samsung dele (OAuth). A chave de acesso dura 24 h e é
   * renovada sozinha pelo `refresh` (que vence se ficar 29 dias sem uso; renovamos todo dia).
   */
  oauth?: { appId: string; clientId: string; clientSecret: string; redirect: string; state?: string; access?: string; refresh?: string; expira?: string };
  /** Quando o ar entrou no SmartThings (o contador total começa aí). */
  installed?: string;
};

async function cfg(): Promise<Cfg> {
  const r = await prisma.flowState.findUnique({ where: { key: KEY } });
  return (r?.value as Cfg | null) ?? {};
}
async function save(c: Cfg): Promise<void> {
  const value = JSON.parse(JSON.stringify(c));
  await prisma.flowState.upsert({ where: { key: KEY }, create: { key: KEY, value }, update: { value } });
}

const brtDay = (d = new Date()) => new Date(d.getTime() - 3 * 3600_000).toISOString().slice(0, 10);
const kwh = (wh: number) => (wh / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 1 });

async function st(path: string, token: string) {
  const res = await fetch(`https://api.smartthings.com/v1${path}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000) });
  if (res.status === 401 || res.status === 403) throw Object.assign(new Error("chave vencida"), { expired: true });
  if (res.status === 402 || res.status === 429) throw Object.assign(new Error("a Samsung bloqueou por excesso de chamadas"), { quota: true });
  if (!res.ok) throw new Error(`SmartThings HTTP ${res.status}`);
  return res.json();
}

const QUOTA_ESPERA = 6 * 3600_000;

const OAUTH_TOKEN = "https://api.smartthings.com/oauth/token";
const ESCOPO = ["r:devices:*", "r:locations:*"];

async function pedirToken(o: NonNullable<Cfg["oauth"]>, corpo: Record<string, string>) {
  const res = await fetch(OAUTH_TOKEN, {
    method: "POST",
    headers: { Authorization: "Basic " + Buffer.from(`${o.clientId}:${o.clientSecret}`).toString("base64"), "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ ...corpo, client_id: o.clientId }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw Object.assign(new Error(`SmartThings OAuth HTTP ${res.status}`), { expired: res.status === 400 || res.status === 401 });
  const j = await res.json();
  return { access: j.access_token as string, refresh: (j.refresh_token as string) ?? o.refresh, expira: new Date(Date.now() + (Number(j.expires_in) || 86_400) * 1000).toISOString() };
}

/** Chave a usar: a permanente (renovada quando faltar menos de 3 h) ou a colada no WhatsApp. */
async function chaveAtual(c: Cfg): Promise<string | undefined> {
  const o = c.oauth;
  if (!o?.refresh) return c.token;
  if (!o.access || !o.expira || Date.parse(o.expira) - Date.now() < 3 * 3600_000) {
    const usado = o.refresh;
    try {
      Object.assign(o, await pedirToken(o, { grant_type: "refresh_token", refresh_token: usado }));
    } catch (e) {
      // Painel e agendador renovando juntos: o outro já trocou a chave — usa a dele.
      const salvo = (await cfg()).oauth;
      if (salvo?.access && salvo.refresh && salvo.refresh !== usado) return Object.assign(o, salvo).access;
      // Renovação recusada: a permanente morreu; volta para a chave colada (e o aviso de chave vencida).
      if ((e as { expired?: boolean }).expired) delete o.refresh;
      throw e;
    }
  }
  return o.access;
}

/**
 * Passo 1 da chave permanente (botão do painel): cria o app "só API" com a chave colada
 * (precisa da permissão de Aplicações) e devolve o link da Samsung para ele autorizar.
 */
export async function airconOauthStart(origin: string): Promise<{ url: string } | { error: string }> {
  const c = await cfg();
  const redirect = `${origin}/api/aircon/oauth`;
  if (!c.oauth || c.oauth.redirect !== redirect) {
    if (!c.token) return { error: "Cole antes uma chave no WhatsApp (com a permissão de Aplicações marcada)." };
    const h = { Authorization: `Bearer ${c.token}`, "Content-Type": "application/json" };
    const criar = await fetch("https://api.smartthings.com/v1/apps", {
      method: "POST", headers: h, signal: AbortSignal.timeout(15_000),
      body: JSON.stringify({ appName: `secretaria-ar-${Date.now().toString(36)}`, displayName: "Secretária (ar)", description: "Lê o gasto do ar-condicionado", appType: "API_ONLY", classifications: ["CONNECTED_SERVICE"], singleInstance: true, apiOnly: {} }),
    });
    if (criar.status === 401 || criar.status === 403) return { error: "A chave colada não pode criar aplicações. Gere outra marcando também Aplicações (ver e gerenciar) e cole no WhatsApp." };
    if (!criar.ok) return { error: `A Samsung recusou criar o app (HTTP ${criar.status}).` };
    const app = await criar.json();
    const oauth = await fetch(`https://api.smartthings.com/v1/apps/${app.app.appId}/oauth`, {
      method: "PUT", headers: h, signal: AbortSignal.timeout(15_000),
      body: JSON.stringify({ clientName: "Secretária (ar)", scope: ESCOPO, redirectUris: [redirect] }),
    });
    if (!oauth.ok) return { error: `A Samsung recusou o endereço de volta (HTTP ${oauth.status}).` };
    c.oauth = { appId: app.app.appId, clientId: app.oauthClientId, clientSecret: app.oauthClientSecret, redirect };
  }
  c.oauth.state = `${Date.now().toString(36)}.${randomBytes(24).toString("hex")}`; // hora.aleatório: vale 15 min
  await save(c);
  const q = new URLSearchParams({ client_id: c.oauth.clientId, response_type: "code", redirect_uri: redirect, scope: ESCOPO.join(" "), state: c.oauth.state });
  return { url: `https://api.smartthings.com/oauth/authorize?${q}` };
}

/** Passo 2 (a Samsung volta para o painel com o código): troca pela chave que se renova. */
export async function airconOauthFinish(code: string, state: string): Promise<boolean> {
  const c = await cfg();
  const o = c.oauth;
  if (!o?.state || !state || state.length !== o.state.length || !timingSafeEqual(Buffer.from(state), Buffer.from(o.state))) return false;
  delete o.state; // uso único: gravado antes da troca, para não valer de novo se ela falhar
  await save(c);
  if (Date.now() - parseInt(state.split(".")[0], 36) > 15 * 60_000) return false;
  Object.assign(o, await pedirToken(o, { grant_type: "authorization_code", code, redirect_uri: o.redirect }));
  c.expiredWarned = false; // chave nova: o aviso de "caiu" não vale mais
  await save(c);
  return (await readAircon()).ok;
}

/** Lê o contador do ar e guarda. "expired" = a chave venceu (precisa de outra). */
export async function readAircon(): Promise<{ ok: true } | { ok: false; expired: boolean; error?: string }> {
  const c = await cfg();
  if (!c.token && !c.oauth?.refresh) return { ok: false, expired: false, error: "sem chave" };
  if (c.quotaAt && Date.now() - Date.parse(c.quotaTry ?? c.quotaAt) < QUOTA_ESPERA) return { ok: false, expired: false, error: "a Samsung bloqueou por excesso de chamadas" };
  try {
    const token = (await chaveAtual(c))!;
    if (!c.deviceId) {
      const list = await st("/devices", token);
      const ac = (list.items ?? []).find((d: { deviceTypeName?: string; components?: { capabilities?: { id: string }[] }[] }) =>
        d.components?.some((k) => k.capabilities?.some((x) => x.id === "powerConsumptionReport")) && /air ?conditioner|ar-?condicionado/i.test(JSON.stringify(d)));
      if (!ac) return { ok: false, expired: false, error: "ar-condicionado não encontrado" };
      c.deviceId = ac.deviceId;
    }
    const s = await st(`/devices/${c.deviceId}/components/main/capabilities/powerConsumptionReport/status`, token);
    const v = s?.powerConsumption?.value;
    if (typeof v?.energy !== "number") return { ok: false, expired: false, error: "o ar não mandou o consumo" };
    const day = brtDay();
    c.days = c.days ?? {};
    if (c.days[day] === undefined) c.days[day] = v.energy;
    c.last = { at: new Date().toISOString(), wh: v.energy, w: typeof v.power === "number" ? v.power : null };
    c.expiredWarned = false;
    delete c.quotaAt;
    delete c.quotaTry;
    await save(c);
    return { ok: true };
  } catch (e) {
    const expired = !!(e as { expired?: boolean }).expired;
    if (expired) await save({ ...c, expiredWarned: true });
    else if ((e as { quota?: boolean }).quota) await save({ ...c, quotaAt: c.quotaAt ?? new Date().toISOString(), quotaTry: new Date().toISOString() });
    return { ok: false, expired, error: e instanceof Error ? e.message : String(e) };
  }
}

/** Agendador (de hora em hora): lê; se a chave venceu, devolve o aviso UMA vez. */
export async function airconTick(): Promise<string | null> {
  const before = await cfg();
  if (!before.token && !before.oauth?.refresh) return null;
  const r = await readAircon();
  if (!r.ok && r.expired && !before.expiredWarned) {
    // A Alexa também avisa (se ele estiver fora, guarda para o "cheguei"). Import aqui: alexa.ts importa este arquivo.
    const { alexaFalar } = await import("./alexa");
    if (before.oauth) {
      await alexaFalar("A ligação do ar-condicionado com a Samsung caiu. Abra a aba Ar do painel e toque em Autorizar na Samsung.").catch(() => false);
      return "🔑 A chave permanente do ar caiu (a Samsung recusou renovar).\nAbra a aba ❄️ Ar do painel e toque em *Autorizar na Samsung*. O gasto do ar não se perde nesse meio-tempo.";
    }
    await alexaFalar("A chave do ar-condicionado venceu. Gere uma nova no SmartThings e cole no WhatsApp da secretária.").catch(() => false);
    return "🔑 A chave do SmartThings venceu (a Samsung só deixa 24 h).\n1. Toque: https://account.smartthings.com/tokens\n2. Gere uma nova e copie\n3. Cole aqui, só a chave\nO gasto do ar não se perde nesse meio-tempo.";
  }
  return null;
}

/** "01:25" se foi hoje; "18/12 01:25" se foi antes (o aviso parecia de hoje com 8 dias de bloqueio). */
const desdeBRT = (iso: string) => {
  const b = new Date(Date.parse(iso) - 3 * 3600_000).toISOString();
  return b.slice(0, 10) === brtDay() ? b.slice(11, 16) : `${b.slice(8, 10)}/${b.slice(5, 7)} ${b.slice(11, 16)}`;
};

/** Sinal da chave do SmartThings para a tela 🚦 Saúde e o "como está o sistema?". */
export async function airconKeyHealth(): Promise<{ nivel: "ok" | "atencao" | "problema"; titulo: string; detalhe: string }> {
  const c = await cfg();
  const titulo = "Chave do ar (SmartThings)";
  if (!c.token && !c.oauth?.refresh) return { nivel: "atencao", titulo, detalhe: "sem chave — cole uma no WhatsApp" };
  if (c.quotaAt && !c.expiredWarned)
    // Nada para ele fazer (a chave está ok e o contador é total: o gasto não se perde) → verde, só informa (26/12/2026).
    return { nivel: "ok", titulo, detalhe: `sem leitura desde ${desdeBRT(c.quotaAt)}: a Samsung bloqueou a conta; tento sozinha a cada 6 h e o gasto não se perde` };
  if (c.expiredWarned) return { nivel: "problema", titulo, detalhe: c.oauth ? "a permanente caiu — toque em Autorizar na Samsung na aba Ar" : "venceu — gere em account.smartthings.com/tokens e cole só a chave no WhatsApp" };
  const h = c.last ? Math.round((Date.now() - new Date(c.last.at).getTime()) / 3600_000) : null;
  return h != null && h > 3
    ? { nivel: "atencao", titulo, detalhe: `sem leitura há ${h} h` }
    : { nivel: "ok", titulo, detalhe: c.oauth?.refresh ? "funcionando · permanente (renova sozinha)" : "funcionando · vence em 24 h (deixe permanente na aba Ar)" };
}

/**
 * kWh de cada dia = 1ª leitura do dia seguinte − 1ª deste (o último dia vai até a última leitura).
 * Com a chave vencida, dois registros ficam vários dias longe: o gasto do intervalo é dividido
 * igual entre os dias dele, e `ate` marca esses dias como estimados (até quando foi o intervalo).
 */
export function kwhPorDia(c: Cfg): { dia: string; kwh: number; ate: string | null }[] {
  if (!c.last || !c.days) return [];
  const keys = Object.keys(c.days).sort();
  let vem = 0; // intervalo com todos os dias vindos do app: a sobra é a manhã do dia da leitura seguinte
  return keys.flatMap((k, i) => {
    const ate = i + 1 < keys.length ? keys[i + 1] : null;
    const fim = ate ? c.days![ate] : c.last!.wh;
    const antes = c.base?.dia === k ? c.base.diaKwh * 1000 + Math.max(0, c.days![k] - c.base.wh) : 0;
    const n = ate ? Math.max(1, Math.round((Date.parse(ate) - Date.parse(k)) / 86_400_000)) : 1;
    const dias = Array.from({ length: n }, (_, j) => new Date(Date.parse(k) + j * 86_400_000).toISOString().slice(0, 10));
    // Dia do intervalo que veio do app fica com o valor dele; o resto do intervalo é dividido entre os outros.
    const app = n > 1 ? dias.filter((d) => c.arDias?.[d] != null) : [];
    const sobra = Math.max(0, fim - c.days![k] - app.reduce((s, d) => s + c.arDias![d] * 1000, 0));
    const parte = app.length < n ? sobra / (n - app.length) : 0;
    const veio = vem;
    vem = n > 1 && app.length === n ? sobra : 0;
    return dias.map((dia, j) => {
      const doApp = app.includes(dia);
      return { dia, kwh: ((doApp ? c.arDias![dia] * 1000 : parte) + (j === 0 ? antes + veio : 0)) / 1000, ate: n > 1 && !doApp ? ate : null };
    });
  });
}

/** Wh gastos do dia `from` em diante (até a última leitura); null se ainda não há leitura nesse período. */
export function spentSince(c: Cfg, from: string): number | null {
  if (!c.last || !c.days) return null;
  // Mês ou dia que começou antes da medição: o que o app já mostrava + o medido depois.
  const b = c.base;
  if (b && (from === b.dia || from === b.mes + "-01")) return (from === b.dia ? b.diaKwh : b.mesKwh) * 1000 + Math.max(0, c.last.wh - b.wh);
  const dias = kwhPorDia(c).filter((d) => d.dia >= from);
  return dias.length ? dias.reduce((s, d) => s + d.kwh * 1000, 0) : null;
}

async function summary(): Promise<string> {
  const c = await cfg();
  if (!c.last) return "❄️ Ainda não tenho leitura do ar. Mande *chave smartthings* + a chave (account.smartthings.com/tokens).";
  const price = (await prisma.agentConfig.findFirst({ select: { kwhPrice: true } }))?.kwhPrice ?? 0.95;
  const today = brtDay();
  const month = today.slice(0, 8) + "01";
  const firstDay = Object.keys(c.days ?? {}).sort()[0];
  const hoje = spentSince(c, today) ?? 0;
  const mes = spentSince(c, month) ?? 0;
  const desde = firstDay && firstDay > month && c.base?.mes !== month.slice(0, 7) ? ` (desde ${firstDay.slice(8, 10)}/${firstDay.slice(5, 7)}, quando comecei a medir)` : "";
  const quando = new Date(new Date(c.last.at).getTime() - 3 * 3600_000).toISOString().slice(11, 16);
  return [
    "❄️ *Ar-condicionado*",
    `Hoje: ${kwh(hoje)} kWh · ${brl((hoje / 1000) * price)}`,
    `No mês${desde}: ${kwh(mes)} kWh · ${brl((mes / 1000) * price)}`,
    c.last.w != null ? `Agora: ${Math.round(c.last.w)} W (leitura das ${quando})` : "",
    c.expiredWarned ? (c.oauth ? "🔑 A chave permanente caiu: toque em *Autorizar na Samsung* na aba Ar do painel." : "🔑 A chave venceu: mande *chave smartthings* + uma nova para eu continuar medindo.") : "",
  ].filter(Boolean).join("\n");
}

/** "chave smartthings <chave>" e "quanto gastei de ar?". */
export async function applyAirconCommand(text: string): Promise<string | null> {
  const t = text.trim();
  // Chave com "chave"/"token"/"smart…" na frente, escrito de qualquer jeito ("smarthings",
  // "SMARTTHINGS <chave>" — em 28/10 os dois foram parar na conversa).
  const tok = t.match(/^(?=[^\n]*\b(?:chave|token|smart))(?:[a-zà-ú]+\s+){1,4}([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\s*$/i);
  // Basta colar a chave sozinha.
  const solta = !tok && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(t) ? [t, t] : null;
  if (tok || solta) {
    const novo = (tok ?? solta)![1];
    await save({ ...(await cfg()), token: novo.toLowerCase(), expiredWarned: false });
    const r = await readAircon();
    return r.ok ? `🔑 Chave do SmartThings guardada.\n\n${await summary()}` : `⚠️ Guardei a chave, mas não consegui ler o ar: ${r.error}.`;
  }
  const q = t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  // "ar 30/10 8,30" (kWh do dia no app SmartThings): corrige um dia em que a chave estava vencida.
  const dia = q.match(/^ar(?:-?condicionado)?\s+(?:dia\s+)?(\d{1,2})\/(\d{1,2})\s*(?:=|:)?\s*(\d{1,3}(?:[.,]\d{1,3})?)\s*(?:kwh)?$/);
  if (dia) {
    const hoje = brtDay();
    let ano = Number(hoje.slice(0, 4));
    const ref = (a: number) => `${a}-${dia[2].padStart(2, "0")}-${dia[1].padStart(2, "0")}`;
    if (ref(ano) > hoje) ano--;
    const d = ref(ano);
    const v = Number(dia[3].replace(",", "."));
    if (Number.isNaN(Date.parse(d)) || v > 60) return "⚠️ Não entendi o dia ou o valor. Exemplo: *ar 30/10 8,30* (kWh do dia no app SmartThings).";
    const c = await cfg();
    await save({ ...c, arDias: { ...c.arDias, [d]: v } });
    return `✅ Ar em ${d.slice(8, 10)}/${d.slice(5, 7)}: ${kwh(v * 1000)} kWh (do app). Os outros dias do período sem leitura dividem o resto.`;
  }
  if (/^(?:quanto\s+(?:vem|vai\s+vir|vai\s+ser|fica)\s+(?:a\s+)?conta\s+(?:de\s+luz|da\s+enel|de\s+energia)|previsao\s+da\s+(?:enel|conta\s+de\s+luz))\s*\??$/.test(q)) {
    await readAircon();
    const p = previsaoEnel(await cfg());
    if (!p) return "⚡ Ainda não tenho dados para prever a conta (preciso das contas da Enel e do ar).";
    return `⚡ *Próxima conta da Enel* (ref. ${p.ref.slice(5, 7)}/${p.ref.slice(0, 4)}, estimativa): ~${Math.round(p.kwh)} kWh ≈ ${brl(p.valor)}.\nO ar deve ser ~${Math.round(p.arKwh)} kWh disso; o resto é a média da casa. Tarifa com impostos das suas contas.`;
  }
  if (/^(?:quanto\s+(?:eu\s+)?(?:gastei|gasto|ta\s+gastando|esta\s+gastando)\s+(?:de|com\s+o|no)\s+ar(?:-?condicionado)?|gasto\s+do\s+ar(?:-?condicionado)?|ar-?condicionado)\s*\??$/.test(q)) {
    await readAircon();
    return summary();
  }
  return null;
}

/** Dados da aba ❄️ Ar-condicionado do painel. */
export async function airconData() {
  const c = await cfg();
  const price = (await prisma.agentConfig.findFirst({ select: { kwhPrice: true } }))?.kwhPrice ?? 0.95;
  if (!c.last) return { empty: true as const, price, temToken: !!c.token };
  const today = brtDay();
  const keys = Object.keys(c.days ?? {}).sort();
  const dias = kwhPorDia(c);
  const mes = (spentSince(c, today.slice(0, 8) + "01") ?? 0) / 1000;
  const hoje = (spentSince(c, today) ?? 0) / 1000;
  // Média do ar por mês desde a instalação (contador total ÷ meses), para comparar com as contas.
  const meses = c.installed ? (Date.now() - new Date(c.installed).getTime()) / (30.44 * 86_400_000) : null;
  const historico = (c.enel ?? []).slice().sort((a, b) => a.ref.localeCompare(b.ref));
  const enel = await prisma.financeEntry.findFirst({
    where: { type: "expense", description: { contains: "ENEL", mode: "insensitive" }, NOT: { description: { contains: "previsto" } } },
    orderBy: { date: "desc" },
    select: { amount: true, date: true },
  });
  return {
    empty: false as const,
    price,
    hoje,
    mes,
    // Com o ponto de partida do app, o mês já está completo desde o dia 1.
    desde: c.base?.mes === today.slice(0, 7) ? today.slice(0, 8) + "01" : keys[0],
    agoraW: c.last.w,
    lidoEm: c.last.at,
    totalKwh: c.last.wh / 1000,
    chaveVencida: !!c.expiredWarned,
    permanente: !!c.oauth?.refresh,
    enel: enel ? { valor: enel.amount, data: enel.date } : null,
    dias: dias.slice(-31),
    // A conta de um mês mede o consumo do mês ANTERIOR (a de 01/2026, vence 15/01, é dezembro).
    historico: historico.map((h) => {
      const [y, m] = h.ref.split("-").map(Number);
      const antes = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
      return { ...h, ar: (c.arMeses ?? []).find((x) => x.ref === antes)?.kwh ?? null };
    }),
    previsao: previsaoEnel(c),
    semanas: (c.arSemanas ?? []).slice().sort((a, b) => a.de.localeCompare(b.de)),
    instalado: c.installed ?? null,
    arMediaMesKwh: meses && meses >= 1 ? c.last.wh / 1000 / meses : null,
  };
}

/** kWh de ontem (1ª leitura de ontem → 1ª de hoje); null se não mediu os dois. */
export async function airconOntem(): Promise<{ kwh: number; reais: number } | null> {
  const c = await cfg();
  const hoje = brtDay(), ontem = brtDay(new Date(Date.now() - 86_400_000));
  if (!c.days?.[hoje] || !c.days?.[ontem]) return null;
  const antes = c.base?.dia === ontem ? c.base.diaKwh * 1000 + Math.max(0, c.days[ontem] - c.base.wh) : 0;
  const kwh = (Math.max(0, c.days[hoje] - c.days[ontem]) + antes) / 1000;
  const price = (await prisma.agentConfig.findFirst({ select: { kwhPrice: true } }))?.kwhPrice ?? 0.95;
  return { kwh, reais: kwh * price };
}

/**
 * Próxima conta da Enel: ela mede o mês ANTERIOR ao da referência. kWh = ar do mês
 * (projetado até o fim) + "resto da casa" (média das contas menos o ar, nos meses medidos);
 * R$ pela tarifa real média das contas (com impostos).
 */
export function previsaoEnel(c: Cfg): { ref: string; kwh: number; valor: number; arKwh: number } | null {
  const contas = (c.enel ?? []).slice().sort((a, b) => a.ref.localeCompare(b.ref));
  const anterior = (ref: string) => { const [y, m] = ref.split("-").map(Number); return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`; };
  const medidos = contas.map((x) => ({ ...x, ar: (c.arMeses ?? []).find((a) => a.ref === anterior(x.ref))?.kwh })).filter((x) => x.ar != null && x.ar > 50);
  if (!medidos.length || !c.last) return null;
  const resto = medidos.reduce((a, x) => a + (x.kwh - x.ar!), 0) / medidos.length;
  const tarifa = medidos.reduce((a, x) => a + x.valor / x.kwh, 0) / medidos.length;
  const hoje = brtDay();
  const mes = hoje.slice(0, 7);
  const y = Number(mes.slice(0, 4)), m = Number(mes.slice(5, 7));
  const diasNoMes = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const arAteHoje = (spentSince(c, mes + "-01") ?? 0) / 1000;
  const arKwh = (arAteHoje / Number(hoje.slice(8, 10))) * diasNoMes;
  const ref = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
  const kwh = arKwh + resto;
  return { ref, kwh, valor: kwh * tarifa, arKwh };
}

/** Saiu de casa e o ar continua ligado (≥30 min): avisa UMA vez por saída. */
export async function airconAwayCheck(): Promise<string | null> {
  const p = await prisma.flowState.findUnique({ where: { key: "presence:saiu" } });
  const saiu = p?.value as { at: string; avisado?: boolean } | null;
  if (!saiu || saiu.avisado) return null;
  const min = (Date.now() - new Date(saiu.at).getTime()) / 60_000;
  if (min < 30) return null;
  // Ar desligado: confere de novo só a cada 30 min (a cada 10 estourava a cota da Samsung; 18/12/2026).
  const c0 = await cfg();
  if (c0.quotaAt || (c0.last && Date.now() - new Date(c0.last.at).getTime() < 25 * 60_000 && (c0.last.w ?? 0) < 50)) return null;
  const r = await readAircon();
  const c = await cfg();
  if (!r.ok || !c.last?.w || c.last.w < 50) return null;
  await prisma.flowState.update({ where: { key: "presence:saiu" }, data: { value: { ...saiu, avisado: true } } });
  const price = (await prisma.agentConfig.findFirst({ select: { kwhPrice: true } }))?.kwhPrice ?? 0.95;
  return `❄️ Você saiu há ${Math.round(min)} min e o ar continua ligado (~${Math.round(c.last.w)} W ≈ ${brl((c.last.w / 1000) * price)} por hora). Se esqueceu, desligue pela Alexa.`;
}
