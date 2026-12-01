"use client";

import { useEffect, useState } from "react";
import Link from "next/link";

type Item = { hora: string | null; icone: string; titulo: string; detalhe?: string; href: string; feito?: boolean };

/** Aba Hoje (01/12): o que pede atenção em cima e o dia em ordem de hora embaixo. */
export function LinhaDoDia() {
  const [d, setD] = useState<{ atencao: Item[]; dia: Item[] } | null>(null);
  useEffect(() => {
    fetch("/api/hoje").then((r) => (r.ok ? r.json() : null)).then(setD).catch(() => {});
  }, []);
  if (!d) return null;
  const card: React.CSSProperties = { background: "var(--bg-card)", border: "1px solid var(--border)", borderRadius: 14, padding: "12px 14px", display: "grid", gap: 8 };
  const rotulo: React.CSSProperties = { fontSize: 12, fontWeight: 600, letterSpacing: "0.06em", textTransform: "uppercase", color: "var(--text-muted)" };

  return (
    <div style={{ display: "grid", gap: 10, marginBottom: 12 }}>
      {d.atencao.length > 0 && (
        <div className="surge" style={{ ...card, borderColor: "color-mix(in srgb, var(--warning) 45%, transparent)" }}>
          <span style={rotulo}>Pede atenção</span>
          {d.atencao.map((i, k) => (
            <Link key={k} href={i.href} style={{ display: "flex", alignItems: "center", gap: 10, textDecoration: "none", color: "var(--text)" }}>
              <span aria-hidden style={{ width: 30, height: 30, borderRadius: 8, display: "grid", placeItems: "center", background: "var(--bg-hover)", flexShrink: 0 }}>{i.icone}</span>
              <span style={{ flex: 1, minWidth: 0, fontSize: 14 }}>{i.titulo}</span>
              {i.detalhe && <span style={{ fontSize: 14, fontWeight: 600, fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>{i.detalhe}</span>}
            </Link>
          ))}
        </div>
      )}
      <div className="surge" style={{ ...card, animationDelay: "80ms" }}>
        <span style={rotulo}>Seu dia</span>
        {d.dia.length === 0 ? (
          <span style={{ fontSize: 13, color: "var(--text-muted)" }}>Nada registrado hoje ainda. O que você mandar no WhatsApp (gasto, comida, peso, treino) aparece aqui na hora em que aconteceu.</span>
        ) : (
          <ol style={{ listStyle: "none", margin: 0, padding: 0, display: "grid" }}>
            {d.dia.map((i, k) => (
              <li key={k} className="surge" style={{ animationDelay: `${120 + k * 40}ms` }}>
                <Link href={i.href} style={{ display: "grid", gridTemplateColumns: "44px 14px minmax(0, 1fr) auto", alignItems: "start", gap: 8, textDecoration: "none", color: "var(--text)", padding: "6px 0" }}>
                  <span style={{ fontSize: 12, color: "var(--text-muted)", fontVariantNumeric: "tabular-nums", paddingTop: 2 }}>{i.hora}</span>
                  <span aria-hidden style={{ position: "relative", height: "100%", display: "grid", justifyItems: "center" }}>
                    <span style={{ width: 9, height: 9, borderRadius: 999, marginTop: 5, background: i.feito ? "var(--success)" : "var(--accent)" }} />
                    {k < d.dia.length - 1 && <span style={{ position: "absolute", top: 16, bottom: -8, width: 2, background: "var(--border)" }} />}
                  </span>
                  <span style={{ fontSize: 14, minWidth: 0, overflowWrap: "anywhere", textDecoration: i.feito ? "line-through" : "none", color: i.feito ? "var(--text-muted)" : "var(--text)" }}>{i.icone} {i.titulo}</span>
                  {i.detalhe && <span style={{ fontSize: 13, color: "var(--text-muted)", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>{i.detalhe}</span>}
                </Link>
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  );
}
