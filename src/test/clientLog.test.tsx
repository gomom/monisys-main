import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { fetchWithTimeout, type FetchFailure } from "@/lib/apiUrl";
import {
  ClientLogger, type ClientLogRow, errorParts, installGlobalErrorHandlers, isNoise, normalisePath, reportApiFailure, routeModule,
} from "@/lib/client-log";

const flush = () => new Promise((r) => setTimeout(r, 0));

function logger(now = { t: 1_000_000 }) {
  const rows: ClientLogRow[] = [];
  const l = new ClientLogger(() => now.t);
  l.setSender(async (r) => { rows.push(r); });
  return { l, rows, now };
}

afterEach(() => vi.restoreAllMocks());

describe("routes and modules", () => {
  it("normalises IDs, case and odd characters; drops query and hash", () => {
    expect(normalisePath("/devices/9F2C1E7A-0000-4000-8000-000000000001/Detail?q=bob@x.com#x")).toBe("/devices/:id/detail");
    expect(normalisePath("/reports/42")).toBe("/reports/:id");
    expect(normalisePath("/a/0123456789abcdef0123")).toBe("/a/:id");
    expect(normalisePath("/Ünïcode path")).toBe("/-n-code-path");
  });

  it("module names fit the server's pattern", () => {
    expect(routeModule("/admin/system-status")).toBe("web.admin.system-status");
    expect(routeModule("/")).toBe("web.home");
    expect(routeModule("/devices/9f2c1e7a-0000-4000-8000-000000000001")).toBe("web.devices");
    const long = routeModule(`/${"a".repeat(60)}/${"b".repeat(60)}/c/d/e/f`);
    expect(long.length).toBeLessThanOrEqual(64);
    expect(long).toMatch(/^web(\.[a-z0-9_-]{1,40}){0,4}$/);
  });
});

describe("errorParts / noise", () => {
  it("reads errors, strings, objects and odd values", () => {
    expect(errorParts(new TypeError("x is undefined"))).toMatchObject({ name: "TypeError", message: "x is undefined" });
    expect(errorParts("boom").message).toBe("boom");
    expect(errorParts({ message: "pg said no" }).message).toBe("pg said no");
    expect(errorParts(42).message).toBe("Non-error value thrown: 42");
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(errorParts(cyclic).message).toBe("Non-error value thrown");
  });

  it("ignores browser noise", () => {
    expect(isNoise("ResizeObserver loop completed with undelivered notifications.")).toBe(true);
    expect(isNoise("Script error.")).toBe(true);
    expect(isNoise("TypeError: x is undefined")).toBe(false);
  });
});

describe("ClientLogger", () => {
  it("sends a redacted row with route context and returns its reference", async () => {
    const { l, rows } = logger();
    const ref = l.report({ severity: 40, event: "web.crash", message: "failed for bob@example.com token=abc123", stack: "at x (/home/alice/app.js)", pathname: "/devices/42?email=bob@example.com" });
    await flush();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ severity: 40, module: "web.devices", event: "web.crash", correlationId: ref });
    expect(rows[0].message).toBe("failed for [email] token=[redacted]");
    expect(rows[0].stack).toBe("at x (/home/[user]/app.js)");
    expect(rows[0].context.route).toBe("/devices/:id");
    expect(JSON.stringify(rows[0])).not.toContain("bob@example.com");
    expect(ref).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("the same error once a minute (same reference), then again", async () => {
    const { l, rows, now } = logger();
    const a = l.report({ severity: 40, message: "Request 17 failed", pathname: "/x" });
    const b = l.report({ severity: 40, message: "Request 18 failed", pathname: "/x" });
    expect(b).toBe(a);
    now.t += 61_000;
    l.report({ severity: 40, message: "Request 19 failed", pathname: "/x" });
    await flush();
    expect(rows).toHaveLength(2);
  });

  it("at most 10 a minute per tab", async () => {
    const { l, rows, now } = logger();
    for (let i = 0; i < 15; i++) l.report({ severity: 30, message: `distinct ${String.fromCharCode(97 + i)}`, pathname: "/x" });
    await flush();
    expect(rows).toHaveLength(10);
    now.t += 60_001;
    l.report({ severity: 30, message: "after a minute", pathname: "/x" });
    await flush();
    expect(rows).toHaveLength(11);
  });

  it("never throws: sender failure warns once without the row, and no sender is fine", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const l = new ClientLogger();
    expect(() => l.report({ severity: 40, message: "no sender yet" })).not.toThrow();
    l.setSender(async () => { throw new Error("HTTP 503"); });
    l.report({ severity: 40, message: "first secret=hunter2" });
    l.report({ severity: 40, message: "second" });
    await flush();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0])).not.toContain("hunter2");
    l.setSender(() => { throw new Error("sync throw"); });
    expect(() => l.report({ severity: 40, message: "third" })).not.toThrow();
  });

  it("noise is not sent", async () => {
    const { l, rows } = logger();
    l.report({ severity: 40, message: "ResizeObserver loop limit exceeded" });
    await flush();
    expect(rows).toHaveLength(0);
  });

  it("oversized context is cut to the route", async () => {
    const { l, rows } = logger();
    l.report({ severity: 40, message: "big", pathname: "/x", context: Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`k${i}`, "y".repeat(100)])) });
    await flush();
    expect(rows[0].context).toEqual({ route: "/x", _truncated: true });
  });
});

