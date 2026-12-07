// O que ele comeu, cardápio e receitas (24/11/2026, parte do Corpo).
// "comi 2 coxinhas e uma coca" → a IA separa alimentos e gramas, a tabela de referência dá as calorias.
// Foto do prato com a legenda "comi isso" → faixa de calorias (por foto erra muito: nunca número exato).
// "monta meu cardápio" / "o que cozinho hoje?" → com o que ele comprou nas notas recentes.

import { prisma } from "./prisma";
import { comiReceita, listarReceitas } from "./receitas";
import { todayBRT } from "./dates";
import { generateResponse, generateVisionResponse, type ProviderOptions } from "./openai";
import { normalizeItemCategory } from "./finance-taxonomy";
import { corpoNumeros } from "./corpo";

const DIA = 86_400_000;
const k = (v: number) => Math.round(v).toLocaleString("pt-BR");

/** "comi 2 coxinhas", "almocei arroz, feijão e frango", "jantei pizza" — sem dinheiro no meio. */
// Também do jeito falado no áudio (02/12): "hoje no almoço eu comi arroz", "de manhã comi pão e ovo".
export const COMI_RE = /^\s*(?:hoje\s+)?(?:(?:no|na|de|pela|[àa])\s+(?:caf[eé](?:\s+da\s+manh[aã])?|almo[cç]o|jantar|janta|lanche(?:\s+da\s+(?:manh[aã]|tarde|noite))?|manh[aã]|tarde|noite)\s*,?\s*)?(?:eu\s+)?(?:comi|almocei|jantei|lanchei|merendei|tomei\s+caf[eé](?:\s+da\s+manh[aã])?|caf[eé]\s+da\s+manh[aã]\s*:|bebi)\b\s*:?\s*([\s\S]{2,300})$/i;
export function ehComida(t: string): string | null {
  if (/\b\d+(?:[.,]\d+)?\s*(?:reais|conto|contos)\b|r\$|\b(pix|cart[aã]o|d[eé]bito|no vr|dinheiro|paguei|gastei)\b/i.test(t)) return null;
  // "almocei 25" é gasto sem meio, não refeição.
  if (/^\s*\S+\s+\d+(?:[.,]\d+)?\s*$/.test(t)) return null;
  return t.match(COMI_RE)?.[1]?.trim() ?? null;
}

type Item = { alimento: string; id: number | null; gramas: number };

async function tabela(): Promise<string> {
  return (await prisma.alimento.findMany({ select: { id: true, nome: true }, orderBy: { id: "asc" } })).map((a) => `${a.id} ${a.nome}`).join("\n");
}

/** Itens com gramas → calorias e proteína (só os que a tabela tem). */
async function somar(itens: Item[]) {
  const ids = itens.map((i) => i.id).filter((x): x is number => x != null);
  const al = new Map((await prisma.alimento.findMany({ where: { id: { in: ids } } })).map((a) => [a.id, a]));
  let kcal = 0, prot = 0;
  const linhas = itens.map((i) => {
    // Bebida zero/diet não tem caloria, mesmo se a IA ligar ao refrigerante comum (04/12: "caju zero" deu 136 kcal).
    if (/\b(zero|diet)\b/i.test(i.alimento)) return `• ${i.alimento}: 0 kcal`;
    const a = i.id != null ? al.get(i.id) : null;
    if (!a) return `• ${i.alimento}: sem dado na tabela`;
    const c = (a.kcal * i.gramas) / 100, p = (a.proteina * i.gramas) / 100;
    kcal += c; prot += p;
    return `• ${i.alimento} (~${k(i.gramas)} g): ~${k(c)} kcal`;
  });
  return { kcal, prot, linhas };
}

export async function registrar(texto: string, kcal: number, prot: number, faixa?: [number, number]) {
  await prisma.corpoLog.create({ data: { kind: "comida", value: Math.round(kcal), note: JSON.stringify({ texto: texto.slice(0, 200), prot: Math.round(prot), ...(faixa ? { faixa } : {}) }), at: todayBRT() } });
}

