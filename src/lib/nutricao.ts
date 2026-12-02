// Macros e micronutrientes (01/12/2026, pedido dele: "comer limpo, macro e micronutriente, receitas").
// Macros vêm da tabela Alimento (TACO no banco); micros de src/data/taco-micros.json (mesmos ids, TACO pública).

import micros from "@/data/taco-micros.json";

export type Nutrientes = {
  kcal: number; proteina: number; carbo: number; gordura: number; fibra: number;
  calcio: number; ferro: number; magnesio: number; potassio: number; sodio: number; zinco: number; vitC: number; vitA: number;
};

const ORDEM = ["calcio", "ferro", "magnesio", "potassio", "sodio", "zinco", "vitC", "vitA"] as const;

/** Meta por dia para homem adulto (referências usuais de ingestão; sódio é teto, não meta). */
export const METAS_DIA: Record<Exclude<keyof Nutrientes, "kcal" | "proteina" | "carbo" | "gordura">, { meta: number; unid: string; nome: string; teto?: boolean }> = {
  fibra: { meta: 30, unid: "g", nome: "Fibra" },
  calcio: { meta: 1000, unid: "mg", nome: "Cálcio" },
  ferro: { meta: 8, unid: "mg", nome: "Ferro" },
  magnesio: { meta: 400, unid: "mg", nome: "Magnésio" },
  potassio: { meta: 3400, unid: "mg", nome: "Potássio" },
  sodio: { meta: 2000, unid: "mg", nome: "Sódio", teto: true },
  zinco: { meta: 11, unid: "mg", nome: "Zinco" },
  vitC: { meta: 90, unid: "mg", nome: "Vitamina C" },
  vitA: { meta: 900, unid: "mcg", nome: "Vitamina A" },
};

export const zero = (): Nutrientes => ({ kcal: 0, proteina: 0, carbo: 0, gordura: 0, fibra: 0, calcio: 0, ferro: 0, magnesio: 0, potassio: 0, sodio: 0, zinco: 0, vitC: 0, vitA: 0 });

/** Soma os nutrientes de uma lista de { alimento da TACO, gramas }. */
export function somaNutrientes(itens: { alimento: { id: number; kcal: number; proteina: number; carbo: number; gordura: number; fibra: number | null }; gramas: number }[]): Nutrientes {
  const t = zero();
  const dados = (micros as { dados: Record<string, number[]> }).dados;
  for (const { alimento: a, gramas } of itens) {
    const f = Math.max(0, gramas) / 100;
    t.kcal += a.kcal * f; t.proteina += a.proteina * f; t.carbo += a.carbo * f; t.gordura += a.gordura * f; t.fibra += (a.fibra ?? 0) * f;
    const m = dados[String(a.id)];
    if (m) ORDEM.forEach((k, i) => { t[k] += (m[i] ?? 0) * f; });
  }
  return Object.fromEntries(Object.entries(t).map(([k, v]) => [k, Math.round(v * 10) / 10])) as Nutrientes;
}

/** Divide por porções (para "comi 1 porção"). */
export function porPorcao(n: Nutrientes, porcoes: number): Nutrientes {
  const p = Math.max(1, porcoes);
  return Object.fromEntries(Object.entries(n).map(([k, v]) => [k, Math.round((v / p) * 10) / 10])) as Nutrientes;
}