describe("global handlers", () => {
  it("report uncaught errors and unhandled rejections, and can be removed", async () => {
    const { l, rows } = logger();
    const target = new EventTarget() as unknown as Window;
    const remove = installGlobalErrorHandlers(l, target);
    target.dispatchEvent(Object.assign(new Event("error"), { error: new RangeError("bad index"), message: "bad index", filename: "http://h/assets/app.js?v=1", lineno: 3, colno: 9 }));
    target.dispatchEvent(Object.assign(new Event("unhandledrejection"), { reason: new Error("lost promise") }));
    remove();
    target.dispatchEvent(Object.assign(new Event("error"), { error: new Error("after removal") }));
    await flush();
    expect(rows.map((r) => r.event)).toEqual(["web.uncaught_error", "web.unhandled_rejection"]);
    expect(rows[0].message).toBe("RangeError: bad index");
    expect(rows[0].context).toMatchObject({ source: "/assets/app.js", line: 3, column: 9 });
  });
});

describe("API failures", () => {
  const f = (o: Partial<FetchFailure>): FetchFailure => ({ url: "http://api/rest/v1/rpc/system_status?x=1", method: "post", status: 503, error: null, durationMs: 12.4, correlationId: null, ...o });

  it("5xx is an error, no answer a warning; the query string never leaves", async () => {
    const { l, rows } = logger();
    reportApiFailure(f({}), l);
    reportApiFailure(f({ url: "http://api/rest/v1/devices?select=*&user=bob@x.com", status: null, error: "TimeoutError: no answer" }), l);
    await flush();
    expect(rows.map((r) => [r.severity, r.event])).toEqual([[40, "web.api_error"], [30, "web.api_unreachable"]]);
    expect(rows[0].message).toBe("API POST /rest/v1/rpc/system_status failed: HTTP 503");
    expect(JSON.stringify(rows)).not.toContain("bob@x.com");
  });

  it("never reports the reporting call itself, nor failures while offline", async () => {
    const { l, rows } = logger();
    reportApiFailure(f({ url: "http://api/rest/v1/rpc/log_client_event" }), l);
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    reportApiFailure(f({ status: null, error: "TypeError: Failed to fetch" }), l);
    await flush();
    expect(rows).toHaveLength(0);
  });

  it("fetchWithTimeout tells about 5xx and no-answer, not 4xx or caller aborts, and survives a throwing listener", async () => {
    const seen: FetchFailure[] = [];
    const listen = (x: FetchFailure) => { seen.push(x); };
    const ok503 = (async () => new Response("down", { status: 503, headers: { "x-correlation-id": "aaaaaaaa-0000-4000-8000-000000000001" } })) as typeof fetch;
    const res = await fetchWithTimeout(1000, ok503, listen)("http://api/rest/v1/x", { method: "PATCH" });
    expect(res.status).toBe(503);
    await fetchWithTimeout(1000, (async () => new Response("no", { status: 404 })) as typeof fetch, listen)("http://api/y");
    const hanging = ((_: unknown, init?: RequestInit) => new Promise((_r, rej) => init?.signal?.addEventListener("abort", () => rej(init.signal?.reason)))) as typeof fetch;
    await expect(fetchWithTimeout(20, hanging, listen)("http://api/z")).rejects.toThrow();
    const c = new AbortController();
    const p = fetchWithTimeout(10_000, ((_: unknown, init?: RequestInit) => new Promise((_r, rej) => init?.signal?.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError"))))) as typeof fetch, listen)("http://api/w", { signal: c.signal });
    c.abort();
    await expect(p).rejects.toThrow();
    expect(seen.map((s) => [s.method, s.status, s.correlationId])).toEqual([["PATCH", 503, "aaaaaaaa-0000-4000-8000-000000000001"], ["GET", null, null]]);
    expect(seen[1].error).toMatch(/TimeoutError/);
    const res2 = await fetchWithTimeout(1000, ok503, () => { throw new Error("listener bug"); })("http://api/v");
    expect(res2.status).toBe(503);
  });
});

describe("ErrorBoundary", () => {
  it("shows a way out with the reference, and recovers when the route changes", () => {
    vi.spyOn(console, "error").mockImplementation(() => {}); // React logs caught errors
    const Boom = () => { throw new Error("render failed"); };
    const { rerender } = render(<ErrorBoundary resetKey="/a"><Boom /></ErrorBoundary>);
    expect(screen.getByRole("alert")).toHaveTextContent("This page ran into a problem");
    expect(screen.getByRole("button", { name: "Reload" })).toBeInTheDocument();
    rerender(<ErrorBoundary resetKey="/b"><p>fine again</p></ErrorBoundary>);
    expect(screen.getByText("fine again")).toBeInTheDocument();
  });
});
