"use client";

import { useEffect, useState } from "react";
import { brl } from "@/lib/format";

type SavingsGoal = {
  id: string;
  name: string;
  targetAmount: number;
  currentAmount: number;
  /** Reserva: guardado antes do mês e o que o mês corrente já tirou/somou (o currentAmount já vem com isso). */
  guardado?: number;
  mesAteAgora?: number;
  deadline: string | null;
  color: string;
};

export function GoalsSection() {
  const [goals, setGoals] = useState<SavingsGoal[]>([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState({ name: "", targetAmount: "", deadline: "", color: "#7c6dff" });
  const [addAmounts, setAddAmounts] = useState<Record<string, string>>({});
  const [verConquistadas, setVerConquistadas] = useState(false);

  useEffect(() => {
    loadGoals();
  }, []);

  async function loadGoals() {
    setLoading(true);
    const res = await fetch("/api/finance/goals");
    if (res.ok) {
      setGoals(await res.json());
    }
    setLoading(false);
  }

  async function createGoal(e: React.FormEvent) {
    e.preventDefault();
    await fetch("/api/finance/goals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(form),
    });
    setForm({ name: "", targetAmount: "", deadline: "", color: "#7c6dff" });
    setShowForm(false);
    loadGoals();
  }

  async function addMoney(id: string) {
    const amount = Number(addAmounts[id]);
    if (!amount) return;
    await fetch("/api/finance/goals", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, addAmount: amount }),
    });
    setAddAmounts((prev) => ({ ...prev, [id]: "" }));
    loadGoals();
  }

  async function deleteGoal(id: string) {
    if (!confirm("Excluir esta meta?")) return;
    await fetch("/api/finance/goals", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
    });
    loadGoals();
  }

  if (loading) return <div style={{ color: "var(--text-muted)", fontSize: 13, marginBottom: 20 }}>Carregando metas...</div>;

  return (
    <div style={{ background: "var(--bg-card)", border: "1px solid var(--border)", borderRadius: 12, padding: 16, marginBottom: 20 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
        <h2 style={{ fontSize: 16, fontWeight: 600 }}>🎯 Metas de Economia</h2>
        <button className="btn-ghost" style={{ fontSize: 12, padding: "4px 8px" }} onClick={() => setShowForm(!showForm)}>
          {showForm ? "Cancelar" : "+ Nova Meta"}
        </button>
      </div>

      {showForm && (
        <form onSubmit={createGoal} style={{ display: "grid", gap: 8, gridTemplateColumns: "1fr 1fr", background: "var(--bg-hover)", padding: 12, borderRadius: 8, marginBottom: 16 }}>
          <div style={{ gridColumn: "1 / -1", display: "flex", gap: 8 }}>
            <div style={{ flex: 1 }}>
              <label style={{ fontSize: 11, color: "var(--text-muted)", display: "block", marginBottom: 4 }}>Nome (ex: Carro)</label>
              <input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} style={{ width: "100%", padding: "6px 8px" }} />
            </div>
            <div style={{ width: 100 }}>
              <label style={{ fontSize: 11, color: "var(--text-muted)", display: "block", marginBottom: 4 }}>Alvo (R$)</label>
              <input required type="number" min="1" step="0.01" value={form.targetAmount} onChange={(e) => setForm({ ...form, targetAmount: e.target.value })} style={{ width: "100%", padding: "6px 8px" }} />
            </div>
          </div>
          <div style={{ gridColumn: "1 / -1", display: "flex", gap: 8 }}>
             <div style={{ flex: 1 }}>
              <label style={{ fontSize: 11, color: "var(--text-muted)", display: "block", marginBottom: 4 }}>Prazo (Opcional)</label>
              <input type="date" value={form.deadline} onChange={(e) => setForm({ ...form, deadline: e.target.value })} style={{ width: "100%", padding: "6px 8px" }} />
            </div>
            <div style={{ width: 60 }}>
              <label style={{ fontSize: 11, color: "var(--text-muted)", display: "block", marginBottom: 4 }}>Cor</label>
              <input type="color" value={form.color} onChange={(e) => setForm({ ...form, color: e.target.value })} style={{ width: "100%", height: 32, padding: 0, border: "none" }} />
            </div>
            <div style={{ display: "flex", alignItems: "flex-end" }}>
              <button type="submit" className="btn-primary" style={{ padding: "6px 16px", height: 32 }}>Salvar</button>
            </div>
          </div>
        </form>
      )}

      {goals.length === 0 && !showForm && (
        <div style={{ fontSize: 13, color: "var(--text-dim)", textAlign: "center", padding: 12 }}>
          Nenhuma meta definida. Comece a guardar para um sonho!
        </div>
      )}

      <div style={{ display: "grid", gap: 12, gridTemplateColumns: "repeat(auto-fill, minmax(min(240px, 100%), 1fr))" }}>
        {goals.filter((g) => verConquistadas || g.currentAmount < g.targetAmount).map((g) => {
          const percent = Math.min((g.currentAmount / g.targetAmount) * 100, 100);
          const conquered = g.currentAmount >= g.targetAmount;
          return (
            <div key={g.id} style={{ background: "var(--bg-hover)", borderRadius: 12, padding: 14, position: "relative" }}>
              <button onClick={() => deleteGoal(g.id)} style={{ position: "absolute", top: 4, right: 4, background: "transparent", border: "none", color: "var(--text-dim)", cursor: "pointer", fontSize: 14 }}>×</button>
              <h3 style={{ fontSize: 15, fontWeight: 600, marginBottom: 6, paddingRight: 36, display: "flex", alignItems: "center", gap: 8 }}><span aria-hidden style={{ width: 8, height: 8, borderRadius: 999, background: g.color, flexShrink: 0 }} />{g.name}</h3>
              {conquered && (
                <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 8 }}>🏆 Conquistada!</div>
              )}
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8, fontSize: 13, color: "var(--text-muted)", marginBottom: 6 }}>
                <span><span style={{ fontSize: 22, fontWeight: 600, letterSpacing: "-0.02em", color: "var(--text)" }}>{brl(g.currentAmount)}</span> de {brl(g.targetAmount)}</span>
                <span style={{ fontSize: 14, fontWeight: 500 }}>{Math.max(0, Math.floor(percent))}%</span>
              </div>
              {typeof g.mesAteAgora === "number" && (
                <div style={{ fontSize: 13, color: "var(--text-muted)", marginBottom: 8 }}>
                  Guardado {brl(g.guardado!)} · este mês até agora {g.mesAteAgora < 0 ? "−" : "+"}{brl(Math.abs(g.mesAteAgora))} (conta corrente, já pago)
                </div>
              )}
              <div style={{ height: 6, background: "var(--bg-selected)", borderRadius: 999, overflow: "hidden", marginBottom: g.deadline && !conquered ? 6 : 12 }}>
                <div className="enche" style={{ height: "100%", borderRadius: 999, background: g.color, width: `${percent}%`, transition: "width 0.3s" }} />
              </div>
              {g.deadline && !conquered && (() => {
                // Quanto guardar por mês até o prazo.
                const d = new Date(g.deadline);
                const now = new Date();
                const months = Math.max(1, (d.getFullYear() - now.getFullYear()) * 12 + d.getMonth() - now.getMonth());
                const perMonth = (g.targetAmount - g.currentAmount) / months;
                return (
                  <div style={{ fontSize: 13, color: "var(--text-muted)", marginBottom: 10 }}>
                    💰 Guardar {brl(perMonth)}/mês até {d.toLocaleDateString("pt-BR", { month: "2-digit", year: "2-digit" })}
                  </div>
                );
              })()}
              {!conquered && <div style={{ display: "flex", gap: 6 }}>
                <input
                  type="number"
                  placeholder="Adicionar R$"
                  style={{ fontSize: 11, padding: "4px 6px", width: 100 }}
                  value={addAmounts[g.id] || ""}
                  onChange={(e) => setAddAmounts((prev) => ({ ...prev, [g.id]: e.target.value }))}
                />
                <button className="btn-ghost" style={{ fontSize: 11, padding: "4px 8px" }} onClick={() => addMoney(g.id)}>
                  +
                </button>
              </div>}
            </div>
          );
        })}
      </div>
      {goals.some((g) => g.currentAmount >= g.targetAmount) && (
        <button type="button" className="btn-ghost" style={{ fontSize: 12, padding: "6px 12px", marginTop: 10 }} onClick={() => setVerConquistadas(!verConquistadas)}>
          {verConquistadas ? "Esconder as conquistadas" : `🏆 Ver conquistadas (${goals.filter((g) => g.currentAmount >= g.targetAmount).length})`}
        </button>
      )}
    </div>
  );
}
