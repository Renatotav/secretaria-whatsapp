"use client";

import { useCallback, useEffect, useState } from "react";
import { usePapel } from "@/lib/use-papel";

type N = Record<"kcal" | "proteina" | "carbo" | "gordura" | "fibra" | "calcio" | "ferro" | "magnesio" | "potassio" | "sodio" | "zinco" | "vitC" | "vitA", number>;
type Receita = { id: string; nome: string; porcoes: number; minutos: number | null; ingredientes: { texto: string }[]; preparo: string[]; porcao: N; semTabela: string[] };
type Metas = Record<string, { meta: number; unid: string; nome: string; teto?: boolean }>;

const card: React.CSSProperties = { background: "var(--bg-card)", border: "1px solid var(--border)", borderRadius: 12, padding: 14 };
const fmt = (v: number, casas = 0) => v.toLocaleString("pt-BR", { maximumFractionDigits: casas });
const chip: React.CSSProperties = { fontSize: 12, fontWeight: 600, padding: "3px 9px", borderRadius: 999, background: "var(--bg-hover)", fontVariantNumeric: "tabular-nums" };

/** Nutrição › Minhas receitas (01/12): macros e micros pela TACO; "comi" registra a porção. */
export function MinhasReceitas({ aoComer }: { aoComer?: () => void }) {
  const papel = usePapel();
  const [d, setD] = useState<{ receitas: Receita[]; metas: Metas } | null>(null);
  const [texto, setTexto] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const carregar = useCallback(() => fetch("/api/receitas").then((r) => (r.ok ? r.json() : null)).then(setD).catch(() => {}), []);
  useEffect(() => { carregar(); }, [carregar]);

  const post = async (body: object) => {
    setOcupado(true);
    setMsg(null);
    const r = await fetch("/api/receitas", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
    const j = r ? await r.json().catch(() => ({})) : {};
    setOcupado(false);
    if (!r?.ok) { setMsg(j.error ?? "Não deu certo. Tente de novo."); return false; }
    await carregar();
    return true;
  };

  if (!d) return null;
  return (
    <div className="surge" style={{ ...card, display: "grid", gap: 12 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8 }}>
        <h2 style={{ fontSize: 15, fontWeight: 600 }}>🍳 Minhas receitas</h2>
        <span style={{ fontSize: 12, color: "var(--text-muted)" }}>{d.receitas.length} salva(s) · números da tabela TACO</span>
      </div>

      {d.receitas.map((r) => (
        <div key={r.id} style={{ border: "1px solid var(--border)", borderRadius: 10, padding: 12, display: "grid", gap: 8 }}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "baseline" }}>
            <strong style={{ fontSize: 15 }}>{r.nome}</strong>
            <span style={{ fontSize: 12, color: "var(--text-muted)", whiteSpace: "nowrap" }}>{r.porcoes > 1 ? `${r.porcoes} porções` : "1 porção"}{r.minutos ? ` · ${r.minutos} min` : ""}</span>
          </div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            <span style={{ ...chip, color: "var(--text)" }}>{fmt(r.porcao.kcal)} kcal</span>
            <span style={{ ...chip, color: "var(--accent)" }}>{fmt(r.porcao.proteina)} g proteína</span>
            <span style={{ ...chip, color: "var(--text-muted)" }}>{fmt(r.porcao.carbo)} g carbo</span>
            <span style={{ ...chip, color: "var(--text-muted)" }}>{fmt(r.porcao.gordura)} g gordura</span>
          </div>
          <details>
            <summary style={{ cursor: "pointer", fontSize: 13, color: "var(--accent)" }}>Ingredientes, preparo e micronutrientes</summary>
            <div style={{ display: "grid", gap: 10, marginTop: 8, fontSize: 13 }}>
              <ul style={{ margin: 0, paddingLeft: 18, display: "grid", gap: 2 }}>{r.ingredientes.map((i, k) => <li key={k}>{i.texto}</li>)}</ul>
              <ol style={{ margin: 0, paddingLeft: 18, display: "grid", gap: 4 }}>{r.preparo.map((p, k) => <li key={k}>{p}</li>)}</ol>
              <div style={{ display: "grid", gap: 6 }}>
                <span style={{ fontSize: 12, color: "var(--text-muted)" }}>Uma porção, em % do que você precisa no dia:</span>
                {Object.entries(d.metas).map(([k, m]) => {
                  const v = r.porcao[k as keyof N] ?? 0;
                  const pct = v / m.meta;
                  return (
                    <div key={k} style={{ display: "grid", gridTemplateColumns: "88px minmax(0,1fr) 92px", gap: 8, alignItems: "center" }}>
                      <span style={{ fontSize: 12 }}>{m.nome}</span>
                      <div style={{ height: 6, borderRadius: 3, background: "var(--bg-hover)", overflow: "hidden" }}>
                        <div className="enche" style={{ width: `${Math.min(1, pct) * 100}%`, height: "100%", borderRadius: 3, background: m.teto ? (pct > 0.5 ? "var(--warning)" : "var(--text-muted)") : "var(--success)" }} />
                      </div>
                      <span style={{ fontSize: 12, color: "var(--text-muted)", textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{fmt(v, 1)} {m.unid} · {fmt(pct * 100)}%</span>
                    </div>
                  );
                })}
                {r.semTabela.length > 0 && <span style={{ fontSize: 12, color: "var(--text-muted)" }}>Fora da tabela (não entrou na conta): {r.semTabela.join(", ")}.</span>}
              </div>
            </div>
          </details>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {papel === "dono" && (
              <>
                <button type="button" disabled={ocupado} className="btn-primary" style={{ fontSize: 13, padding: "6px 12px" }} onClick={async () => { if (await post({ acao: "comi", id: r.id, porcoes: 1 })) { setMsg(`✅ Anotei ${r.nome} no seu dia.`); aoComer?.(); } }}>🍽️ Comi 1 porção</button>
                <button type="button" disabled={ocupado} className="btn-ghost" style={{ fontSize: 13, padding: "6px 12px" }} onClick={async () => { if (await post({ acao: "comi", id: r.id, porcoes: 0.5 })) { setMsg(`✅ Anotei meia porção de ${r.nome}.`); aoComer?.(); } }}>½ porção</button>
              </>
            )}
            {papel === "dono" && <button type="button" disabled={ocupado} className="btn-ghost" style={{ fontSize: 12, padding: "6px 10px", marginLeft: "auto", color: "var(--text-muted)" }} onClick={() => post({ acao: "apagar", id: r.id })}>Apagar</button>}
          </div>
        </div>
      ))}

      <details open={d.receitas.length === 0}>
        <summary style={{ cursor: "pointer", fontSize: 13, color: "var(--accent)" }}>＋ Colar uma receita</summary>
        <div style={{ display: "grid", gap: 8, marginTop: 8 }}>
          <textarea value={texto} onChange={(e) => setTexto(e.target.value)} rows={6} placeholder={"Cole aqui: nome, ingredientes com quantidades e o modo de preparo.\nEx.: Cuscuz de airfryer — 80 g de flocão, 2 ovos, 3 fatias de queijo coalho…"} aria-label="Receita" />
          <button type="button" disabled={ocupado || texto.trim().length < 30} className="btn-primary" style={{ justifySelf: "start", fontSize: 13, padding: "8px 14px" }}
            onClick={async () => { if (await post({ texto })) { setTexto(""); setMsg("✅ Receita guardada, com os números da tabela."); } }}>{ocupado ? "Lendo a receita…" : "Guardar receita"}</button>
          <span style={{ fontSize: 12, color: "var(--text-muted)" }}>Também vale pelo WhatsApp: cole a receita na conversa com a secretária.</span>
        </div>
      </details>
      {msg && <span style={{ fontSize: 13 }}>{msg}</span>}
    </div>
  );
}
