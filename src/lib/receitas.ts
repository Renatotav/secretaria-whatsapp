// Minhas receitas (01/12/2026): ele cola a receita (de outra IA ou do jeito dele) e a secretária
// guarda com os ingredientes ligados à TACO; macros e micros saem da tabela, não do chute de ninguém.
// "comi o cuscuz" registra a porção com esses números. Fica no FlowState "receitas" (sem tabela nova).

import { randomBytes } from "node:crypto";
import { prisma } from "./prisma";
import { todayBRT } from "./dates";
import { generateResponse, type ProviderOptions } from "./openai";
import { porPorcao, somaNutrientes, type Nutrientes } from "./nutricao";

const KEY = "receitas";
export type Ingrediente = { texto: string; alimentoId: number | null; gramas: number };
export type Receita = { id: string; nome: string; porcoes: number; ingredientes: Ingrediente[]; preparo: string[]; minutos: number | null; criadaEm: string };
export type ReceitaComNutri = Receita & { total: Nutrientes; porcao: Nutrientes; semTabela: string[] };

const sem = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

async function ler(): Promise<Receita[]> {
  const r = await prisma.flowState.findUnique({ where: { key: KEY } });
  return (r?.value as Receita[] | undefined) ?? [];
}
async function gravar(lista: Receita[]): Promise<void> {
  const value = JSON.parse(JSON.stringify(lista));
  await prisma.flowState.upsert({ where: { key: KEY }, create: { key: KEY, value }, update: { value } });
}

export async function listarReceitas(): Promise<ReceitaComNutri[]> {
  const lista = await ler();
  const ids = [...new Set(lista.flatMap((r) => r.ingredientes.map((i) => i.alimentoId).filter((x): x is number => x != null)))];
  const alimentos = new Map((await prisma.alimento.findMany({ where: { id: { in: ids } } })).map((a) => [a.id, a]));
  return lista.map((r) => {
    const itens = r.ingredientes.flatMap((i) => (i.alimentoId != null && alimentos.has(i.alimentoId) ? [{ alimento: alimentos.get(i.alimentoId)!, gramas: i.gramas }] : []));
    const total = somaNutrientes(itens);
    return { ...r, total, porcao: porPorcao(total, r.porcoes), semTabela: r.ingredientes.filter((i) => i.alimentoId == null && i.gramas > 0).map((i) => i.texto) };
  });
}

/** Texto colado parece receita? (tem ingredientes e modo de preparo) */
export function pareceReceita(texto: string): boolean {
  // Também do jeito dele, curto (02/12): "Receita do mingau. 40 de aveia, 80 g de maçã, adoçante e canela".
  if (/^\s*(?:minha\s+)?receita\s+(?:d[oa]s?|de)\s+\S+[\s\S]*\d/i.test(texto)) return true;
  return texto.length > 80 && /ingredientes/i.test(texto) && /(modo de preparo|preparo|como fazer)/i.test(texto);
}

