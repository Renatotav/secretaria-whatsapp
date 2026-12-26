// Testes das regras que mexem com dinheiro e datas (sem banco: nada aqui conecta).
// Rodar: npm test   (TZ=UTC, igual ao container)
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseLocalDate, creditCardBillDate } from "../src/lib/dates";
import { merchantKey, isBesteiraItem, productKey, corrigeBebida, normalizeItemCategory } from "../src/lib/finance-taxonomy";
import { maskPersonalData, normalizeTicketId } from "../src/lib/work-privacy";
import { parseIcs, meetingsOn } from "../src/lib/outlook-calendar";
import { looksLikeSecret, parseSplit } from "../src/lib/message-handlers";
import { parseDeleteText, parseDidLogText, parseEditText, parseQuotedChange } from "../src/lib/quoted-reply";
import { parsePaymentReply, splitRequests } from "../src/lib/finance-commands";
import { brl } from "../src/lib/format";
import { analisarPadroes } from "../src/lib/padroes";
import { sqlSeguro } from "../src/lib/assistant-chat";
import { kwhPorDia, spentSince } from "../src/lib/aircon";
import { calibrarParada, corrigeOdo, linhaCalibracao, linhaReguaCarga } from "../src/lib/scooter";

const iso = (d: Date) => d.toISOString().slice(0, 10);

test("fatura: compra antes do melhor dia cai no vencimento do mês; a partir dele, no seguinte", () => {
  assert.equal(iso(creditCardBillDate(parseLocalDate("2026-10-03"), 10, 4)), "2026-10-10");
  assert.equal(iso(creditCardBillDate(parseLocalDate("2026-10-04"), 10, 4)), "2026-11-10");
  assert.equal(iso(creditCardBillDate(parseLocalDate("2026-10-24"), 10, 4)), "2026-11-10");
  assert.equal(iso(creditCardBillDate(parseLocalDate("2026-12-20"), 10, 4)), "2027-01-10"); // vira o ano
});

test("data local fica ao meio-dia (não volta um dia no fuso)", () => {
  assert.equal(parseLocalDate("2026-10-24").toISOString(), "2026-10-24T12:00:00.000Z");
});

test("pagamento dividido: '100 no pix e o resto no cartão'", () => {
  const r = parseSplit("100 no pix e o resto no cartão", 250);
  assert.ok(Array.isArray(r));
  assert.deepEqual(r.map((p) => [p.amount, p.paymentMethod]), [[100, "pix"], [150, "cartão"]]);
});

test("vários pedidos numa mensagem só separam quando cada pedaço é um pedido", () => {
  assert.deepEqual(splitRequests("Gastei 25 no mercado, registra 120 km na scooter e me lembra de calibrar sábado"),
    ["Gastei 25 no mercado", "registra 120 km na scooter", "me lembra de calibrar sábado"]);
  assert.deepEqual(splitRequests("gastei 30 no uber e 20 na padaria"), []); // "20 na padaria" não é pedido sozinho
  // Duas mensagens que chegaram juntas (18/12/2026): o almoço sumia.
  assert.deepEqual(splitRequests("48 reais cerveja Ze Alberto cartão de crédito 22 reais almoço"), ["48 reais cerveja Ze Alberto cartão de crédito", "22 reais almoço"]);
  assert.deepEqual(splitRequests("48 reais cerveja"), []);
  assert.deepEqual(splitRequests("gastei 600 na tv e anota 120 km na scooter"), []); // gasto alto vai sozinho (pede "sim")
});

test("loja da fatura sem parcela/previsto (memória de categoria)", () => {
  assert.equal(merchantKey("AMAZON BR - Parcela 8/10 (compra em 14/02) (previsto)"), "AMAZON BR");
});

test("Besteira: cerveja e salgadinho sim; refrigerante não", () => {
  assert.equal(isBesteiraItem({ name: "CERV HEINEKEN 350ML", category: "" }), true);
  assert.equal(isBesteiraItem({ name: "SALG PIPPOS 70G", category: "" }), true);
  assert.equal(isBesteiraItem({ name: "REFRIG COCA COLA 2L", category: "" }), false);
});

test("LGPD: CPF mascarado, número de processo preservado", () => {
  const t = maskPersonalData("CPF 123.456.789-09 no processo 0053044-16.2020.8.06.0001");
  assert.match(t, /xxx\.xxx\.xxx-xx/);
  assert.match(t, /0053044-16\.2020\.8\.06\.0001/);
  assert.equal(normalizeTicketId(" r2484992 "), "R2484992");
});

test("Outlook: 2ª terça, última sexta e fuso UTC", () => {
  const ev = (uid: string, start: string, rr = "") => `BEGIN:VEVENT\r\nUID:${uid}\r\nSUMMARY:${uid}\r\n${start}\r\n${rr ? `RRULE:${rr}\r\n` : ""}END:VEVENT\r\n`;
  const e = parseIcs("BEGIN:VCALENDAR\r\n" + ev("2a-terca", "DTSTART;TZID=SA Eastern Standard Time:20260113T090000", "FREQ=MONTHLY;BYDAY=2TU") +
    ev("ultima-sexta", "DTSTART;TZID=SA Eastern Standard Time:20260130T090000", "FREQ=MONTHLY;BYDAY=-1FR") + ev("utc", "DTSTART;TZID=UTC:20261027T170000") + "END:VCALENDAR\r\n");
  assert.deepEqual(meetingsOn(e, "2026-10-13").map((m) => m.title), ["2a-terca"]);
  assert.deepEqual(meetingsOn(e, "2026-10-14"), []);
  assert.deepEqual(meetingsOn(e, "2026-10-30").map((m) => m.title), ["ultima-sexta"]);
  assert.equal(meetingsOn(e, "2026-10-27")[0].start, "14:00"); // 17h UTC = 14h em Fortaleza
});

test("dinheiro no formato brasileiro", () => {
  assert.equal(brl(1234.5).replace(/ /g, " "), "R$ 1.234,50");
});

test("Raio-X: o mesmo produto escrito de dois jeitos vira uma linha só", () => {
  assert.equal(productKey("CERV HEINEKEN LN 330ML"), productKey("Cerveja Heineken Ln"));
  assert.equal(productKey("COSTELA SUI SEARA RESERVA CONG kg"), "costela sui seara reserva cong");
  assert.notEqual(productKey("MINI COXINHA SUCRE 220G FRA"), productKey("MINI COXINHA SUCRE 220G QUE"));
});

test("padrões: dias ruins, gatilhos e gasto depois de dia ruim (sem IA)", () => {
  const diario = [
    { dia: "2026-10-01", humor: "ruim", texto: "Cansado do plantão, trabalho puxado" },
    { dia: "2026-10-08", humor: "pessimo", texto: "Exausto, plantão de novo" },
    { dia: "2026-10-15", humor: "ruim", texto: "Saudade e cansado" },
    { dia: "2026-10-20", humor: "neutro", texto: "ok" },
    { dia: "2026-10-21", humor: "neutro", texto: "ok" },
  ];
  const gastos = [
    { dia: "2026-10-02", valor: 20, categoria: "Alimentação" },
    { dia: "2026-10-09", valor: 30, categoria: "Alimentação" },
    { dia: "2026-10-16", valor: 40, categoria: "Alimentação" },
    { dia: "2026-10-22", valor: 50, categoria: "Alimentação" },
    { dia: "2026-10-23", valor: 11000, categoria: "Scooter" },
  ];
  const p = analisarPadroes(diario, gastos);
  assert.deepEqual(p.diasPesados, ["quinta"]);
  assert.ok(p.gatilhos.includes("plantão") && p.gatilhos.includes("cansado"));
  assert.equal(p.gastoDepoisRuim, 30);
  assert.equal(p.gastoMedio, 35); // a compra rara (scooter) fica de fora
  assert.ok(p.frases.some((f) => f.includes("não está puxando")));
});

test("pergunta livre do financeiro: só SELECT nas 4 tabelas do financeiro", () => {
  assert.ok(sqlSeguro(`SELECT SUM(amount) FROM "FinanceEntry" WHERE category ILIKE '%uber%'`));
  assert.ok(sqlSeguro(`WITH m AS (SELECT * FROM "InvoiceItem") SELECT name FROM m`));
  assert.ok(!sqlSeguro(`SELECT "evolutionApiKey" FROM "AgentConfig"`));
  assert.ok(!sqlSeguro(`SELECT value FROM "FlowState"`));
  assert.ok(!sqlSeguro(`SELECT * FROM "WorkTicket"`));
  assert.ok(!sqlSeguro(`SELECT * FROM U&"\\0041gentConfig"`));
  assert.ok(!sqlSeguro(`SELECT table_name FROM information_schema.tables`));
  assert.ok(!sqlSeguro(`DELETE FROM "FinanceEntry"`));
  assert.ok(!sqlSeguro(`SELECT 1; SELECT 2`));
});

test("pergunta livre do financeiro: recusa função que executa texto como consulta", () => {
  assert.ok(!sqlSeguro(`SELECT query_to_xml('select * from ' || quote_ident('Agent' || 'Config'), true, true, '')`));
  assert.ok(!sqlSeguro(`SELECT current_setting('server_version')`));
  assert.ok(!sqlSeguro(`SELECT "query_to_xml"('x', true, true, '')`));
  assert.ok(sqlSeguro(`SELECT date_trunc('month', date) AS mes, SUM(amount) FROM "FinanceEntry" WHERE EXTRACT(YEAR FROM date) = 2026 GROUP BY 1`));
  assert.ok(sqlSeguro(`SELECT category, COUNT(*) FILTER (WHERE status = 'paid') FROM "FinanceEntry" GROUP BY category`));
});

test("pergunta livre do financeiro: comentário não esconde função proibida", () => {
  assert.ok(!sqlSeguro(`SELECT query_to_xml/**/('select 1', true, true, '')`));
  assert.ok(!sqlSeguro(`SELECT query_to_xml--x\n('select 1', true, true, '')`));
  assert.ok(sqlSeguro(`SELECT SUM(amount) FROM "FinanceEntry" WHERE description ILIKE '%uber%'`));
});

test("ar: período com a chave vencida é dividido entre os dias (mês e hoje não zeram)", () => {
  const c = { days: { "2026-10-29": 1000, "2026-10-30": 9000, "2026-11-03": 41000 }, last: { at: "2026-11-03T15:00:00Z", wh: 42000, w: 0 } };
  const d = kwhPorDia(c);
  assert.deepEqual(d.map((x) => [x.dia, x.kwh, x.ate]), [
    ["2026-10-29", 8, null], ["2026-10-30", 8, "2026-11-03"], ["2026-10-31", 8, "2026-11-03"],
    ["2026-11-01", 8, "2026-11-03"], ["2026-11-02", 8, "2026-11-03"], ["2026-11-03", 1, null],
  ]);
  assert.equal(spentSince(c, "2026-11-01"), 17000); // 2 dias estimados + o medido hoje
  assert.equal(spentSince(c, "2026-11-03"), 1000);
  // Dias vindos do app ficam com o valor dele; o resto do intervalo vai para os outros.
  const comApp = kwhPorDia({ ...c, arDias: { "2026-10-30": 8.3, "2026-10-31": 6.5 } }).filter((x) => x.dia >= "2026-10-30" && x.dia < "2026-11-03");
  assert.deepEqual(comApp.map((x) => [x.dia, Math.round(x.kwh * 100) / 100, x.ate]), [
    ["2026-10-30", 8.3, null], ["2026-10-31", 6.5, null], ["2026-11-01", 8.6, "2026-11-03"], ["2026-11-02", 8.6, "2026-11-03"],
  ]);
  // Todos os dias do intervalo vindos do app: a sobra (manhã antes da 1ª leitura) vai para o dia seguinte.
  const todos = { ...c, arDias: { "2026-10-30": 8.3, "2026-10-31": 6.5, "2026-11-01": 8, "2026-11-02": 7 } };
  assert.equal(spentSince(todos, "2026-11-03"), 3200); // manhã: 32000 − 29800 = 2200, + 1000 medido

});

test("meio de pagamento logo depois do gasto: número, palavra ou frase; 'os dois' pega os 2 últimos", () => {
  assert.deepEqual(parsePaymentReply("5"), { choice: "ticket", count: 1 });
  assert.deepEqual(parsePaymentReply("foi no pix"), { choice: "pix", count: 1 });
  assert.deepEqual(parsePaymentReply("Os dois foram VR"), { choice: "ticket", count: 2 });
  assert.equal(parsePaymentReply("almoço 32 no pix"), null);
  assert.equal(parsePaymentReply("vale a pena"), null);
});

test("apagar por texto: valor e nome, sem cortar palavra com acento", () => {
  assert.deepEqual(parseDeleteText("Apaga almoço 32"), { amount: 32, name: "almoço" });
  assert.deepEqual(parseDeleteText("almoço 32 apaga"), { amount: 32, name: "almoço" });
  assert.deepEqual(parseDeleteText("apaga o uber de 18,50"), { amount: 18.5, name: "uber" });
  assert.equal(parseDeleteText("apaga o último"), null);
  assert.equal(parseDeleteText("almoço 32"), null);
});

test("correção citando a mensagem: meio, valor e apagar", () => {
  assert.deepEqual(parseQuotedChange("era vr"), { paymentMethod: "ticket" });
  assert.deepEqual(parseQuotedChange("na verdade foi 25"), { amount: 25 });
  assert.deepEqual(parseQuotedChange("apaga"), { remove: true });
  assert.equal(parseQuotedChange("esse gasto foi de fome"), null);
});

test("correção citando: categoria só com o nome exato da lista", () => {
  assert.deepEqual(parseQuotedChange("era besteira"), { category: "Besteira", subcategory: "" });
  assert.deepEqual(parseQuotedChange("Categoria saídas"), { category: "Saídas", subcategory: "" });
  assert.deepEqual(parseQuotedChange("era bar"), { category: "Saídas", subcategory: "Bar" });
  assert.deepEqual(parseQuotedChange("muda pra uber"), { category: "Transporte", subcategory: "Uber/Taxi" });
  assert.deepEqual(parseQuotedChange("era vr"), { paymentMethod: "ticket" });
  assert.deepEqual(parseQuotedChange("era 25"), { amount: 25 });
});

test("chave colada no WhatsApp não vai para a IA", () => {
  assert.equal(looksLikeSecret("chave do app 00000000-1111-2222-3333-444444444444"), true);
  assert.equal(looksLikeSecret("minha chave sk-teste-aaaaaaaaaaaaaaaaaaaaaaaa"), true);
  assert.equal(looksLikeSecret("almoço 32 no cartão"), false);
  assert.equal(looksLikeSecret("paguei o boleto 23793381286000000000"), false);
});

test("correção escrita sem citar: 'era' corrige; 'foi' só com data", () => {
  const c = parseEditText("O cupom de R$ 56,38 de 31/10 era vr");
  assert.equal(c?.amount, 56.38);
  assert.equal(c?.day?.getDate(), 31);
  assert.deepEqual(c?.change, { paymentMethod: "ticket" });
  assert.deepEqual(parseEditText("o uber de 18 era besteira")?.change, { category: "Besteira", subcategory: "" });
  assert.equal(parseEditText("almoço 32 foi no pix"), null);
  assert.equal(parseEditText("almoço 32 de 30/10 foi no pix")?.amount, 32);
  assert.equal(parseEditText("hoje foi bom"), null);
});