/** Total do dia contra a meta de calorias (se ele tem perfil). */
async function linhaDoDia(): Promise<string> {
  const hoje = todayBRT();
  const doDia = await prisma.corpoLog.findMany({ where: { kind: "comida", at: { gte: new Date(hoje.getTime() - DIA / 2), lt: new Date(hoje.getTime() + DIA / 2) } } });
  const total = doDia.reduce((s, r) => s + (r.value ?? 0), 0);
  const meta = (await corpoNumeros()).kcal?.meta;
  return `📊 Hoje: ~${k(total)} kcal${meta ? ` de ~${k(meta)} (${total <= meta ? `sobram ~${k(meta - total)}` : `passou ~${k(total - meta)}`})` : ""}`;
}

/** "quantas calorias tem 100g de arroz?", "calorias da banana", "proteína do frango": consulta na tabela. */
export const CONSULTA_RE = /^\s*(?:quantas?\s+)?(calorias?|kcal|prote[ií]nas?)\s+(?:tem\s+|d[eoa]s?\s+|n[oa]s?\s+)*(?:(\d+(?:[.,]\d+)?)\s*(?:g|gr|gramas|ml)\s+(?:de\s+)?)?(.{2,40}?)\s*\??\s*$/i;
async function consultaAlimento(t: string): Promise<string | null> {
  const m = t.match(CONSULTA_RE);
  if (!m) return null;
  const g = m[2] ? Number(m[2].replace(",", ".")) : 100;
  const ws = m[3].normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3).map((w) => (w.length > 5 ? w.slice(0, 5) : w));
  if (!ws.length) return null;
  const todos = await prisma.alimento.findMany();
  const achados = todos
    .map((a) => ({ a, pts: ws.filter((w) => a.nome.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().includes(w)).length }))
    .filter((x) => x.pts === ws.length)
    // Primeiro o que começa com a palavra ("Arroz, tipo 1…" antes de "Bolinho de arroz"), depois o preparo
    // comum (cozido, grelhado, assado, cru) e por fim o nome mais curto.
    .map((x) => {
      const nm = x.a.nome.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
      return { ...x, ord: (nm.startsWith(ws[0]) ? 0 : 10) + (/cozid|grelhad|assad/.test(nm) ? 0 : /\bcru/.test(nm) ? 1 : 3) + (/figado|coracao|moela|pe,|pele|miud/.test(nm) ? 5 : 0) };
    })
    .sort((x, y) => x.ord - y.ord || x.a.nome.length - y.a.nome.length)
    .slice(0, 4);
  if (!achados.length) return `🔎 Não achei "${m[3]}" na tabela. Tente um nome simples (ex.: *calorias da banana*).`;
  return `🔎 *${m[3]}* — em ${k(g)} g:\n${achados.map(({ a }) => `• ${a.nome}: ~${k((a.kcal * g) / 100)} kcal · ${k((a.proteina * g) / 100)} g proteína · ${k((a.carbo * g) / 100)} g carbo · ${k((a.gordura * g) / 100)} g gordura`).join("\n")}`;
}

/**
 * Ele copia o lembrete e edita ("🍽️ *Café da manhã: foi 3 fatias de pão… (~599 kcal)", 07/12 foi para o diário):
 * tira emoji, asteriscos, "foi o de sempre?/foi" e o "(~N kcal)", deixando "Café da manhã: 3 fatias de pão…".
 */
export function limpaCopiaDoLembrete(text: string): string {
  const m = text.match(/^[\s\p{Extended_Pictographic}\uFE0F*_]*(caf[eé] da manh[aã]|almo[cç]o|lanche(?: da tarde)?|jantar)\s*:\s*\*?\s*(?:foi o de sempre\??\*?|foi)?\s*([\s\S]+)$/iu);
  if (!m) return text;
  const resto = m[2].replace(/\(\s*~?\s*\d[\d.]*\s*kcal\s*\)/gi, "").replace(/responda[\s\S]*$/i, "").replace(/\s+/g, " ").trim();
  return resto.length >= 3 ? `${m[1][0].toUpperCase()}${m[1].slice(1)}: ${resto}` : text;
}

