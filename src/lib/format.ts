// Formatos do dono (pt-BR). Um lugar só: antes cada arquivo tinha sua cópia.

/** R$ 1.234,56 (Intl, com espaço não quebrável; negativo como -R$ 5,00). Painel e respostas novas. */
export const brl = (v: number) => (valoresOcultos() ? OCULTO : v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" }));

/**
 * Modo privacidade do painel (01/12/2026): com a chave ligada no navegador, os valores em R$ viram "R$ •••"
 * (mostrar a tela a alguém sem expor o dinheiro). No servidor e no WhatsApp nunca esconde.
 */
export const OCULTO = "R$ •••";
export function valoresOcultos(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem("valores-ocultos") === "1";
  } catch {
    return false;
  }
}

/** R$ 1.234,56 com espaço comum (negativo como R$ -5,00): o formato histórico das mensagens do WhatsApp e do gráfico. */
export const brlMsg = (v: number) => `R$ ${v.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