/** A IA lê a receita e liga cada ingrediente a um alimento da TACO, com gramas. */
export async function salvarReceita(texto: string, opts: ProviderOptions): Promise<ReceitaComNutri> {
  const taco = await prisma.alimento.findMany({ select: { id: true, nome: true }, orderBy: { id: "asc" } });
  const { content } = await generateResponse(
    [{
      role: "user",
      content:
        `Receita colada por ele:\n"""\n${texto.slice(0, 4000)}\n"""\n\n` +
        "Transforme em JSON. Para cada ingrediente, escolha o alimento MAIS PARECIDO da tabela TACO abaixo no estado em que entra na receita (cru se vai ser cozido na receita). Equivalências (a TACO não tem estes): flocão/cuscuz de milho = 'Farinha, de milho, amarela'; queijo coalho = 'Queijo, minas, meia cura'; granola = 'Granola (rótulo dele)'; maçã = 'Maçã, Fuji, com casca, crua' (nunca 'Banana, maçã', que é banana); pão de forma = 'Pão, trigo, forma, integral'; peito de frango = 'Frango, peito, sem pele, cru' e a quantidade em gramas (ovo inteiro ≈ 50 g; fatia de queijo coalho ≈ 22 g; colher de sopa de óleo ≈ 8 g). Água e sal: alimentoId null e gramas 0. " +
        'Nome com a grafia certa mesmo que ele escreva errado (ex.: "mingal" → "Mingau"). Se não vier modo de preparo, escreva 2 ou 3 passos simples e óbvios para os ingredientes. ' +
        'Responda SÓ JSON: {"nome":"nome curto","porcoes":1,"minutos":20,"ingredientes":[{"texto":"80 g de flocão de milho","alimentoId":33,"gramas":80}],"preparo":["passo curto 1","passo 2"]}\n\nTACO (id|nome):\n' +
        taco.map((a) => `${a.id}|${a.nome}`).join("\n"),
    }],
    "Você organiza receitas em dados. Nunca invente ingredientes que não estão no texto.",
    0,
    1500,
    opts,
  );
  const j = JSON.parse(content.match(/\{[\s\S]*\}/)?.[0] ?? "{}") as Partial<Receita>;
  const validos = new Set(taco.map((a) => a.id));
  const receita: Receita = {
    id: randomBytes(6).toString("hex"),
    nome: String(j.nome || "Receita").slice(0, 60),
    porcoes: Math.max(1, Math.min(20, Math.round(Number(j.porcoes) || 1))),
    minutos: Number(j.minutos) > 0 ? Math.round(Number(j.minutos)) : null,
    ingredientes: (j.ingredientes ?? []).slice(0, 30).map((i) => ({
      texto: String(i.texto ?? "").slice(0, 80),
      alimentoId: i.alimentoId != null && validos.has(Number(i.alimentoId)) ? Number(i.alimentoId) : null,
      gramas: Math.max(0, Math.min(5000, Number(i.gramas) || 0)),
    })),
    preparo: (j.preparo ?? []).slice(0, 15).map((p) => String(p).slice(0, 300)),
    criadaEm: new Date().toISOString(),
  };
  if (!receita.ingredientes.length) throw new Error("não achei os ingredientes");
  const lista = (await ler()).filter((r) => sem(r.nome) !== sem(receita.nome)); // mesmo nome: substitui
  await gravar([...lista, receita].slice(-60));
  return (await listarReceitas()).find((r) => r.id === receita.id)!;
}

export async function apagarReceita(id: string): Promise<void> {
  await gravar((await ler()).filter((r) => r.id !== id));
}

/** Registra no Corpo que comeu (porções da receita). */
export async function comiReceita(r: ReceitaComNutri, porcoes = 1): Promise<void> {
  const kcal = Math.round(r.porcao.kcal * porcoes), prot = Math.round(r.porcao.proteina * porcoes);
  await prisma.corpoLog.create({ data: { kind: "comida", value: kcal, at: todayBRT(), note: JSON.stringify({ texto: `${porcoes !== 1 ? `${String(porcoes).replace(".", ",")}× ` : ""}${r.nome}`.slice(0, 200), prot, receita: r.id }) } });
}

const k = (v: number) => Math.round(v).toLocaleString("pt-BR");
export function resumoReceita(r: ReceitaComNutri): string {
  const p = r.porcao;
  return `🍳 *${r.nome}*${r.porcoes > 1 ? ` (${r.porcoes} porções)` : ""}\n` +
    `Por porção: *${k(p.kcal)} kcal* · ${k(p.proteina)} g proteína · ${k(p.carbo)} g carbo · ${k(p.gordura)} g gordura · ${String(p.fibra).replace(".", ",")} g fibra\n` +
    `Destaques: cálcio ${k(p.calcio)} mg · ferro ${String(p.ferro).replace(".", ",")} mg · potássio ${k(p.potassio)} mg · sódio ${k(p.sodio)} mg` +
    (r.semTabela.length ? `\n_Fora da tabela (não entrou na conta): ${r.semTabela.join(", ")}._` : "");
}

