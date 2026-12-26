import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react-swc";
import path from "path";
import { fileURLToPath } from "url";
import { componentTagger } from "lovable-tagger";

const rootDir = path.dirname(fileURLToPath(import.meta.url));

/**
 * The Supabase client throws on load without an API key, which shows a blank page. Hosts that
 * build straight from the repository (Railway, Netlify, ...) have no .env, so fail the build with
 * the fix instead. deploy/web/Dockerfile sets placeholders that it fills in at container start.
 */
function requireBuildEnv(mode: string): void {
  const env = loadEnv(mode, rootDir, "VITE_");
  const key = (env.VITE_SUPABASE_PUBLISHABLE_KEY ?? "").trim();
  if (key === "") {
    throw new Error(
      "VITE_SUPABASE_PUBLISHABLE_KEY is not set, so the console would load as a blank page.\n" +
        "Set it (the server's ANON_KEY) and VITE_SUPABASE_URL (the API URL, https://...) as build " +
        "variables on your host, then build again.",
    );
  }
  const url = (env.VITE_SUPABASE_URL ?? "").trim();
  if (url !== "" && url !== "same-origin" && url !== "__MONISYS_API_URL__" && !/^https?:\/\/[^\s]+$/.test(url)) {
    throw new Error(`VITE_SUPABASE_URL must be same-origin or start with http:// or https:// (got "${url}").`);
  }
}

// https://vitejs.dev/config/
export default defineConfig(({ mode, command }) => {
  if (command === "build") requireBuildEnv(mode);
  return {
    // Override when node_modules is not writable (e.g. VITE_CACHE_DIR=.vite-cache).
    cacheDir: process.env.VITE_CACHE_DIR || "node_modules/.vite",
    server: {
      host: "::",
      port: 8080,
      hmr: {
        overlay: false,
      },
    },
    plugins: [react(), mode === "development" && componentTagger()].filter(Boolean),
    resolve: {
      alias: {
        "@": path.resolve(rootDir, "./src"),
      },
      dedupe: ["react", "react-dom", "react/jsx-runtime", "react/jsx-dev-runtime"],
    },
  };
});
