# DESIGN.md — Painel da Secretária

Regras visuais do painel web (Next.js). Valem para qualquer tela nova ou ajuste.
As skills de design (impeccable, taste-skill, web-design-guidelines) devem
seguir este arquivo: aqui é **refinamento**, não redesign.

## Princípios (aprendidos com o dono)

1. **Um design só.** Celular e computador usam o mesmo layout; no computador os
   cartões só ficam lado a lado. Nada de "versão mobile" separada.
2. **Celular primeiro.** É onde ele mais usa. Conferir em 390 px de largura antes
   de qualquer outra.
3. **Cartões, não tabelas largas.** Tabela de muitas colunas esconde descrição e
   valor no celular e quebra palavras. Lançamentos = cartão com descrição + valor
   no topo, detalhes embaixo, botões no rodapé.
4. **Um dado, um lugar.** Não repetir a mesma informação em dois selos (ex.:
   status e "resolvido" lado a lado). Detalhe secundário vai para a dica (`title`)
   ou para o cartão aberto.
5. **Vivo, com propósito** (mudou em 26/11/2026; antes era "quieto"; ele: "muito estático e feio"). Cor
   só para significado (status, urgência, categoria, grupo muscular); nada de gradiente nem brilho. O
   movimento conta uma coisa, uma vez, ao abrir: barra que **enche** até o valor, número que **conta**
   até o valor, linha de gráfico que **se desenha**, item feito que **acende**, cartão que **surge**
   (classes `.enche`, `.conta` via `useConta`, `.traca`, `.acende`, `.surge` no `globals.css`).
   Nada piscando em loop; urgência pode pulsar. Sempre respeitar `prefers-reduced-motion` (tudo
   aparece pronto).
   gradiente, brilho ou animação decorativa; animação só para chamar atenção a
   algo vencido/urgente, e respeitando `prefers-reduced-motion`.
6. **Português simples.** Rótulos curtos, verbos no imperativo ("Salvar",
   "Atualizar"), emoji moderado como ícone. O dono não é técnico.

## Tokens (`src/app/globals.css`, `:root`)

Tema escuro (`color-scheme: dark`). Desde 10/12/2026, inspirado na Framer: preto quase puro, cinzas neutros
(sem roxo), hierarquia por **degrau de superfície** (fundo → cartão → hover), não por cor.

| Papel | Token | Valor |
|---|---|---|
| Fundo da página | `--bg` | `#090909` |
| Cartão | `--bg-card` | `#141414` |
| Hover / selecionado | `--bg-hover` | `#1c1c1c` |
| Cartão principal da tela (só um por tela) | `--bg-featured` | `#0f2545` azul-marinho (ideia da Stripe, 10/12) |
| Borda | `--border` / `--border-strong` / `--border-light` | `#262829` / branco 16% / `#1a1a1a` |
| Pílula escolhida, botão pressionado, trilho de barra | `--bg-selected` | `#2a2a2a` |
| Texto | `--text` / `--text-muted` / `--text-dim` | `#f4f4f6` / `#a3a3a5` / `#8c8c8c` (claros para ler no sol) |
| Sinal (link, foco, seleção) | `--accent` (+ `-dim`, `-border`, `-hover`) | `#0099ff` — nunca fundo de botão |
| Sucesso / aviso / perigo | `--success` / `--warning` / `--danger` | `#0ecb81` / `#ffc533` / `#f6465d` (briefing Binance/Raycast, 10/12) |
| Urgência | `--urgency-critical/high/normal/low` | vermelho / laranja / verde-água / cinza |
| Chamados | `--ticket-open/resolved/escalated/pending` | laranja / verde / vermelho / lilás |

Use sempre os tokens; cor nova só se virar token.

## Layout

