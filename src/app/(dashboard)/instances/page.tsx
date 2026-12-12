"use client";
import { useState, useEffect } from "react";

interface Instance {
  name: string;
  connected: boolean;
}

/** Reconectar sem a senha da Evolution: código para digitar no celular (ou QR), novo código quando quiser, e avisa quando conectar. */
function Reconectar({ name, onConectou }: { name: string; onConectou: () => void }) {
  const [dados, setDados] = useState<{ pairingCode: string | null; qr: string | null } | null>(null);
  const [estado, setEstado] = useState("");
  const [pedindo, setPedindo] = useState(false);
  const [erro, setErro] = useState("");
  async function pedir() {
    setPedindo(true);
    setErro("");
    try {
      const r = await fetch(`/api/instances/${encodeURIComponent(name)}/connect`, { method: "POST" });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error ?? "Não consegui pedir o código");
      if (!d.pairingCode && !d.qr) throw new Error("A Evolution não devolveu código nem QR. Tente de novo em 1 minuto.");
      setDados(d);
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Erro");
    } finally {
      setPedindo(false);
    }
  }
  // Enquanto o código está na tela, confere a cada 4 s se já conectou.
  useEffect(() => {
    if (!dados) return;
    const t = setInterval(async () => {
      const r = await fetch(`/api/instances/${encodeURIComponent(name)}/connect`).catch(() => null);
      const d = r?.ok ? await r.json() : null;
      if (!d) return;
      setEstado(d.state);
      if (d.state === "open") { clearInterval(t); onConectou(); }
    }, 4000);
    return () => clearInterval(t);
  }, [dados, name, onConectou]);

  if (estado === "open") return <p style={{ flexBasis: "100%", color: "var(--success)", fontWeight: 600 }}>✅ Conectado! Pode mandar mensagem.</p>;
  return (
    <div style={{ flexBasis: "100%", display: "grid", gap: 10 }}>
      <button className="btn-primary" onClick={pedir} disabled={pedindo} style={{ justifySelf: "start" }}>
        {pedindo ? "Pedindo…" : dados ? "Gerar outro código" : "🔌 Reconectar"}
      </button>
      {erro && <p style={{ color: "var(--danger)", fontSize: 13 }}>{erro}</p>}
      {dados?.pairingCode && (
        <div style={{ display: "grid", gap: 6 }}>
          <span style={{ fontSize: 13, color: "var(--text-muted)" }}>No WhatsApp: ⋮ → Aparelhos conectados → Conectar um aparelho → <b>Conectar com número de telefone</b> e digite:</span>
          <strong style={{ fontSize: 30, letterSpacing: "0.12em", fontVariantNumeric: "tabular-nums", userSelect: "all" }}>
            {dados.pairingCode.slice(0, 4)}-{dados.pairingCode.slice(4)}
          </strong>
          <span style={{ fontSize: 12, color: "var(--text-muted)" }}>Vale cerca de 1 minuto. Expirou? Toque em &quot;Gerar outro código&quot;.</span>
        </div>
      )}
      {dados?.qr && (
        <details>
          <summary style={{ fontSize: 13, cursor: "pointer" }}>Ou ler o QR code (de outra tela)</summary>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={dados.qr} alt="QR code para conectar o WhatsApp" style={{ width: 240, maxWidth: "100%", background: "#fff", padding: 8, borderRadius: 8, marginTop: 8 }} />
        </details>
      )}
      {dados && <span style={{ fontSize: 12, color: "var(--text-muted)" }}>{estado === "connecting" ? "⏳ Esperando você digitar o código…" : "Conferindo a conexão…"}</span>}
    </div>
  );
}

