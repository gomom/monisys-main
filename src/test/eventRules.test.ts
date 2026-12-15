import { describe, expect, it } from "vitest";
import { buildParams, describeEvent, parseRecipients, RULE_TYPES, ruleSummary, ruleType } from "@/lib/eventRules";

describe("rule catalogue", () => {
  it("has the 14 server-side types, each with defaults for its fields", () => {
    expect(RULE_TYPES).toHaveLength(14);
    for (const t of RULE_TYPES) for (const f of t.fields) expect(t.defaults, `${t.type}.${f}`).toHaveProperty(f);
  });
});

describe("buildParams (mirrors the database check)", () => {
  it("builds valid params", () => {
    expect(buildParams("late_start", { min_minutes: "0" })).toEqual({ params: { min_minutes: 0 } });
    expect(buildParams("absence", {})).toEqual({ params: {} });
    expect(buildParams("category_hour", { category: "social_media", min_minutes: "20" })).toEqual({ params: { category: "social_media", min_minutes: 20 } });
    expect(buildParams("site_visit", { domain: "https://www.YouTube.com/watch?v=1" })).toEqual({ params: { domain: "youtube.com" } });
  });
  it("rejects out-of-range or malformed values", () => {
    expect(buildParams("unproductive_hour", { min_minutes: "90" })).toHaveProperty("error");
    expect(buildParams("inactivity", { min_minutes: "2" })).toHaveProperty("error");
    expect(buildParams("overtime", { min_minutes: "1.5" })).toHaveProperty("error");
    expect(buildParams("category_day", { category: "", min_minutes: "10" })).toHaveProperty("error");
    expect(buildParams("site_visit", { domain: "not a domain" })).toHaveProperty("error");
    expect(buildParams("title_keyword", { keyword: "x" })).toHaveProperty("error");
    expect(buildParams("nope", {})).toHaveProperty("error");
  });
});

describe("summaries", () => {
  it("summarises rules and events", () => {
    expect(ruleSummary("category_day", { category: "ai_platforms", min_minutes: 20 })).toBe("ai_platforms ≥ 20 min / day");
    expect(ruleSummary("absence", {})).toBe("absent on a workday");
    expect(describeEvent("inactivity", { minutes: 40 })).toBe("Inactive for 40 min");
    expect(ruleType("site_visit")?.period).toBe("hour");
  });
});

describe("parseRecipients", () => {
  it("splits, lowercases and de-duplicates", () => {
    expect(parseRecipients("HR@x.com, hr@x.com; ops@y.org\nboss@z.io")).toEqual({ emails: ["hr@x.com", "ops@y.org", "boss@z.io"] });
    expect(parseRecipients("")).toEqual({ emails: [] });
  });
  it("rejects bad or too many addresses", () => {
    expect(parseRecipients("nope")).toHaveProperty("error");
    expect(parseRecipients([...Array(21)].map((_, i) => `a${i}@x.com`).join(","))).toHaveProperty("error");
  });
});
