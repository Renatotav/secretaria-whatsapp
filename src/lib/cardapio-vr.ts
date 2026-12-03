// Cardápio da semana no VR (01/12/2026, pedido dele: "dieta com o VR, comer limpo, macro e micro, receitas").
// A IA monta 4 refeições com 2 opções (comida de verdade, o que ele já compra e as receitas dele) e a
// lista de compras da semana com os preços das notas; os números de nutrição saem da TACO, não da IA.

import { prisma } from "./prisma";
import { todayBRT } from "./dates";
import { generateResponse, type ProviderOptions } from "./openai";
import { somaNutrientes, zero, type Nutrientes } from "./nutricao";
import { listarReceitas } from "./receitas";
import { corpoNumeros } from "./corpo";

const KEY = "cardapio:vr";
const DIA = 86_400_000;
/** VR do mês (vale-feriado à parte) dividido pelas semanas do mês. */
export const VR_SEMANA = Math.round(((715.32 * 12) / 52) * 100) / 100;

type Ingr = { texto: string; alimentoId: number | null; gramas: number };
export type Opcao = { nome: string; ingredientes: Ingr[]; preparo: string[]; minutos: number | null; receitaId?: string | null; nutri?: Nutrientes };
export type Refeicao = { refeicao: string; opcoes: Opcao[] };
export type Cardapio = { geradoEm: string; refeicoes: Refeicao[]; compras: { item: string; quantidade: string; preco: number }[]; dicas: string[]; dias: { a: Nutrientes; b: Nutrientes }; metaKcal: number | null; metaProt: number | null; vrSemana: number };

export async function cardapioSalvo(): Promise<Cardapio | null> {
  const r = await prisma.flowState.findUnique({ where: { key: KEY } });
  return (r?.value as Cardapio | undefined) ?? null;
}

const KEY_PREF = "cardapio:preferencias";
/** O que ele fixou ("café da manhã sempre o mingau"): vale em todo cardápio até ele trocar. */
export async function preferenciasCardapio(): Promise<string> {
  const r = await prisma.flowState.findUnique({ where: { key: KEY_PREF } });
  return ((r?.value as { texto?: string } | undefined)?.texto ?? "").trim();
}