test("scooter: economia conta dias inteiros de Uber pelos km, não pelos dias entre leituras", async () => {
  const { diasDeScooter } = await import("../src/lib/scooter");
  // Leituras às 21h de Brasília (00h UTC do dia seguinte): seg a qui com 6 km por dia.
  const l = (dia: string, odo: number) => ({ at: new Date(`${dia}T00:00:00Z`), odo });
  const r = diasDeScooter([l("2026-10-06", 10), l("2026-10-07", 16), l("2026-10-08", 22), l("2026-10-09", 28),
    l("2026-10-31", 31), l("2026-11-04", 32)], "2026-11");
  assert.equal(r.kmIdaVolta, 6);
  assert.equal(r.dias, 4); // 3 dias de 6 km + 3 km em 3 semanas (meia ida e volta arredonda para 1)
  assert.equal(r.diasMes, 0); // 1 km em 2 dias úteis não vira corrida
  assert.equal(r.kmMes, 1);
  assert.equal(diasDeScooter([l("2026-10-06", 10), l("2026-10-20", 40)], "2026-10").kmIdaVolta, 6); // sem dados: 6 km
});

test("pergunta 'você anotou?' acha o valor e não vira gasto", () => {
  assert.equal(parseDidLogText("Olá, você anotou o gasto de 85.55?"), 85.55);
  assert.equal(parseDidLogText("lançou os 32,90 do almoço?"), 32.9);
  assert.equal(parseDidLogText("anotei 85,55 de mercado"), null); // afirmação, não pergunta
  assert.equal(parseDidLogText("você anotou?"), null); // sem valor: segue o fluxo normal
  assert.equal(parseDidLogText("você registrou o chamado 1812793?"), null); // trabalho segue o comando próprio
  assert.equal(parseDidLogText("anotou a senha abc123?"), null);
});

test("frases dele que a IA lia errado são ajustadas antes", async () => {
  const { ajustaFrase } = await import("../src/lib/personal-router");
  assert.equal(ajustaFrase("Mercantil 182, 58 e vencimento 10/09"), "Mercantil 182,58 e vencimento 10/09");
  assert.equal(ajustaFrase("como estão meus gases"), "como estão meus gastos");
  assert.equal(ajustaFrase("Agenda"), "o que tenho na agenda?");
  assert.equal(ajustaFrase("almoço 22, 30 de uber"), "almoço 22, 30 de uber"); // podem ser dois valores
  assert.equal(ajustaFrase("1, 2 e 3"), "1, 2 e 3");
  assert.equal(ajustaFrase("agenda reunião amanhã 14h"), "agenda reunião amanhã 14h");
});

test("calibrarParada: separa o gasto de rodar do gasto parada", () => {
  // Dados inventados: 30 Wh/km + 50 Wh/dia, exatos.
  const at = (dia: number) => new Date(Date.UTC(2026, 0, dia, 12));
  const cargas = [[1, 0], [8, 30], [15, 55], [28, 85], [35, 110]].map(([dia, odo]) => ({ at: at(dia), odo, kwh: 0 as number | null }));
  for (let i = 1; i < cargas.length; i++) {
    const km = cargas[i].odo - cargas[i - 1].odo, dias = (cargas[i].at.getTime() - cargas[i - 1].at.getTime()) / 86_400_000;
    cargas[i].kwh = (km * 30 + dias * 50) / 1000;
  }
  const c = calibrarParada(cargas)!;
  assert.equal(Math.round(c.whKm), 30);
  assert.equal(Math.round(c.whDia), 50);
  assert.equal(c.pronto, false); // só 4 ciclos
  assert.match(linhaCalibracao(c), /falta 2 carga\(s\)/);
  // Sem nenhuma semana parada: 6 ciclos de 4 a 9 dias já confirmam.
  const seis = [[1, 0], [6, 25], [13, 55], [21, 80], [30, 110], [36, 140], [40, 165]].map(([dia, odo]) => ({ at: at(dia), odo, kwh: 0 as number | null }));
  for (let i = 1; i < seis.length; i++) {
    const km = seis[i].odo - seis[i - 1].odo, dias = (seis[i].at.getTime() - seis[i - 1].at.getTime()) / 86_400_000;
    seis[i].kwh = (km * 30 + dias * 50) / 1000;
  }
  assert.equal(calibrarParada(seis)!.pronto, true);
  assert.equal(calibrarParada(cargas.slice(0, 3)), null); // 2 ciclos: pouco
});

test("corrigeBebida: refrigerante sai de Besteira, cerveja fica", () => {
  assert.deepEqual(corrigeBebida("Coca-Cola", "Besteira", "Bebida alcoólica"), { category: "Alimentação", subcategory: "Padaria/Lanche" });
  assert.deepEqual(corrigeBebida("Guaraná 2L", "Besteira", "Bebida alcoólica"), { category: "Alimentação", subcategory: "Padaria/Lanche" });
  assert.deepEqual(corrigeBebida("Cerveja Brahma", "Besteira", "Bebida alcoólica"), { category: "Besteira", subcategory: "Bebida alcoólica" });
  assert.deepEqual(corrigeBebida("Vodka com Coca", "Besteira", "Bebida alcoólica"), { category: "Besteira", subcategory: "Bebida alcoólica" });
  assert.deepEqual(corrigeBebida("Coca-Cola", "Alimentação", "Delivery"), { category: "Alimentação", subcategory: "Delivery" });
});

test("item de nota: carne no peso vira Carnes mesmo vindo como Mercearia", () => {
  assert.equal(normalizeItemCategory({ name: "MAMIN ALCA BOV RESERVA PDC kg", category: "Mercearia" }), "Carnes");
  assert.equal(normalizeItemCategory({ name: "CALDO DE CARNE 57G", category: "Mercearia" }), "Mercearia");
  assert.equal(normalizeItemCategory({ name: "CERV HEINEKEN LN 330ML", category: "Bebidas" }), "Besteira");
});

test("item de nota: batata palha é Mercearia e peito de peru é frios", () => {
  assert.equal(normalizeItemCategory({ name: "BATATA PALHA SCRUSCH 105G TEMPERADA", category: "Hortifruti" }), "Mercearia");
  assert.equal(normalizeItemCategory({ name: "PEITO PERU SEARA DEF kg", category: "Carnes" }), "Frios e laticínios");
  assert.equal(normalizeItemCategory({ name: "LEVISSIMO SEARA kg", category: "Mercearia" }), "Frios e laticínios");
  assert.equal(normalizeItemCategory({ name: "BATATA INGLESA kg", category: "Hortifruti" }), "Hortifruti");
  assert.equal(normalizeItemCategory({ name: "PEITO FRANGO kg", category: "Mercearia" }), "Carnes");
});

test("prompt do banco: marcadores {{nome}} são preenchidos uma vez só", async () => {
  const { preenche } = await import("../src/lib/prompts");
  assert.equal(preenche("Oi {{dono}}, hoje é {{hoje}}.{{falta}}", { dono: "Fulano", hoje: "2026-11-11" }), "Oi Fulano, hoje é 2026-11-11.");
  assert.equal(preenche("{{a}}", { a: "{{b}}", b: "x" }), "{{b}}"); // valor não é preenchido de novo
});

test("ODO lido no vídeo: primeiro dígito perdido e o P grudado", () => {
  assert.equal(corrigeOdo(43, 138).odo, 143); // 143 lido como 43 (11/11)
  assert.equal(corrigeOdo(902, 88).odo, 90); // "00090" + P (23/10)
  assert.equal(corrigeOdo(145, 138).odo, 145); // leitura normal fica igual
  assert.equal(corrigeOdo(43, 300).odo, 343); // só 343 cabe até +100 do último
  assert.equal(corrigeOdo(43, 2000).odo, 43); // nenhum dígito cabe: não inventa (a leitura é recusada)
  assert.equal(corrigeOdo(5, 138).odo, 5); // 15..95, todos abaixo do último: não inventa
});

test("busca nos manuais: acha o trecho certo, sem acento e com sinônimo do atendimento", async () => {
  const { buscarManuais } = await import("../src/lib/busca-manuais");
  const t = (id: string, titulo: string, texto: string) => ({ id, nota: "n", manual: "Manual X – 1º Grau", arquivo: "x.pdf", tipo: "pagina" as const, paginas: [1], titulo, texto });
  const trechos = [
    t("a", "Remessa ao órgão de origem", "Para devolver o processo use Remeter ao órgão de origem."),
    t("b", "Horário do plantão", "O plantão funciona nos fins de semana e feriados."),
    t("c", "Auto de prisão em flagrante", "O APF começa em certificar antecedentes."),
  ];
  assert.equal(buscarManuais("como devolver o processo pra vara de origem?", trechos)[0].trecho.id, "a");
  assert.equal(buscarManuais("o flagrante foi pra onde", trechos)[0].trecho.id, "c");
  assert.equal(buscarManuais("xyz qwerty", trechos).length, 0);
});

test("print do PJe: só tarefa, erro e perfil; nome, login e processo nunca entram", async () => {
  const { resumoPrintPJe } = await import("../src/lib/work-ocr");
  const ocr = [
    "Invent 1234567-89.2020.8.06.0001 - [Sec] - Certidão - ASSINAR CERTIDÃO DE DECURSO DE PRAZO",
    "FULANA DE TAL X CICRANO DA SILVA",
    "Data/Hora: 29-10-2026 | Login: 12345678909 | Nome do usuario: FULANA EXEMPLO",
    "Perfil: Diretor de Secretaria | Falha na movimentação do processo, favor entrar em contato com o atendimento ao usuário!",
    "[397] varupdate[${pje:fluxo:tarefa:validacao}=T] on Token(/)",
    "[403] task-assign[12345678909, TaskInstance([Sec] - Certidão - ASSINAR CERTIDÃO DE DECURSO DE PRAZO)] on Token(/)",
  ].join("\n");
  const r = resumoPrintPJe(ocr);
  assert.match(r, /ASSINAR CERTIDÃO DE DECURSO DE PRAZO/);
  assert.match(r, /Falha na movimentação do processo/);
  assert.match(r, /Perfil: Diretor de Secretaria/);
  for (const proibido of ["FULANA", "CICRANO", "12345678909", "1234567-89"]) assert.ok(!r.includes(proibido), proibido);
  assert.equal(resumoPrintPJe("foto de um gato no sofá"), "");
  assert.equal((r.match(/ASSINAR CERTIDÃO DE DECURSO DE PRAZO/g) || []).length, 1); // sem repetir a mesma tarefa
  assert.ok(!/Token/.test(r));
  assert.equal(resumoPrintPJe("continua no erro: 12:51"), ""); // legenda do WhatsApp não é mensagem da tela
});

test("item de nota: bala e drops são Besteira, como o chocolate (13/11)", () => {
  assert.equal(normalizeItemCategory({ name: "DC HERBISS", category: "Mercearia" }), "Besteira");
  assert.equal(normalizeItemCategory({ name: "BALA FINI 90G", category: "Mercearia" }), "Besteira");
  assert.equal(normalizeItemCategory({ name: "MENTOS STI", category: "Mercearia" }), "Besteira");
  assert.equal(normalizeItemCategory({ name: "BALANCA DE COZINHA", category: "Mercearia" }), "Mercearia"); // "bala" só palavra inteira
});

test("manual: divergência do manual sobre página que veio na busca vai junto", async () => {
  const { buscarManuais } = await import("../src/lib/busca-manuais");
  const t = (id: string, tipo: string, paginas: number[], texto: string) => ({ id, nota: "n", manual: "M", arquivo: "a.pdf", tipo, paginas, titulo: id, texto }) as never;
  const base = [
    t("p4", "pagina", [4], "tabela de horario do plantao civel sabado domingo"),
    t("p9", "pagina", [9], "horario do plantao criminal"),
    t("inc4", "incerto", [4], "a tabela mostra dois horarios para o sabado"),
    t("inc9", "incerto", [20], "remessa a instancia superior sabado"),
  ];
  const ids = buscarManuais("horario do plantao civel no sabado", base, 1).map((a) => a.trecho.id);
  assert.deepEqual(ids, ["p4", "inc4"]);
});

test("manual: material do PJeBot pesa menos que o manual revisado e é citado sem página", async () => {
  const { buscarManuais, contextoParaIA } = await import("../src/lib/busca-manuais");
  const t = (id: string, base: string) =>
    ({ id, nota: id, manual: "M " + id, arquivo: "a.pdf", tipo: "pagina", paginas: [], titulo: "mandado", texto: "expedir mandado oficial", base }) as never;
  const r = buscarManuais("expedir mandado", [t("bot", "pjebot"), t("plantao", "plantao")]);
  assert.deepEqual(r.map((a) => a.trecho.id), ["plantao", "bot"]);
  assert.match(contextoParaIA([r[1]]), /material do PJeBot/);
});

test("redmine: resolvidos do mesmo grau e do plantão vêm primeiro (pelo título)", async () => {
  const { filtrarRedmines } = await import("../src/lib/work-ai");
  const a = (titulo: string) => ({ trecho: { titulo } });
  const lista = [a("[PJE2G] erro x"), a("[PJE1G] erro x"), a("[PLANTÃO] [PJE1G] erro x")];
  assert.deepEqual(filtrarRedmines("PJe 1º grau: erro x", lista).map((x) => x.trecho.titulo), ["[PJE1G] erro x", "[PLANTÃO] [PJE1G] erro x", "[PJE2G] erro x"]);
  assert.equal(filtrarRedmines("erro x no plantão do 1º grau", lista)[0].trecho.titulo, "[PLANTÃO] [PJE1G] erro x");
  assert.equal(filtrarRedmines("erro x no 2º grau", lista)[0].trecho.titulo, "[PJE2G] erro x");
});

test("redmine: Redmines resolvidos parecidos vêm só da base redmine", async () => {
  const { buscarRedmines } = await import("../src/lib/busca-manuais");
  const t = (id: string, base: string, titulo: string) => ({ id, nota: id, manual: "m", arquivo: "", tipo: base === "redmine" ? "caso" : "pagina", paginas: [], titulo, texto: titulo, base }) as never;
  const base = [t("m1", "plantao", "processo preso aguardar leitura expiracao"), t("r1", "redmine", "[PJE1G] processo preso aguardar leitura expiracao"), t("r2", "redmine", "erro ao cadastrar advogado")];
  assert.deepEqual(buscarRedmines("processo preso na tarefa aguardar leitura ou expiração", base).map((a) => a.trecho.id), ["r1"]);
});

test("manual: Redmines resolvidos vão à parte (até 2) e não tiram trecho do manual", async () => {
  const { buscarManuais, contextoParaIA } = await import("../src/lib/busca-manuais");
  const t = (id: string, base: string, titulo: string) => ({ id, nota: id, manual: "m", arquivo: "a.pdf", tipo: base === "redmine" ? "caso" : "pagina", paginas: base === "redmine" ? [] : [1], titulo, texto: titulo, base }) as never;
  const base = [t("m1", "plantao", "remeter processo ao orgao de origem"), ...[1, 2, 3, 4].map((i) => t(`r${i}`, "redmine", `erro ao remeter processo ao orgao de origem ${i}`))];
  const r = buscarManuais("erro ao remeter processo ao orgao de origem", base, 1);
  assert.deepEqual(r.map((a) => a.trecho.id).slice(0, 1), ["m1"]);
  assert.equal(r.filter((a) => (a.trecho as { base?: string }).base === "redmine").length, 2);
  assert.match(contextoParaIA(r), /Redmine resolvido pela equipe do PJe/);
});

