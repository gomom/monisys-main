import { describe, it, expect, vi, afterEach } from "vitest";
import vectors from "../../supabase/functions/_shared/redact-vectors.json";
import { redactContext, redactText } from "../../supabase/functions/_shared/redact";
import {
  MAX_ROWS_PER_REQUEST,
  RequestLog,
  correlationIdFrom,
  withCorrelationHeader,
  withRequestLog,
  type LogRpcClient,
} from "../../supabase/functions/_shared/log";

const UUID = "3f2b8c1e-9a4d-4e7b-8c2f-1a2b3c4d5e6f";

function fakeClient(result: { error: { message: string } | null } = { error: null }) {
  const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const client: LogRpcClient = {
    rpc: (fn, args) => {
      calls.push({ fn, args });
      return Promise.resolve(result);
    },
  };
  return { client, calls };
}

afterEach(() => vi.restoreAllMocks());

describe("redactText (shared vectors, also checked against public.log_redact)", () => {
  it.each(vectors.vectors.map((v) => [v.name, v.in, v.out] as const))("%s", (_name, input, expected) => {
    expect(redactText(input)).toBe(expected);
  });

  it("stays fast on long text (no quadratic backtracking)", () => {
    for (const input of ["s".repeat(30000), "a.".repeat(15000), "x@".repeat(15000)]) {
      const t = performance.now();
      redactText(input);
      expect(performance.now() - t).toBeLessThan(250);
    }
  });

  it("is stable when applied twice", () => {
    for (const v of vectors.vectors) expect(redactText(redactText(v.in))).toBe(v.out);
  });
});

describe("redactContext", () => {
  it("drops secret-named keys and redacts nested strings", () => {
    const out = redactContext({
      password: "hunter2",
      Authorization: "Bearer abc",
      nested: { note: "mail bob@example.com", list: ["token=xyz", 3, true, null] },
    });
    expect(out).toEqual({
      password: "[redacted]",
      Authorization: "[redacted]",
      nested: { note: "mail [email]", list: ["token=[redacted]", 3, true, null] },
    });
  });

  it("bounds depth, keys, array length and string length", () => {
    let deep: Record<string, unknown> = { v: 1 };
    for (let i = 0; i < 10; i++) deep = { d: deep };
    expect(JSON.stringify(redactContext(deep))).toContain("[depth]");

    const wide = Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`k${i}`, i]));
    const w = redactContext(wide) as Record<string, unknown>;
    expect(Object.keys(w)).toHaveLength(51);
    expect(w._truncated).toBe(true);

    expect((redactContext(Array.from({ length: 80 }, () => 1)) as unknown[]).length).toBe(50);
    expect((redactContext("x".repeat(5000)) as string).length).toBe(1000);
  });

  it("handles odd values without throwing", () => {
    expect(redactContext(undefined)).toBeNull();
    expect(redactContext(Number.NaN)).toBeNull();
    expect(redactContext(Infinity)).toBeNull();
    expect(redactContext(10n)).toBe("10");
    expect(typeof redactContext(() => 1)).toBe("string");
  });
});

describe("correlationIdFrom", () => {
  it("keeps a valid UUID (lower-cased) and replaces anything else", () => {
    expect(correlationIdFrom(UUID.toUpperCase())).toBe(UUID);
    for (const bad of [null, undefined, "", "abc", `${UUID}x`, "'; drop table x"]) {
      const id = correlationIdFrom(bad);
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/);
      expect(id).not.toBe(bad);
    }
  });
});