export async function gerarCardapio(opts: ProviderOptions, pedidoNovo = ""): Promise<Cardapio> {
  // Pedido novo vira a preferência guardada; vazio usa a guardada (02/12: "vai ser diário, quero praticidade").
  if (pedidoNovo.trim()) await prisma.flowState.upsert({ where: { key: KEY_PREF }, create: { key: KEY_PREF, value: { texto: pedidoNovo.trim() } }, update: { value: { texto: pedidoNovo.trim() } } });
  const pedido = pedidoNovo.trim() || (await preferenciasCardapio());
  const hoje = todayBRT();
  const [taco, receitas, numeros, itens] = await Promise.all([
    prisma.alimento.findMany({ select: { id: true, nome: true }, orderBy: { id: "asc" } }),
    listarReceitas(),
    corpoNumeros().catch(() => null),
    prisma.invoiceItem.findMany({
      where: { amount: { gt: 0 }, category: { notIn: ["Higiene Pessoal", "Higiene e beleza", "Limpeza", "Farmácia", "Descontos", "Desconto / Ajuste", "Essenciais", "Bebidas Alcoólicas"] }, financeEntry: { purchaseDate: { gte: new Date(hoje.getTime() - 60 * DIA) } } },
      select: { name: true, quantity: true, unitPrice: true, amount: true },
      orderBy: { createdAt: "desc" },
      take: 120,
    }),
  ]);
  const precos = [...new Map(itens.map((i) => [i.name.toLowerCase(), `${i.name} — R$ ${(i.unitPrice || i.amount / Math.max(1, i.quantity)).toFixed(2)}${i.quantity < 1 ? "/kg" : ""}`])).values()].slice(0, 80);
  const pesoMeta = (await prisma.corpoLog.findFirst({ where: { kind: "meta" }, orderBy: { at: "desc" } }))?.value ?? null;
  const metaKcal = numeros?.kcal?.meta ?? null;
  const metaProt = pesoMeta ? Math.round(1.6 * pesoMeta) : null;

  const pedir = async (extra: string) => (await generateResponse(
    [{
      role: "user",
      content: extra +
        `Monte o cardápio da semana dele (repete a semana toda; ele cozinha simples, airfryer e fogão, e prefere repetir o que já faz). ${pedido ? `Pedido fixo dele (obedeça sempre; se cita uma receita dele, use a receita pelo id nas duas opções daquela refeição): "${pedido}". ` : ""}` +
        `Meta por dia: ${metaKcal ? `~${metaKcal} kcal` : "perder peso"}${metaProt ? `, ~${metaProt} g de proteína` : ""}, fibra ~30 g, pouco sódio. Comer limpo: comida de verdade, quase nada ultraprocessado (nada de nuggets, salgadinho, embutido). ` +
        `Dinheiro: só o VR, ~R$ ${VR_SEMANA.toFixed(2)} por semana para tudo. Use o que ele já compra (preços reais das notas abaixo) e inclua feijão, legumes e fruta para fibra, potássio e vitamina C.\n` +
        `4 refeições (Café da manhã, Almoço, Lanche, Jantar), cada uma com 2 opções diferentes. Quando servir, use as receitas dele pelo id.\n` +
        `Receitas dele: ${receitas.length ? receitas.map((r) => `${r.id} = ${r.nome} (${Math.round(r.porcao.kcal)} kcal, ${Math.round(r.porcao.proteina)} g prot)`).join("; ") : "nenhuma ainda"}.\n` +
        `Compras e preços recentes (nota fiscal): ${precos.join("; ") || "sem notas"}.\n\n` +
        'Responda SÓ JSON: {"refeicoes":[{"refeicao":"Café da manhã","opcoes":[{"nome":"Cuscuz de airfryer","receitaId":"id ou null","minutos":20,"ingredientes":[{"texto":"80 g de flocão","alimentoId":33,"gramas":80}],"preparo":["passo curto"]}]}],"compras":[{"item":"Filé de peito de frango","quantidade":"1,5 kg","preco":39.0}],"dicas":["frase curta"]}\n' +
        "Ingredientes: alimentoId da TACO abaixo no estado em que entra (cru se vai cozinhar); água/sal/temperos sem id e 0 g. Equivalências: flocão = 'Farinha, de milho, amarela'; queijo coalho = 'Queijo, minas, meia cura'; granola = 'Granola (rótulo dele)'; maçã = 'Maçã, Fuji, com casca, crua' (nunca 'Banana, maçã', que é banana). Compras: a semana inteira, preço estimado pelos preços das notas; total até o VR da semana. Dicas: até 3, práticas (preparar marmita, congelar frango cozido).\n\nTACO (id|nome):\n" +
        taco.map((a) => `${a.id}|${a.nome}`).join("\n"),
    }],
    "Você é nutricionista prática e econômica. Português do Brasil. Sem sermão, sem citar médico ou remédio.",
    0.3,
    5000,
    opts,
  )).content;
  const le = (txt: string) => JSON.parse(txt.match(/\{[\s\S]*\}/)?.[0] ?? "{}") as Partial<Cardapio>;
  const somaCompras = (x: Partial<Cardapio>) => (x.compras ?? []).reduce((t, c) => t + (Number(c.preco) || 0), 0);
  let j = le(await pedir(""));
  // Passou do VR (01/12: a 1ª lista deu R$ 208 para R$ 165): pede de novo com o valor a cortar e fica com a mais barata.
  if (somaCompras(j) > VR_SEMANA * 1.05) {
    const outra = le(await pedir(`ATENÇÃO: a lista de compras da última tentativa somou R$ ${somaCompras(j).toFixed(2)} e o máximo é R$ ${VR_SEMANA.toFixed(2)}. Monte de novo cabendo no VR: troque por itens mais baratos (ovo, frango, feijão, arroz, sardinha, banana, legumes da estação) e quantidades só da semana.\n\n`).catch(() => "{}"));
    if ((outra.refeicoes ?? []).length && somaCompras(outra) < somaCompras(j)) j = outra;
  }
  const validos = new Map((await prisma.alimento.findMany()).map((a) => [a.id, a]));
  const porId = new Map(receitas.map((r) => [r.id, r]));
  const limpaOp = (o: Opcao): Opcao => {
    const rec = o.receitaId ? porId.get(String(o.receitaId)) : undefined;
    const ingredientes = rec
      ? rec.ingredientes.map((i) => ({ ...i }))
      : (o.ingredientes ?? []).slice(0, 20).map((i) => ({ texto: String(i.texto ?? "").slice(0, 80), alimentoId: i.alimentoId != null && validos.has(Number(i.alimentoId)) ? Number(i.alimentoId) : null, gramas: Math.max(0, Math.min(2000, Number(i.gramas) || 0)) }));
    const nutri = rec ? rec.porcao : somaNutrientes(ingredientes.flatMap((i) => (i.alimentoId != null ? [{ alimento: validos.get(i.alimentoId)!, gramas: i.gramas }] : [])));
    return { nome: String(rec?.nome ?? o.nome ?? "Opção").slice(0, 60), receitaId: rec?.id ?? null, minutos: Number(o.minutos) > 0 ? Math.round(Number(o.minutos)) : rec?.minutos ?? null, ingredientes, preparo: rec ? rec.preparo : (o.preparo ?? []).slice(0, 10).map((p) => String(p).slice(0, 240)), nutri };
  };
  const refeicoes = (j.refeicoes ?? []).slice(0, 6).map((r) => ({ refeicao: String(r.refeicao ?? "Refeição").slice(0, 30), opcoes: (r.opcoes ?? []).slice(0, 3).map(limpaOp) })).filter((r) => r.opcoes.length);
  if (!refeicoes.length) throw new Error("cardápio vazio");
  const somaDia = (k: 0 | 1) => refeicoes.reduce((t, r) => {
    const n = (r.opcoes[k] ?? r.opcoes[0]).nutri ?? zero();
    return Object.fromEntries(Object.keys(t).map((x) => [x, Math.round(((t as Record<string, number>)[x] + (n as Record<string, number>)[x]) * 10) / 10])) as Nutrientes;
  }, zero());
  const cardapio: Cardapio = {
    geradoEm: new Date().toISOString(),
    refeicoes,
    compras: (j.compras ?? []).slice(0, 30).map((c) => ({ item: String(c.item ?? "").slice(0, 60), quantidade: String(c.quantidade ?? "").slice(0, 30), preco: Math.max(0, Math.round((Number(c.preco) || 0) * 100) / 100) })),
    dicas: (j.dicas ?? []).slice(0, 3).map((d) => String(d).slice(0, 200)),
    dias: { a: somaDia(0), b: somaDia(1) },
    metaKcal,
    metaProt,
    vrSemana: VR_SEMANA,
  };
  const value = JSON.parse(JSON.stringify(cardapio));
  await prisma.flowState.upsert({ where: { key: KEY }, create: { key: KEY, value }, update: { value } });
  return cardapio;
}