test("manual: Redmine passa de novo na máscara ao sair do banco (CPF, telefone, e-mail, processo)", async () => {
  const { limparRedmine } = await import("../src/lib/manuais-plantao");
  const t = { id: "RM#1", nota: "n", manual: "m", arquivo: "", tipo: "caso", paginas: [], base: "redmine",
    titulo: "[PJE1G] Erro no processo 3030572-37.2023.8.06.0001",
    texto: "CPF 123.456.789-09, fone (85) 99999-1234, x@tjce.jus.br, processo nº30305723720238060001 parado" } as never;
  const r = limparRedmine(t) as { titulo: string; texto: string };
  assert.doesNotMatch(r.titulo + r.texto, /3030572|123\.456|99999|@tjce/);
  assert.match(r.titulo, /\[processo\]/);
});

test("manual: base recarregada com o mesmo número de trechos usa o texto novo", async () => {
  const { buscarManuais } = await import("../src/lib/busca-manuais");
  const t = (texto: string) => [{ id: "a", nota: "n", manual: "m", arquivo: "a.pdf", tipo: "pagina", paginas: [1], titulo: "x", texto, base: "plantao" }] as never;
  assert.equal(buscarManuais("abacaxi", t("abacaxi")).length, 1);
  assert.equal(buscarManuais("abacaxi", t("tangerina")).length, 0);
});

test("manual: trecho do Regimento Interno é citado pelo artigo e página do PDF", async () => {
  const { contextoParaIA } = await import("../src/lib/busca-manuais");
  const t = { id: "r", nota: "RITJCE-2026", manual: "Regimento Interno do TJCE", arquivo: "r.pdf", tipo: "regimento", paginas: [12, 13], titulo: "Art. 4º — LIVRO I", texto: "Art. 4º. Compõem o Tribunal", base: "regimento" } as never;
  assert.match(contextoParaIA([{ trecho: t, pontos: 1 }]), /cite o artigo \(Art\. 4º\) e a pág\. 12, 13 do PDF/);
});

test("manual: págs. 21 a 23 do manual externo 1G avisam que o rodapé impresso diz 20", async () => {
  const { contextoParaIA } = await import("../src/lib/busca-manuais");
  const t = (nota: string, paginas: number[]) => ({ trecho: { id: "x", nota, manual: "M", arquivo: "a.pdf", tipo: "pagina", paginas, titulo: "T", texto: "..." }, pontos: 1 }) as never;
  const ctx = contextoParaIA([t("Plantao-1G-Usuarios-Externos_2026-08", [20, 21]), t("Plantao-2G-Usuarios-Externos_2026-08", [21])]);
  assert.match(ctx, /pág\. 20, 21 do PDF \(no rodapé impresso aparece "20"\)/);
  assert.match(ctx, /pág\. 21 —/);
});

test("manual: limpeza depois da resposta (um ⚠️ só, aviso do rodapé, 'O que fazer' sem promessa)", async () => {
  const { limparRespostaManual } = await import("../src/lib/manuais-plantao");
  const resposta = [
    "🧭 *O que aconteceu*",
    "Explicação.",
    "",
    "⚠️ O alerta de sexta vale para todas as comarcas. Fortaleza: x. Interior: y.",
    "",
    "✅ *O que fazer*",
    "1. Confira a classe. Vou verificar o sistema.",
    "2. Verifique se houve instabilidade momentânea.",
    "3. Limpe o cache do navegador.",
    "4. Use a transição certa.",
    "",
    "📘 *Onde está no manual*",
    "- Manual Plantão PJe 1º Grau – Usuários Externos, pág. 21 e 22.",
    "",
    "⚠️ O Manual de Plantão 2º Grau – Usuários Internos diverge sobre outra coisa.",
    "",
    "💬 *Resposta pronta para o usuário*",
    "Vou verificar, um momento, por favor.",
  ].join("\n");
  const r = limparRespostaManual(resposta);
  assert.equal(r.match(/⚠️/g)?.length, 1);
  assert.match(r, /vale para todas as comarcas/);
  assert.match(r, /pág\. 21 e 22 \(no rodapé impresso: "20"\)\./);
  assert.match(r, /1\. Confira a classe\.\n2\. Use a transição certa\./);
  assert.doesNotMatch(r.split("💬")[0], /vou verificar|instabilidade|cache/i);
  assert.match(r, /💬 \*Resposta pronta para o usuário\*\nVou verificar, um momento, por favor\./);

  // Sem a linha fixa: fica o ⚠️ do manual citado; sai o de manual que não está no "Onde está".
  const outra = "📘 *Onde está no manual*\n- Manual de Plantão – 1º Grau – Fluxo Cível – Usuários Internos, pág. 4.\n⚠️ O Manual Plantão PJe 2º Grau – Usuários Externos diverge.\n⚠️ O 1º Grau – Fluxo Cível se contradiz na pág. 4.\n💬 *Resposta pronta para o usuário*\nVou confirmar.";
  const r2 = limparRespostaManual(outra);
  assert.match(r2, /⚠️ O 1º Grau – Fluxo Cível se contradiz/);
  assert.doesNotMatch(r2, /2º Grau – Usuários Externos diverge/);
  assert.doesNotMatch(r2, /rodapé/);

  // Aviso em duas linhas sai inteiro; página já marcada como "impresso" não ganha o aviso de novo.
  const r3 = limparRespostaManual("📘 *Onde está no manual*\n- Manual Plantão PJe 1º Grau – Usuários Externos, pág. 21 (pág. 20 do impresso).\n\n⚠️ O alerta de sexta vale para todas as comarcas.\n\n⚠️ *Nota:*\nHá divergência sobre outra coisa.\n\n💬 *Resposta pronta para o usuário*\nOk.");
  assert.doesNotMatch(r3, /Há divergência|Nota:/);
  assert.doesNotMatch(r3, /rodapé/);

  // Aviso logo depois da página, não no fim da linha; página trocada pelo modelo é corrigida; "pág." não quebra a frase.
  const r4 = limparRespostaManual("✅ *O que fazer*\n1. Veja a pág. 34 e vou verificar.\n2. Confira a classe.\n\n📘 *Onde está no manual*\n- Manual Plantão PJe 1º Grau – Usuários Externos, págs. 3, 4, 21 e 22.\n- Manual Plantão PJe 1º Grau – Usuários Externos, pág. 21 (pág. 20 do PDF).\n\n💬 *Resposta pronta para o usuário*\nOk.");
  assert.match(r4, /págs\. 3, 4, 21 e 22 \(no rodapé impresso: "20"\)\./);
  assert.match(r4, /pág\. 21 \(no rodapé impresso aparece "20"\)\./);
  assert.doesNotMatch(r4, /20 do PDF|Veja a pág\./);
  assert.match(r4, /✅ \*O que fazer\*\n1\. Confira a classe\./);
});

test("manual: aviso do rodapé só em número de página, nunca em horário (13/11)", async () => {
  const { limparRespostaManual } = await import("../src/lib/manuais-plantao");
  const L = (s: string) => limparRespostaManual("📘 *Onde está no manual*\n" + s);
  assert.doesNotMatch(L("- Manual Plantão PJe 1º Grau – Usuários Externos, pág. 5, quadro de horários (dias úteis das 18h às 21h)."), /rodapé/);
  assert.match(L("Manual Plantão PJe 1º Grau – Usuários Externos, pág. 21, Cenário 6 (até 23h59)."), /pág\. 21 \(no rodapé impresso: "20"\), Cenário 6 \(até 23h59\)/);
  assert.match(L("- Manual Plantão PJe 1º Grau – Usuários Externos, pág. 21 a 23, fluxograma."), /pág\. 21 a 23 \(no rodapé impresso: "20"\), fluxograma/);
  assert.doesNotMatch(L("- Manual Plantão PJe 1º Grau – Usuários Externos, pág. 5 e 14."), /rodapé/);
});

test("manual: linha fixa de Fortaleza × interior só em pergunta de alerta, protocolo ou horário (13/11)", async () => {
  const { limparRespostaManual } = await import("../src/lib/manuais-plantao");
  const resp = "🧭 *O que aconteceu*\nX.\n\n⚠️ O alerta de sexta vale para todas as comarcas. Fortaleza: a. Interior: b.\n\n💬 *Resposta pronta para o usuário*\nOk.";
  assert.doesNotMatch(limparRespostaManual(resp, "o flagrante não caiu na triagem inicial"), /todas as comarcas/);
  assert.match(limparRespostaManual(resp, "o usuário protocolou sexta às 19h e o aviso não apareceu"), /todas as comarcas/);
  assert.match(limparRespostaManual(resp), /todas as comarcas/); // sem pergunta: não mexe
});

test("manual: mapa de tarefas vai para a IA sem página própria; 'escala' sai do 'O que fazer' (13/11)", async () => {
  const { contextoParaIA } = await import("../src/lib/busca-manuais");
  const { limparRespostaManual } = await import("../src/lib/manuais-plantao");
  const mapa = { trecho: { id: "m", nota: "Plantao-Mapa-de-Tarefas_2026-08", manual: "Mapa de tarefas do Plantão", arquivo: "", tipo: "tarefa", paginas: [5, 20, 34], titulo: "T", texto: "..." }, pontos: 1 } as never;
  const ctx = contextoParaIA([mapa]);
  assert.match(ctx, /resumo sem página própria/);
  assert.doesNotMatch(ctx, /pág\. 5, 20, 34/);
  const r = limparRespostaManual("✅ *O que fazer*\n1. Confira a classe.\n2. Veja a escala disponível no sistema.\n\n💬 *Resposta pronta para o usuário*\nOk.");
  assert.doesNotMatch(r, /escala/);
  assert.match(r, /1\. Confira a classe\./);
});

test("busca nos manuais: jeito do usuário falar (vários de uma vez, defensoria, dois lugares) (13/11)", async () => {
  const { termos } = await import("../src/lib/busca-manuais");
  assert.ok(termos("como fazer varias minutas de uma vez", true).includes("lote"));
  assert.ok(termos("intimar defensoria no plantão", true).includes("dp"));
  assert.ok(termos("pq o processo ta em 2 lugares?", true).some((w) => w.startsWith("aguar")));
});

test("manual: sem ponto incerto nos trechos, ⚠️ de divergência sai; título 📘 trocado volta (13/11)", async () => {
  const { limparRespostaManual } = await import("../src/lib/manuais-plantao");
  const resp = "🧭 *O que aconteceu*\nX.\n\n⚠️ O manual diverge sobre a lista.\ncontinua o aviso\n\n⚠️ *Onde está no manual*\n- Manual de Plantão 1º Grau – Fluxo Cível – Usuários Internos, pág. 3.\n\n💬 *Resposta pronta para o usuário*\nOk.";
  const r = limparRespostaManual(resp, "quais classes cíveis o plantão atende", false);
  assert.doesNotMatch(r, /diverge|continua o aviso/);
  assert.match(r, /📘 \*Onde está no manual\*\n- Manual de Plantão 1º Grau/);
  // Com ponto incerto nos trechos, o aviso fica.
  assert.match(limparRespostaManual(resp, "quais classes cíveis o plantão atende", true), /diverge/);
  // A linha fixa de Fortaleza × interior não depende de ponto incerto.
  const fixa = "🧭 *O que aconteceu*\nX.\n\n⚠️ O alerta de sexta vale para todas as comarcas. Fortaleza: a.\n\n💬 *Resposta pronta para o usuário*\nOk.";
  assert.match(limparRespostaManual(fixa, "protocolei sexta às 19h", false), /todas as comarcas/);
});

test("busca nos manuais: 'plantão do 2º grau' só vira declínio quando é mandar para lá (13/11)", async () => {
  const { termos } = await import("../src/lib/busca-manuais");
  assert.ok(termos("juiz quer mandar o processo para o plantão do segundo grau", true).includes("decli"));
  assert.ok(!termos("remeti por engano no plantão do 2º grau, como desfaço?", true).includes("decli"));
  assert.ok(!termos("o processo no plantão do 2º grau foi para o gabinete de origem mas ninguém recebeu", true).includes("decli"));
});

test("manual: 'O que fazer' sem conselho genérico de fora dos manuais (13/11)", async () => {
  const { limparRespostaManual } = await import("../src/lib/manuais-plantao");
  const r = limparRespostaManual("✅ *O que fazer*\n1. Confira a classe na pág. 3.\n2. Se for urgente, entre em contato com a unidade judiciária responsável.\n3. Consulte as normas de procedimento interno da secretaria.\n4. Veja a legislação vigente.\n\n💬 *Resposta pronta para o usuário*\nOk.");
  assert.match(r, /✅ \*O que fazer\*\n1\. Confira a classe na pág\. 3\.\n\n💬/);
});

test("busca nos manuais: processo novo que ninguém atendeu vai para a triagem, não para petição (13/11 noite)", async () => {
  const { termos } = await import("../src/lib/busca-manuais");
  assert.ok(termos("advogado protocolou sexta 22h com plantão e ninguém atendeu", true).some((w) => w.startsWith("triag")));
  assert.ok(termos("protocolei e não apareceu pro juiz plantonista", true).some((w) => w.startsWith("triag")));
  // "ninguém recebeu" na origem continua sendo retorno do plantão, não triagem.
  assert.ok(!termos("foi para o gabinete de origem mas ninguém recebeu", true).some((w) => w.startsWith("triag")));
});

test("prompt do manual: processo novo não vai para ANALISAR PETIÇÃO; manual de outro fluxo existe (13/11 noite)", async () => {
  const { SYSTEM_MANUAL } = await import("../src/lib/manuais-plantao");
  assert.match(SYSTEM_MANUAL, /nunca a indique para processo recém-protocolado/);
  assert.match(SYSTEM_MANUAL, /Nunca diga que não existe manual de um fluxo/);
});

test("manual: pergunta criminal respondida com o manual cível ganha o aviso no item 1 (13/11 noite)", async () => {
  const { limparRespostaManual } = await import("../src/lib/manuais-plantao");
  const resp = "🧭 *O que aconteceu*\nX.\n\n✅ *O que fazer*\n1. Marque \"Expedir MANDADO\".\n2. Envie à CEMAN.\n\n📘 *Onde está no manual*\nManual de Plantão 1º Grau – Fluxo Cível – Usuários Internos, págs. 28 a 31.\n\n💬 *Resposta pronta para o usuário*\nMarque Expedir MANDADO.";
  const r = limparRespostaManual(resp, "como mandar mandado de prisão no plantão criminal");
  assert.match(r, /✅ \*O que fazer\*\n1\. O manual criminal não explica esse passo; os passos abaixo são do manual cível\.\n2\. Marque "Expedir MANDADO"\.\n3\. Envie à CEMAN\./);
  assert.match(r, /Marque Expedir MANDADO\. Se alguma opção não aparecer, me avise\.$/);
  // Se o manual criminal foi citado, não mexe.
  const r2 = limparRespostaManual(resp.replace("Fluxo Cível", "Fluxo Criminal"), "como mandar mandado de prisão no plantão criminal");
  assert.doesNotMatch(r2, /não explica esse passo/);
  // Pergunta cível: não mexe.
  assert.doesNotMatch(limparRespostaManual(resp, "como expedir mandado no plantão cível"), /não explica esse passo/);
});

