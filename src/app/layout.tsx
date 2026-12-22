import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Agent Kanban — Centro de Control Multi-Agente",
  description:
    "Plataforma local Human-in-the-Loop Kanban para orquestar agentes de IA en tiempo real con PostgreSQL, guardrails, SSE y MCP.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="es" className="dark">
      <body className="min-h-screen bg-zinc-950 text-zinc-100 antialiased selection:bg-cyan-500/30 selection:text-cyan-100">
        {children}
      </body>
    </html>
  );
}
