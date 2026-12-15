import { describe, expect, it } from "vitest";
import { aiBreakdown, barPercent, RANK_MIN_ACTIVE_SECONDS, rankShares, topUsage, type Dashboard } from "@/lib/analytics";

const row = (name: string, active: number, productive: number, unproductive: number, prev?: [number, number, number]) => ({
  employee_id: null, department_id: null, unbound: false, name, active, productive, unproductive,
  previous_active: prev?.[0] ?? 0, previous_productive: prev?.[1] ?? 0, previous_unproductive: prev?.[2] ?? 0,
  neutral: 0, idle: 0, previous_neutral: 0, previous_idle: 0,
});
const label = (r: { name: string }) => ({ key: r.name, name: r.name, sub: "" });

describe("rankShares", () => {
  const rows = [
    row("A", 3600, 2880, 0, [3600, 2520, 0]),   // 80%, was 70%
    row("B", 7200, 6480, 360, [7200, 6480, 0]), // 90%, unchanged; 5% unproductive (was 0)
    row("C", 600, 600, 0),                       // too little activity to rank
    row("D", 3600, 1800, 1800),                  // 50%, no previous period
  ];
  it("ranks by productive share with the change in points", () => {
    expect(rankShares(rows, "productive", label).map((r) => [r.name, r.share, r.deltaPt])).toEqual([["B", 90, 0], ["A", 80, 10], ["D", 50, null]]);
  });
  it("ranks by unproductive share, leaving out rows under the minimum", () => {
    const r = rankShares(rows, "unproductive", label);
    expect(r.map((x) => x.name)).toEqual(["D", "B", "A"]);
    expect(r[1]).toMatchObject({ share: 5, deltaPt: 5 });
    expect(rankShares([row("X", RANK_MIN_ACTIVE_SECONDS - 1, 1, 0)], "productive", label)).toEqual([]);
  });
  it("limits the list", () => {
    expect(rankShares(rows, "productive", label, 1)).toHaveLength(1);
    expect(rankShares(rows, "productive", label, 0)).toEqual([]);
  });
});

const usage: Pick<Dashboard, "apps" | "websites"> = {
  apps: [
    { name: "excel", rating: "productive", category: "office", active: 600, previous_active: 300 },
    { name: "claude", rating: "productive", category: "ai_platforms", active: 200, previous_active: 0 },
  ],
  websites: [
    { name: "chatgpt.com", rating: "productive", category: "ai_platforms", active: 600, previous_active: 600 },
    { name: "youtube.com", rating: "neutral", category: "entertainment", active: 900, previous_active: 0 },
  ],
};

describe("topUsage and aiBreakdown", () => {
  it("merges apps and websites, most used first, with change", () => {
    const t = topUsage(usage, 3);
    expect(t.map((x) => [x.name, x.kind])).toEqual([["youtube.com", "Website"], ["chatgpt.com", "Website"], ["excel", "App"]]);
    expect(t[2].change).toBe(100);
  });
  it("splits AI time by tool", () => {
    expect(aiBreakdown(usage, 800)).toEqual([{ name: "chatgpt.com", share: 75 }, { name: "claude", share: 25 }]);
    expect(aiBreakdown(usage, 0)).toEqual([]);
  });
  it("bar widths are clamped percentages", () => {
    expect(barPercent(50, 200)).toBe(25);
    expect(barPercent(300, 200)).toBe(100);
    expect(barPercent(5, 0)).toBe(0);
    expect(barPercent(-1, 10)).toBe(0);
  });
});
