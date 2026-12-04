import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, path.resolve(__dirname, "../.."), "");
  const apiUrl = `http://localhost:${env.API_PORT || 4000}`;
  let embedOrigins = "http://localhost:5173";
  try {
    const hosts = JSON.parse(env.TUTOR_HOSTS || "[]") as { allowedEmbedOrigins: string[] }[];
    if (hosts.length) embedOrigins = [...new Set(hosts.flatMap((h) => h.allowedEmbedOrigins))].join(" ");
  } catch {
    /* keep default */
  }
  // Only registered host origins may embed the tutor (clickjacking protection).
  const headers = {
    "Content-Security-Policy": `frame-ancestors 'self' ${embedOrigins}`,
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
  };
  return {
    plugins: [react(), tailwindcss()],
    server: { port: 5174, strictPort: true, headers, proxy: { "/api": { target: apiUrl, ws: true } } },
    preview: { port: 5174, strictPort: true, headers, proxy: { "/api": { target: apiUrl, ws: true } } },
  };
});