test("manual: aviso do manual criminal não se repete; 'mesma lógica' sai (13/11 noite)", async () => {
  const { limparRespostaManual } = await import("../src/lib/manuais-plantao");
  const resp = "✅ *O que fazer*\nComo o fluxo criminal não detalha isso, use o manual cível:\n1. Marque \"Expedir MANDADO\".\n\n📘 *Onde está no manual*\nManual de Plantão 1º Grau – Fluxo Cível – Usuários Internos, pág. 28 a 31. (O procedimento criminal segue a lógica descrita para o cível.)\n\n💬 *Resposta pronta para o usuário*\nOk.";
  const r = limparRespostaManual(resp, "como mandar mandado de prisão no plantão criminal");
  assert.doesNotMatch(r, /não explica esse passo/);
  assert.doesNotMatch(r, /lógica/);
  assert.match(r, /pág\. 28 a 31\./);
});

test("manual: ⚠️ sobre tarefa ou transição que a resposta não usa sai (13/11 noite)", async () => {
  const { limparRespostaManual } = await import("../src/lib/manuais-plantao");
  const base = (aviso: string) => "✅ *O que fazer*\n1. Em \"[Sec] - Outras Diligências - ANALISAR PROCESSOS\", escolha \"07 - Intimar a DP\".\n\n📘 *Onde está no manual*\nManual de Plantão 1º Grau – Fluxo Criminal – Usuários Internos, pág. 31.\n\n" + aviso + "\n\n💬 *Resposta pronta para o usuário*\nOk.";
  assert.doesNotMatch(limparRespostaManual(base("⚠️ A pág. 31 mostra a transição \"10 - Remeter a outra instância por declínio de competência\", sem explicação."), "intimar defensoria criminal"), /⚠️/);
  assert.doesNotMatch(limparRespostaManual(base("⚠️ A pág. 22 cita \"[Sec] - Preparar Comunicação de Audiência\", sem detalhar."), "intimar defensoria criminal"), /⚠️/);
  // Aviso sobre o que a resposta usa fica; aviso sem nome de tarefa também.
  assert.match(limparRespostaManual(base("⚠️ O nome \"07 - Intimar a DP\" aparece diferente na tela."), "intimar defensoria criminal"), /⚠️/);
  assert.match(limparRespostaManual(base("⚠️ O manual não diz qual central usar no interior."), "intimar defensoria criminal"), /⚠️/);
});

test("manual: aviso 'o manual criminal não explica' só em pergunta criminal do 1º grau sobre procedimento (13/11 noite)", async () => {
  const { limparRespostaManual } = await import("../src/lib/manuais-plantao");
  const r = (fazer: string, onde: string) => `🧭 *O que aconteceu*\nTexto.\n\n✅ *O que fazer*\n${fazer}\n\n📘 *Onde está no manual*\n${onde}\n\n💬 *Resposta pronta para o usuário*\nPronto.`;
  const aviso = /O manual criminal não explica/;
  // 2º grau: o manual do 2º grau é o certo, não é "outro fluxo".
  assert.doesNotMatch(limparRespostaManual(r("1. Veja a triagem.", "Manual de Plantão 2º Grau – Usuários Internos, pág. 6 e 7."), "habeas corpus criminal no plantão do 2º grau, onde aparece?"), aviso);
  assert.doesNotMatch(limparRespostaManual(r("1. O Desembargador Plantonista.", "Manual de Plantão 2º Grau – Usuários Internos, pág. 5."), "pedido de prisão preventiva no plantão do tribunal, quem analisa?"), aviso);
  // Horário/protocolo: resposta com o manual de usuários externos.
  assert.doesNotMatch(limparRespostaManual(r("1. Das 8h às 14h.", "Manual Plantão PJe 1º Grau – Usuários Externos, pág. 5; Manual de Plantão 1º Grau – Fluxo Cível – Usuários Internos, pág. 4."), "plantão criminal funciona no sábado?"), aviso);
  // Mandado no criminal continua com o aviso.
  assert.match(limparRespostaManual(r('1. Marque "Expedir MANDADO".', "Manual de Plantão 1º Grau – Fluxo Cível – Usuários Internos, pág. 28 a 31; Manual de Plantão 2º Grau – Usuários Internos, pág. 21 a 24."), "como mandar mandado de prisão pro oficial de justiça no plantão criminal"), aviso);
});

test("pergunta de saída ('posso ir pro bar?') vai para o simulador em Saídas, com ou sem valor (14/11)", async () => {
  const { perguntaDeSaida } = await import("../src/lib/personal-router");
  assert.deepEqual(perguntaDeSaida("Queria muito ir pra um barzinho. Nao posso né?"), { valor: null, metodo: "cartão" });
  assert.deepEqual(perguntaDeSaida("posso gastar 80 no bar hoje no pix?"), { valor: 80, metodo: "pix" });
  assert.deepEqual(perguntaDeSaida("dá pra sair hoje pra tomar uma?"), { valor: null, metodo: "cartão" });
  assert.equal(perguntaDeSaida("posso ir pro bar às 22h?")?.valor, null);
  // Não é gasto: sair do trabalho, agenda.
  assert.equal(perguntaDeSaida("posso sair mais cedo do trabalho?"), null);
  assert.equal(perguntaDeSaida("gastei 50 no bar"), null);
});

test("conversa: raciocínio do modelo não vai para o dono (14/11)", async () => {
  const { semRaciocinio } = await import("../src/lib/assistant-chat");
  const vazou = "Ele mandou o título do diagnóstico, mas o que aparece é o de novembro. Preciso dizer isso sem prometer nada. Vou responder assim:\n\nEsse diagnóstico é de novembro, não de dezembro 🙂";
  assert.equal(semRaciocinio(vazou), "Esse diagnóstico é de novembro, não de dezembro 🙂");
  assert.equal(semRaciocinio("Oi! Tudo certo por aqui."), "Oi! Tudo certo por aqui.");
});

test("diagnóstico: 'como está meu mês para dezembro' usa dezembro; janeiro em novembro é do ano seguinte (14/11)", async () => {
  const { mesPedido } = await import("../src/lib/finance-reports");
  const hoje = new Date(2026, 10, 14, 12);
  assert.deepEqual(mesPedido("Como está meu mês para Dezembro", hoje), { y: 2026, m: 11 });
  assert.deepEqual(mesPedido("e janeiro?", hoje), { y: 2027, m: 0 });
  assert.deepEqual(mesPedido("como está março", hoje), { y: 2027, m: 2 });
  assert.equal(mesPedido("como está meu mês", hoje), null);
});


test("print na fila: resposta com meio e/ou data ajusta e salva; mensagem nova não (17/11)", async () => {
  const { ajusteDoPrint } = await import("../src/lib/message-handlers");
  const hoje = new Date(2026, 10, 16, 12);
  assert.deepEqual(ajusteDoPrint("Cartao de credito e data foi 14/11", hoje), { metodo: "cartão", data: "2026-11-14" });
  assert.deepEqual(ajusteDoPrint("pix", hoje), { metodo: "pix", data: undefined });
  assert.deepEqual(ajusteDoPrint("foi dia 15/11", hoje), { metodo: undefined, data: "2026-11-15" });
  assert.equal(ajusteDoPrint("35,08 Pastel no Motopizza data 13/11 pagamento cartão de crédito", hoje), null);
  assert.equal(ajusteDoPrint("sim", hoje), null);
});

test("data de compra estranha pede confirmação (14/10 num gasto de 16/11) (17/11)", async () => {
  const { dataEstranha } = await import("../src/lib/message-handlers");
  const hoje = new Date(2026, 10, 16, 12);
  assert.equal(dataEstranha(new Date(2026, 9, 14, 12), hoje), "um mês atrás");
  assert.equal(dataEstranha(new Date(2026, 10, 14, 12), hoje), null);
  assert.equal(dataEstranha(new Date(2026, 10, 20, 12), hoje), "uma data que ainda não chegou");
  assert.equal(dataEstranha(new Date(2026, 7, 1, 12), hoje), "4 meses atrás");
});

test("corrigir pelo nome sem valor: 'a pizza foi no cartão' (17/11)", async () => {
  const { parseEditByName } = await import("../src/lib/quoted-reply");
  assert.deepEqual(parseEditByName("a pizza foi no cartão")?.name, "pizza");
  assert.equal(parseEditByName("a pizza foi no cartão")?.change.paymentMethod, "cartão");
  assert.ok(parseEditByName("uber foi dia 14/11")?.change.purchase?.startsWith("2026-11-14") || parseEditByName("uber foi dia 14/11")?.change.purchase);
  assert.equal(parseEditByName("almoço 32 foi no pix"), null);
  assert.equal(parseEditByName("hoje foi pix"), null);
  assert.equal(parseEditByName("o dia foi bom"), null);
});

test("parar série: 'cancelei a netflix', 'openrouter não é assinatura' (17/11)", async () => {
  const { parseStopSeries } = await import("../src/lib/finance-commands");
  assert.equal(parseStopSeries("cancelei a netflix"), "netflix");
  assert.equal(parseStopSeries("OpenRouter não é assinatura"), "openrouter");
  assert.equal(parseStopSeries("tira as previsões do spotify"), "spotify");
  assert.equal(parseStopSeries("openrouter é avulsa"), "openrouter");
  assert.equal(parseStopSeries("almoço 25"), null);
});

test("comando com erro de digitação: 'atualizar exrtensão' (17/11)", async () => {
  const { pedeAtualizarExtensao } = await import("../src/lib/work-commands");
  for (const ok of ["atualiza a extensão", "atualizar exrtensão", "Atualiza a extençao", "atualiza central", "atualiza a central do atendente"]) assert.ok(pedeAtualizarExtensao(ok), ok);
  for (const no of ["atualiza a planilha", "extensão", "atualiza o escala", "como atualizo a extensão no chrome do trabalho?"]) assert.equal(pedeAtualizarExtensao(no), false, no);
});

test("'Data 14/11' depois de lançar é regra fixa, sem IA (17/11)", async () => {
  const { soDataDeCompra } = await import("../src/lib/message-handlers");
  const hoje = new Date(2026, 10, 16, 12);
  assert.equal(soDataDeCompra("Data 14/11", hoje), "2026-11-14");
  assert.equal(soDataDeCompra("foi dia 14", hoje), "2026-11-14");
  assert.equal(soDataDeCompra("dia 20/12", hoje), "2025-12-20");
  assert.equal(soDataDeCompra("dia 14/11 almoço 30", hoje), null);
  assert.equal(soDataDeCompra("data 40/11", hoje), null);
});

test("dois gastos numa mensagem e parcelado com o total (bateria de 17/11)", async () => {
  const { splitRequests } = await import("../src/lib/finance-commands");
  assert.deepEqual(splitRequests("almoço 25 no pix e uber 18 no cartão"), ["almoço 25 no pix", "uber 18 no cartão"]);
  assert.deepEqual(splitRequests("arroz e feijão 30"), []);
  const { valorDaParcela } = await import("../src/lib/personal-router");
  assert.deepEqual(valorDaParcela("tv 3000 em 12 vezes no cartão", 3000, 12), { amount: 250 });
  assert.deepEqual(valorDaParcela("celular 1200 em 10x no cartão", 120, 10), {});
  assert.deepEqual(valorDaParcela("fone em 3x de 100", 100, 3), {});
  assert.deepEqual(valorDaParcela("almoço 30", 30, null), {});
});

test("perguntas de todo dia em regra fixa: limite e resumo (17/11)", async () => {
  const { LIMIT_ASK_RE, DAY_DIGEST_RE, WEEK_DIGEST_RE } = await import("../src/lib/finance-commands");
  for (const ok of ["quanto posso gastar no cartão?", "quanto eu posso gastar", "qual meu limite?", "quanto dá pra gastar até a fatura"]) assert.ok(LIMIT_ASK_RE.test(ok), ok);
  assert.equal(LIMIT_ASK_RE.test("posso gastar 80 no bar?"), false);
  assert.ok(DAY_DIGEST_RE.test("resumo do dia") && DAY_DIGEST_RE.test("me manda o resumo de hoje"));
  assert.ok(WEEK_DIGEST_RE.test("resumo da semana"));
  assert.equal(DAY_DIGEST_RE.test("resumo do dia 10 de outubro"), false);
});

test("gasto sem valor pergunta quanto foi, sem IA (17/11)", async () => {
  const { gastoSemValor } = await import("../src/lib/message-handlers");
  assert.equal(gastoSemValor("paguei o estacionamento"), "estacionamento");
  assert.equal(gastoSemValor("gastei com uber"), "uber");
  assert.equal(gastoSemValor("paguei a fatura"), null);
  assert.equal(gastoSemValor("gastei demais"), null);
  assert.equal(gastoSemValor("paguei o aluguel 1200"), null);
});

test("vírgula separa pedidos; 'quanto está a fatura?' é regra fixa (17/11)", async () => {
  const { splitRequests, INVOICE_ASK_RE } = await import("../src/lib/finance-commands");
  assert.deepEqual(splitRequests("almoço 25 no pix, uber 18 no cartão e sorvete 12 no pix"), ["almoço 25 no pix", "uber 18 no cartão", "sorvete 12 no pix"]);
  assert.deepEqual(splitRequests("Mercantil 182, 58 no cartão"), []);
  for (const ok of ["quanto está a fatura do cartão?", "qual a fatura", "quanto tá minha fatura?", "quanto vai ficar a fatura?"]) assert.ok(INVOICE_ASK_RE.test(ok), ok);
  assert.equal(INVOICE_ASK_RE.test("paguei a fatura"), false);
});

test("categoria da IA com erro de digitação volta para a lista; criada por ele fica (17/11)", async () => {
  const { normalizaCategoria } = await import("../src/lib/finance-taxonomy");
  assert.deepEqual(normalizaCategoria("expense", "Alimantação", "Delivery"), { category: "Alimentação", subcategory: "Delivery" });
  assert.deepEqual(normalizaCategoria("expense", "Transporte", "Uber/Taxi"), { category: "Transporte", subcategory: "Uber/Taxi" });
  assert.deepEqual(normalizaCategoria("expense", "Scooter", "Peças"), { category: "Scooter", subcategory: "Peças" });
});

test("sobra do teto só passa de mês que já acabou (17/11: dezembro contava novembro duas vezes)", async () => {
  const { mesFechado } = await import("../src/lib/finance-common");
  const hoje = new Date(2026, 10, 17, 12);
  assert.equal(mesFechado(2026, 9, hoje), true); // outubro
  assert.equal(mesFechado(2026, 10, hoje), false); // novembro ainda corre
  assert.equal(mesFechado(2026, 11, hoje), false);
});

test("vencimento da fatura em número (outros bancos) (17/11)", async () => {
  const { invoiceDueDate } = await import("../src/lib/message-handlers");
  const d = invoiceDueDate("Vencimento: 10/12/2026     Fechamento: 03/12/2026");
  assert.equal(d?.getFullYear(), 2026); assert.equal(d?.getMonth(), 11); assert.equal(d?.getDate(), 10);
  assert.equal(invoiceDueDate("Vencimento: 10 de dezembro de 2026")?.getMonth(), 11);
});

