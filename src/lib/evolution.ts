import { avisarSeDono } from "./push";

const REQUEST_TIMEOUT_MS = 10_000;

async function evolutionFetch(url: string, init: RequestInit): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  } catch (err) {
    if (err instanceof Error && err.name === "TimeoutError") {
      throw new Error(`Evolution API não respondeu em ${REQUEST_TIMEOUT_MS / 1000}s: ${url}`);
    }
    throw new Error(`Falha ao conectar na Evolution API (${url}): ${err instanceof Error ? err.message : err}`);
  }
  if (!response.ok) {
    throw Object.assign(new Error(`Evolution API error ${response.status}: ${resumoErro(response.status, await response.text())}`), { status: response.status });
  }
  return response;
}

export async function sendWhatsAppMessage(
  evolutionUrl: string,
  evolutionApiKey: string,
  instanceId: string,
  phone: string,
  text: string
): Promise<void> {
  const url = `${evolutionUrl}/message/sendText/${instanceId}`;
  await evolutionFetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: evolutionApiKey,
    },
    body: JSON.stringify({
      number: phone,
      text,
    }),
  });
}

/** Manda uma imagem (PNG em base64) com legenda opcional. */
export async function sendWhatsAppImage(
  evolutionUrl: string,
  evolutionApiKey: string,
  instanceId: string,
  phone: string,
  pngBase64: string,
  caption = "",
  fileName = "grafico.png"
): Promise<void> {
  const url = `${evolutionUrl}/message/sendMedia/${instanceId}`;
  await evolutionFetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: evolutionApiKey,
    },
    body: JSON.stringify({
      number: phone,
      mediatype: "image",
      mimetype: "image/png",
      media: pngBase64,
      fileName,
      caption,
    }),
  });
}

export async function sendPresence(
  evolutionUrl: string,
  evolutionApiKey: string,
  instanceId: string,
  phone: string,
  presence: "composing" | "recording" | "paused",
  delayMs: number
): Promise<void> {
  const url = `${evolutionUrl}/chat/sendPresence/${instanceId}`;
  await evolutionFetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: evolutionApiKey,
    },
    body: JSON.stringify({
      number: phone,
      delay: delayMs,
      presence,
    }),
  });
}

/**
 * Simula digitação por um tempo proporcional ao tamanho do texto (com teto)
 * antes de enviar a mensagem. Falha ao simular presence não deve bloquear o envio.
 */
export async function sendTextWithTyping(
  evolutionUrl: string,
  evolutionApiKey: string,
  instanceId: string,
  phone: string,
  text: string,
  typingMsPerChar: number,
  typingMaxSeconds: number
): Promise<void> {
  const durationMs = Math.min(text.length * typingMsPerChar, typingMaxSeconds * 1000);

  if (durationMs > 0) {
    try {
      await sendPresence(evolutionUrl, evolutionApiKey, instanceId, phone, "composing", durationMs);
    } catch (err) {
      console.error("[evolution] falha ao simular digitação", err);
    }
    await new Promise((resolve) => setTimeout(resolve, durationMs));
  }

  await sendWhatsAppMessage(evolutionUrl, evolutionApiKey, instanceId, phone, text);
  // Para o dono, também apita no celular (o WhatsApp fica mudo na conversa consigo mesmo).
  void avisarSeDono(phone, text);
}

export interface MediaBase64Result {
  mediaType: string;
  mimetype: string;
  fileName: string;
  base64: string;
}

/** Página HTML de erro do proxy (502 do EasyPanel) vira uma frase; o resto é cortado (20/12/2026: chegou HTML no WhatsApp). */
export function resumoErro(status: number, body: string): string {
  if (/^\s*</.test(body)) return status >= 500 ? "o servidor do WhatsApp falhou por um instante" : "resposta inesperada do servidor do WhatsApp";
  return body.replace(/\s+/g, " ").slice(0, 200);
}

export async function getBase64FromMediaMessage(
  evolutionUrl: string,
  evolutionApiKey: string,
  instanceId: string,
  messageId: string
): Promise<MediaBase64Result> {
  const url = `${evolutionUrl}/chat/getBase64FromMediaMessage/${instanceId}`;
  // Baixar a mídia não muda nada: em falha passageira (5xx, sem resposta) tenta de novo após 2 s e 5 s.
  for (const espera of [2_000, 5_000, 0]) {
    try {
      const response = await evolutionFetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          apikey: evolutionApiKey,
        },
        body: JSON.stringify({
          message: { key: { id: messageId } },
          convertToMp4: false,
        }),
      });
      return await response.json();
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (!espera || (status !== undefined && status < 500)) throw err;
      await new Promise((r) => setTimeout(r, espera));
    }
  }
  throw new Error("inalcançável");
}

export interface EvolutionInstance {
  name: string;
  connected: boolean;
  raw: Record<string, unknown>;
}

