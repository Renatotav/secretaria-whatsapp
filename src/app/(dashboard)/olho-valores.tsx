"use client";

import { useEffect, useState } from "react";
import { valoresOcultos } from "@/lib/format";

/** 👁️ Mostrar/esconder os valores em R$ do painel (fica guardado neste aparelho). */
export function OlhoValores({ grande = false, icone = false }: { grande?: boolean; icone?: boolean }) {
  const [oculto, setOculto] = useState(false);
  useEffect(() => setOculto(valoresOcultos()), []);
  function trocar() {
    try {
      window.localStorage.setItem("valores-ocultos", oculto ? "0" : "1");
    } catch {}
    window.location.reload(); // todas as telas formatam de novo
  }
  return (
    <button type="button" onClick={trocar} aria-pressed={oculto} title={oculto ? "Mostrar os valores" : "Esconder os valores"} aria-label={oculto ? "Mostrar os valores" : "Esconder os valores"} className={icone ? "btn-ghost fin-icone" : "btn-ghost"}
      style={icone ? undefined : grande ? { padding: "12px 14px", fontSize: 14, fontWeight: 600, textAlign: "left" } : { fontSize: 12, padding: "4px 10px" }}>
      {icone ? (oculto ? "🙈" : "👁️") : oculto ? "🙈 Valores escondidos · mostrar" : grande ? "👁️ Esconder os valores (mostrar a tela a alguém)" : "👁️ Esconder valores"}
    </button>
  );
}
