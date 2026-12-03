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

/**
 * Gasto real pelos dados dele (02/12/2026, ideia de apps de dieta adaptativos): média do que comeu nos dias
 * registrados menos o que a tendência do peso mudou (1 kg ≈ 7.700 kcal). Só com dados suficientes
 * (≥ 10 dias de comida e ≥ 4 pesagens cobrindo ≥ 10 dias, nas últimas 3 semanas); antes disso, null.
 */
export function gastoPelosDados(
  pesos: { at: string; value: number }[],
  comidas: { at: string; kcal: number }[],
  hoje = new Date(),
): { gasto: number; dias: number } | null {
  const desde = hoje.getTime() - 21 * 86_400_000;
  const p = pesos.filter((x) => new Date(x.at).getTime() >= desde).sort((a, b) => a.at.localeCompare(b.at));
  const porDia = new Map<string, number>();
  for (const c of comidas) if (new Date(c.at).getTime() >= desde) porDia.set(c.at.slice(0, 10), (porDia.get(c.at.slice(0, 10)) ?? 0) + c.kcal);
  if (porDia.size < 10 || p.length < 4) return null;
  const dias = (new Date(p.at(-1)!.at).getTime() - new Date(p[0].at).getTime()) / 86_400_000;
  if (dias < 10) return null;
  const t = tendenciaPeso(p);
  const comeu = [...porDia.values()].reduce((s, v) => s + v, 0) / porDia.size;
  return { gasto: Math.round(comeu - ((t.at(-1)! - t[0]) * 7700) / dias), dias: porDia.size };
}

/**
 * Média do peso parada (03/12/2026, pedido dele): a tendência caiu menos de 0,3 kg em pelo menos 14 dias
 * (com ≥ 4 pesagens nas últimas 3 semanas). Devolve de quanto para quanto, ou null se está caindo ou falta dado.
 */
export function pesoParado(pesos: { at: string; value: number }[], hoje = new Date()): { de: number; para: number; dias: number } | null {
  const desde = hoje.getTime() - 21 * 86_400_000;
  const ordenados = [...pesos].sort((a, b) => a.at.localeCompare(b.at));
  const t = tendenciaPeso(ordenados);
  const idx = ordenados.map((p, i) => [p, i] as const).filter(([p]) => new Date(p.at).getTime() >= desde).map(([, i]) => i);
  if (idx.length < 4) return null;
  const ini = idx[0], fim = idx[idx.length - 1];
  const dias = Math.round((new Date(ordenados[fim].at).getTime() - new Date(ordenados[ini].at).getTime()) / 86_400_000);
  if (dias < 14 || t[ini] - t[fim] >= 0.3) return null;
  return { de: t[ini], para: t[fim], dias };
}
