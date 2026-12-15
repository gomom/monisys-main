import { describe, it, expect } from "vitest";
import { responseErrorText, withRequestLog, type LogRpcClient } from "../../supabase/functions/_shared/log";

type Row = { severity: number; event: string | null; message: string; context: Record<string, unknown>; company_id: string | null };

function capture() {
  const written: Row[][] = [];
  const client: LogRpcClient = {
    rpc: async (_fn, args) => {
      written.push(args._rows as Row[]);
      return { error: null };
    },
  };
  return { written, getClient: () => client };
}

const jsonRes = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

describe("withRequestLog: refused and failed responses", () => {
  it("a refusal gets one warn row with the caller's error text, and the body is still readable", async () => {
    const c = capture();
    const h = withRequestLog("edge.evidence", async (_req, log) => {
      log.setScope({ company_id: "2e29b00f-b334-406b-9f9a-c1e4a4d1cdac" });
      return jsonRes({ error: "Your role cannot view evidence" }, 403);
    }, { getClient: c.getClient });
    const res = await h(new Request("http://x/", { method: "POST" }));
    expect(await res.json()).toEqual({ error: "Your role cannot view evidence" });
    expect(c.written).toHaveLength(1);
    expect(c.written[0]).toHaveLength(1);
    expect(c.written[0][0]).toMatchObject({
      severity: 30, event: "request.refused", message: "Request refused (HTTP 403): Your role cannot view evidence",
      context: { status: 403, method: "POST" }, company_id: "2e29b00f-b334-406b-9f9a-c1e4a4d1cdac",
    });
  });

  it("a 5xx is an error row; the error text is redacted", async () => {
    const c = capture();
    const h = withRequestLog("edge.notify", async () => jsonRes({ error: "SMTP to bob@example.com failed" }, 502), { getClient: c.getClient });
    await h(new Request("http://x/", { method: "POST" }));
    expect(c.written[0][0]).toMatchObject({ severity: 40, event: "request.failed", message: "Request failed (HTTP 502): SMTP to [email] failed" });
  });

  it("no extra row when the handler already logged a warning or worse", async () => {
    const c = capture();
    const h = withRequestLog("edge.ingest", async (_req, log) => {
      log.warn("Agent request without an API key", { event: "ingest.auth_missing" });
      return jsonRes({ error: "Unauthorized" }, 401);
    }, { getClient: c.getClient });
    await h(new Request("http://x/", { method: "POST" }));
    expect(c.written[0].map((r) => r.event)).toEqual(["ingest.auth_missing"]);
  });

  it("an info row does not stop the refusal row", async () => {
    const c = capture();
    const h = withRequestLog("edge.sessions", async (_req, log) => {
      log.info("started");
      return jsonRes({ error: "Cleanup failed" }, 500);
    }, { getClient: c.getClient });
    await h(new Request("http://x/", { method: "POST" }));
    expect(c.written[0].map((r) => r.event)).toEqual([null, "request.failed"]);
  });

  it("nothing for success, 404, 405, OPTIONS, or when turned off", async () => {
    const c = capture();
    const mk = (status: number, opts: { logStatus?: boolean } = {}) =>
      withRequestLog("edge.status", async () => jsonRes({ error: "x" }, status), { getClient: c.getClient, ...opts });
    await mk(200)(new Request("http://x/"));
    await mk(404)(new Request("http://x/"));
    await mk(405)(new Request("http://x/", { method: "PUT" }));
    await mk(401)(new Request("http://x/", { method: "OPTIONS" }));
    await mk(401, { logStatus: false })(new Request("http://x/"));
    expect(c.written).toHaveLength(0);
  });

  it("a non-JSON or odd body gives the status alone", async () => {
    const c = capture();
    await withRequestLog("edge.status", async () => new Response("<html>no</html>", { status: 503 }), { getClient: c.getClient })(new Request("http://x/"));
    await withRequestLog("edge.status", async () => jsonRes({ error: { nested: true } }, 400), { getClient: c.getClient })(new Request("http://x/"));
    await withRequestLog("edge.status", async () => new Response("{not json", { status: 401, headers: { "content-type": "application/json" } }), { getClient: c.getClient })(new Request("http://x/"));
    expect(c.written.map((w) => w[0].message)).toEqual(["Request failed (HTTP 503)", "Request refused (HTTP 400)", "Request refused (HTTP 401)"]);
  });

  it("an unhandled exception is logged once, not twice", async () => {
    const c = capture();
    const h = withRequestLog("edge.admin", async () => { throw new Error("boom"); }, { getClient: c.getClient });
    const res = await h(new Request("http://x/", { method: "POST" }));
    expect(res.status).toBe(500);
    expect(c.written[0].map((r) => r.event)).toEqual(["request.unhandled"]);
  });
});

describe("responseErrorText", () => {
  it("reads only small JSON bodies and never throws", async () => {
    expect(await responseErrorText(jsonRes({ error: "  Unauthorized " }, 401))).toBe("Unauthorized");
    expect(await responseErrorText(jsonRes({ error: "x".repeat(500) }, 400))).toHaveLength(300);
    expect(await responseErrorText(jsonRes({ error: "big", pad: "y".repeat(70_000) }, 400))).toBeNull();
    expect(await responseErrorText(new Response(null, { status: 500 }))).toBeNull();
  });
});