test("'como está meu mês?' é regra fixa, sem IA (17/11)", async () => {
  const { routePersonalMessage } = await import("../src/lib/personal-router");
  for (const t of ["como está meu mês?", "como tá meu mês pra dezembro?", "e como vai meu mês"]) {
    const r = await routePersonalMessage(t, "Dono", {} as never);
    assert.equal(r.type === "agenda_query" && r.queryIntent, "month_diagnosis", t);
  }
});

test("'quanto tenho?' é regra fixa: dinheiro do mês + guardado + metas (18/11)", async () => {
  const { routePersonalMessage } = await import("../src/lib/personal-router");
  for (const t of ["quanto tenho?", "quanto tenho na reserva?", "quanto eu tenho esse mês", "quanto sobrou?"]) {
    const r = await routePersonalMessage(t, "Dono", {} as never);
    assert.equal(r.type === "agenda_query" && r.queryIntent, "savings_summary", t);
  }
});

test("link sozinho pergunta se guarda (19/11 um TikTok virou 'corrigir gasto')", async () => {
  const { SO_LINK_RE } = await import("../src/lib/personal-extras");
  assert.ok(SO_LINK_RE.test("https://vt.tiktok.com/ZSpTxnYTX/"));
  assert.equal(SO_LINK_RE.test("guarda esse link https://exemplo.com"), false);
  assert.equal(SO_LINK_RE.test("almoço 25 no pix"), false);
});

test("'guarda: …' com dois-pontos colado é nota, não agenda (21/11)", async () => {
  const { prisma } = await import("../src/lib/prisma");
  const criadas: unknown[] = [];
  (prisma as unknown as { note: { create: (a: unknown) => Promise<unknown> } }).note = { create: async (a) => (criadas.push(a), a) };
  const { applyNoteCommand } = await import("../src/lib/personal-extras");
  assert.match(String(await applyNoteCommand("guarda: ideia de app de treino")), /Guardei/);
  assert.match(String(await applyNoteCommand("ideia: caderno de receitas")), /Guardei/);
  assert.equal(await applyNoteCommand("guarda 100 na reserva"), null);
  assert.equal(criadas.length, 2);
});

test("remédio na nota é Farmácia, não Mercearia (21/11)", async () => {
  const { normalizeItemCategory } = await import("../src/lib/finance-taxonomy");
  assert.equal(normalizeItemCategory({ name: "NITAZOX 500MG EURO 6'S", category: "Mercearia", amount: 62.5 }), "Farmácia");
  assert.equal(normalizeItemCategory({ name: "DIPIRONA GOTAS 20ML", category: "Mercearia", amount: 8 }), "Farmácia");
  assert.equal(normalizeItemCategory({ name: "FAROFA DA VOVO 250G", category: "Mercearia", amount: 12.59 }), "Mercearia");
  assert.equal(normalizeItemCategory({ name: "REFRI PEPSI PET 1L BLACK", category: "Bebidas", amount: 5.29 }), "Bebidas");
  assert.equal(normalizeItemCategory({ name: "SABONETE DOVE 90G", category: "Higiene e beleza", amount: 4 }), "Higiene e beleza");
});

test("nota de farmácia: itens viram Farmácia, menos higiene (21/11)", async () => {
  const { normalizeItemCategory } = await import("../src/lib/finance-taxonomy");
  const loja = { category: "Saúde", subcategory: "Farmácia" };
  assert.equal(normalizeItemCategory({ name: "ALGODAO HIDROFILO 50G", category: "Mercearia", amount: 5 }, loja), "Farmácia");
  assert.equal(normalizeItemCategory({ name: "SABONETE DOVE 90G", category: "Higiene e beleza", amount: 4 }, loja), "Higiene e beleza");
  assert.equal(normalizeItemCategory({ name: "ALGODAO HIDROFILO 50G", category: "Mercearia", amount: 5 }, { category: "Alimentação", subcategory: "Supermercado" }), "Mercearia");
});

test("Corpo: comandos de peso, meta, academia e status (24/11)", async () => {
  const { PESO_RE, META_RE, ACADEMIA_RE, STATUS_RE, mediaSemana } = await import("../src/lib/corpo");
  for (const ok of ["peso 108,5", "peso 108.5 kg", "meu peso hoje 107", "peso ontem 109"]) assert.ok(PESO_RE.test(ok), ok);
  for (const no of ["peso da nota 3 kg", "quanto pesa 2 kg de arroz", "almoço 25"]) assert.equal(PESO_RE.test(no), false, no);
  assert.equal("meta de peso 95".match(META_RE)?.[1], "95");
  for (const ok of ["fui na academia", "academia", "treinei ontem", "fui pra academia hoje"]) assert.ok(ACADEMIA_RE.test(ok), ok);
  assert.equal(ACADEMIA_RE.test("academia 90 no pix"), false);
  assert.ok(STATUS_RE.test("como está meu peso?") && STATUS_RE.test("peso?"));
  const d = (dd: number) => new Date(2026, 10, dd, 12);
  assert.equal(mediaSemana([{ at: d(10), value: 110 }, { at: d(14), value: 108 }, { at: d(16), value: 106 }], d(16)), 108);
  assert.equal(mediaSemana([{ at: d(1), value: 120 }, { at: d(16), value: 106 }], d(16)), 106); // fora dos 7 dias não entra
});

test("Corpo: perfil, IMC, calorias e ritmo (24/11)", async () => {
  const { lePerfil, imc, calorias, tendencia } = await import("../src/lib/corpo");
  assert.deepEqual(lePerfil("perfil 1,78 m 38 anos homem"), { altura: 1.78, idade: 38, sexo: "M" });
  assert.deepEqual(lePerfil("perfil homem 178 cm 38 anos"), { altura: 1.78, idade: 38, sexo: "M" });
  assert.equal(lePerfil("perfil 1,78"), null);
  assert.deepEqual(imc(110, 1.78), { valor: 34.7, faixa: "obesidade grau 1" });
  assert.deepEqual(imc(70, 1.75), { valor: 22.9, faixa: "peso normal" });
  // Mifflin-St Jeor: 10×110 + 6,25×178 − 5×38 + 5 = 2027,5; 2 dias/semana → ×1,375
  const k = calorias({ peso: 110, altura: 1.78, idade: 38, sexo: "M" }, 2);
  assert.equal(k.tmb, 2028); assert.equal(k.gasto, 2788); assert.equal(k.meta, 2290);
  const d = (dd: number) => new Date(2026, 10, dd, 12);
  assert.equal(Math.round(tendencia([{ at: d(1), value: 111 }, { at: d(8), value: 110 }, { at: d(15), value: 109 }], d(15))! * 10) / 10, -1);
  assert.equal(tendencia([{ at: d(14), value: 111 }, { at: d(15), value: 110 }], d(15)), null);
});

test("Treino: séries pelo WhatsApp, plano e força estimada (24/11)", async () => {
  const { leSeries, lePlano, umRM, nomeExercicio } = await import("../src/lib/treino");
  assert.deepEqual(leSeries("supino 3x10 40kg"), [{ exercicio: "Supino reto com barra", series: 3, reps: 10, segundos: null, kg: 40 }]);
  assert.deepEqual(leSeries("Supino reto 40kg 3x10"), [{ exercicio: "Supino reto com barra", series: 3, reps: 10, segundos: null, kg: 40 }]);
  assert.deepEqual(leSeries("prancha 3x40s"), [{ exercicio: "Prancha", series: 3, reps: null, segundos: 40, kg: null }]);
  assert.equal(leSeries("supino 3x10 40kg\nleg press 4x12 120")?.length, 2);
  for (const no of ["fone em 3x de 100 no cartão", "tv 3000 em 12x", "almoço 25 no pix", "peso 108"]) assert.equal(leSeries(no), null, no);
  assert.deepEqual(lePlano("plano seg peito e tríceps, ter costas, qua perna"), { 1: "peito e tríceps", 2: "costas", 3: "perna" });
  assert.equal(Math.round(umRM(40, 10)!), 53);
  assert.equal(umRM(40, 15), null);
  assert.equal(nomeExercicio("Leg Press 45"), "Leg press 45°");
  assert.equal(nomeExercicio("puxada alta"), "Puxada frontal na polia");
  assert.equal(nomeExercicio("remada cavalinho"), "Remada cavalinho");
});

test("Calorias das compras: gramas pelo nome, pelo peso ou pela unidade (24/11)", async () => {
  const { gramasDoNome, gramasDoItem } = await import("../src/lib/nutri");
  assert.equal(gramasDoNome("CERV HEINEKEN LN 330ML"), 330);
  assert.equal(gramasDoNome("SARDINHA PESCADOR LT 125G O"), 125);
  assert.equal(gramasDoNome("PRESUNTO AURORA FAT K 0.094KG"), 94);
  assert.equal(gramasDoNome("REFRI PEPSI PET 1L BLACK"), 1000);
  assert.equal(gramasDoNome("BISC PIRAQUE LEITE"), null);
  assert.equal(gramasDoItem({ name: "LEVISSIMO SEARA kg", quantity: 0.134 }, null), 134);
  assert.equal(gramasDoItem({ name: "CERV HEINEKEN LN 330ML", quantity: 15 }, null), 4950);
  assert.equal(gramasDoItem({ name: "BISC PIRAQUE LEITE", quantity: 2 }, 200), 400);
  assert.equal(gramasDoItem({ name: "BISC PIRAQUE LEITE", quantity: 1 }, null), null);
});

test("'comi …' é refeição; com dinheiro é gasto (24/11)", async () => {
  const { ehComida } = await import("../src/lib/comida");
  assert.equal(ehComida("comi 2 coxinhas e uma coca"), "2 coxinhas e uma coca");
  assert.equal(ehComida("almocei arroz, feijão e frango"), "arroz, feijão e frango");
  assert.equal(ehComida("jantei pizza"), "pizza");
  for (const no of ["almocei 25", "comi pizza 40 reais", "almoço 25 no pix", "comi no cartão um lanche", "gastei 30 no lanche"]) assert.equal(ehComida(no), null, no);
});

test("Corpo extra: próxima vez, grupo muscular, cardio e consulta de calorias (24/11)", async () => {
  const { proximaVez, grupoDo } = await import("../src/lib/treino");
  assert.equal(proximaVez({ exercicio: "supino", series: 3, reps: 10, kg: 40, segundos: null }), "3×11 com 40 kg");
  assert.equal(proximaVez({ exercicio: "supino", series: 3, reps: 12, kg: 40, segundos: null }), "3×8 com 42,5 kg");
  assert.equal(proximaVez({ exercicio: "leg press", series: 4, reps: 12, kg: 120, segundos: null }), "4×8 com 125 kg");
  assert.equal(proximaVez({ exercicio: "prancha", series: 3, reps: null, kg: null, segundos: 40 }), "3×45s");
  assert.equal(grupoDo("rosca direta"), "Bíceps"); assert.equal(grupoDo("leg press"), "Pernas"); assert.equal(grupoDo("puxada"), "Costas"); assert.equal(grupoDo("elevação pélvica"), "Glúteos");
  const { leCardio } = await import("../src/lib/corpo");
  assert.deepEqual(leCardio("corri 5 km"), { atividade: "corrida", met: 9.8, min: 30, km: 5 });
  assert.equal(leCardio("esteira 30 min")?.min, 30);
  assert.equal(leCardio("pedalei 1h")?.min, 60);
  for (const no of ["uber 18 no pix", "caminhei hoje", "corrida de uber 20 reais"]) assert.equal(leCardio(no), null, no);
  const { CONSULTA_RE } = await import("../src/lib/comida");
  assert.equal("quantas calorias tem 100g de arroz?".match(CONSULTA_RE)?.[3], "arroz");
  assert.equal("calorias da banana".match(CONSULTA_RE)?.[3], "banana");
});

test("Strava: tipo de atividade em português (24/11)", async () => {
  const { nomeTipo } = await import("../src/lib/strava");
  assert.equal(nomeTipo("Run"), "corrida"); assert.equal(nomeTipo("WeightTraining"), "musculação"); assert.equal(nomeTipo("Walk"), "caminhada");
});

test("Treino guiado: carga sugerida, alívio de 10% e rotina limpa (24/11)", async () => {
  const { sugestao, limpaItens } = await import("../src/lib/treino-guiado");
  const item = { exercicio: "Supino reto com barra", series: 3, repMin: 8, repMax: 12, descanso: 90, segundos: null };
  const set = (kg: number, reps: number) => ({ id: "x", at: new Date(), exercicio: item.exercicio, reps, kg, segundos: null, sessaoId: "s", ordem: 1, series: 1 });
  assert.equal(sugestao(item, []).kg, null);
  assert.deepEqual(sugestao(item, [{ sets: [set(40, 12), set(40, 12), set(40, 12)] }]).kg, 42.5);
  assert.equal(sugestao({ ...item, exercicio: "Leg press 45°" }, [{ sets: [set(120, 12), set(120, 12), set(120, 12)] }]).kg, 125);
  const s = sugestao(item, [{ sets: [set(40, 10), set(40, 9), set(40, 8)] }]);
  assert.equal(s.kg, 40); assert.equal(s.reps, 11);
  const parado = [{ sets: [set(40, 9), set(40, 8)] }, { sets: [set(40, 9), set(40, 8)] }, { sets: [set(40, 10), set(40, 8)] }];
  assert.equal(sugestao(item, parado).kg, 35);
  const r = limpaItens([{ exercicio: "supino", series: 4, repMin: 6, repMax: 10, descanso: 120 }, { exercicio: "prancha", series: 3 }, { lixo: 1 }]);
  assert.equal(r.length, 2); assert.equal(r[0].exercicio, "Supino reto com barra"); assert.equal(r[1].segundos, 30);
  const { acharExercicio } = await import("../src/lib/exercicios");
  assert.equal(acharExercicio("leg 45")?.nome, "Leg press 45°");
  assert.equal(acharExercicio("voador")?.grupo, "Peito");
  assert.equal(acharExercicio("xablau"), null);
});

test("Vigia amiga: até 3 linhas, só o que escapou (25/11)", async () => {
  const { prisma } = await import("../src/lib/prisma");
  const hoje = new Date(2026, 10, 25, 12);
  const p = prisma as unknown as Record<string, Record<string, unknown>>;
  const orig = { corpoLog: p.corpoLog, diaryEntry: p.diaryEntry, rotina: p.rotina, financeEntry: p.financeEntry };
  p.corpoLog = { findFirst: async (a: { where: { kind: string } }) => (a.where.kind === "academia" ? { at: new Date(2026, 10, 16, 12) } : null), findMany: async () => [] };
  p.diaryEntry = { findFirst: async () => ({ date: new Date(2026, 10, 25, 12) }) };
  p.rotina = { findFirst: async () => ({ nome: "Pernas" }) };
  p.financeEntry = { findMany: async () => [] };
  try {
    const { cuidadoLinhas } = await import("../src/lib/corpo");
    const l = await cuidadoLinhas(hoje);
    assert.ok(l[0].includes("9 dias sem treino") && l[0].includes("Pernas"), l[0]);
    assert.ok(l.some((x) => x.includes("sobe na balança")));
    assert.ok(!l.some((x) => x.includes("diário")));
    assert.ok(l.length <= 3);
  } finally { Object.assign(p, orig); }
});

