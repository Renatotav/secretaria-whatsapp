// Notificação no celular (29/11/2026). A secretária fala pelo número do próprio dono,
// e o WhatsApp não toca para mensagem que a pessoa manda para si mesma: os avisos chegavam
// em silêncio. O painel instalado no celular (PWA) recebe o aviso pelo Web Push.
// Chaves VAPID e inscrições ficam no banco (FlowState), nunca no repositório.

import webpush from "web-push";
import { prisma } from "./prisma";

const VAPID = "push:vapid";
const INSCRICOES = "push:inscricoes";
type Vapid = { publicKey: string; privateKey: string };
type Inscricao = { endpoint: string; keys: { p256dh: string; auth: string }; origem: string; criadoEm: string };

async function ler<T>(key: string): Promise<T | null> {
  const r = await prisma.flowState.findUnique({ where: { key } });
  return (r?.value as T | undefined) ?? null;
}
async function gravar(key: string, v: object): Promise<void> {
  const value = JSON.parse(JSON.stringify(v));
  await prisma.flowState.upsert({ where: { key }, create: { key, value }, update: { value } });
}

async function vapid(): Promise<Vapid> {
  const v = await ler<Vapid>(VAPID);
  if (v) return v;
  const novo = webpush.generateVAPIDKeys();
  await gravar(VAPID, novo);
  return novo;
}

export async function chavePublica(): Promise<string> {
  return (await vapid()).publicKey;
}

export async function inscricoes(): Promise<Inscricao[]> {
  return (await ler<Inscricao[]>(INSCRICOES)) ?? [];
}

/** Guarda o celular (ou computador) que vai receber os avisos. `origem` = endereço do painel (vira o "subject" do VAPID). */
export async function inscrever(sub: { endpoint?: string; keys?: { p256dh?: string; auth?: string } }, origem: string): Promise<boolean> {
  if (!sub.endpoint?.startsWith("https://") || !sub.keys?.p256dh || !sub.keys?.auth) return false;
  const lista = (await inscricoes()).filter((i) => i.endpoint !== sub.endpoint);
  lista.push({ endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth }, origem, criadoEm: new Date().toISOString() });
  await gravar(INSCRICOES, lista.slice(-5)); // até 5 aparelhos
  return true;
}

export async function desinscrever(endpoint: string): Promise<void> {
  await gravar(INSCRICOES, (await inscricoes()).filter((i) => i.endpoint !== endpoint));
}

/** Texto do WhatsApp → notificação: sem as marcas de negrito e itálico, primeira linha como título. */
export function textoDoAviso(texto: string): { titulo: string; corpo: string } {
  const limpo = texto.replace(/[*_~`]/g, "").trim();
  const [primeira, ...resto] = limpo.split("\n").map((l) => l.trim()).filter(Boolean);
  const titulo = (primeira ?? "Secretária").slice(0, 80);
  const corpo = resto.join(" · ").slice(0, 200);
  return { titulo, corpo };
}

/** Manda para todos os aparelhos inscritos; tira os que o celular já cancelou (404/410). */
export async function avisarNoCelular(texto: string, url = "/agenda"): Promise<number> {
  const lista = await inscricoes();
  if (!lista.length) return 0;
  const v = await vapid();
  const { titulo, corpo } = textoDoAviso(texto);
  const payload = JSON.stringify({ titulo, corpo, url });
  let ok = 0;
  const mortos: string[] = [];
  await Promise.all(
    lista.map(async (i) => {
      try {
        await webpush.sendNotification(i, payload, { vapidDetails: { subject: i.origem, publicKey: v.publicKey, privateKey: v.privateKey }, TTL: 6 * 3600, urgency: "high" });
        ok++;
      } catch (err) {
        const status = (err as { statusCode?: number }).statusCode;
        if (status === 404 || status === 410) mortos.push(i.endpoint);
        else console.error("[aviso] não foi para o celular", status ?? err);
      }
    })
  );
  if (mortos.length) await gravar(INSCRICOES, lista.filter((i) => !mortos.includes(i.endpoint)));
  return ok;
}

/**
 * Mensagem que a secretária manda ao dono no WhatsApp também apita no celular, menos quando é
 * resposta: se ele escreveu nos últimos 3 min, está com o WhatsApp aberto e já vê a resposta.
 */
export async function avisarSeDono(phone: string, texto: string): Promise<void> {
  try {
    const config = await prisma.agentConfig.findFirst({ select: { ownerPhone: true } });
    if (!config?.ownerPhone || phone.replace(/\D/g, "") !== config.ownerPhone.replace(/\D/g, "")) return;
    const ultima = await prisma.message.findFirst({ where: { role: "user", conversation: { source: "self" } }, orderBy: { createdAt: "desc" }, select: { createdAt: true } });
    if (ultima && Date.now() - ultima.createdAt.getTime() < 3 * 60_000) return;
    // Tocar no aviso abre a conversa dele no WhatsApp (é lá que ele responde).
    await avisarNoCelular(texto, `https://wa.me/${config.ownerPhone.replace(/\D/g, "")}`);
  } catch (err) {
    console.error("[aviso] falhou", err); // o WhatsApp já foi; o aviso no celular é extra
  }
}
