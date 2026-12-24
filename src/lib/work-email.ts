import { prisma } from "./prisma";
import { upsertWorkTicket } from "./work";

// E-mails do CATI lidos pelo Duet no Outlook do Renato (24/12/2026). Chega só número, tipo, hora e quem escreveu:
// o texto do e-mail (com CPF/telefone do usuário) nunca sai do Outlook.
//  - "Um incidente (ref.N) foi designado a você"      → designado
//  - "Chamado Nº: ref.N recebeu mais informações"    → mais_informacoes (quem: renato se o texto tem a identificação
//    do Suporte do PJe, senão usuario)
// Nunca fecha, reabre nem apaga nada; não mexe no que veio do escala.

export type EventoEmail = { numero: string; tipo: "designado" | "mais_informacoes"; quando: Date; quem: "renato" | "usuario" };

const normId = (v: unknown) => String(v ?? "").trim().toUpperCase().replace(/^REF\.?/, "").replace(/\s+/g, "");

/** "24/12/2026 11:22" ou "24/12/2026 11:22:05" (horário de Brasília) ou ISO → Date; outro formato = null. */
export function lerQuando(v: unknown): Date | null {
  const s = String(v ?? "").trim();
  const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})[ T,]+(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  const d = m
    ? new Date(Date.UTC(+m[3], +m[2] - 1, +m[1], +m[4] + 3, +m[5], +(m[6] ?? 0)))
    : /^\d{4}-\d{2}-\d{2}T/.test(s) ? new Date(s) : null;
  // nada do futuro (mais de 1 h) nem de antes de 2020
  return d && !isNaN(+d) && +d < Date.now() + 3600e3 && d.getUTCFullYear() >= 2020 ? d : null;
}

/** Evento cru do conector → evento válido, ou o motivo de recusa. */
export function lerEvento(a: Record<string, unknown>): EventoEmail | string {
  const numero = normId(a.numero);
  if (!/^[A-Z]?\d{6,9}$/.test(numero)) return `número inválido (${String(a.numero ?? "").slice(0, 20)})`;
  const tipo = String(a.tipo ?? "").toLowerCase().replace(/\s+/g, "_");
  if (tipo !== "designado" && tipo !== "mais_informacoes") return `${numero}: tipo inválido (${tipo.slice(0, 30)})`;
  const quando = lerQuando(a.quando);
  if (!quando) return `${numero}: data inválida (${String(a.quando ?? "").slice(0, 30)})`;
  const quem = String(a.quem ?? "").toLowerCase() === "renato" ? "renato" : "usuario";
  return { numero, tipo, quando, quem };
}

type Estado = { receivedAt: Date | null; openedAt: Date | null; designadoAt: Date | null; minhaInfoAt: Date | null; usuarioInfoAt: Date | null };
const maisNovo = (antes: Date | null, agora: Date) => !antes || +agora > +antes;

/** O que gravar num chamado que já está na Central ({} = nada muda). Repetir o mesmo e-mail não muda nada. */
export function mudancasDoEvento(ev: EventoEmail, t: Estado): Partial<Estado> {
  if (ev.tipo === "designado") {
    const d: Partial<Estado> = maisNovo(t.designadoAt, ev.quando) ? { designadoAt: ev.quando } : {};
    // Prazo conta do 1º "designado": só preenche "chegou" vazio ou igual à abertura (padrão da planilha);
    // data que ele editou à mão fica.
    const chegouPadrao = !t.receivedAt || (t.openedAt && +t.receivedAt === +t.openedAt);
    if (!t.designadoAt && chegouPadrao && (!t.receivedAt || +ev.quando > +t.receivedAt)) d.receivedAt = ev.quando;
    return d;
  }
  if (ev.quem === "renato") return maisNovo(t.minhaInfoAt, ev.quando) ? { minhaInfoAt: ev.quando } : {};
  return maisNovo(t.usuarioInfoAt, ev.quando) ? { usuarioInfoAt: ev.quando } : {};
}

/** 📩: o usuário escreveu depois da última informação do Renato. */
export function temNovaInfo(t: { usuarioInfoAt: Date | null; minhaInfoAt: Date | null }) {
  return !!t.usuarioInfoAt && (!t.minhaInfoAt || +t.usuarioInfoAt > +t.minhaInfoAt);
}

const hora = (d: Date) =>
  d.toLocaleString("pt-BR", { timeZone: "America/Fortaleza", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

export async function aplicarEventosEmail(crus: Record<string, unknown>[], gravar: boolean): Promise<string> {
  const novos: string[] = [], feitos: string[] = [], foraDaCentral: string[] = [], recusados: string[] = [];
  let iguais = 0;
  // Em ordem de hora: o "designado" de um chamado novo vem antes das informações dele.
  const evs = crus.slice(0, 500).map(lerEvento);
  for (const e of evs) if (typeof e === "string") recusados.push(e);
  const ok = (evs.filter((e) => typeof e !== "string") as EventoEmail[]).sort((a, b) => +a.quando - +b.quando);
  const criadosAgora = new Set<string>();
  for (const ev of ok) {
    try {
      const t = await prisma.workTicket.findUnique({
        where: { ticketId: ev.numero },
        select: { receivedAt: true, openedAt: true, designadoAt: true, minhaInfoAt: true, usuarioInfoAt: true },
      });
      if (!t && !criadosAgora.has(ev.numero)) {
        if (ev.tipo !== "designado") { foraDaCentral.push(ev.numero); continue; }
        novos.push(`${ev.numero} (designado ${hora(ev.quando)})`);
        criadosAgora.add(ev.numero);
        if (gravar) {
          await upsertWorkTicket({ ticketId: ev.numero, receivedAt: ev.quando.toISOString(), status: "aberto" }, "email");
          await prisma.workTicket.update({ where: { ticketId: ev.numero }, data: { designadoAt: ev.quando } });
        }
        continue;
      }
      if (!t) continue; // criado agora sem gravar: o resto do mesmo chamado só conta no gravar=true
      const d = mudancasDoEvento(ev, t);
      if (!Object.keys(d).length) { iguais++; continue; }
      const oque = ev.tipo === "designado" ? "designado" : ev.quem === "renato" ? "info sua" : "📩 info do usuário";
      feitos.push(`${ev.numero} (${oque} ${hora(ev.quando)}${d.receivedAt ? ", prazo conta daqui" : ""})`);
      if (gravar) await prisma.workTicket.update({ where: { ticketId: ev.numero }, data: d });
    } catch (err) {
      recusados.push(`${ev.numero}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return [
    `${gravar ? "✅ Gravado na Central" : "👀 Só mostrando (gravar=false)"}: ${novos.length} novo(s), ${feitos.length} atualizado(s), ${iguais} já sabido(s).`,
    novos.length ? `Novos: ${novos.join(", ")}` : "",
    feitos.length ? `Atualizados: ${feitos.join(", ")}` : "",
    foraDaCentral.length ? `Não estão na Central (sem "designado" para criar): ${[...new Set(foraDaCentral)].join(", ")}` : "",
    recusados.length ? `Recusados: ${recusados.slice(0, 10).join("; ")}` : "",
  ].filter(Boolean).join("\n");
}