/** Quanto comeu: "comi metade do cuscuz", "comi 2 porções de …". */
function porcoesDoTexto(t: string): number {
  if (/\bmetade\b|\bmeia\b/i.test(t)) return 0.5;
  const m = t.match(/(\d+(?:[.,]\d)?)\s*(?:porç(?:ão|ões)|por[cç][aã]o|x)\b/i);
  return m ? Math.min(10, Number(m[1].replace(",", "."))) : 1;
}

/** WhatsApp: receita colada → salva; "comi o cuscuz" → registra; "minhas receitas" → lista. */
export async function applyReceitaCommand(text: string, opts: ProviderOptions): Promise<string | null> {
  const t = text.trim();
  if (/^\s*(?:minhas\s+)?receitas\s*\??$/i.test(t)) {
    const lista = await listarReceitas();
    return lista.length ? `🍳 Suas receitas:\n${lista.map((r) => `• *${r.nome}*: ${k(r.porcao.kcal)} kcal · ${k(r.porcao.proteina)} g proteína`).join("\n")}\n\nDepois de comer, mande *comi ${sem(lista[0].nome).split(" ")[0]}*.` : "🍳 Ainda não tem receita salva. Cole uma receita (com ingredientes e modo de preparo) que eu guardo e calculo.";
  }
  if (pareceReceita(t) || /^\s*(?:salva|guarda|nova)\s+(?:essa\s+|a\s+)?receita\b/i.test(t)) {
    const r = await salvarReceita(t, opts).catch(() => null);
    if (!r) return "🍳 Não consegui ler essa receita. Mande com os ingredientes (com quantidades) e o modo de preparo.";
    return `${resumoReceita(r)}\n\n✅ Guardei em *Minhas receitas*. Quando comer, mande *comi ${sem(r.nome).split(" ")[0]}* (ou *comi metade do ${sem(r.nome).split(" ")[0]}*).`;
  }
  const comi = t.match(/^\s*(?:comi|almocei|jantei|tomei)\s+(.{3,60})$/i);
  if (comi) {
    const lista = await listarReceitas();
    const pedido = sem(comi[1]).replace(/\b(o|a|um|uma|de|do|da|meu|minha|metade|meia|porcao|porcoes|\d+[.,]?\d*\s*x?)\b/g, " ").split(/\s+/).filter((p) => p.length > 2);
    // "mingal" acha o Mingau (04/12): palavra de 5+ letras vale sem a última letra.
    const tem = (nome: string, p: string) => sem(nome).includes(p) || (p.length >= 5 && sem(nome).includes(p.slice(0, -1)));
    const r = pedido.length ? lista.find((x) => pedido.every((p) => tem(x.nome, p))) : null;
    if (!r) return null; // não é receita salva: segue para o "comi…" normal
    const porcoes = porcoesDoTexto(t);
    await comiReceita(r, porcoes);
    return `🍳 Anotei: ${porcoes !== 1 ? `${String(porcoes).replace(".", ",")}× ` : ""}*${r.nome}* · ~${k(r.porcao.kcal * porcoes)} kcal · ${k(r.porcao.proteina * porcoes)} g proteína.`;
  }
  return null;
}

/**
 * Produtos de rótulo que a TACO não tem (02/12: a granola dele, Biosoft, foto do rótulo: 40 g = 142 kcal,
 * 3,4 g proteína, 3,0 g gordura, 2,9 g fibra). Entram na tabela Alimento no boot, com id acima da TACO (1–597).
 */
const ROTULOS = [{ id: 9001, nome: "Granola (rótulo dele)", grupo: "Rótulo", kcal: 355, carbo: 63, proteina: 8.5, gordura: 7.5, fibra: 7.3 }];

export async function garantirRotulos(): Promise<void> {
  for (const r of ROTULOS) await prisma.alimento.upsert({ where: { id: r.id }, create: r, update: r });
  // Receitas salvas antes contavam a granola como aveia: aponta para o rótulo.
  const lista = await ler();
  let mudou = false;
  for (const r of lista) for (const i of r.ingredientes) if (/granola/i.test(i.texto) && i.alimentoId !== 9001) { i.alimentoId = 9001; mudou = true; }
  if (mudou) await gravar(lista);
}
