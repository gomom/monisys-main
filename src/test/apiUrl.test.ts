import { describe, expect, it } from "vitest";
import { resolveApiUrl } from "@/lib/apiUrl";

describe("API URL", () => {
  it("uses the page's own origin for same-origin (default) deployments", () => {
    expect(resolveApiUrl("same-origin", "http://192.168.26.36:3080")).toBe("http://192.168.26.36:3080");
    expect(resolveApiUrl("", "https://monisys.example.com")).toBe("https://monisys.example.com");
    expect(resolveApiUrl(undefined, "http://localhost:3080")).toBe("http://localhost:3080");
  });
  it("keeps an explicit gateway URL, without trailing slashes", () => {
    expect(resolveApiUrl("https://api.example.com/", "http://localhost:3080")).toBe("https://api.example.com");
    expect(resolveApiUrl(" http://10.0.0.5:8000 ", "http://localhost:3080")).toBe("http://10.0.0.5:8000");
  });
  it("rejects anything else", () => {
    expect(() => resolveApiUrl("__MONISYS_API_URL__", "http://localhost")).toThrow(/http/);
    expect(() => resolveApiUrl("javascript:alert(1)", "http://localhost")).toThrow();
    expect(() => resolveApiUrl("same-origin", "file://")).toThrow(/origin/);
    expect(() => resolveApiUrl("same-origin", "")).toThrow(/origin/);
  });
});

import { describeAuthError, isNetworkError } from "@/lib/authErrors";

describe("sign-in errors", () => {
  const api = "http://192.168.26.36:3080";
  it("explains unreachable servers in every browser's wording", () => {
    for (const message of ["NetworkError when attempting to fetch resource.", "Failed to fetch", "Load failed"]) {
      expect(isNetworkError({ name: "AuthRetryableFetchError", message, status: 0 })).toBe(true);
      expect(describeAuthError(new TypeError(message), api)).toContain(`Cannot reach the MoniSys server at ${api}`);
    }
  });
  it("passes real authentication errors through", () => {
    const wrong = { name: "AuthApiError", message: "Invalid login credentials", status: 400 };
    expect(isNetworkError(wrong)).toBe(false);
    expect(describeAuthError(wrong, api)).toBe("Invalid login credentials");
    expect(describeAuthError(null, api)).toBe("Sign-in failed. Please try again.");
  });
});

import { fetchWithTimeout } from "@/lib/apiUrl";

describe("request timeout", () => {
  const hanging: typeof fetch = (_i, init) => new Promise((_res, rej) => {
    init?.signal?.addEventListener("abort", () => rej(init.signal?.reason));
  });
  it("aborts a request that does not answer in time", async () => {
    await expect(fetchWithTimeout(20, hanging)("http://x")).rejects.toThrow(/did not answer within/);
  });
  it("still honours the caller's own abort", async () => {
    const c = new AbortController();
    const p = fetchWithTimeout(10_000, hanging)("http://x", { signal: c.signal });
    c.abort(new Error("cancelled by caller"));
    await expect(p).rejects.toThrow("cancelled by caller");
  });
  it("passes answers through", async () => {
    const ok: typeof fetch = async () => new Response("ok");
    await expect((await fetchWithTimeout(1000, ok)("http://x")).text()).resolves.toBe("ok");
  });
});

import { describeApiError } from "@/lib/authErrors";

describe("API error messages", () => {
  const api = "http://localhost:3080";
  it("hides gateway HTML pages and explains timeouts", () => {
    expect(describeApiError({ message: "<html><head><title>502 Bad Gateway</title></head></html>" }, api)).toMatch(/temporarily unavailable/);
    expect(describeApiError({ name: "TimeoutError", message: "The server did not answer within 30 seconds" }, api)).toMatch(/did not answer in time/);
    expect(describeApiError(new TypeError("Failed to fetch"), api)).toMatch(/Cannot reach the MoniSys server/);
  });
  it("keeps real messages, shortened", () => {
    expect(describeApiError({ message: "permission denied for table x" }, api)).toBe("permission denied for table x");
    expect(describeApiError({ message: "x".repeat(300) }, api)).toHaveLength(201);
    expect(describeApiError(undefined, api)).toBe("Something went wrong. Try again.");
  });
});

import { serverHostFrom } from "../../supabase/functions/_shared/serverHost";

describe("agent server host", () => {
  const h = (m: Record<string, string>) => (n: string) => m[n] ?? null;
  it("takes the forwarded host, else Host, lower-cased", () => {
    expect(serverHostFrom(h({ "x-forwarded-host": "192.168.100.7:8000", host: "gateway:8000" }))).toBe("192.168.100.7:8000");
    expect(serverHostFrom(h({ host: "GomGom.local:8000" }))).toBe("gomgom.local:8000");
    expect(serverHostFrom(h({ "x-forwarded-host": "api.example.com, proxy.internal" }))).toBe("api.example.com");
    expect(serverHostFrom(h({ host: "[fe80::1]:8000" }))).toBe("[fe80::1]:8000");
  });
  it("ignores anything that is not a plain host[:port]", () => {
    for (const bad of ["", "evil.com/path", "a b", "x:99999", "<script>", "a".repeat(300), "user@host"]) {
      expect(serverHostFrom(h({ host: bad }))).toBeNull();
    }
    expect(serverHostFrom(h({}))).toBeNull();
  });
});