- Conteúdo da tela sempre alinhado à **esquerda** no computador (pode ter `maxWidth`, nunca `margin: "0 auto"`); pedido dele em 10/12/2026.
- Grades: `repeat(auto-fill, minmax(min(Xpx, 100%), 1fr))` — nunca estoura no celular.
- Página com grid: `gridTemplateColumns: minmax(0, 1fr)` (tabela não alarga a página).
- `.split` / `.split-list` / `.split-empty`: lista + detalhe que empilha no celular.
- Celular (≤ 760 px): abas embaixo — Hoje, Dinheiro, Trabalho, Scooter e ☰ Mais (o resto + sinal da Saúde). A barra lateral é só do computador.
- Topo de cada tela: um número que importa em destaque (resultado do mês, fila, folga), o resto abaixo.
  O número grande (44–60 px, `clamp`) com a unidade menor ao lado; abaixo, o caminho até a meta
  (barra grossa com marcos, ex.: degraus de 5 kg) e uma linha de contexto (ritmo, previsão).
- Cartão com `display: grid` leva `gridTemplateColumns: minmax(0, 1fr)`: sem isso um gráfico SVG
  (useWidth) estica o cartão e a página rola de lado no celular.
- Listas de itens com ação (exercícios, séries): lado a lado no computador
  (`repeat(auto-fill, minmax(min(360px, 100%), 1fr))`); campo numérico do tamanho do número, não da tela.
- Gráficos SVG medem a largura com `useWidth` (`src/lib/use-width.ts`).
- Personal (irmão, desde 27/11/2026): `usePapel()` (`src/lib/use-papel.ts`) diz quem está vendo. Para ele, o menu
  e as abas de baixo têm só 🏋️ Treino e 🍽️ Nutrição e peso. Nada de botão que leva a tela bloqueada, e nada de
  dica de WhatsApp (as dicas são do dono). Texto de apoio fala do Renato em terceira pessoa.
- Caixa "💬 Pergunte" no fim das abas que têm IA (Corpo, Treino, Ar, Scooter, Parcelas, Dinheiro): título
  com quem responde ("ao treinador") e três exemplos de pergunta em chips.
- Espaçamento interno com `.page-pad` ou estilo inline: o reset `* { padding: 0 }`
  do globals.css vence classes utilitárias do Tailwind (`p-4` não funciona).

- Tela vazia nunca é só "Nenhum item": caixa tracejada com um ícone, o que vai aparecer ali e **como fazer o
  primeiro** (a frase exata para mandar no WhatsApp, ou um botão que já resolve, ex.: "Usar 3 rotinas prontas").

## Letra

- Texto: Inter (`--font-ui`, com `cv11`/`ss03`), números tabulares. Títulos (h1/h2/h3) e o número grande do topo:
  Geist (`--font-display`), peso 600, letras apertadas (h1 30 px, −0.045em; número grande com a classe `.display`, −0.045em).
- Botões em pílula. Principal = **branco com letra preta** (`.btn-primary`); secundário = cinza do cartão (`.btn-ghost`).
  Selecionado (aba, menu) = superfície um degrau acima + texto branco, não azul.
- Campo de texto no celular (toque): 16 px no mínimo (regra `pointer: coarse` no `globals.css`). Abaixo disso o
  iPhone dá zoom ao tocar e a tela fica cortada dos lados (visto no iPhone do personal, 27/11).

## Formatos

- Valores menores (cartõezinhos, lançamentos): peso 500, letras −0.02em, tabulares (como extrato). Só o número grande do topo é grosso.

- Dinheiro `R$ 1.234,56`, data `dd/mm/aaaa`, hora `14h30` — sempre pt-BR.
- Valor em R$ no painel sempre por `brl` (`src/lib/format.ts`) ou `formatMoney`, nunca `toLocaleString` solto:
  é o que respeita o **modo privacidade** (👁️ no Dinheiro e em ☰ Mais vira "R$ •••", desde 01/12/2026).
- Barra de teto: verde até 80%, amarelo de 80% a 100%, vermelho acima. Sempre com o texto explícito ("passou R$ X",
  "faltam R$ X"), nunca a cor sozinha.
- Filtro/opção em pílula: classe `.pilula` + `aria-pressed`/`aria-checked` (a escolhida fica cinza, não azul).
- Números alinhados com `font-variant-numeric: tabular-nums`.

## Conferência

Antes de entregar: print em 390 px e em 1280 px (container `pw-chrome`), um só
round de ajustes. Mudou o que o personal vê? Conferir também logado com a senha dele. Sem print do dono não dá por visto.
