import type { Metadata, Viewport } from "next";
import { Geist, Inter } from "next/font/google";
import "./globals.css";

// Texto: Inter (números tabulares); títulos e números grandes: Geist apertada (10/12/2026, referência Framer).
const ui = Inter({ subsets: ["latin"], variable: "--font-ui", display: "swap" });
const display = Geist({ subsets: ["latin"], variable: "--font-display", display: "swap" });

export const metadata: Metadata = {
  title: "Secretária Eletrônica",
  description: "Assistente pessoal WhatsApp com IA",
  applicationName: "Secretária",
  icons: { icon: "/icons/app-192.png", apple: "/icons/apple-180.png" },
  appleWebApp: { capable: true, title: "Secretária", statusBarStyle: "black-translucent" },
};

// viewportFit "cover": o iPhone passa a informar o entalhe e a barra de baixo (env(safe-area-inset-*)).
export const viewport: Viewport = { themeColor: "#090909", viewportFit: "cover" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="pt-BR" className={`${ui.variable} ${display.variable}`}>
      <body>{children}</body>
    </html>
  );
}
