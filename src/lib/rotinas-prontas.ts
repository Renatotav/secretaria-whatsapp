// Rotinas prontas para começar (02/12/2026, ideia de apps de treino: modelo pronto em um toque).
// Iniciante, 3 dias, máquinas e polias (mais seguras para começar); o personal ajusta depois.
// Os nomes batem com a biblioteca (src/lib/exercicios.ts).

import type { ItemRotina } from "./treino-guiado";

const s = (exercicio: string, repMin = 8, repMax = 12, descanso = 90, series = 3): ItemRotina => ({ exercicio, series, repMin, repMax, descanso });
const tempo = (exercicio: string, segundos: number): ItemRotina => ({ exercicio, series: 3, repMin: 1, repMax: 1, descanso: 45, segundos });

export const ROTINAS_PRONTAS: { nome: string; dia: number; itens: ItemRotina[] }[] = [
  { nome: "A · Peito e tríceps", dia: 1, itens: [s("Supino na máquina"), s("Supino inclinado com halteres"), s("Crucifixo na máquina (voador)", 10, 15, 60), s("Tríceps na polia (corda)", 10, 15, 60), s("Tríceps na polia (barra)", 10, 15, 60), tempo("Prancha", 30)] },
  { nome: "B · Costas e bíceps", dia: 3, itens: [s("Puxada frontal na polia"), s("Remada baixa na polia"), s("Remada na máquina"), s("Rosca alternada com halteres", 10, 12, 60), s("Rosca martelo", 10, 12, 60), s("Abdominal na máquina", 12, 15, 45)] },
  { nome: "C · Pernas e ombros", dia: 5, itens: [s("Leg press 45°", 10, 12, 120), s("Cadeira extensora", 12, 15, 60), s("Mesa flexora", 12, 15, 60), s("Panturrilha sentado", 12, 15, 45), s("Desenvolvimento na máquina"), s("Elevação lateral", 12, 15, 60)] },
];