export const NAO_COMI_ITEM_RE = /^\s*(?:mas\s+|s[oó]\s+que\s+)?(?:n[aã]o\s+comi|sem|tira(?:r)?)\s+(?:o|a|os|as|um|uma)?\s*(\S[^.!?\n]{1,40}?)\s*[.!]?\s*$/i;

/** "comi …": calcula, guarda e responde. */
export async function applyComidaCommand(text: string, opts: ProviderOptions): Promise<string | null> {
  const t = limpaCopiaDoLembrete(text.trim());
  // "Mas não comi a banana" logo depois de anotar (07/12 foi para o diário): tira o item da última refeição.
  const tira = t.match(NAO_COMI_ITEM_RE);
  if (tira && !/^nada\b/i.test(tira[1])) {
    const ult = await prisma.corpoLog.findFirst({ where: { kind: "comida", createdAt: { gte: new Date(Date.now() - 30 * 60_000) } }, orderBy: { createdAt: "desc" } });
    if (ult) {
      const item = tira[1].trim();
      const e = await estimar(item, opts);
      if (e) {
        const n = (() => { try { return JSON.parse(ult.note || "{}") as { texto?: string; prot?: number }; } catch { return {}; } })();
        const kcal = Math.max(0, (ult.value ?? 0) - e.kcal), prot = Math.max(0, (n.prot ?? 0) - e.prot);
        await prisma.corpoLog.update({ where: { id: ult.id }, data: { value: kcal, note: JSON.stringify({ ...n, texto: `${n.texto ?? ""} (sem ${item})`.slice(0, 200), prot: Math.round(prot) }) } });
        return `✏️ Tirei *${item}* (~${k(e.kcal)} kcal) da última refeição: agora ~${k(kcal)} kcal · ${k(prot)} g de proteína.\n${await linhaDoDia()}`;
      }
    }
  }
  if (/^\s*(?:quanto\s+(?:eu\s+)?comi|calorias)\s+(?:de\s+)?hoje\s*\??\s*$/i.test(t)) return linhaDoDia();
  // "apaga a última comida" (04/12: pipoca contada como 900 kcal e sem jeito de desfazer pelo WhatsApp).
  if (/^\s*(?:apaga|apague|desfaz|remove|tira)\s+(?:a\s+)?(?:[uú]ltima\s+)?(?:comida|refei[cç][aã]o)(?:\s+anotada)?\s*$/i.test(t)) {
    const ult = await prisma.corpoLog.findFirst({ where: { kind: "comida", createdAt: { gte: new Date(Date.now() - 24 * 3600_000) } }, orderBy: { createdAt: "desc" } });
    if (!ult) return "🍽️ Não achei comida anotada nas últimas 24 h.";
    await prisma.corpoLog.delete({ where: { id: ult.id } });
    const nome = (() => { try { return String((JSON.parse(ult.note || "{}") as { texto?: string }).texto ?? ""); } catch { return ""; } })();
    return `🗑️ Apaguei: *${nome.slice(0, 80) || "a última comida"}* (~${Math.round(ult.value ?? 0)} kcal).\n${await linhaDoDia()}`;
  }
  if (/^\s*(?:monta|faz|sugere)\s+(?:um\s+|meu\s+|o\s+)?card[aá]pio\b|^\s*o\s+que\s+(?:eu\s+)?(?:cozinho|fa[cç]o\s+(?:pra|para)\s+comer|como)\s+hoje\s*\??\s*$|^\s*receita\s+(?:com|de)\s+/i.test(t)) return cardapio(t, opts);
  const consulta = await consultaAlimento(t);
  if (consulta) return consulta;
  const diaInteiro = await registrarDiaInteiro(t, opts);
  if (diaInteiro) return diaInteiro;
  const comeu = ehComida(t);
  if (!comeu) return null;
  const est = await estimar(comeu, opts);
  if (!est) return "🍽️ Não entendi o que você comeu. Ex.: *comi 2 coxinhas e uma coca*.";
  await registrar(comeu, est.kcal, est.prot);
  return `🍽️ Anotado: ~*${k(est.kcal)} kcal* · ${k(est.prot)} g de proteína\n${est.linhas.join("\n")}\n${await linhaDoDia()}\n_Estimativa pela porção comum; se foi bem mais ou menos, diga (ex.: comi 3 coxinhas grandes)._`;
}