export default function InstancesPage() {
  const [instances, setInstances] = useState<Instance[]>([]);
  const [activeInstanceId, setActiveInstanceId] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState("");

  async function load() {
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/instances", { signal: AbortSignal.timeout(15_000) });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "Erro ao carregar instâncias");
        setInstances([]);
      } else {
        setInstances(data.instances ?? []);
        setActiveInstanceId(data.activeInstanceId ?? "");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Erro ao carregar instâncias");
      setInstances([]);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { load(); }, []);

  async function usarInstancia(name: string) {
    setBusy(name);
    setMessage("");
    try {
      await fetch("/api/config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ instanceId: name }),
      });
      setActiveInstanceId(name);
      setMessage(`✅ "${name}" agora é a instância ativa`);
    } catch (err) {
      setMessage(`❌ ${err instanceof Error ? err.message : "Erro ao salvar"}`);
    } finally {
      setBusy(null);
    }
  }

  async function configureWebhook(name: string) {
    setBusy(name);
    setMessage("");
    try {
      const res = await fetch(`/api/instances/${encodeURIComponent(name)}/webhook`, { method: "POST" });
      const data = await res.json();
      setMessage(res.ok ? `✅ Webhook configurado: ${data.webhookUrl}` : `❌ ${data.error}`);
    } catch (err) {
      setMessage(`❌ ${err instanceof Error ? err.message : "Erro ao configurar webhook"}`);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div style={{ height: "100%", overflowY: "auto" }}>
      <div style={{ maxWidth: 720, padding: "24px 24px 60px" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 20 }}>
          <h1 style={{ fontSize: 20, fontWeight: 700 }}>📡 WhatsApp</h1>
          <button className="btn-ghost" onClick={load} disabled={loading}>
            {loading ? "Atualizando..." : "Atualizar"}
          </button>
        </div>

        {error && (
          <div
            style={{
              background: "rgba(248, 113, 113, 0.1)",
              border: "1px solid rgba(248, 113, 113, 0.2)",
              color: "var(--danger)",
              borderRadius: 10,
              padding: 12,
              marginBottom: 16,
              fontSize: 13,
            }}
          >
            {error}
          </div>
        )}

        {message && (
          <div
            style={{
              background: "var(--accent-dim)",
              border: "1px solid var(--accent-border)",
              borderRadius: 10,
              padding: 12,
              marginBottom: 16,
              fontSize: 13,
            }}
          >
            {message}
          </div>
        )}

        <div style={{ background: "var(--bg-card)", border: "1px solid var(--border)", borderRadius: 12, overflow: "hidden" }}>
          {!loading && instances.length === 0 && !error && (
            <div style={{ padding: 24, textAlign: "center", color: "var(--text-muted)" }}>
              Nenhuma instância encontrada
            </div>
          )}
          {instances.map((inst) => (
            <div
              key={inst.name}
              style={{
                display: "flex",
                flexWrap: "wrap",
                alignItems: "center",
                gap: 12,
                padding: "14px 16px",
                borderBottom: "1px solid var(--border-light)",
              }}
            >
              <span
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: "50%",
                  background: inst.connected ? "var(--success)" : "var(--text-dim)",
                  flexShrink: 0,
                }}
              />
              <div style={{ flex: "1 1 140px", minWidth: 0 }}>
                <p style={{ fontWeight: 600 }}>
                  {inst.name}
                  {inst.name === activeInstanceId && (
                    <span style={{ marginLeft: 8, fontSize: 11, color: "var(--accent)" }}>● em uso</span>
                  )}
                </p>
                <p style={{ fontSize: 12, color: "var(--text-muted)" }}>
                  {inst.connected ? "Conectada" : "Desconectada"}
                </p>
              </div>
              <button
                className="btn-ghost"
                style={{ fontSize: 12 }}
                onClick={() => usarInstancia(inst.name)}
                disabled={busy === inst.name || inst.name === activeInstanceId}
              >
                Usar esta instância
              </button>
              <button
                className="btn-primary"
                style={{ fontSize: 12 }}
                onClick={() => configureWebhook(inst.name)}
                disabled={busy === inst.name}
              >
                Configurar webhook
              </button>
              {!inst.connected && <Reconectar name={inst.name} onConectou={load} />}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