test("Treino: 'fácil' em todas as séries sobe a carga antes do topo da faixa (26/11)", async () => {
  const { sugestao } = await import("../src/lib/treino-guiado");
  const item = { exercicio: "Supino reto com barra", series: 3, repMin: 8, repMax: 12, descanso: 90, segundos: null };
  const set = (reps: number, rir: number | null) => ({ id: "x", at: new Date(), exercicio: item.exercicio, reps, kg: 40, segundos: null, sessaoId: "s", ordem: 1, series: 1, rir });
  assert.equal(sugestao(item, [{ sets: [set(9, 3), set(9, 3), set(9, 4)] }]).kg, 42.5);
  assert.equal(sugestao(item, [{ sets: [set(9, 3), set(9, 1), set(9, 3)] }]).kg, 40);
  assert.equal(sugestao(item, [{ sets: [set(9, null), set(9, null), set(9, null)] }]).kg, 40);
});

test("Diário: nota de 1 a 5 no começo da resposta vira o humor (27/11)", async () => {
  const { humorDaNota, perguntaDaNoite } = await import("../src/lib/diario-checkin");
  assert.equal(humorDaNota("4 tranquilo"), "bom");
  assert.equal(humorDaNota("1, péssimo dia"), "pessimo");
  assert.equal(humorDaNota("5"), "otimo");
  assert.equal(humorDaNota("15 minutos de treino"), null);
  assert.equal(humorDaNota("2,5 kg a menos"), null);
  assert.equal(humorDaNota("cansado"), null);
  assert.notEqual(perguntaDaNoite(new Date("2026-11-27T12:00:00Z")), perguntaDaNoite(new Date("2026-11-28T12:00:00Z")));
});


test("Login do personal: cookie dele nunca vale como o do dono e não aceita adulteração (27/11)", async () => {
  process.env.SESSION_SECRET = "teste-segredo";
  const { createSessionToken, createPersonalToken, verifySessionToken, personalGen } = await import("../src/lib/session-token");
  const p = await createPersonalToken("0123456789abcdef");
  assert.equal(await verifySessionToken(p), false);
  assert.equal(await personalGen(p), "0123456789abcdef");
  assert.equal(await personalGen(p.replace("0123456789abcdef", "fedcba9876543210")), null);
  assert.equal(await personalGen(await createSessionToken()), null);
  assert.equal(await personalGen(p.replace(/^p\d+/, "p1")), null);
});

test("Aviso no celular: tira as marcas do WhatsApp e usa a 1ª linha como título (29/11)", async () => {
  const { textoDoAviso } = await import("../src/lib/push");
  assert.deepEqual(textoDoAviso("🌙 Como terminou seu dia? Nota de *1 a 5*.\nE hoje: _O que te deu energia?_\n\nEscreve do seu jeito."), {
    titulo: "🌙 Como terminou seu dia? Nota de 1 a 5.",
    corpo: "E hoje: O que te deu energia? · Escreve do seu jeito.",
  });
  assert.equal(textoDoAviso("").titulo, "Secretária");
});

test("Foto de balança vira peso (30/11: 112,90 kg na farmácia)", async () => {
  const { pesoDaBalanca } = await import("../src/lib/corpo");
  assert.equal(pesoDaBalanca("Foto de uma balança de farmácia mostrando 112,90 kg."), 112.9);
  assert.equal(pesoDaBalanca("Balança digital: 109.4 kg"), 109.4);
  assert.equal(pesoDaBalanca("Comprovante de Pix de 112,90"), null);
  assert.equal(pesoDaBalanca("Foto de uma balança de cozinha com 5 kg de arroz"), null);
});

test("'fiz o treino' e 'supino foi 45 kg' (01/12)", async () => {
  const { leFizOTreino, leCorrecaoCarga } = await import("../src/lib/treino-guiado");
  assert.equal(leFizOTreino("fiz o treino"), "");
  assert.equal(leFizOTreino("Fiz o treino de peito e tríceps"), "peito e tríceps");
  assert.equal(leFizOTreino("já terminei o treino!"), "");
  assert.equal(leFizOTreino("fiz um pix"), null);
  assert.deepEqual(leCorrecaoCarga("supino foi 45 kg"), { escrito: "supino", kg: 45 });
  assert.deepEqual(leCorrecaoCarga("o crucifixo foi com 22,5kg"), { escrito: "crucifixo", kg: 22.5 });
  assert.equal(leCorrecaoCarga("na verdade foi 25"), null);
});

test("Tendência do peso: suaviza a oscilação da balança (01/12)", async () => {
  const { tendenciaPeso } = await import("../src/lib/tendencia-peso");
  const d = (n: number) => new Date(Date.UTC(2026, 10, n, 12)).toISOString();
  // Um dia "inchado" (+2 kg) mexe pouco na tendência.
  assert.deepEqual(tendenciaPeso([{ at: d(1), value: 110 }, { at: d(2), value: 112 }, { at: d(3), value: 110 }]), [110, 110.2, 110.2]);
  // Uma semana sem pesar: o novo peso pesa mais (~52%).
  assert.equal(tendenciaPeso([{ at: d(1), value: 112 }, { at: d(8), value: 110 }])[1], 111);
  assert.deepEqual(tendenciaPeso([]), []);
});

test("Receitas: reconhece receita colada e soma micros pela TACO (01/12)", async () => {
  const { pareceReceita } = await import("../src/lib/receitas");
  const { somaNutrientes } = await import("../src/lib/nutricao");
  assert.equal(pareceReceita("Cuscuz\nIngredientes:\n* 80 g de flocão\n* 2 ovos\nModo de Preparo:\n* misture e asse na airfryer por 10 minutos"), true);
  assert.equal(pareceReceita("comi 2 coxinhas"), false);
  assert.equal(pareceReceita("Receita do mingal. 40 de aveia, 80 gramas de maçã média. E adoçante e canela a gosto"), true);
  assert.equal(pareceReceita("receita do cuscuz"), false); // sem quantidade: é pedido, não receita
  // 200 g de feijão carioca cozido (id 561): 152 kcal, 9,6 g proteína, 54 mg de cálcio, 510 mg de potássio.
  const n = somaNutrientes([{ alimento: { id: 561, kcal: 76, proteina: 4.8, carbo: 13.6, gordura: 0.5, fibra: 8.5 }, gramas: 200 }]);
  assert.equal(n.kcal, 152);
  assert.equal(n.proteina, 9.6);
  assert.equal(n.calcio, 54);
  assert.equal(n.potassio, 510);
});

test("Comida: o dia inteiro por refeição numa mensagem (01/12)", async () => {
  const { refeicoesDoTexto } = await import("../src/lib/comida");
  const r = refeicoesDoTexto("Café da manha: 2 fatias de pão de forma, 2 ovos.\nAlmoço: 150 arroz e 160 frango frito.\nLanche da tarde: 2 bananas\nLanche às 17 horaz: 2 fatias de pão.\nNoite: receita do cuscuz");
  assert.deepEqual(r.map((x) => x.refeicao.toLowerCase()), ["café da manha", "almoço", "lanche da tarde", "lanche às 17 horaz", "noite"]);
  assert.equal(r[1].texto, "150 arroz e 160 frango frito");
  assert.equal(r[4].texto, "receita do cuscuz");
  // Desde 07/12, uma refeição só com dois-pontos no começo também vale.
  assert.deepEqual(refeicoesDoTexto("almoço: arroz"), [{ refeicao: "Almoço", texto: "arroz" }]);
  assert.deepEqual(refeicoesDoTexto("hoje no almoço: arroz"), []);
});

test("QR da NFC-e: imagem sem QR não vira nota (02/12)", async () => {
  const { chaveDoQr } = await import("../src/lib/qr-nota");
  assert.equal(await chaveDoQr("bmFvIGUgaW1hZ2Vt"), null); // "nao e imagem": a sharp não abre, segue o caminho normal
});

test("Comida falada no áudio vira refeição, não diário (02/12)", async () => {
  const { ehComida, refeicoesDoTexto } = await import("../src/lib/comida");
  assert.equal(ehComida("hoje no almoço eu comi arroz, feijão e frango"), "arroz, feijão e frango");
  assert.equal(ehComida("de manhã comi pão com ovo"), "pão com ovo");
  assert.equal(ehComida("almocei 25"), null);
  assert.equal(ehComida("no almoço paguei 30 no pix"), null);
  const r = refeicoesDoTexto("de manhã comi pão e ovo, no almoço arroz e frango e à noite o cuscuz");
  assert.deepEqual(r.map((x) => [x.refeicao, x.texto]), [["Café da manhã", "pão e ovo"], ["Almoço", "arroz e frango"], ["Noite", "o cuscuz"]]);
  assert.deepEqual(refeicoesDoTexto("no almoço paguei 30 e à noite gastei 20"), []);
});

test("Lembrete de refeição: liga e desliga pelo WhatsApp só com a frase certa (02/12)", async () => {
  const { SLOTS } = await import("../src/lib/lembrete-refeicao");
  assert.deepEqual(SLOTS.map((s) => s.hhmm), ["09:40", "13:40", "17:40", "20:40"]);
  const off = /^(?:para|pare|parar|desliga|chega)\s+(?:de\s+)?(?:lembrar|lembrete|avisar)\s+(?:d[aeo]s?\s+)?refei[cç](?:ão|ao|ões|oes)\.?$/;
  assert.ok(off.test("para de lembrar refeição"));
  assert.ok(!off.test("para de lembrar o aluguel"));
});

test("Rotinas prontas: todo exercício existe na biblioteca (02/12)", async () => {
  const { ROTINAS_PRONTAS } = await import("../src/lib/rotinas-prontas");
  const { EXERCICIOS } = await import("../src/lib/exercicios");
  const nomes = new Set(EXERCICIOS.map((e) => e.nome));
  for (const r of ROTINAS_PRONTAS) for (const i of r.itens) assert.ok(nomes.has(i.exercicio), `${r.nome}: ${i.exercicio}`);
  assert.deepEqual(ROTINAS_PRONTAS.map((r) => r.dia), [1, 3, 5]);
});

test("Gasto real pelos dados: comeu 2.000/dia e a tendência caiu 1 kg em 14 dias → ~2.550 (02/12)", async () => {
  const { gastoPelosDados } = await import("../src/lib/tendencia-peso");
  const hoje = new Date(Date.UTC(2026, 11, 20, 12));
  const d = (n: number) => new Date(hoje.getTime() - n * 86_400_000).toISOString();
  const pesos = [14, 10, 7, 3, 0].map((n, i) => ({ at: d(n), value: 110 - i * 0.25 }));
  const comidas = Array.from({ length: 12 }, (_, i) => ({ at: d(i), kcal: 2000 }));
  const r = gastoPelosDados(pesos, comidas, hoje);
  assert.ok(r && r.dias === 12 && r.gasto > 2200 && r.gasto < 2600, JSON.stringify(r));
  assert.equal(gastoPelosDados(pesos, comidas.slice(0, 5), hoje), null); // poucos dias de comida
});

test("Lembrete de refeição: 'sim'/'comi' e 'não' (02/12)", async () => {
  const { SIM_RE, NAO_RE } = await import("../src/lib/lembrete-refeicao");
  assert.ok(SIM_RE.test("sim") && SIM_RE.test("comi") && SIM_RE.test("Comi o de sempre") && SIM_RE.test("sim, comi"));
  assert.ok(!SIM_RE.test("comi 2 coxinhas") && !SIM_RE.test("sim 30 no pix"));
  assert.ok(NAO_RE.test("não") && NAO_RE.test("nao comi") && !NAO_RE.test("não sei"));
});

test("'Lanche antes da academia:' e 'pré-treino:' são refeições (02/12)", async () => {
  const { refeicoesDoTexto } = await import("../src/lib/comida");
  const r = refeicoesDoTexto("Lanche da tarde: receita do cuscuz.\nLanche antes da academia: mingau e 1 banana.\nPós-treino: 2 ovos cozidos");
  assert.deepEqual(r.map((x) => x.texto), ["receita do cuscuz", "mingau e 1 banana", "2 ovos cozidos"]);
});

test("Só '178 km' é o km da scooter, não diário (02/12)", () => {
  const re = /^\s*(\d{1,5}(?:[.,]\d)?)\s*km\s*$/i;
  assert.equal("178 km".replace(re, "scooter $1 km"), "scooter 178 km");
  assert.ok(!re.test("andei 5 km") && !re.test("corri 5 km hoje"));
});

test("Média do peso parada há 2+ semanas avisa; caindo não (03/12)", async () => {
  const { pesoParado } = await import("../src/lib/tendencia-peso");
  const hoje = new Date("2026-12-20T12:00:00Z");
  const dia = (d: number, v: number) => ({ at: new Date(hoje.getTime() - d * 86_400_000).toISOString(), value: v });
  assert.ok(pesoParado([dia(20, 110), dia(14, 110.2), dia(7, 109.9), dia(1, 110.1)], hoje));
  assert.equal(pesoParado([dia(20, 112), dia(14, 111), dia(7, 110), dia(1, 109)], hoje), null);
  assert.equal(pesoParado([dia(5, 110), dia(1, 110)], hoje), null);
});

test("Só o valor depois da foto do prato é o gasto da refeição (04/12)", async () => {
  const { SO_VALOR_RE } = await import("../src/lib/message-handlers");
  for (const t of ["18 reais cartão de crédito", "18 no cartão", "R$ 18,50 pix", "25", "18 reais"]) assert.ok(SO_VALOR_RE.test(t), t);
  for (const t of ["18 reais uber", "gastei 18 no mercado", "comi 2 ovos"]) assert.ok(!SO_VALOR_RE.test(t), t);
});


test("Teto da semana conta só o gasto do dia a dia, fora do VR (04/12)", async () => {
  const { gastoDoDiaADia } = await import("../src/lib/semana-gastos");
  const e = (description: string, category = "Alimentação", paymentMethod = "cartão", account = "Principal") => ({ description, category, paymentMethod, account });
  assert.ok(gastoDoDiaADia(e("Cerveja no barzinho", "Saídas")));
  assert.ok(gastoDoDiaADia(e("Almoço", "Alimentação", "pix")));
  assert.ok(!gastoDoDiaADia(e("Nota Fiscal (13 itens)", "Alimentação", "ticket", "VR")));
  assert.ok(!gastoDoDiaADia(e("MOVYX - Parcela 4/5", "Scooter")));
  assert.ok(!gastoDoDiaADia(e("SUA ACADEMIA (previsto)", "Saúde")));
  assert.ok(!gastoDoDiaADia(e("Aluguel", "Moradia", "pix")));
});

test("'Não comi mingal' respondendo o lembrete vira comida (04/12)", () => {
  const re = /^\s*n[aã]o\b[\s,.!;:-]+([\s\S]{3,})$/i;
  assert.equal("Não Comi mingal".match(re)?.[1], "Comi mingal");
  assert.equal("não, 2 ovos cozidos".match(re)?.[1], "2 ovos cozidos");
  assert.equal("não".match(re), null);
});

test("Fatura × app linha a linha: o que falta no app pelo valor, contando repetidas (04/12)", async () => {
  const { linhasSemPar } = await import("../src/lib/message-handlers");
  const fatura = [{ description: "BAR", amount: 22 }, { description: "BAR", amount: 22 }, { description: "PIZZA", amount: 49.1 }];
  assert.deepEqual(linhasSemPar(fatura, [{ amount: 22 }, { amount: 49.1 }]).map((x) => x.amount), [22]);
  assert.equal(linhasSemPar(fatura, [{ amount: 22 }, { amount: 22 }, { amount: 49.1 }]).length, 0);
});

