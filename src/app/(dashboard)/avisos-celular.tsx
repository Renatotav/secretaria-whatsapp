"use client";

import { useEffect, useState } from "react";

// Avisos da secretária no celular (29/11): o WhatsApp não toca para mensagem na conversa consigo mesmo.
type Estado = "carregando" | "sem-suporte" | "bloqueado" | "desligado" | "ligado";

function chaveBytes(b64: string): Uint8Array<ArrayBuffer> {
  const pad = "=".repeat((4 - (b64.length % 4)) % 4);
  const bin = atob((b64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function AvisosCelular() {
  const [estado, setEstado] = useState<Estado>("carregando");
  const [msg, setMsg] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);

  useEffect(() => {
    (async () => {
      if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return setEstado("sem-suporte");
      if (Notification.permission === "denied") return setEstado("bloqueado");
      const reg = await navigator.serviceWorker.getRegistration("/sw.js");
      reg?.update().catch(() => {}); // pega a versão nova dos avisos (ex.: tocar abre o WhatsApp)
      setEstado((await reg?.pushManager.getSubscription()) ? "ligado" : "desligado");
    })().catch(() => setEstado("sem-suporte"));
  }, []);

  async function ligar() {
    setOcupado(true);
    setMsg(null);
    try {
      if ((await Notification.requestPermission()) !== "granted") { setEstado("bloqueado"); return; }
      const reg = await navigator.serviceWorker.register("/sw.js");
      await navigator.serviceWorker.ready;
      const { publicKey } = await (await fetch("/api/push")).json();
      const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: chaveBytes(publicKey) }));
      const r = await fetch("/api/push", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ inscricao: sub.toJSON() }) });
      if (!r.ok) throw new Error();
      setEstado("ligado");
      await testar();
    } catch {
      setMsg("Não consegui ligar. Abra pelo ícone do app (não pelo navegador) e tente de novo.");
    } finally {
      setOcupado(false);
    }
  }

  async function testar() {
    const r = await fetch("/api/push", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ teste: true }) }).then((x) => x.json()).catch(() => null);
    setMsg(r?.enviados ? "🔔 Mandei um aviso de teste. Chegou?" : "O aviso de teste não saiu. Desligue e ligue de novo.");
  }

  async function desligar() {
    setOcupado(true);
    const reg = await navigator.serviceWorker.getRegistration("/sw.js");
    const sub = await reg?.pushManager.getSubscription();
    if (sub) {
      await fetch("/api/push", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ endpoint: sub.endpoint }) });
      await sub.unsubscribe();
    }
    setEstado("desligado");
    setMsg(null);
    setOcupado(false);
  }

  if (estado === "carregando") return null;
  const ligado = estado === "ligado";
  const btn: React.CSSProperties = { padding: "10px 14px", borderRadius: 10, border: "none", fontWeight: 600, fontSize: 14, cursor: "pointer", font: "inherit" };
  return (
    <div style={{ background: ligado ? "var(--bg-card)" : "var(--accent-dim)", border: `1px solid ${ligado ? "var(--border)" : "var(--accent-border)"}`, borderRadius: 16, padding: "14px 16px", display: "grid", gap: 10 }}>
      <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
        <span aria-hidden style={{ fontSize: 22 }}>{ligado ? "🔔" : "🔕"}</span>
        <span style={{ flex: 1, minWidth: 0, display: "grid", gap: 2 }}>
          <strong style={{ fontSize: 15 }}>{ligado ? "Avisos no celular ligados" : "Avisos no celular"}</strong>
          <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
            {estado === "sem-suporte" ? "Este navegador não recebe avisos. No iPhone, abra pelo ícone na Tela de Início."
              : estado === "bloqueado" ? "As notificações estão bloqueadas. Libere em Configurações do celular › Apps › Secretária › Notificações."
              : ligado ? "Pergunta do diário, lembretes, fatura e scooter apitam no celular."
              : "O WhatsApp não toca quando a secretária te escreve (é o seu próprio número). Ligue aqui para os avisos apitarem."}
          </span>
        </span>
      </div>
      {estado === "desligado" && <button type="button" disabled={ocupado} onClick={ligar} style={{ ...btn, background: "var(--accent)", color: "#fff" }}>{ocupado ? "Ligando…" : "Ligar avisos"}</button>}
      {ligado && (
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button type="button" onClick={testar} style={{ ...btn, background: "var(--bg-hover)", color: "var(--text)" }}>Mandar teste</button>
          <button type="button" disabled={ocupado} onClick={desligar} style={{ ...btn, background: "transparent", color: "var(--text-muted)", border: "1px solid var(--border)" }}>Desligar</button>
        </div>
      )}
      {msg && <span style={{ fontSize: 13 }}>{msg}</span>}
    </div>
  );
}
