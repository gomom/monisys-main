// Edge-runtime entry point: routes /<function-name>/... to supabase/functions/<function-name>.
// Each function authenticates its own callers (agent key, user JWT, cron secret),
// so no gateway-level JWT check is applied here.
declare const EdgeRuntime: {
  userWorkers: {
    create(opts: {
      servicePath: string;
      memoryLimitMb: number;
      workerTimeoutMs: number;
      noModuleCache: boolean;
      importMapPath: string | null;
      envVars: [string, string][];
    }): Promise<{ fetch(req: Request): Promise<Response> }>;
  };
};

const NAME = /^[a-z0-9][a-z0-9-]{0,62}$/; // excludes "_shared" and path tricks
const json = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

Deno.serve(async (req: Request) => {
  const name = new URL(req.url).pathname.split("/")[1] ?? "";
  if (!NAME.test(name) || name === "main") return json({ error: "Function not found" }, 404);

  const env = Deno.env.toObject();
  try {
    const worker = await EdgeRuntime.userWorkers.create({
      servicePath: `/home/deno/functions/${name}`,
      memoryLimitMb: 256,
      workerTimeoutMs: 60_000,
      noModuleCache: false,
      importMapPath: null,
      envVars: Object.entries(env),
    });
    return await worker.fetch(req);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/not found|No such file|does not exist/i.test(msg)) return json({ error: "Function not found" }, 404);
    console.error(`function ${name} failed to start:`, msg);
    return json({ error: "Function failed to start" }, 500);
  }
});
