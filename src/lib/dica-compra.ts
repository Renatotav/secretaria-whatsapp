// "Olhando sua compra" (02/12/2026, ele: "fiz as compras, foi dado alguma dica? tudo eu tô tentando melhorar só,
// quero tua parceria"). Depois de cada nota de mercado, 2–3 linhas de parceiro: o que foi bom e UMA troca fácil.

import { generateResponse, type ProviderOptions } from "./openai";
import { normalizeItemCategory } from "./finance-taxonomy";

const NAO_COMIDA = ["Limpeza", "Higiene e beleza", "Higiene Pessoal", "Farmácia", "Descontos", "Desconto / Ajuste", "Essenciais"];

export async function dicaDaCompra(itens: { name: string; amount: number; category: string }[], opts: ProviderOptions): Promise<string> {
  // Pelo nome também (02/12: o Closeup veio como mercado e virou "troca o creme dental").
  const naoComidaNome = /creme\s*dent|escova|sabonete|shampoo|condicion|desodor|papel\s*hig|detergente|sab[aã]o|amaciante|desinfet|esponja|fralda|absorvente/i;
  const comida = itens.filter((i) => i.amount > 0 && !NAO_COMIDA.includes(normalizeItemCategory(i)) && !naoComidaNome.test(i.name));
  if (comida.length < 3) return "";
  try {
    const { content } = await generateResponse(
      [{
        role: "user",
        content:
          // Sem preço: a SEFAZ dá o preço cheio e o desconto só no total (02/12: "ovos por R$ 17,89", pagou 9,99).
          `Compra de mercado dele (só comida): ${comida.map((i) => i.name).join("; ")}.\n` +
          "Contexto (NÃO é desta compra): ele quer perder peso comendo comida de verdade, ~130 g de proteína por dia, pagando com o VR (~R$ 165 por semana); em casa costuma comer mingau de aveia com maçã, cuscuz, ovo, queijo coalho e frango.\n" +
          "Fale SÓ dos itens da lista acima: nunca cite como comprado algo que não está nela. " +
          "Escreva como parceiro, em até 3 linhas curtas de WhatsApp: (1) um elogio ESPECÍFICO a algo bom DA LISTA (se a lista só tem beliscador, pule o elogio, sem julgar); (2) UMA troca fácil e concreta para a próxima, só de item ultraprocessado ou beliscador (salgadinho, salgado congelado, embutido, refrigerante, biscoito recheado, molho pronto) → algo de preço parecido e mais nutritivo, com o porquê em poucas palavras; café, arroz, feijão, frutas, legumes, carnes, ovos, laticínios simples, aveia, granola, pão de forma e stevia NÃO se trocam (são escolhas dele); se não houver ultraprocessado, não sugira troca; (3) se faltou proteína para a semana, diga o que comprar a mais (sem inventar números de gramas ou calorias). " +
          "Não cite preços nem valores em reais. Sem sermão, sem proibir, sem falar de cerveja ou bebida, sem citar médico. Português simples.",
      }],
      "Você é a parceira dele na dieta: prática, gentil e direta.",
      0.5,
      220,
      opts,
    );
    const t = content.trim();
    if (!t || citaForaDaNota(t, comida.map((i) => i.name))) return ""; // melhor sem dica do que inventar a compra (18/12/2026)
    return `\n\n💚 *Olhando sua compra:*\n${t}`;
  } catch {
    return ""; // a nota já foi salva; a dica é extra
  }
}

/** A IA elogiou comida do perfil dele que não está na nota ("cuscuz, ovo e frango" numa compra só de salgadinho; 18/12/2026)? */
export function citaForaDaNota(texto: string, itens: string[]): boolean {
  const sem = (x: string) => x.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const nota = sem(itens.join(" "));
  const dica = sem(texto);
  // Só o que vem do perfil; as sugestões de troca ("pipoca", "mais ovo") são ditas como "pra próxima"/"vale somar".
  const perfil: [RegExp, RegExp][] = [
    [/\bcuscuz\b/, /cuscuz|flocao|milho flocado/],
    [/mingau|\baveia\b/, /aveia/],
    [/\bmaca\b/, /\bmaca\b/],
    [/granola/, /granola/],
    [/queijo coalho/, /coalho/],
  ];
  return perfil.some(([naDica, naNota]) => naDica.test(dica) && !naNota.test(nota));
}