/** Texto do que comeu → itens da TACO pela porção comum (a IA estima as gramas). */
// Como a IA estima porções e escolhe o alimento da TACO (vale para uma refeição ou para o dia inteiro).
const REGRAS_PORCAO = `Separe cada alimento, estime as gramas de uma porção brasileira comum (coxinha média 80 g, prato de arroz 150 g, concha de feijão 140 g, pão francês 50 g, lata 350, long neck 330) e escolha o id da TABELA mais parecido no estado em que foi comido (cozido, frito…). Comida comum NUNCA fica null: use o mais parecido. Equivalências (a tabela não tem estes nomes): queijo coalho = 'Queijo, minas, meia cura'; granola = 'Granola (rótulo dele)'; maçã = 'Maçã, Fuji, com casca, crua' (nunca 'Banana, maçã', que é banana); frango frito = 'Frango, peito, sem pele, grelhado' mais uma linha 'óleo' de 10 g ('Óleo, de soja'); ovo = SEMPRE inteiro, com gema ('Ovo, de galinha, inteiro, cozido/10minutos', frito = 'inteiro, frito'; clara só se ele disser clara), ovo grande 50 g; pão de forma = 'Pão, trigo, forma, integral' (fatia 25 g); flocão/cuscuz = 'Cuscuz, de milho, cozido com sal'; banana média 80 g; pipoca pronta: tigela 40 g, saco de micro-ondas 60 g, balde de cinema 100 g ('Pipoca, com óleo de soja, sem sal'), manteiga só se ele disser. Bebida zero/diet/light (refrigerante zero, Coca zero, suco zero) = 0 kcal: alimentoId null e gramas 0, nunca o refrigerante comum. null só para água, sal, temperos e bebida zero.`;

async function estimar(comeu: string, opts: ProviderOptions): Promise<{ kcal: number; prot: number; linhas: string[] } | null> {
  return (await estimarVarios([comeu], opts))[0];
}

/** Várias refeições numa chamada só (02/12: o dia inteiro fazia uma chamada com a tabela inteira por refeição). */
async function estimarVarios(refeicoes: string[], opts: ProviderOptions): Promise<({ kcal: number; prot: number; linhas: string[] } | null)[]> {
  if (!refeicoes.length) return [];
  const { content } = await generateResponse(
    [{ role: "user", content: `TABELA (id nome, por 100 g):\n${await tabela()}\n\nO que ele comeu, por refeição:\n${refeicoes.map((r, i) => `${i + 1}. "${r}"`).join("\n")}\n${REGRAS_PORCAO}\nResponda só JSON, uma lista por refeição na mesma ordem: [[{"alimento":"coxinha de frango","id":123,"gramas":160}]]` }],
    "Você estima porções e casa alimentos com uma tabela nutricional. Responda só JSON.",
    0,
    Math.min(3000, 500 + 400 * refeicoes.length),
    opts,
  );
  const listas = JSON.parse(content.match(/\[[\s\S]*\]/)?.[0] ?? "[]") as unknown[];
  // Uma refeição só às vezes volta como lista simples de itens.
  const porRefeicao = (refeicoes.length === 1 && listas.length && !Array.isArray(listas[0]) ? [listas] : listas) as Item[][];
  return Promise.all(refeicoes.map(async (_, i) => {
    const itens = (Array.isArray(porRefeicao[i]) ? porRefeicao[i] : []).filter((x) => x && x.alimento && x.gramas > 0 && x.gramas < 5000);
    return itens.length ? somar(itens) : null;
  }));
}

