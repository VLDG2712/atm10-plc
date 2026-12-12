import { readFileSync } from "node:fs";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { viteSingleFile } from "vite-plugin-singlefile";

const SEARCH =
  "A live demo of the atm10-plc control room: a web app for Minecraft CC:Tweaked PLCs that runs a chemical plant, " +
  "a fusion reactor and a night-skip station, all simulated in the browser. Switch machines, start and stop the reactor, " +
  "approve a new computer, acknowledge alarms and browse history charts. An industrial HMI with an animated piping " +
  "diagram in light and dark themes, also known as a SCADA dashboard.";

/** The demo is one file: no service worker, manifest or icon files, theme script inline. */
function demoHtml(): Plugin {
  const file = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
  return {
    name: "atp-demo-html",
    transformIndexHtml(html) {
      const icon = `data:image/svg+xml,${encodeURIComponent(file("./public/favicon.svg").trim())}`;
      return html
        .replace('<script src="/theme-init.js"></script>', `<script>${file("./public/theme-init.js")}</script>`)
        .replace(/\s*<link rel="(manifest|apple-touch-icon)"[^>]*>/g, "")
        .replace(/\s*<meta name="apple-mobile-web-app-[^>]*>/g, "")
        .replace(/<link rel="icon"[^>]*>/, `<link rel="icon" href="${icon}" type="image/svg+xml" />`)
        .replace(
          "<title>atm10-plc control room</title>",
          `<title>atm10-plc control room demo</title>\n    <meta name="claude:search" content="${SEARCH}" />`,
        );
    },
  };
}

// `npm run build` -> dist/ served by the FastAPI backend.
// `npm run build:demo` -> dist-demo/index.html: one self-contained file with a simulated plant (no server).
export default defineConfig(({ mode }) => {
  const demo = mode === "demo";
  return {
    plugins: [react(), tailwindcss(), ...(demo ? [demoHtml(), viteSingleFile()] : [])],
    define: { __DEMO__: JSON.stringify(demo) },
    publicDir: demo ? false : "public",
    build: {
      outDir: demo ? "dist-demo" : "dist",
      emptyOutDir: true,
      chunkSizeWarningLimit: 900,
      assetsInlineLimit: demo ? 100_000_000 : 4096,
    },
    server: {
      port: 5173,
      proxy: {
        "/api": "http://127.0.0.1:8080",
        "/ws": { target: "ws://127.0.0.1:8080", ws: true },
      },
    },
  };
});
