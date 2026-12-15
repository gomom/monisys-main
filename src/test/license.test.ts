import { describe, it, expect } from "vitest";
import { createHash } from "node:crypto";
import {
  deviceRefusal,
  deviceUsageState,
  filterEventsByPlan,
  formatLicenseKey,
  isLicenseValid,
  isPlanFeatureEnabled,
  LICENSE_KEY_PATTERN,
  normalizeLicenseKey,
  PLAN_FEATURES,
} from "../../supabase/functions/_shared/license";
import { generateLicenseKey } from "@/lib/license-keys";
import { sha256Hex } from "@/lib/agent-keys";
import { deviceLimitNotice, parseDeviceLimit } from "@/lib/license-config";

const NOW = new Date("2026-06-01T00:00:00Z");
const PAST = "2026-05-31T23:59:59Z";
const FUTURE = "2026-06-01T00:00:01Z";

describe("isLicenseValid (mirrors public.license_is_valid)", () => {
  it.each([
    ["trial, future end", { status: "trial", expires_at: null, trial_ends_at: FUTURE }, true],
    ["trial, past end", { status: "trial", expires_at: null, trial_ends_at: PAST }, false],
    ["trial, no end", { status: "trial", expires_at: null, trial_ends_at: null }, true],
    ["trial ignores expires_at", { status: "trial", expires_at: PAST, trial_ends_at: FUTURE }, true],
    ["active, future expiry", { status: "active", expires_at: FUTURE, trial_ends_at: null }, true],
    ["active, past expiry", { status: "active", expires_at: PAST, trial_ends_at: null }, false],
    ["active, no expiry", { status: "active", expires_at: null, trial_ends_at: null }, true],
    ["active, expiry exactly now", { status: "active", expires_at: NOW.toISOString(), trial_ends_at: null }, false],
    ["active, unparseable date", { status: "active", expires_at: "not-a-date", trial_ends_at: null }, false],
    ["expired", { status: "expired", expires_at: FUTURE, trial_ends_at: null }, false],
    ["suspended", { status: "suspended", expires_at: null, trial_ends_at: null }, false],
    ["unknown status", { status: "lifetime", expires_at: null, trial_ends_at: null }, false],
  ])("%s", (_name, lic, expected) => {
    expect(isLicenseValid(lic, NOW)).toBe(expected);
  });

  it("treats missing license as invalid", () => {
    expect(isLicenseValid(null, NOW)).toBe(false);
    expect(isLicenseValid(undefined, NOW)).toBe(false);
  });
});

describe("plan features", () => {
  it("starter lacks Pro features; pro and enterprise have them", () => {
    expect(isPlanFeatureEnabled("starter", "Screenshots")).toBe(false);
    expect(isPlanFeatureEnabled("starter", "Dashboard")).toBe(true);
    expect(isPlanFeatureEnabled("pro", "USB Activity")).toBe(true);
    expect(isPlanFeatureEnabled("enterprise", "File Activity")).toBe(true);
  });

  it("unknown or missing plan has no features", () => {
    expect(isPlanFeatureEnabled("platinum", "Dashboard")).toBe(false);
    expect(isPlanFeatureEnabled(null, "Dashboard")).toBe(false);
  });

  it("enterprise is a superset of pro, pro of starter", () => {
    for (const f of PLAN_FEATURES.starter) expect(PLAN_FEATURES.pro).toContain(f);
    for (const f of PLAN_FEATURES.pro) expect(PLAN_FEATURES.enterprise).toContain(f);
  });
});

describe("filterEventsByPlan", () => {
  const events = [
    { type: "app_usage" },
    { type: "screenshot" },
    { type: "usb" },
    { type: "file" },
    { type: "usb" },
    { type: "idle" },
  ];

  it("drops Pro-only event types on starter and counts them", () => {
    const r = filterEventsByPlan(events, "starter");
    expect(r.allowed.map((e) => e.type)).toEqual(["app_usage", "idle"]);
    expect(r.skipped).toEqual({ screenshot: 1, usb: 2, file: 1 });
  });

  it("keeps everything on pro", () => {
    const r = filterEventsByPlan(events, "pro");
    expect(r.allowed).toHaveLength(events.length);
    expect(r.skipped).toEqual({});
  });

  it("drops gated types for an unknown plan (fail closed)", () => {
    expect(filterEventsByPlan(events, "bogus").allowed.map((e) => e.type)).toEqual(["app_usage", "idle"]);
  });
});