test("'Já paguei!' responde o lembrete das contas (05/12)", async () => {
  const { JA_PAGUEI_RE } = await import("../src/lib/finance-reports");
  for (const t of ["Ja paguei!", "já paguei", "paguei", "tá pago"]) assert.ok(JA_PAGUEI_RE.test(t), t);
  for (const t of ["paguei o aluguel", "paguei 50 no uber"]) assert.ok(!JA_PAGUEI_RE.test(t), t);
});

test("Lembrete copiado e editado vira a refeição (07/12)", async () => {
  const { limpaCopiaDoLembrete } = await import("../src/lib/comida");
  assert.equal(limpaCopiaDoLembrete("🍽️ *Café da manhã: foi 3 fatias de pão de forma, 2 fatias de\n  queijo coalho e 2 ovos fritos na manteiga (~599 kcal)"), "Café da manhã: 3 fatias de pão de forma, 2 fatias de queijo coalho e 2 ovos fritos na manteiga");
  assert.equal(limpaCopiaDoLembrete("almoço: arroz e frango"), "Almoço: arroz e frango");
  assert.equal(limpaCopiaDoLembrete("hoje foi um dia bom"), "hoje foi um dia bom");
});

test("'Mas não comi a banana' tira o item da última refeição (07/12)", async () => {
  const { NAO_COMI_ITEM_RE } = await import("../src/lib/comida");
  assert.equal("Mas nao comi a banana".match(NAO_COMI_ITEM_RE)?.[1], "banana");
  assert.equal("sem o arroz".match(NAO_COMI_ITEM_RE)?.[1], "arroz");
  assert.equal("não comi nada ainda depois do almoço".match(NAO_COMI_ITEM_RE)?.[1], "nada ainda depois do almoço");
});

test("Peso dito do jeito dele vira peso, não diário (07/12)", async () => {
  const { PESO_RE } = await import("../src/lib/corpo");
  for (const t of ["Meu peso atual é 110 kg", "peso 108,5", "pesei 110", "tô com 110 kg", "meu peso hoje: 109,2"]) assert.ok(PESO_RE.test(t), t);
  for (const t of ["estou com fome", "peso da mochila"]) assert.ok(!PESO_RE.test(t), t);
});

test("Comida, peso ou dinheiro nunca vão para o diário sem perguntar (07/12)", async () => {
  const { pareceRegistro, tipoDaDuvida } = await import("../src/lib/message-handlers");
  for (const t of ["Mas nao comi a banana", "Meu peso atual é 110 kg", "Café da manhã: pão e ovo", "paguei 30 de uber", "2 bananas e uma maçã"]) assert.ok(pareceRegistro(t), t);
  for (const t of ["dia cansativo no trabalho", "3 cansado", "posso comer pizza hoje?", "quanto gastei de pix"]) assert.ok(!pareceRegistro(t), t);
  assert.equal(tipoDaDuvida("1"), "comida");
  assert.equal(tipoDaDuvida("diário"), "diario");
  assert.equal(tipoDaDuvida("sim"), null);
});

test("Salário de dezembro nos próximos meses, a qualquer hora (09/12)", async () => {
  const { SALARIO_NOS_PROXIMOS_RE } = await import("../src/lib/finance-commands");
  for (const t of ["usa o salário de dezembro nos próximos meses", "salário de janeiro em diante igual ao de dezembro", "coloca o salário real daqui pra frente"]) assert.ok(SALARIO_NOS_PROXIMOS_RE.test(t), t);
  for (const t of ["recebi o salário 3428", "quanto é meu salário?", "usa nos próximos"]) assert.ok(!SALARIO_NOS_PROXIMOS_RE.test(t), t);
});


test("Assinaturas na aba Parcelas: soma o IOF, ignora parcelada e o que não vai cobrar mais (10/12)", async () => {
  const { assinaturasAtivas, assinaturasPagas } = await import("../src/lib/assinaturas");
  const pg = (description: string, category: string, amount: number) => ({ description, category, subcategory: category === "Impostos e taxas" ? "IOF" : "", amount, date: new Date(2026, 11, 10), status: "paid" });
  assert.deepEqual(assinaturasPagas([pg("CLAUDE", "Assinaturas", 116), pg("CLAUDE", "Impostos e taxas", 4), pg("MERCADO", "Alimentação", 50)], "2026-12"), [{ nome: "CLAUDE", valor: 120, iof: 4 }]);
  const l = (description: string, category: string, amount: number, mes: number, status = "pending") => ({ description, category, subcategory: category === "Impostos e taxas" ? "IOF" : "", amount, date: new Date(2027, mes, 10), status });
  const r = assinaturasAtivas([
    l("CLAUDE", "Assinaturas", 116, 0, "paid"), l("CLAUDE", "Impostos e taxas", 4, 0, "paid"),
    ...[1, 2].flatMap((m) => [l("CLAUDE (previsto)", "Assinaturas", 115, m), l("CLAUDE (previsto)", "Impostos e taxas", 4, m)]),
    l("Aluguel (previsto)", "Moradia", 1000, 1), l("Aluguel (previsto)", "Moradia", 1000, 2),
    l("HOST - Parcela 1/2 (previsto)", "Assinaturas", 50, 1), l("HOST - Parcela 2/2 (previsto)", "Assinaturas", 50, 2),
    l("SPOTIFY", "Assinaturas", 24, 0, "paid"), l("Geladeira", "Compras", 900, 1), l("Geladeira", "Compras", 900, 2),
  ]);
  assert.deepEqual(r, [
    { nome: "Aluguel", categoria: "Moradia", valor: 1000, proximoMes: "2027-02", meses: [{ mes: "2027-02", valor: 1000, iof: 0 }, { mes: "2027-03", valor: 1000, iof: 0 }], ultimo: null },
    { nome: "CLAUDE", categoria: "Assinaturas", valor: 119, proximoMes: "2027-02", meses: [{ mes: "2027-02", valor: 119, iof: 4 }, { mes: "2027-03", valor: 119, iof: 4 }], ultimo: { valor: 120, mes: "2027-01" } },
  ]);
});

test("Chamado com Redmine resolvido: conferir só os que estão com ele, e some no 'encaminhar de novo' até o Redmine mudar (12/12)", async () => {
  const { alertsFor } = await import("../src/lib/work-sla");
  const base = { status: "aberto", openedAt: null, redmine: "303507", redmineStatus: "Resolvida" };
  assert.equal(alertsFor({ ...base, escalaWhere: "fila" }).canClose, true);
  assert.equal(alertsFor({ ...base, escalaWhere: "" }).canClose, true);
  assert.equal(alertsFor({ ...base, escalaWhere: "redmine" }).canClose, false);
  assert.equal(alertsFor({ ...base, escalaWhere: "redmine" }).no3n, true);
  assert.equal(alertsFor({ ...base, escalaWhere: "fila", redmineAck: "303507|Resolvida" }).canClose, false);
  assert.equal(alertsFor({ ...base, escalaWhere: "fila", redmineAck: "303507|Ag. Info.(Impl)" }).canClose, true);
  assert.equal(alertsFor({ ...base, status: "resolvido", escalaWhere: "sumiu" }).sumiu, false);
  assert.equal(alertsFor({ ...base, escalaWhere: "sumiu" }).sumiu, true);
});

test("Planilha × Central: ATRIBUÍDO AO 3N/1N com a Central fechada é esperado, não diferença (13/12)", async () => {
  const { classificaPlanilha, statusDaPlanilha } = await import("../src/lib/work-sla");
  const { sheetStatusText } = await import("../src/lib/work-import");
  const s3n = sheetStatusText("📌ATRIBUÍDO AO 3N SUPJUD PJE REDMINES");
  assert.equal(classificaPlanilha("1", s3n, { status: "escalado" }).tipo, "esperado");
  assert.equal(classificaPlanilha("1", sheetStatusText("📌ATRIBUÍDO AO 1N"), { status: "resolvido" }).tipo, "esperado");
  assert.equal(classificaPlanilha("1", sheetStatusText("✅ENCERRADO"), { status: "aberto" }).tipo, "real");
  assert.equal(classificaPlanilha("1", sheetStatusText("🔴AGUARDANDO ABERTURA DE REDMINE"), { status: "resolvido" }).tipo, "real");
  assert.equal(classificaPlanilha("1", s3n, { status: "aberto", escalaWhere: "fila" }).tipo, "real");
  assert.equal(classificaPlanilha("1", s3n, { status: "aberto", escalaWhere: "redmine" }).tipo, "ok");
  assert.equal(classificaPlanilha("1", s3n, undefined).tipo, "falta_na_central");
  assert.equal(statusDaPlanilha(s3n), "escalado");
  assert.equal(statusDaPlanilha(sheetStatusText("📌ATRIBUÍDO AO 1N")), "resolvido");
  assert.equal(statusDaPlanilha(sheetStatusText("🟡PENDENTE")), "aberto");
});

test("Redmines parados: conta da mudança mais nova (Redmine ou fila do 3N) e ignora Redmine resolvido (13/12)", async () => {
  const { redminesParados } = await import("../src/lib/work-sla");
  const agora = Date.UTC(2026, 11, 13, 15);
  const d = (s: string) => new Date(`${s}T15:00:00Z`);
  const r = redminesParados([
    { ticketId: "A", redmine: "1", redmineStatus: "Ag. Info.(Impl)", redmineChangedAt: d("2026-10-01"), escalaMovedAt: d("2026-12-10") },
    { ticketId: "B", redmine: "2", redmineStatus: "Ag. Info.(Impl)", redmineChangedAt: null, escalaMovedAt: d("2026-10-08") },
    { ticketId: "C", redmine: "3", redmineStatus: "Resolvida", redmineChangedAt: d("2026-01-01"), escalaMovedAt: null },
    { ticketId: "D", redmine: "", redmineStatus: "", redmineChangedAt: null, escalaMovedAt: null },
  ], 30, agora);
  assert.deepEqual(r.parados.map((x) => [x.numero, x.dias_sem_mudar]), [["B", 66]]);
  assert.deepEqual(r.semData, ["D"]);
});

test("Scooter: 'foi de sexta' = a última sexta antes de hoje (14/12)", async () => {
  const { dayFrom } = await import("../src/lib/scooter");
  // Compara com "ontem" (mesma representação de data), independente do fuso de quem roda o teste.
  const ontem = dayFrom("scooter foi ontem")!.getTime();
  const dowHoje = new Date(Date.now() - 3 * 3_600_000).getUTCDay();
  for (const [nome, dow] of [["sexta", 5], ["sábado", 6], ["terça-feira", 2], ["domingo", 0]] as const) {
    const atras = Math.round((ontem - dayFrom(`scooter foi de ${nome}`)!.getTime()) / 86400_000) + 1;
    assert.ok(atras >= 1 && atras <= 7, `${nome}: ${atras} dias`);
    assert.equal((dowHoje - atras + 14) % 7, dow, nome);
  }
  assert.equal(dayFrom("scooter 210 km"), null);
});

test("Dica da compra: elogiar comida do perfil que não está na nota é descartado (18/12)", async () => {
  const { citaForaDaNota } = await import("../src/lib/dica-compra");
  const nota = ["SALG MILHO DORITOS 75G", "SALG BACONZITOS 86G", "BISC COOKIES PIRAQUE 80G"];
  assert.equal(citaForaDaNota("Cara, boa escolha de cuscuz, ovo e frango, e o mingau de aveia com maçã é ótimo.", nota), true);
  assert.equal(citaForaDaNota("Pra próxima, troca o Doritos por pipoca de panela. Vale somar mais ovo na semana.", nota), false);
  assert.equal(citaForaDaNota("Boa a aveia em flocos!", ["AVEIA QUAKER FLOCOS 450G", "BANANA"]), false);
});

test("Erro da Evolution: página HTML do proxy vira frase curta (20/12)", async () => {
  const { resumoErro } = await import("../src/lib/evolution");
  assert.equal(resumoErro(502, "<!DOCTYPE html>\n<html lang=\"en\"><head>…"), "o servidor do WhatsApp falhou por um instante");
  assert.equal(resumoErro(400, '{"message":"bad"}'), '{"message":"bad"}');
  assert.equal(resumoErro(500, "x".repeat(500)).length, 200);
});

test("Pagamento dividido na legenda: 'vr 45,43 e 73,27 credito' (22/12)", async () => {
  const { parseSplit } = await import("../src/lib/finance-split");
  const r = parseSplit("vr 45,43 e 73,27 credito", 118.7) as { amount: number; account: string; paymentMethod: string }[];
  assert.deepEqual(r.map((p) => [p.amount, p.account, p.paymentMethod]), [[45.43, "VR", "ticket"], [73.27, "Principal", "cartão"]]);
  const v = parseSplit("100 no VR e 80 no cartão", 180) as { amount: number }[];
  assert.deepEqual(v.map((p) => p.amount), [100, 80]);
  assert.equal(parseSplit("mercado", 50), null);
  assert.equal(parseSplit("almoço 25 no pix", 25), null); // uma parte só não é divisão
});

test("manual: casos do suporte e boletim entram na busca e no contexto com o rótulo certo (17/11)", async () => {
  const { buscarManuais, contextoParaIA, termos, montarIndice } = await import("../src/lib/busca-manuais");
  const base = (tipo: string, titulo: string, texto: string, paginas: number[] = []) =>
    ({ id: titulo, nota: tipo, manual: tipo === "caso" ? "Casos do suporte do plantão" : tipo === "boletim" ? "Boletim de Atualizações do PJe 02/2026" : "Manual de Plantão 1º Grau – Fluxo Cível – Usuários Internos", arquivo: "", tipo, paginas, titulo, texto }) as never;
  const trechos = [
    base("caso", "Perfil do plantão não aparece", "magistrada sem acesso ao perfil do plantão; novo login"),
    base("boletim", "Expediente em aberto impede remeter", "remessa cancelada expedientes com prazo em aberto", [1]),
    base("pagina", "Página 22", "aba PROCESSO assunto gravar remeter", [22]),
  ];
  montarIndice(trechos); // a busca guarda o índice pelo tamanho da lista: refaz para não pegar o de outro teste
  const r = buscarManuais("magistrada sem acesso ao perfil do plantão", trechos, 3);
  assert.equal(r[0].trecho.tipo, "caso");
  const ctx = contextoParaIA(r);
  assert.match(ctx, /caso real do suporte, não é manual/);
  assert.match(contextoParaIA(buscarManuais("remessa cancelada expediente em aberto", trechos, 3)), /boletim oficial posterior aos manuais, pág\. 1/);
  // Jeito do usuário falar (conversas reais).
  assert.ok(termos("devolver para a vara de origem", true).some((w) => w.startsWith("orgao")));
  assert.ok(termos("não estamos conseguindo movimentar", true).some((w) => w.startsWith("aguar")));
  assert.ok(termos("mandado de MPU vai para a Ceman?", true).some((w) => w.startsWith("exped")));
});

test("prompt do manual: caso do suporte não é manual; TI em primeira pessoa; CATI só fora do PJe (17/11)", async () => {
  const { SYSTEM_MANUAL } = await import("../src/lib/manuais-plantao");
  assert.match(SYSTEM_MANUAL, /Não está no manual: caso já atendido pelo suporte do plantão/);
  assert.match(SYSTEM_MANUAL, /vou encaminhar para a equipe técnica/);
  assert.match(SYSTEM_MANUAL, /A CATI só aparece quando um caso do suporte disser que o assunto é fora do PJe/);
  assert.doesNotMatch(SYSTEM_MANUAL, /a CATI\/Catinet ou abrir chamado/);
});