export async function fetchInstances(
  evolutionUrl: string,
  evolutionApiKey: string
): Promise<EvolutionInstance[]> {
  const url = `${evolutionUrl}/instance/fetchInstances`;
  const response = await evolutionFetch(url, {
    headers: { apikey: evolutionApiKey },
  });
  const data = await response.json();
  const list: Record<string, unknown>[] = Array.isArray(data) ? data : [];

  return list.map((item) => {
    const instance = (item.instance as Record<string, unknown>) ?? item;
    const name = (instance.instanceName as string) ?? (instance.name as string) ?? "";
    const state =
      (instance.connectionStatus as string) ??
      (instance.state as string) ??
      (instance.status as string) ??
      "";
    return { name, connected: state === "open", raw: item };
  });
}

export async function setInstanceWebhook(
  evolutionUrl: string,
  evolutionApiKey: string,
  instanceId: string,
  webhookUrl: string
): Promise<void> {
  const url = `${evolutionUrl}/webhook/set/${instanceId}`;
  await evolutionFetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: evolutionApiKey,
    },
    body: JSON.stringify({
      webhook: {
        enabled: true,
        url: webhookUrl,
        webhookByEvents: false,
        webhookBase64: true,
        events: ["MESSAGES_UPSERT"],
      },
    }),
  });
}

export async function fetchGroupInfo(
  evolutionUrl: string,
  evolutionApiKey: string,
  instanceId: string,
  groupJid: string
): Promise<{ subject: string } | null> {
  try {
    const url = `${evolutionUrl}/group/findGroupInfos/${instanceId}?groupJid=${groupJid}`;
    const response = await evolutionFetch(url, { headers: { apikey: evolutionApiKey } });
    const data = await response.json();
    const group = Array.isArray(data) ? data.find((g) => g.id === groupJid) || data[0] : data;
    if (group && group.subject) {
      return { subject: group.subject };
    }
    return null;
  } catch (err) {
    console.error("[evolution] erro ao buscar info do grupo", err);
    return null;
  }
}

export async function findContact(
  evolutionUrl: string,
  evolutionApiKey: string,
  instanceId: string,
  jid: string
): Promise<{ name?: string; pushName?: string } | null> {
  try {
    const url = `${evolutionUrl}/chat/findContacts/${instanceId}`;
    const response = await evolutionFetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: evolutionApiKey,
      },
      body: JSON.stringify({ where: { id: jid } }),
    });
    const data = await response.json();
    return Array.isArray(data) ? data[0] : data;
  } catch (err) {
    console.error("[evolution] erro ao buscar contato", err);
    return null;
  }
}

export async function fetchAllGroups(
  evolutionUrl: string,
  evolutionApiKey: string,
  instanceId: string
): Promise<{ id: string; subject: string }[]> {
  try {
    let url = `${evolutionUrl}/group/fetchAllGroups/${instanceId}?getParticipants=false`;
    let response: Response;
    try {
      response = await evolutionFetch(url, { headers: { apikey: evolutionApiKey } });
    } catch {
      url = `${evolutionUrl}/group/fetchAllGroups/${instanceId}`;
      response = await evolutionFetch(url, { headers: { apikey: evolutionApiKey } });
    }
    const data = await response.json();
    const list: any[] = Array.isArray(data)
      ? data
      : Array.isArray(data?.response)
      ? data.response
      : Array.isArray(data?.data)
      ? data.data
      : [];

    return list
      .map((g) => ({
        id: String(g.id || g.jid || ""),
        subject: String(g.subject || g.name || g.id || ""),
      }))
      .filter((g) => g.id.endsWith("@g.us"));
  } catch (err) {
    console.error("[evolution] erro ao buscar todos os grupos", err);
    throw err;
  }
}


/** Estado da conexão do WhatsApp: "open", "connecting", "close"… */
export async function instanceState(evolutionUrl: string, evolutionApiKey: string, instanceId: string): Promise<string> {
  const response = await evolutionFetch(`${evolutionUrl.replace(/\/$/, "")}/instance/connectionState/${encodeURIComponent(instanceId)}`, { headers: { apikey: evolutionApiKey } });
  const data = await response.json();
  return String(data?.instance?.state ?? data?.state ?? "");
}

/**
 * Pede uma conexão nova: código de pareamento (digitado no próprio celular, em
 * "Conectar com número de telefone") e o QR. Se a Evolution travar sem devolver
 * nenhum dos dois, reinicia a instância e pede de novo (12/12/2026).
 */
export async function connectInstance(evolutionUrl: string, evolutionApiKey: string, instanceId: string, phone: string): Promise<{ pairingCode: string | null; qr: string | null }> {
  const base = evolutionUrl.replace(/\/$/, "");
  const numero = phone.replace(/\D/g, "");
  const pedir = async () => {
    const r = await evolutionFetch(`${base}/instance/connect/${encodeURIComponent(instanceId)}${numero ? `?number=${numero}` : ""}`, { headers: { apikey: evolutionApiKey } });
    const d = await r.json();
    return { pairingCode: typeof d?.pairingCode === "string" ? d.pairingCode : null, qr: typeof d?.base64 === "string" ? d.base64 : null };
  };
  let res = await pedir();
  if (!res.pairingCode && !res.qr) {
    await fetch(`${base}/instance/restart/${encodeURIComponent(instanceId)}`, { method: "POST", headers: { apikey: evolutionApiKey }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }).catch(() => null);
    await new Promise((s) => setTimeout(s, 5000));
    res = await pedir();
  }
  return res;
}
