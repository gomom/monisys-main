// SPIKE ONLY: serve every Edge Function from one native Deno process, without editing them.
// Each supabase/functions/<name>/index.ts calls Deno.serve(handler) at import time; this
// shim captures that handler instead of opening a port, then routes /<name> (what the
// gateway sends) or /functions/v1/<name> to it. Task N5 replaces this with functions that
// export their handler explicitly.
type Handler = (req: Request, info: Deno.ServeHandlerInfo) => Response | Promise<Response>;

const root = Deno.env.get("FUNCTIONS_DIR") ?? new URL("../../../supabase/functions", import.meta.url).pathname;
const port = Number(Deno.env.get("FUNCTIONS_PORT") ?? "29000");
const handlers = new Map<string, Handler>();

const realServe = Deno.serve;
let loading = "";
const mutableDeno = Deno as unknown as { serve: unknown };
mutableDeno.serve = (a: unknown, b?: unknown) => {
  const h = (typeof a === "function" ? a : typeof b === "function" ? b : (a as { handler: Handler }).handler) as Handler;
  if (!loading || typeof h !== "function") throw new Error("unexpected Deno.serve call outside function loading");
  handlers.set(loading, h);
  return { finished: new Promise(() => {}), shutdown: async () => {}, ref() {}, unref() {}, addr: { hostname: "", port: 0, transport: "tcp" } };
};
for await (const entry of Deno.readDir(root)) {
  if (!entry.isDirectory || entry.name.startsWith("_")) continue;
  loading = entry.name;
  await import(`file://${root}/${entry.name}/index.ts`);
}
loading = "";
mutableDeno.serve = realServe;
console.log(`functions: ${[...handlers.keys()].sort().join(", ")}`);

Deno.serve({ hostname: "127.0.0.1", port }, (req, info) => {
  const m = new URL(req.url).pathname.match(/^(?:\/functions\/v1)?\/([a-z0-9-]+)(?:\/|$)/);
  const h = m ? handlers.get(m[1]) : undefined;
  if (!h) return new Response(JSON.stringify({ error: "Function not found" }), { status: 404, headers: { "content-type": "application/json" } });
  return h(req, info);
});