// O dia inteiro numa mensagem (01/12: "Café da manhã: … Almoço: … Lanche: … Noite: receita do cuscuz" foi parar no diário).
const REFEICAO_RE = /(?:^|\n|\.\s+)\s*(caf[eé]\s+da\s+manh[aã]|almo[cç]o|lanche(?:\s+da\s+(?:manh[aã]|tarde|noite))?(?:\s+[àa]s?\s+\d{1,2}\s*(?:h|horas?|horaz)?)?(?:\s+(?:antes|depois)\s+d[ao]\s+(?:academia|treino))?|pr[eé][\s-]?treino|p[oó]s[\s-]?treino|jantar|janta|noite|ceia)\s*:\s*/gi;

/** "Café da manhã: …\nAlmoço: …" → [{ refeicao, texto }]; menos de 2 refeições = não é o dia inteiro. */
// Falado (áudio, sem dois-pontos): "de manhã comi pão e ovo, no almoço arroz e frango e à noite o cuscuz".
const FALADO_RE = /(?:^|[,.;\n]|\be\b|\bdepois\b)\s*(?:no|na|de|pela|[àa])\s+(caf[eé](?:\s+da\s+manh[aã])?|almo[cç]o|jantar|janta|lanche(?:\s+da\s+(?:manh[aã]|tarde|noite))?|manh[aã]|tarde|noite)\s*,?\s*(?:eu\s+)?(?:comi|almocei|jantei|lanchei|tomei)?\s*/gi;
const NOME_FALADO: Record<string, string> = { "manha": "Café da manhã", "manhã": "Café da manhã", "tarde": "Lanche da tarde", "noite": "Noite", "janta": "Jantar" };

export function refeicoesDoTexto(t: string): { refeicao: string; texto: string }[] {
  const comDoisPontos = [...t.matchAll(REFEICAO_RE)];
  let marcas = comDoisPontos;
  // Sem "Almoço:" com dois-pontos: tenta o jeito falado, só se tem verbo de comer e nada de dinheiro.
  if (marcas.length < 2 && /\b(comi|almocei|jantei|lanchei|tomei)\b/i.test(t) && !/r\$|\breais\b|\b(paguei|gastei|pix|cart[aã]o)\b/i.test(t)) {
    marcas = [...t.matchAll(FALADO_RE)].map((m) => Object.assign(m, { 1: NOME_FALADO[m[1].toLowerCase()] ?? m[1] })) as typeof marcas;
  }
  // Uma refeição só, no começo da mensagem ("Almoço: arroz e frango", 07/12 caía na dúvida): também vale.
  if (marcas.length < 2) {
    if (comDoisPontos.length === 1 && !t.slice(0, comDoisPontos[0].index).trim()) marcas = comDoisPontos;
    else return [];
  }
  return marcas.map((m, i) => ({
    refeicao: m[1].replace(/\s+/g, " ").trim().replace(/^./, (c) => c.toUpperCase()),
    texto: t.slice(m.index! + m[0].length, i + 1 < marcas.length ? marcas[i + 1].index : undefined).trim().replace(/^(?:e|eu|comi)\s+/i, "").replace(/[.,;\s]+$/, "").replace(/\s+e$/i, ""),
  })).filter((r) => r.texto.length >= 2);
}

