import { createHash } from "node:crypto";
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  parseCreateUser,
  parseIngest,
  safePathSegment,
  INGEST_LIMITS,
} from "../../supabase/functions/_shared/validation";
import { timingSafeEqual, sha256Hex as serverSha } from "../../supabase/functions/_shared/http";
import { generateAgentKey, agentKeyDisplayPrefix, sha256Hex as clientSha } from "@/lib/agent-keys";

const createSignedUrls = vi.fn();
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { storage: { from: () => ({ createSignedUrls }) } },
}));
const { toStoragePath, withSignedScreenshotUrls } = await import("@/lib/screenshot-urls");

const NOW = 1_767_225_600; // 2026-01-01T00:00:00Z
const COMPANY = "8f14e45f-ceea-4e7a-9c3b-2a1d5e6f7a8b";

describe("parseCreateUser", () => {
  const base = { email: "A@Example.com", password: "s3cret-pass", role: "viewer" };

  it("accepts a valid body and normalizes email", () => {
    const r = parseCreateUser({ ...base, company_id: COMPANY });
    expect(r.ok && r.value.email).toBe("a@example.com");
    expect(r.ok && r.value.username).toBe("a");
  });

  it.each([
    [null, "Body must be a JSON object"],
    [{ ...base, email: "nope" }, "email is invalid"],
    [{ ...base, password: "short" }, "password must be 8-72 bytes"],
    [{ ...base, password: "x".repeat(73) }, "password must be 8-72 bytes"],
    [{ ...base, role: "superadmin" }, "role must be one of admin, manager, viewer, employee"],
    [{ ...base, company_id: "1 OR 1=1" }, "company_id must be a UUID"],
    [{ ...base, department_id: 42 }, "department_id must be a UUID"],
  ])("rejects %j", (body, error) => {
    expect(parseCreateUser(body)).toEqual({ ok: false, error });
  });
});

describe("parseIngest", () => {
  const base = { device_id: "LAPTOP-1", username: "jdoe", events: [] as unknown[] };

  it("accepts an empty batch", () => {
    const r = parseIngest(base, NOW);
    expect(r.ok && r.value.events).toEqual([]);
  });

  it.each([
    [{ ...base, device_id: "../other-company" }, /device_id/],
    [{ ...base, device_id: "" }, /device_id/],
    [{ ...base, username: "a\u0000b" }, /username/],
    [{ ...base, events: "nope" }, /events must be an array/],
    [{ ...base, events: new Array(INGEST_LIMITS.maxEvents + 1).fill({}) }, /exceeds 500/],
    [{ ...base, company_id: "not-a-uuid" }, /company_id/],
    [{ ...base, ip_address: "<script>" }, /ip_address/],
    [{ ...base, screenshots: [{ image_url: "javascript:alert(1)", ts: NOW }] }, /https URL/],
  ])("rejects bad top-level input %#", (body, err) => {
    const r = parseIngest(body, NOW);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(err);
  });

  it("drops invalid events individually and keeps valid ones", () => {
    const r = parseIngest(
      {
        ...base,
        events: [
          { type: "app_usage", ts: NOW, data: { app_name: "VS Code" } },
          { type: "app_usage", ts: NOW * 1000 }, // milliseconds
          { type: "DROP TABLE", ts: NOW },
          { type: "idle", ts: NOW, data: "x" },
          "garbage",
          { type: "heartbeat", ts: NOW + 10 },
        ],
      },
      NOW,
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.events.map((e) => e.type)).toEqual(["app_usage", "heartbeat"]);
    expect(r.value.events[1].data).toEqual({});
    expect(r.value.rejected.map((x) => x.index)).toEqual([1, 2, 3, 4]);
  });

  it("caps inline screenshots per batch and size", () => {
    const small = { type: "screenshot", ts: NOW, data: { image_base64: "/9j/AAAA" } };
    const huge = { type: "screenshot", ts: NOW, data: { image_base64: "A".repeat(8 * 1024 * 1024) } };
    const events = [huge, ...new Array(INGEST_LIMITS.maxScreenshotsPerBatch + 1).fill(small)];
    const r = parseIngest({ ...base, events }, NOW);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.events).toHaveLength(INGEST_LIMITS.maxScreenshotsPerBatch);
    expect(r.value.rejected.map((x) => x.reason)).toEqual(["screenshot too large", "too many screenshots in batch"]);
  });
});