test("Redmine resolvido longo: o corte mantém o Desfecho e o Tipo de solução (resposta da TI)", async () => {
  const { cortarRedmine } = await import("../src/lib/work-ai");
  const texto = `Situação: ${"x".repeat(1400)}\nTestes: ${"y".repeat(400)}\nCorreção pedida: ajustar\nDesfecho: ${"corrigido pela TI ".repeat(80)}\nTipo de solução: correção da TI`;
  const r = cortarRedmine(texto);
  assert.ok(r.length <= 1600, String(r.length));
  assert.match(r, /\nDesfecho: corrigido pela TI/);
  assert.match(r, /Tipo de solução: correção da TI$/);
  assert.equal(cortarRedmine("curto\nDesfecho: ok"), "curto\nDesfecho: ok");
});

test("Preparar Redmine mostra a decisão da TI (Tipo de solução + Desfecho) dos resolvidos parecidos", async () => {
  const { decisaoTI } = await import("../src/lib/work-ai");
  const r = decisaoTI("[PJE1G] Erro na prevenção", "Situação: x\nDesfecho: Aplicado script no processo.\nTipo de solução: ajuste no processo pela sustentação (script)");
  assert.match(r, /\*ajuste no processo pela sustentação \(script\)\* — Aplicado script no processo\./);
  assert.match(decisaoTI("t", "Situação: x"), /\*não informado\*/);
});

test("Redmine com Desfecho cedo e longo: o corte não repete o começo do Desfecho", async () => {
  const { cortarRedmine } = await import("../src/lib/work-ai");
  const r = cortarRedmine(`Situação: curta\nDesfecho: ${"resposta ".repeat(200)}\nTipo de solução: orientação ao usuário (procedimento)`);
  assert.equal(r.split("Desfecho:").length - 1, 1);
  assert.match(r, /Tipo de solução: orientação ao usuário \(procedimento\)$/);
});

test("Busca dos manuais: E-CARTA vira uma palavra só (não 'e' + 'carta' de carta precatória)", async () => {
  const { termos } = await import("../src/lib/busca-manuais");
  const t = termos("Como enviar pelo E-CARTA?");
  assert.ok(t.includes(termos("ecarta")[0]), t.join(" "));
  assert.ok(termos("alterar a competência", true).length > termos("alterar a competência").length);
});

test("Manuais: seção 💡 sem caso real some; com caso real fica", async () => {
  const { limparRespostaManual } = await import("../src/lib/manuais-plantao");
  const base = (meio: string) => `🧭 *O que aconteceu*\nx\n\n✅ *O que fazer*\n1. y\n\n${meio}📘 *Onde está no manual*\nManual X, pág. 1\n\n💬 *Resposta pronta para o usuário*\nz.`;
  assert.doesNotMatch(limparRespostaManual(base("💡 *Já aconteceu no suporte*\nNão há caso real do suporte para esta pergunta.\n\n")), /💡|caso real/);
  assert.match(limparRespostaManual(base("💡 *Já aconteceu no suporte*\nO MP mandou a manifestação por e-mail.\n\n")), /💡[\s\S]*e-mail/);
});

test("WhatsApp: 'manual: …' / 'pje: …' / '📘 …' vira pergunta para os manuais", async () => {
  const { perguntaManual } = await import("../src/lib/work-commands");
  assert.equal(perguntaManual("manual: como vincular o MP no plantão?"), "como vincular o MP no plantão?");
  assert.equal(perguntaManual("Manual como alterar a competência?"), "como alterar a competência?");
  assert.equal(perguntaManual("pje: o que é aguardar decurso de prazo"), "o que é aguardar decurso de prazo");
  assert.equal(perguntaManual("📘 tamanho máximo do PDF"), "tamanho máximo do PDF");
  assert.equal(perguntaManual("pje caiu hoje de manhã"), null);
  assert.equal(perguntaManual("Onde agendo a perícia no PJe? Em qual tarefa?"), "Onde agendo a perícia no PJe? Em qual tarefa?");
  assert.equal(perguntaManual("como juntar petição no pje"), "como juntar petição no pje");
  assert.equal(perguntaManual("onde agendo o dentista?"), null);
  assert.equal(perguntaManual("O processo foi distribuído errado no 1º grau e deveria ser do Tribunal. Como remeto por declínio de competência?")?.startsWith("O processo"), true);
  assert.equal(perguntaManual("como juntar a petição de habilitação?"), "como juntar a petição de habilitação?");
  for (const pessoal of ["quanto gastei no mercado?", "qual o limite do cartão?", "como está meu financeiro?", "que horas é a consulta amanhã?", "posso comprar um tênis de 300?", "o que comi ontem?"])
    assert.equal(perguntaManual(pessoal), null, pessoal);
  assert.equal(perguntaManual("gastei 20 no mercado"), null);
});

test("Manuais: 🔗 do PDF só para o manual citado no 📘, sem repetir", async () => {
  const { comLinks } = await import("../src/lib/manuais-plantao");
  const r = `✅ *O que fazer*\n1. x\n\n📘 *Onde está no manual*\nManual Plantão PJe 1º Grau – Usuários Externos, pág. 10\n\n💬 *Resposta pronta para o usuário*\ny.`;
  const mapa = new Map([["a.pdf", "https://drive/a"], ["b.pdf", "https://drive/b"]]);
  const out = comLinks(r, [
    { manual: "Manual Plantão PJe 1º Grau – Usuários Externos", arquivo: "a.pdf" },
    { manual: "Manual Plantão PJe 1º Grau – Usuários Externos", arquivo: "a.pdf" },
    { manual: "Manual de Perícias", arquivo: "b.pdf" },
  ], mapa);
  assert.match(out, /pág\. 10\n🔗 Manual Plantão PJe 1º Grau – Usuários Externos: https:\/\/drive\/a\n\n💬/);
  assert.equal(out.match(/🔗/g)?.length, 1);
  assert.equal(comLinks("sem seção", [{ manual: "X", arquivo: "a.pdf" }], mapa), "sem seção");
});

test("Manuais: 🔗 não confunde 1º/2º grau nem internos/externos", async () => {
  const { comLinks } = await import("../src/lib/manuais-plantao");
  const r = `📘 *Onde está no manual*\nManual Plantão PJe 1° Grau – Usuários Externos, pág. 8\n\n💬 *Resposta pronta para o usuário*\ny.`;
  const mapa = new Map([["2g.pdf", "L2"], ["1gi.pdf", "L1I"], ["1g.pdf", "L1"]]);
  const out = comLinks(r, [
    { manual: "Manual Plantão PJe – 2º Grau – Usuários Externos", arquivo: "2g.pdf" },
    { manual: "Manual de Plantão – 1º Grau – Usuários Internos", arquivo: "1gi.pdf" },
    { manual: "Manual Plantão PJe 1º Grau – Usuários Externos (agosto/2026): detalhes das telas", arquivo: "1g.pdf" },
  ], mapa);
  assert.match(out, /: L1\n/);
  assert.doesNotMatch(out, /L2|L1I/);
  // palavras espalhadas em linhas diferentes não contam
  const r2 = `📘 *Onde está no manual*\n- Infográfico, trecho "1º GRAU para 2º GRAU".\n- Manual de Plantão 1º Grau – Fluxo Cível – Usuários Internos, pág. 20\n\n💬 *Resposta pronta para o usuário*\ny.`;
  assert.doesNotMatch(comLinks(r2, [{ manual: "Manual de Plantão – 2º Grau – Usuários Internos", arquivo: "2gi.pdf" }], new Map([["2gi.pdf", "L2I"]])), /L2I/);
});

test("Busca: regra do mesmo material entra junto (condição 'só vale se…')", async () => {
  const { buscarManuais } = await import("../src/lib/busca-manuais");
  const T = (nota: string, tipo: string, texto: string, i: number) => ({ id: `${nota}#${tipo}-${i}`, base: "pjebot", nota, manual: nota, arquivo: `${nota}.pdf`, tipo, paginas: [1], titulo: tipo, texto }) as any;
  const trechos = [
    ...Array.from({ length: 8 }, (_, i) => T("alterar", "pergunta", "Como alterar a competência? Use a transição alterar competência.", i)),
    T("alterar", "regra", "Regras: alterar competência só em unidade com mais de uma competência.", 99),
    T("outro", "regra", "Regras de prazo em dobro.", 98),
  ];
  const r = buscarManuais("como alterar a competência", trechos, 6);
  assert.ok(r.some((a) => a.trecho.id === "alterar#regra-99"));
  assert.ok(!r.some((a) => a.trecho.id === "outro#regra-98"));
});

test("Manuais: revisão de português só vale se a estrutura ficou igual", async () => {
  const { estruturaIgual } = await import("../src/lib/work-ai");
  const a = "🧭 *O que aconteceu*\nA agendamento é feito ali.\n\n💬 *Resposta pronta para o usuário*\nOk.";
  assert.equal(estruturaIgual(a, a.replace("A agendamento", "O agendamento")), true);
  assert.equal(estruturaIgual(a, "O agendamento é feito ali. Ok."), false);
  assert.equal(estruturaIgual(a, a + "\n\nComparativo: …".repeat(5)), false);
});

test("Manuais: **negrito** vira *negrito* do WhatsApp", async () => {
  const { limparRespostaManual } = await import("../src/lib/manuais-plantao");
  assert.match(limparRespostaManual("✅ *O que fazer*\n1. Clique em **GRAVAR** e **REMETER**."), /em \*GRAVAR\* e \*REMETER\*\./);
});

test("Manuais: o que é pergunta de plantão (material do plantão vai primeiro só nelas)", async () => {
  const { PERGUNTA_DE_PLANTAO } = await import("../src/lib/manuais-plantao");
  for (const q of ["Como remeto o processo para o plantão do 2º grau?", "Advogado protocolou na sexta às 19h e não apareceu o alerta", "no sábado quem atende?"]) assert.match(q, PERGUNTA_DE_PLANTAO);
  for (const q of ["O processo foi distribuído errado no 1º grau. Como remeto por declínio de competência?", "Onde agendo a perícia no PJe?", "Como alterar a competência no 1º grau?"]) assert.doesNotMatch(q, PERGUNTA_DE_PLANTAO);
});

test("WhatsApp: pergunta pessoal (dinheiro, diário, agenda) não vai para os manuais; de processo vai", async () => {
  const { perguntaManual } = await import("../src/lib/work-commands");
  for (const f of ["como juntar dinheiro pra viagem?", "quanto paguei ao advogado?", "qual a movimentação da conta esse mês?", "posso pagar a remessa do aliexpress?", "como foi a audiência do meu irmão?", "quanto gastei com o juiz de paz?", "qual o protocolo do pedido da shopee?", "preciso pagar a certidão do cartório?", "como tá meu humor essa semana?", "quanto gastei em dezembro?", "posso comprar o tênis?", "hoje foi cansativo, muito processo pra analisar", "o que comi ontem?", "qual a competência da fatura de janeiro?", "qual a próxima consulta na agenda?", "como tá a meta da reserva?"]) assert.equal(perguntaManual(f), null, f);
  for (const f of ["O processo foi distribuído errado no 1º grau. Como remeto por declínio de competência?", "Onde agendo a perícia no PJe? Em qual tarefa?", "como juntar a petição de habilitação?", "Como faço o recebimento de carta precatória?", "Quais são os níveis de sigilo?", "Como cadastrar uma sessão de julgamento virtual no 2º grau?", "Como intimar o Ministério Público no 1º grau?", "Como encaminhar um processo ao CEJUSC?", "Como redistribuir o processo ao juiz da instrução?", "como gerar certidão de trânsito em julgado?", "o que significa a tarefa aguardar decurso de prazo?", "Como alterar a competência no 1º grau?"]) assert.ok(perguntaManual(f), f);
});

test("E-mails do CATI (Duet): data, eventos e o que grava", async () => {
  const { lerQuando, lerEvento, mudancasDoEvento, temNovaInfo } = await import("../src/lib/work-email");
  assert.equal(lerQuando("24/12/2026 11:22")?.toISOString(), "2026-12-24T14:22:00.000Z"); // Brasília → UTC
  assert.equal(lerQuando("24/12/2099 11:22"), null); // futuro
  assert.equal(lerQuando("ontem"), null);
  const ev = lerEvento({ numero: "ref.2240931", tipo: "mais informacoes", quando: "24/12/2026 11:22", quem: "usuario" });
  assert.ok(typeof ev !== "string" && ev.numero === "2240931" && ev.tipo === "mais_informacoes");
  assert.equal(typeof lerEvento({ numero: "abc", tipo: "designado", quando: "24/12/2026 11:00" }), "string");
  const vazio = { receivedAt: null, openedAt: null, designadoAt: null, minhaInfoAt: null, usuarioInfoAt: null };
  const d = new Date("2026-12-24T14:00:00Z");
  const des = { numero: "2240931", tipo: "designado" as const, quando: d, quem: "usuario" as const };
  assert.deepEqual(mudancasDoEvento(des, vazio), { designadoAt: d, receivedAt: d });
  // "chegou" editado à mão (diferente da abertura) fica
  const editado = { ...vazio, openedAt: new Date("2026-12-20T15:00:00Z"), receivedAt: new Date("2026-12-22T15:00:00Z") };
  assert.deepEqual(mudancasDoEvento(des, editado), { designadoAt: d });
  // "chegou" = abertura (padrão da planilha) vira o dia do designado
  const padrao = { ...vazio, openedAt: new Date("2026-12-20T15:00:00Z"), receivedAt: new Date("2026-12-20T15:00:00Z") };
  assert.deepEqual(mudancasDoEvento(des, padrao), { designadoAt: d, receivedAt: d });
  // repetir o mesmo e-mail não muda nada
  assert.deepEqual(mudancasDoEvento(des, { ...vazio, designadoAt: d, receivedAt: d }), {});
  const usu = { numero: "2240931", tipo: "mais_informacoes" as const, quando: d, quem: "usuario" as const };
  assert.deepEqual(mudancasDoEvento(usu, vazio), { usuarioInfoAt: d });
  assert.deepEqual(mudancasDoEvento({ ...usu, quem: "renato" }, vazio), { minhaInfoAt: d });
  assert.equal(temNovaInfo({ usuarioInfoAt: d, minhaInfoAt: null }), true);
  assert.equal(temNovaInfo({ usuarioInfoAt: d, minhaInfoAt: new Date(+d + 60e3) }), false); // ele respondeu depois
});

test("régua da carga da scooter: energia da tomada em km × ODO", () => {
  // 26/12/2026: 0,696 kWh, 17 km em 8,6 dias, ~36 Wh/km → ~19 km: bateu.
  assert.match(linhaReguaCarga(0.696, 36.1, 17, 8.6), /~19 km.*Bateu/);
  // Muito mais energia que os km: sobra vira gasto parada (ou km sem anotar).
  assert.match(linhaReguaCarga(1.595, 36.1, 27, 9.8), /~44 km.*~17 km a mais.*~63 Wh\/dia/);
  // Menos energia que os km pedem: ODO errado ou carga que parou cedo.
  assert.match(linhaReguaCarga(0.5, 36, 30, 5), /entrou menos energia/);
  assert.equal(linhaReguaCarga(1, 0, 10, 3), "");
});