const k = (v: number) => Math.round(v).toLocaleString("pt-BR");
const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

export function resumoCardapio(c: Cardapio): string {
  const total = c.compras.reduce((t, x) => t + x.preco, 0);
  return `🥗 *Cardápio da semana no VR*\n` +
    c.refeicoes.map((r) => `*${r.refeicao}:* ${r.opcoes.map((o) => `${o.nome} (${k(o.nutri?.kcal ?? 0)} kcal)`).join(" *ou* ")}`).join("\n") +
    `\n\n📊 Um dia (opções 1): ~${k(c.dias.a.kcal)} kcal · ${k(c.dias.a.proteina)} g proteína · ${k(c.dias.a.fibra)} g fibra` +
    `\n🛒 Compras da semana: ~${brl(total)} de ${brl(c.vrSemana)} do VR` +
    (c.dicas.length ? `\n💡 ${c.dicas[0]}` : "") +
    `\n\nReceitas, lista de compras e micronutrientes no app: *Nutrição e peso*.`;
}

/** WhatsApp: "cardápio da semana" / "monta meu cardápio do vr" (gera) e "meu cardápio" (mostra o salvo). */
export async function applyCardapioCommand(text: string, opts: ProviderOptions): Promise<string | null> {
  const t = text.trim();
  if (/^\s*(?:monta|faz|gera|refaz|novo)\s+(?:o\s+|um\s+|meu\s+)?card[aá]pio\s+(?:da\s+semana|do\s+vr|no\s+vr|semanal)\b/i.test(t) || /^\s*card[aá]pio\s+(?:da\s+semana|do\s+vr|no\s+vr)\s*\??$/i.test(t)) {
    const extra = t.replace(/^\s*(?:monta|faz|gera|refaz|novo)?\s*(?:o\s+|um\s+|meu\s+)?card[aá]pio\s+(?:da\s+semana|do\s+vr|no\s+vr|semanal)\s*[,:.-]?\s*/i, "").trim();
    const c = await gerarCardapio(opts, extra).catch(() => null);
    return c ? resumoCardapio(c) : "🥗 Não consegui montar o cardápio agora. Tente de novo em alguns minutos.";
  }
  // "lista de compras" (02/12): a do cardápio da semana, para levar ao mercado.
  if (/^\s*(?:minha\s+|a\s+)?lista\s+(?:de\s+)?compras?(?:\s+da\s+semana)?\s*\??$/i.test(t)) {
    const c = await cardapioSalvo();
    if (!c?.compras.length) return "🛒 Ainda não tem cardápio da semana. Mande *monta meu cardápio da semana* que a lista vem junto.";
    const total = c.compras.reduce((s, x) => s + x.preco, 0);
    return `🛒 *Lista da semana* (~${brl(total)} de ${brl(c.vrSemana)} do VR)\n${c.compras.map((x) => `☐ ${x.item} — ${x.quantidade} (~${brl(x.preco)})`).join("\n")}`;
  }
  if (/^\s*(?:meu\s+)?card[aá]pio\s*\??$/i.test(t)) {
    const c = await cardapioSalvo();
    return c ? resumoCardapio(c) : "🥗 Ainda não tem cardápio. Mande *monta meu cardápio da semana* que eu faço com o seu VR.";
  }
  return null;
}