describe("license keys", () => {
  it("formats 20 random bytes as XXXXX-XXXXX-XXXXX-XXXXX without ambiguous letters", () => {
    const key = formatLicenseKey(Uint8Array.from({ length: 20 }, (_, i) => i * 13));
    expect(key).toMatch(LICENSE_KEY_PATTERN);
    expect(key).not.toMatch(/[ILOU]/);
  });

  it("maps every byte value into the alphabet (no bias, no undefined)", () => {
    for (let b = 0; b < 256; b += 20) {
      const key = formatLicenseKey(new Uint8Array(20).fill(b));
      expect(key).toMatch(LICENSE_KEY_PATTERN);
    }
  });

  it("rejects too few random bytes", () => {
    expect(() => formatLicenseKey(new Uint8Array(19))).toThrow();
  });

  it("generates distinct keys", () => {
    const keys = new Set(Array.from({ length: 50 }, generateLicenseKey));
    expect(keys.size).toBe(50);
    for (const k of keys) expect(k).toMatch(LICENSE_KEY_PATTERN);
  });

  it("normalizes like activate_license (strip whitespace, uppercase)", () => {
    expect(normalizeLicenseKey(" ab1c2-defgh\t-jk3mn-pqrst \n")).toBe("AB1C2-DEFGH-JK3MN-PQRST");
    expect(LICENSE_KEY_PATTERN.test(normalizeLicenseKey("ab1c2 defgh"))).toBe(false);
  });

  it("client hash equals sha256(convert_to(key, 'UTF8')) hex as stored by the DB", async () => {
    const key = generateLicenseKey();
    const expected = createHash("sha256").update(key, "utf8").digest("hex");
    expect(await sha256Hex(key)).toBe(expected);
  });
});

describe("devices per subscription", () => {
  it("state against the limit, exactly at the boundary", () => {
    expect(deviceUsageState(0, 3)).toBe("ok");
    expect(deviceUsageState(2, 3)).toBe("ok");
    expect(deviceUsageState(3, 3)).toBe("full");
    expect(deviceUsageState(4, 3)).toBe("over");
    expect(deviceUsageState(1, null)).toBe("unknown");
    expect(deviceUsageState(Number.NaN, 3)).toBe("unknown");
  });
  it("warns only when full or over", () => {
    expect(deviceLimitNotice(2, 3)).toBeNull();
    expect(deviceLimitNotice(0, null)).toBeNull();
    expect(deviceLimitNotice(3, 3)).toMatch(/All 3 devices/);
    expect(deviceLimitNotice(4, 2)).toMatch(/4 devices are registered.*allows 2/);
  });
  it("parses a limit: empty means the plan's, bad input is rejected", () => {
    expect(parseDeviceLimit("")).toBeNull();
    expect(parseDeviceLimit("  ")).toBeNull();
    expect(parseDeviceLimit("1")).toBe(1);
    expect(parseDeviceLimit("100000")).toBe(100000);
    for (const bad of ["0", "-1", "1.5", "100001", "abc", "1e3"]) expect(parseDeviceLimit(bad)).toBeUndefined();
  });
  it("turns the database's refusal into the agent's answer", () => {
    expect(deviceRefusal({ code: "23514", hint: "device_limit", message: "Device limit reached: ..." }))
      .toEqual({ error: "Device limit reached: ...", code: "device_limit" });
    expect(deviceRefusal({ code: "23514", hint: "license_inactive", message: "x" })?.code).toBe("license_inactive");
    expect(deviceRefusal({ code: "23514", hint: "seat_limit" })).toBeNull();
    expect(deviceRefusal({ code: "23505", hint: "device_limit" })).toBeNull();
    expect(deviceRefusal(null)).toBeNull();
  });
});