async function registrarDiaInteiro(t: string, opts: ProviderOptions): Promise<string | null> {
  const refeicoes = refeicoesDoTexto(t);
  if (!refeicoes.length) return null;
  const receitas = await listarReceitas();
  const hoje = todayBRT();
  const jaHoje = await prisma.corpoLog.findMany({ where: { kind: "comida", at: { gte: new Date(hoje.getTime() - DIA / 2), lt: new Date(hoje.getTime() + DIA / 2) } }, select: { note: true } });
  const sem = (x: string) => x.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const linhas: string[] = [];
  let kcal = 0, prot = 0;
  // Receita salva citada usa os números dela; o resto vai numa chamada só para a IA.
  const achaReceita = (texto: string) => receitas.find((x) => sem(x.nome).split(/[\s/()]+/).filter((p) => p.length > 3).some((p) => sem(texto).includes(p)));
  const semReceita = refeicoes.filter((r) => !achaReceita(r.texto));
  const resultados = await estimarVarios(semReceita.map((r) => r.texto), opts).catch(() => semReceita.map(() => null));
  const estimativas = new Map(semReceita.map((r, i) => [r, resultados[i]]));
  for (const r of refeicoes) {
    // Receita salva citada ("receita do cuscuz", "cuscuz"): números da receita; se já anotou hoje, não soma de novo.
    const rec = achaReceita(r.texto);
    if (rec) {
      if (jaHoje.some((j) => j.note.includes(`"receita":"${rec.id}"`))) { linhas.push(`• ${r.refeicao}: ${rec.nome} (já estava anotado)`); continue; }
      await comiReceita(rec);
      kcal += rec.porcao.kcal; prot += rec.porcao.proteina;
      linhas.push(`• ${r.refeicao}: ${rec.nome} · ~${k(rec.porcao.kcal)} kcal · ${k(rec.porcao.proteina)} g prot`);
      continue;
    }
    const est = estimativas.get(r) ?? null;
    if (!est) { linhas.push(`• ${r.refeicao}: não entendi (${r.texto.slice(0, 40)})`); continue; }
    await registrar(`${r.refeicao.toLowerCase()}: ${r.texto}`, est.kcal, est.prot);
    kcal += est.kcal; prot += est.prot;
    linhas.push(`• ${r.refeicao}: ~${k(est.kcal)} kcal · ${k(est.prot)} g prot`);
  }
  return `🍽️ Anotei o seu dia por refeição: ~*${k(kcal)} kcal* · ${k(prot)} g de proteína\n${linhas.join("\n")}\n${await linhaDoDia()}\n_Estimativa pela porção comum; receitas salvas usam os números delas._`;
}

