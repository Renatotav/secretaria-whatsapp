// Tendência do peso (01/12/2026, referência: linha suavizada sobre os pesos do dia).
// Média que esquece 10% por dia: a balança oscila 1–2 kg de água e comida; a tendência mostra o caminho.

/** Mesmo tamanho de `pesos`: o valor da tendência em cada pesagem (dias sem pesar contam pelo intervalo). */
export function tendenciaPeso(pesos: { at: string; value: number }[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < pesos.length; i++) {
    if (i === 0) { out.push(pesos[0].value); continue; }
    const dias = Math.max(0, (new Date(pesos[i].at).getTime() - new Date(pesos[i - 1].at).getTime()) / 86_400_000);
    const peso = 1 - Math.pow(0.9, Math.max(1, dias)); // 1 dia = 10%; 7 dias sem pesar ≈ 52%
    out.push(out[i - 1] + peso * (pesos[i].value - out[i - 1]));
  }
  return out.map((v) => Math.round(v * 10) / 10);
}
