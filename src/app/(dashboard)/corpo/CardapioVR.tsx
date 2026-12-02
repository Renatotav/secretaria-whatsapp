"use client";

import { useCallback, useEffect, useState } from "react";
import { brl } from "@/lib/format";

type N = Record<string, number>;
type Opcao = { nome: string; minutos: number | null; receitaId?: string | null; ingredientes: { texto: string }[]; preparo: string[]; nutri?: N };
type Cardapio = { geradoEm: string; refeicoes: { refeicao: string; opcoes: Opcao[] }[]; compras: { item: string; quantidade: string; preco: number }[]; dicas: string[]; dias: { a: N; b: N }; metaKcal: number | null; metaProt: number | null; vrSemana: number };
type Metas = Record<string, { meta: number; unid: string; nome: string; teto?: boolean }>;

const card: React.CSSProperties = { background: "var(--bg-card)", border: "1px solid var(--border)", borderRadius: 12, padding: 14 };
const rotulo: React.CSSProperties = { fontSize: 12, fontWeight: 600, letterSpacing: "0.06em", textTransform: "uppercase", color: "var(--text-muted)" };
const fmt = (v: number, c = 0) => v.toLocaleString("pt-BR", { maximumFractionDigits: c });

/** Nutrição › Cardápio da semana no VR (01/12): refeições com 2 opções, o dia em macros e micros, compras no VR. */
export function CardapioVR() {
  const [d, setD] = useState<{ cardapio: Cardapio | null; metas: Metas; preferencias?: string } | null>(null);
  const [op, setOp] = useState<0 | 1>(0);
  const [pedido, setPedido] = useState("");
  const [ocupado, setOcupado] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const carregar = useCallback(() => fetch("/api/cardapio").then((r) => (r.ok ? r.json() : null)).then(setD).catch(() => {}), []);
  useEffect(() => { carregar(); }, [carregar]);

  async function montar() {
    setOcupado(true);
    setMsg(null);
    const r = await fetch("/api/cardapio", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pedido }) }).catch(() => null);
    const j = r ? await r.json().catch(() => ({})) : {};
    setOcupado(false);
    if (!r?.ok) return setMsg(j.error ?? "Não deu certo. Tente de novo.");
    setPedido("");
    await carregar();
  }

  if (!d) return null;
  const c = d.cardapio;
  const dia = c ? (op === 0 ? c.dias.a : c.dias.b) : null;
  const total = c ? c.compras.reduce((t, x) => t + x.preco, 0) : 0;
  type Linha = [string, string, number, string, boolean?];
  const linhas: Linha[] = c && dia ? [
    ["kcal", "Calorias", c.metaKcal ?? 0, "kcal", true],
    ["proteina", "Proteína", c.metaProt ?? 0, "g"],
    ...Object.entries(d.metas).map(([k, m]): Linha => [k, m.nome, m.meta, m.unid, m.teto]),
  ] : [];
  const metasDia = linhas.filter(([, , meta]) => meta > 0);

  return (
    <div className="surge" style={{ ...card, display: "grid", gap: 12 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
        <h2 style={{ fontSize: 15, fontWeight: 600 }}>🥗 Cardápio da semana no VR</h2>
        {c && <span style={{ fontSize: 12, color: "var(--text-muted)" }}>montado em {new Date(c.geradoEm).toLocaleDateString("pt-BR")}</span>}
      </div>

      {!c && <span style={{ fontSize: 13, color: "var(--text-muted)" }}>Comida de verdade, com o que você já compra e as suas receitas, cabendo no VR da semana. Os números de nutrição saem da tabela TACO.</span>}

      {c && dia && (
        <>
          <div role="tablist" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6, background: "var(--bg-hover)", borderRadius: 10, padding: 4 }}>
            {(["Dia com as opções 1", "Dia com as opções 2"] as const).map((t, i) => (
              <button key={t} role="tab" aria-selected={op === i} type="button" onClick={() => setOp(i as 0 | 1)} style={{ border: "none", borderRadius: 8, padding: "7px 6px", font: "inherit", fontSize: 13, fontWeight: 600, cursor: "pointer", background: op === i ? "var(--accent)" : "transparent", color: op === i ? "#fff" : "var(--text-muted)" }}>{t}</button>
            ))}
          </div>

          {c.refeicoes.map((r) => {
            const o = r.opcoes[op] ?? r.opcoes[0];
            return (
              <div key={r.refeicao} style={{ display: "grid", gap: 4 }}>
                <span style={rotulo}>{r.refeicao}</span>
                <details style={{ border: "1px solid var(--border)", borderRadius: 10, padding: "10px 12px" }}>
                  <summary style={{ cursor: "pointer", display: "flex", justifyContent: "space-between", gap: 8, listStyle: "none" }}>
                    <strong style={{ fontSize: 14 }}>{o.receitaId ? "🍳 " : ""}{o.nome}</strong>
                    <span style={{ fontSize: 12, color: "var(--text-muted)", whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}>{fmt(o.nutri?.kcal ?? 0)} kcal · {fmt(o.nutri?.proteina ?? 0)} g prot</span>
                  </summary>
                  <div style={{ display: "grid", gap: 6, marginTop: 8, fontSize: 13 }}>
                    <ul style={{ margin: 0, paddingLeft: 18 }}>{o.ingredientes.map((i, k) => <li key={k}>{i.texto}</li>)}</ul>
                    <ol style={{ margin: 0, paddingLeft: 18 }}>{o.preparo.map((p, k) => <li key={k}>{p}</li>)}</ol>
                    {o.minutos && <span style={{ fontSize: 12, color: "var(--text-muted)" }}>⏱ {o.minutos} min</span>}
                  </div>
                </details>
              </div>
            );
          })}

          <div style={{ display: "grid", gap: 6 }}>
            <span style={rotulo}>O dia inteiro × o que você precisa</span>
            {metasDia.map(([k, nome, meta, unid, teto]) => {
              const v = dia[k] ?? 0, pct = v / meta;
              const passou = teto ? v > meta : false;
              return (
                <div key={k} style={{ display: "grid", gridTemplateColumns: "84px minmax(0,1fr) 112px", gap: 8, alignItems: "center" }}>
                  <span style={{ fontSize: 12 }}>{nome}</span>
                  <div style={{ height: 6, borderRadius: 3, background: "var(--bg-hover)", overflow: "hidden" }}>
                    <div className="enche" style={{ width: `${Math.min(1, pct) * 100}%`, height: "100%", borderRadius: 3, background: passou ? "var(--warning)" : teto ? "var(--text-muted)" : pct >= 0.9 ? "var(--success)" : "color-mix(in srgb, var(--success) 55%, var(--warning))" }} />
                  </div>
                  <span style={{ fontSize: 12, color: passou ? "var(--warning)" : "var(--text-muted)", textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{fmt(v)} / {fmt(meta)} {unid}</span>
                </div>
              );
            })}
          </div>

          <div style={{ display: "grid", gap: 6 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8 }}>
              <span style={rotulo}>Compras da semana</span>
              <span style={{ fontSize: 13, fontWeight: 600, color: total > c.vrSemana ? "var(--warning)" : "var(--success)", fontVariantNumeric: "tabular-nums" }}>{brl(total)} de {brl(c.vrSemana)} do VR</span>
            </div>
            {c.compras.map((x, k) => (
              <div key={k} style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 13 }}>
                <span style={{ minWidth: 0 }}>{x.item} <span style={{ color: "var(--text-muted)" }}>· {x.quantidade}</span></span>
                <span style={{ fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>{brl(x.preco)}</span>
              </div>
            ))}
          </div>
          {c.dicas.length > 0 && <div style={{ fontSize: 13, display: "grid", gap: 4 }}>{c.dicas.map((t, k) => <span key={k}>💡 {t}</span>)}</div>}
        </>
      )}

      {d.preferencias && <span style={{ fontSize: 13 }}>📌 Fixo: <em>{d.preferencias}</em> <span style={{ color: "var(--text-muted)" }}>(escreva outro pedido para trocar)</span></span>}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <input value={pedido} onChange={(e) => setPedido(e.target.value)} maxLength={200} placeholder="Pedido fixo (ex.: café da manhã sempre o mingau)" aria-label="Pedido para o cardápio" style={{ flex: "1 1 200px" }} />
        <button type="button" disabled={ocupado} className="btn-primary" style={{ fontSize: 13, padding: "8px 14px" }} onClick={montar}>{ocupado ? "Montando… (até 1 min)" : c ? "Montar de novo" : "Montar cardápio da semana"}</button>
      </div>
      {msg && <span style={{ fontSize: 13 }}>{msg}</span>}
    </div>
  );
}