/** Foto do prato com legenda "comi isso": faixa de calorias (foto erra muito). */
export async function comidaPorFoto(base64: string, mimetype: string, caption: string, opts: ProviderOptions): Promise<string> {
  // As refeições dele se repetem (06/12: "use os dados anteriores que não tiver na foto"): a foto é comparada com as
  // receitas salvas e as refeições recentes; receita reconhecida usa os números dela, o resto usa as quantidades de antes.
  const receitas = await listarReceitas().catch(() => []);
  const recentes = [...new Set((await prisma.corpoLog.findMany({ where: { kind: "comida", createdAt: { gte: new Date(Date.now() - 14 * DIA) } }, orderBy: { createdAt: "desc" }, take: 40, select: { note: true } }))
    .map((c) => { try { return String((JSON.parse(c.note || "{}") as { texto?: string }).texto ?? ""); } catch { return ""; } })
    .filter(Boolean))].slice(0, 15);
  const resp = await generateVisionResponse(
    base64,
    mimetype,
    `Foto de um prato de comida. Legenda dele: "${caption}".\n` +
      (receitas.length ? `Receitas que ele faz sempre (nome: ingredientes): ${receitas.map((r) => `${r.nome}: ${r.ingredientes.map((i) => i.texto).join(", ")}`).join(" | ")}.\n` : "") +
      (recentes.length ? `Refeições recentes dele (as quantidades costumam se repetir): ${recentes.join(" | ")}.\n` : "") +
      `Se o prato for uma das receitas (mesmo que algum ingrediente não apareça na foto, como aveia por baixo da fruta), responda "receita" com o nome exato e, em "extras", só o que está a mais além da receita. Senão, liste os alimentos com as gramas, usando as quantidades das refeições recentes quando for o mesmo prato. Diga uma faixa de calorias (do prato inteiro, ou só dos extras se houver receita) e a proteína. Responda só JSON: {"receita":null,"extras":[],"itens":[{"alimento":"arroz branco","gramas":150}],"min":500,"max":800,"prot":35}`,
    opts,
  );
  const j = JSON.parse(resp.match(/\{[\s\S]*\}/)?.[0] ?? "{}") as { receita?: string | null; extras?: { alimento: string; gramas: number }[]; itens?: { alimento: string; gramas: number }[]; min?: number; max?: number; prot?: number };
  const rec = j.receita ? receitas.find((r) => r.nome.toLowerCase() === String(j.receita).toLowerCase()) : undefined;
  if (rec) {
    await comiReceita(rec);
    const extras = j.extras ?? [];
    let txt = `📸🍳 Reconheci a sua receita: *${rec.nome}* · ~${k(rec.porcao.kcal)} kcal · ${k(rec.porcao.proteina)} g de proteína.`;
    if (extras.length && j.min && j.max) {
      const meio = (j.min + j.max) / 2, p = j.prot && j.prot > 0 && j.prot < 200 ? j.prot : 0;
      await registrar(`foto: ${extras.map((i) => i.alimento).join(", ")} (junto com ${rec.nome})`, meio, p, [j.min, j.max]);
      txt += `\n➕ A mais: ${extras.map((i) => `${i.alimento} (~${k(i.gramas)} g)`).join(", ")} · ~${k(meio)} kcal.`;
    }
    return `${txt}\n${await linhaDoDia()}`;
  }
  if (!j.itens?.length || !j.min || !j.max) return "📸 Não consegui ver bem o prato. Se quiser, escreva: *comi arroz, feijão e frango*.";
  const meio = (j.min + j.max) / 2;
  const prot = j.prot && j.prot > 0 && j.prot < 300 ? j.prot : 0;
  // Com as gramas: a próxima foto do mesmo prato usa estas quantidades (06/12).
  await registrar(`foto: ${j.itens.map((i) => `${i.alimento} ${k(i.gramas)} g`).join(", ")}${caption ? ` (${caption.slice(0, 80)})` : ""}`, meio, prot, [j.min, j.max]);
  return `📸🍽️ Vi: ${j.itens.map((i) => `${i.alimento} (~${k(i.gramas)} g)`).join(", ")}.\nEntre *${k(j.min)} e ${k(j.max)} kcal* — anotei ~${k(meio)}${prot ? ` · ~${k(prot)} g de proteína` : ""}.\n${await linhaDoDia()}\n_Por foto a conta erra bastante; escrevendo (ex.: comi 2 conchas de feijão) fica mais certo._`;
}

/** Cardápio/receita com o que ele comprou nas notas dos últimos 14 dias e a meta de calorias. */
async function cardapio(pedido: string, opts: ProviderOptions): Promise<string> {
  const itens = await prisma.invoiceItem.findMany({
    where: { amount: { gt: 0 }, financeEntry: { OR: [{ purchaseDate: { gte: new Date(todayBRT().getTime() - 14 * DIA) } }, { purchaseDate: null, date: { gte: new Date(todayBRT().getTime() - 14 * DIA) } }] } },
    select: { name: true, category: true },
  });
  const comida = [...new Set(itens.filter((i) => !["Limpeza", "Higiene e beleza", "Farmácia", "Descontos"].includes(normalizeItemCategory(i))).map((i) => i.name))];
  const meta = (await corpoNumeros()).kcal?.meta;
  const { content } = await generateResponse(
    [{ role: "user", content: `Pedido dele: "${pedido}".\nO que ele comprou no mercado nas últimas 2 semanas (nomes de nota fiscal): ${comida.length ? comida.join("; ") : "(sem notas recentes)"}.\n${meta ? `Meta dele: ~${meta} kcal por dia, para perder peso.` : ""}\nResponda em português do WhatsApp, curto (até 15 linhas): use primeiro o que ele já tem em casa, comida brasileira simples de fazer, com calorias aproximadas por refeição${meta ? " somando perto da meta" : ""}. Se precisar comprar algo, diga no fim em uma linha. Sem sermão e sem falar de médico.` }],
    "Você é a secretária dele e ajuda a montar refeições práticas com o que tem em casa.",
    0.4,
    700,
    opts,
  );
  return `🥗 ${content.trim()}\n_Calorias aproximadas._`;
}