describe("RequestLog", () => {
  const fixed = () => new Date("2026-12-12T10:00:00.000Z");

  it("builds rows with scope, redaction, stack and correlation id", async () => {
    const log = new RequestLog("edge.ingest", UUID, "info", fixed);
    log.setScope({ company_id: "c1", device_id: "dev-1", agent_version: "4.6.1" });
    log.debug("not kept below info");
    log.warn("refused key msk_AbCdEfGhIjKlMnOp", { event: "ingest.auth_failed", context: { token: "t", n: 1 } });
    log.error("boom", { event: "Bad Event", error: new Error("password=hunter2"), device_id: null });

    const { client, calls } = fakeClient();
    await log.flush(() => client);
    expect(calls).toHaveLength(1);
    expect(calls[0].fn).toBe("log_write");
    const rows = calls[0].args._rows as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      occurred_at: "2026-12-12T10:00:00.000Z",
      severity: 30,
      source: "edge",
      module: "edge.ingest",
      event: "ingest.auth_failed",
      message: "refused key msk_[redacted]",
      correlation_id: UUID,
      company_id: "c1",
      device_id: "dev-1",
      agent_version: "4.6.1",
      context: { token: "[redacted]", n: 1 },
      stack: null,
    });
    expect(rows[1].event).toBeNull(); // invalid event name dropped, row kept
    expect(rows[1].device_id).toBeNull(); // per-row field wins over scope
    expect(rows[1].stack).toContain("password=[redacted]");
    expect(String(rows[1].stack)).not.toContain("hunter2");
    expect(log.size).toBe(0);
  });

  it("keeps non-Error throwables in context", async () => {
    const log = new RequestLog("edge.ingest", null, "info", fixed);
    log.error("db failed", { error: { message: "timeout", code: "57014" } });
    const { client, calls } = fakeClient();
    await log.flush(() => client);
    const row = (calls[0].args._rows as Array<Record<string, unknown>>)[0];
    expect(row.stack).toBeNull();
    expect(row.context).toEqual({ error: { message: "timeout", code: "57014" } });
  });

  it("caps rows per request and adds one row counting the rest", async () => {
    const log = new RequestLog("edge.ingest", null, "info", fixed);
    for (let i = 0; i < MAX_ROWS_PER_REQUEST + 7; i++) log.warn(`row ${i}`);
    const { client, calls } = fakeClient();
    await log.flush(() => client);
    const rows = calls[0].args._rows as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(MAX_ROWS_PER_REQUEST + 1);
    expect(rows[rows.length - 1]).toMatchObject({ event: "logs.dropped", context: { dropped: 7 } });
  });

  it("does not call the database when there is nothing to write", async () => {
    const log = new RequestLog("edge.ingest");
    const getClient = vi.fn();
    await log.flush(getClient);
    expect(getClient).not.toHaveBeenCalled();
  });

  it("never throws on write failure and never prints row contents", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const secret = "very secret message 12345";

    const a = new RequestLog("edge.ingest");
    a.warn(secret);
    await expect(a.flush(() => fakeClient({ error: { message: "permission denied" } }).client)).resolves.toBeUndefined();

    const b = new RequestLog("edge.ingest");
    b.warn(secret);
    await expect(b.flush(() => { throw new Error("no env"); })).resolves.toBeUndefined();

    const c = new RequestLog("edge.ingest");
    c.warn(secret);
    await expect(c.flush(() => null)).resolves.toBeUndefined();

    expect(spy).toHaveBeenCalledTimes(3);
    for (const call of spy.mock.calls) expect(call.join(" ")).not.toContain(secret);
    expect(spy.mock.calls[0].join(" ")).toContain("permission denied");
  });

  it("rejects an invalid module name at construction", () => {
    expect(() => new RequestLog("Edge Ingest")).toThrow();
  });
});

describe("withRequestLog", () => {
  it("echoes the correlation id and writes rows the handler logged", async () => {
    const { client, calls } = fakeClient();
    const handler = withRequestLog("edge.ingest", async (_req, log) => {
      log.warn("refused", { event: "ingest.license_inactive" });
      return new Response("{}", { status: 402 });
    }, { getClient: () => client });

    const res = await handler(new Request("http://x/", { method: "POST", headers: { "x-correlation-id": UUID } }));
    expect(res.status).toBe(402);
    expect(res.headers.get("x-correlation-id")).toBe(UUID);
    const rows = calls[0].args._rows as Array<Record<string, unknown>>;
    expect(rows[0]).toMatchObject({ correlation_id: UUID, event: "ingest.license_inactive" });
  });

  it("turns an unhandled exception into a 500 and an error row with the stack", async () => {
    const { client, calls } = fakeClient();
    const handler = withRequestLog("edge.ingest", async () => {
      throw new Error("kaboom");
    }, { getClient: () => client });
    const res = await handler(new Request("http://x/", { method: "POST" }));
    expect(res.status).toBe(500);
    expect(res.headers.get("x-correlation-id")).toMatch(/^[0-9a-f-]{36}$/);
    const row = (calls[0].args._rows as Array<Record<string, unknown>>)[0];
    expect(row).toMatchObject({ severity: 40, event: "request.unhandled" });
    expect(String(row.stack)).toContain("kaboom");
  });

  it("notes slow requests", async () => {
    let t = 0;
    const now = () => new Date((t += 6000));
    const { client, calls } = fakeClient();
    const handler = withRequestLog("edge.ingest", async () => new Response("ok"), { getClient: () => client, now });
    await handler(new Request("http://x/"));
    const row = (calls[0].args._rows as Array<Record<string, unknown>>)[0];
    expect(row).toMatchObject({ event: "request.slow", severity: 30 });
    expect((row.context as { status: number }).status).toBe(200);
  });

  it("does nothing extra on a quiet, fast request", async () => {
    const getClient = vi.fn();
    const handler = withRequestLog("edge.ingest", async () => new Response("ok"), { getClient });
    const res = await handler(new Request("http://x/"));
    expect(await res.text()).toBe("ok");
    expect(getClient).not.toHaveBeenCalled();
  });
});

describe("withCorrelationHeader", () => {
  it("copies a response whose headers are immutable", async () => {
    const original = Response.redirect("http://example.com/", 302);
    const res = withCorrelationHeader(original, UUID);
    expect(res.headers.get("x-correlation-id")).toBe(UUID);
    expect(res.status).toBe(302);
  });
});