describe("safePathSegment", () => {
  it.each([
    ["LAPTOP-1", "LAPTOP-1"],
    ["a/b", "a_b"],
    ["..", "_"],
    [".", "_"],
    ["", "_"],
    ["Jane's Mac", "Jane_s_Mac"],
  ])("%j -> %j", (input, out) => expect(safePathSegment(input)).toBe(out));
});

describe("timingSafeEqual", () => {
  it("compares correctly", () => {
    expect(timingSafeEqual("abc", "abc")).toBe(true);
    expect(timingSafeEqual("abc", "abd")).toBe(false);
    expect(timingSafeEqual("abc", "abcd")).toBe(false);
    expect(timingSafeEqual("", "")).toBe(true);
  });
});

describe("agent keys", () => {
  it("generates distinct high-entropy keys with a stable prefix", () => {
    const a = generateAgentKey();
    const b = generateAgentKey();
    expect(a).not.toBe(b);
    expect(a).toMatch(/^msk_[A-Za-z0-9_-]{43}$/);
    expect(agentKeyDisplayPrefix(a)).toBe(a.slice(0, 12));
  });

  it("client and server hash identically", async () => {
    const key = generateAgentKey();
    const h = await clientSha(key);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(await serverSha(key)).toBe(h);
  });

  it("hashes without crypto.subtle, which browsers remove on http:// pages", async () => {
    vi.stubGlobal("crypto", { getRandomValues: (b: Uint8Array) => b.fill(7) });
    try {
      expect(crypto.subtle).toBeUndefined();
      // Every length around the 64-byte block boundaries, plus non-ASCII text.
      for (const s of ["", "abc", generateAgentKey(), "شركة €😀", ...Array.from({ length: 200 }, (_, n) => "x".repeat(n))]) {
        expect(await clientSha(s)).toBe(createHash("sha256").update(s, "utf8").digest("hex"));
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("toStoragePath", () => {
  it.each([
    ["company/dev/1.jpg", "company/dev/1.jpg"],
    ["https://x.supabase.co/storage/v1/object/public/screenshots/dev/1.jpg", "dev/1.jpg"],
    ["https://x.supabase.co/storage/v1/object/sign/screenshots/dev/1.jpg?token=abc", "dev/1.jpg"],
    ["https://x.supabase.co/storage/v1/object/public/screenshots/a%2Fb.jpg", "a/b.jpg"],
    ["https://x.supabase.co/storage/v1/object/public/screenshots/%E0%A4%A", null],
    ["https://cdn.example.com/1.jpg", null],
    ["../etc/passwd", null],
    ["", null],
    [null, null],
  ])("%j -> %j", (input, out) => expect(toStoragePath(input)).toBe(out));
});

describe("withSignedScreenshotUrls", () => {
  beforeEach(() => createSignedUrls.mockReset());

  it("signs bucket paths, keeps external https, blanks the rest", async () => {
    createSignedUrls.mockResolvedValue({
      data: [{ path: "c/d/1.jpg", signedUrl: "https://signed/1", error: null }],
      error: null,
    });
    const out = await withSignedScreenshotUrls([
      { id: 1, image_url: "c/d/1.jpg" },
      { id: 2, image_url: "https://cdn.example.com/2.jpg" },
      { id: 3, image_url: "javascript:alert(1)" },
    ]);
    expect(createSignedUrls).toHaveBeenCalledWith(["c/d/1.jpg"], 3600);
    expect(out.map((r) => r.image_url)).toEqual(["https://signed/1", "https://cdn.example.com/2.jpg", ""]);
  });

  it("propagates signing errors", async () => {
    createSignedUrls.mockResolvedValue({ data: null, error: { message: "denied" } });
    await expect(withSignedScreenshotUrls([{ image_url: "c/1.jpg" }])).rejects.toThrow(/denied/);
  });

  it("skips the network for empty input", async () => {
    expect(await withSignedScreenshotUrls([])).toEqual([]);
    expect(createSignedUrls).not.toHaveBeenCalled();
  });
});