/**
 * Print do resumo de treino (app Zepp do relógio, ou outro app): vira cardio no Corpo e conta como dia ativo.
 * Alternativa grátis ao Strava (24/11: a API pedia assinatura). null = o print não é de treino.
 */
export async function treinoPorPrint(base64: string, mimetype: string, opts: ProviderOptions): Promise<string | null> {
  const resp = await generateVisionResponse(
    base64,
    mimetype,
    'Este print é o resumo de um TREINO/ATIVIDADE FÍSICA de um app de relógio ou de academia (Zepp, Amazfit, Strava, Samsung Health…)? Se for, extraia. Responda só JSON: {"treino":true,"atividade":"caminhada|corrida|bike|esteira|musculação|natação|elíptico|outro","min":32,"km":3.4,"kcal":250,"fc":118,"data":"AAAA-MM-DD ou null"}. Se não for treino: {"treino":false}.',
    opts,
  );
  const j = JSON.parse(resp.match(/\{[\s\S]*\}/)?.[0] ?? "{}") as { treino?: boolean; atividade?: string; min?: number; km?: number | null; kcal?: number | null; fc?: number | null; data?: string | null };
  if (!j.treino || !(j.min && j.min > 0 && j.min < 600)) return null;
  const hoje = todayBRT();
  const at = j.data && /^\d{4}-\d{2}-\d{2}$/.test(j.data) && new Date(`${j.data}T12:00:00`) <= hoje ? new Date(`${j.data}T12:00:00`) : hoje;
  const peso = (await prisma.corpoLog.findFirst({ where: { kind: "peso", value: { not: null } }, orderBy: { at: "desc" } }))?.value ?? 80;
  const met: Record<string, number> = { corrida: 9.8, caminhada: 3.5, bike: 7.5, esteira: 5, "musculação": 5, "natação": 8, "elíptico": 5 };
  const kcal = Math.round(j.kcal && j.kcal > 0 ? j.kcal : ((met[j.atividade ?? ""] ?? 5) * peso * j.min) / 60);
  // Mesmo treino mandado duas vezes (mesmo dia, tipo e tempo) não duplica.
  const igual = await prisma.corpoLog.findFirst({ where: { kind: "cardio", at: { gte: new Date(at.getTime() - DIA / 2), lt: new Date(at.getTime() + DIA / 2) }, note: { contains: `"min":${Math.round(j.min)},` } } });
  if (!igual) {
    await prisma.corpoLog.create({ data: { kind: "cardio", value: kcal, at, note: JSON.stringify({ atividade: j.atividade ?? "treino", min: Math.round(j.min), km: j.km ?? null, fc: j.fc ?? null, fonte: "print" }) } });
    const ja = await prisma.corpoLog.findFirst({ where: { kind: "academia", at: { gte: new Date(at.getTime() - DIA / 2), lt: new Date(at.getTime() + DIA / 2) } } });
    if (!ja) await prisma.corpoLog.create({ data: { kind: "academia", at, note: "print" } });
  }
  const dd = `${String(at.getDate()).padStart(2, "0")}/${String(at.getMonth() + 1).padStart(2, "0")}`;
  return `⌚ ${igual ? "Esse treino já estava anotado" : "Treino anotado"} (${dd}): *${j.atividade ?? "treino"}* · ${Math.round(j.min)} min${j.km ? ` · ${String(j.km).replace(".", ",")} km` : ""} · ~${k(kcal)} kcal${j.fc ? ` · FC média ${j.fc}` : ""}. Conta como dia ativo.`;
}

