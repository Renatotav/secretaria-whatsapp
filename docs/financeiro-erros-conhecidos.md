# Financeiro: erros conhecidos da importação de fatura

Erros que já aconteceram de verdade ao importar a fatura do cartão (PDF ou print). Antes de mexer em `src/lib/statement-import.ts`, na leitura da fatura ou em uma conciliação feita à mão, confira esta lista. Cada erro novo entra aqui com o padrão, como reconhecer e o que fazer.

**Regra de conciliação:** a soma dos lançamentos da fatura (compras menos estornos) precisa bater no centavo com o "total deste cartão" do PDF. Se não bater, a importação não está pronta. Apagar ou mover lançamento só com o "sim" do dono, mostrando antes o que fica no lugar, e sempre com uma linha em `FinanceLog`.

| # | Padrão | Como aparece | O que fazer |
|---|---|---|---|
| 1 | A loja cancela o parcelamento e cobra à vista | Parcelas previstas "Parcela 1/N…N/N" e, na fatura, uma linha só com o valor cheio (≈ N × parcela) | Fica a linha à vista. Apagar a série parcelada inteira, inclusive as parcelas futuras |
| 2 | Previsão ou estimativa com valor diferente do real | "(estimado)"/"(previsto)" continua ao lado da linha real (ex.: assinatura em dólar ou IOF) | Fica a linha real, sai a previsão. A importação só casa a previsão pelo nome dentro de uma folga pequena de valor |
| 3 | Estorno anotado à mão com data diferente | Dois créditos iguais na mesma fatura: o anotado e o da importação | Fica o da fatura. A importação compara a data da compra e não acha o anotado |
| 4 | Série anotada à mão com outro valor por parcela | Série estimada (ex.: "6 itens") e a série real da fatura com outro valor por parcela | Fica a série real, apagar a estimada inteira |
| 5 | A leitura confunde data com parcela | "02/11" lido como "Parcela 11/12", com data de compra no ano anterior e uma "12/12" inventada no mês seguinte | É uma compra comum do dia. Apagar a parcela falsa e a projeção dela, e manter o lançamento que o dono anotou (nota fiscal, divisão VR + cartão) |
| 6 | IOF em dobro | Uma linha "IOF Transações Exterior" e outra com o nome do serviço, do mesmo valor | Fica uma só |
| 7 | Boleto lançado como cartão | Parcelas que "deveriam" estar na fatura e não estão | Trocar o meio de pagamento para boleto. Isso não é falta na fatura |
| 8 | Fechamento antes do melhor dia configurado | Compra do dia 2 entrou na fatura e a do dia 3 não | Antes de mexer em `creditCardBestDay`, conferir em mais de uma fatura |
| 9 | Cobrança por uso projetada como assinatura fixa | Serviço cobrado por recarga (créditos de IA) vira "(previsto)" em todos os meses seguintes | Perguntar ao dono se é mensal. Se não for, tirar as projeções |
| 10 | "Paguei a fatura" deu baixa no cartão errado | O lembrete era do Santander (vence 15/11) e a baixa caiu no C6 de 10/12 (26 compras), que nem tinha vencido | "desfazer" (vale 1 h) e mandar de novo. Desde 13/11 (`escolherFatura`), sem cartão citado vale a fatura que vence primeiro; mesmo dia em dois cartões, ela pergunta |
| 11 | Fatura sem o cabeçalho "Final XXXX - NOME" entrou toda como paga | Fatura de outro banco (ou com vencimento em número, "10/12/2026") ficava "paga" antes de vencer e sumia das contas a pagar | Desde 17/11 o vencimento em número é lido e vale também sem cabeçalho (`invoiceDueDate` + `applyInvoiceDates`). Fatura antiga importada assim: conferir o status |
| 12 | Assinatura prevista em dobro | "Netflix (previsto)" anotada e "NETFLIX.COM (previsto)" da fatura no mesmo mês | Desde 17/11 a previsão de assinatura casa pela 1ª palavra (parcelas não, para não juntar duas compras da mesma loja). Ficou o valor antigo nos meses seguintes: a próxima fatura troca |
| 13 | Mesma loja cobra duas vezes na mesma fatura e só uma entra | A mensalidade do mês anterior, ainda "(previsto)" e com o mesmo valor, faz uma das linhas novas parecer repetida. A fatura no app fica menor que a do PDF | Comparar linha por linha com o PDF e lançar a que faltou. Avisar o dono: pode ser cobrança em dobro da loja |
| 14 | Nota anotada por foto com centavos diferentes da fatura | Duas compras da mesma loja no mesmo dia, com diferença de centavos | É a mesma compra. Fica a linha da fatura, sai a anotada |

## O que o código já faz (desde 08/11/2026)

Depois de importar, a resposta da importação (`cardBillAfterImport` em `message-handlers.ts`) mostra o total da fatura no app ao lado do total do PDF e lista o que sobrou no app sem aparecer na fatura, inclusive parcelas e assinaturas. Também avisa os padrões 1 e 5 (`avisosFatura` em `statement-import.ts`). Ela nunca apaga nada: avisa e espera o "sim" do dono.

- Padrão 2: uma previsão "(previsto)/(estimado)" casa com a linha real pela 1ª palavra do nome, com valor até 30% ou R$ 5 diferente.
- Padrão 3: um estorno anotado casa com o da fatura até 45 dias de diferença na data.
- Os padrões 4, 6, 7, 8 e 9 ainda são conferência à mão.
