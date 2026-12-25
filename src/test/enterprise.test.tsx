import { Monitor } from "lucide-react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildNav } from "@/enterprise/layout/nav";
import { chartScale, matchCommands, sortRows } from "@/enterprise/helpers";
import { ago, errorMessage, isoMs, severityRank } from "@/enterprise/format";
import { applyUiVersionFromUrl, getUiVersion, setUiVersion, UI_VERSION_KEY, useUiVersion } from "@/enterprise/uiVersion";
import { ALERT_CHUNK, updateAlerts } from "@/enterprise/data/alerts";
import { DataTable } from "@/enterprise/components/DataTable";
import { SeverityTag } from "@/enterprise/components/display";

type Reply = { data: { id: string }[] | null; error: { message: string } | null };
const db = vi.hoisted(() => ({ calls: [] as { ids: string[]; resolved: boolean; onlyIf: boolean }[], reply: (_ids: string[]): unknown => null }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => ({
      update: ({ resolved }: { resolved: boolean }) => ({
        in: (_c: string, ids: string[]) => ({
          eq: (_k: string, onlyIf: boolean) => ({ select: async () => { db.calls.push({ ids, resolved, onlyIf }); return db.reply(ids); } }),
        }),
      }),
    }),
  },
}));

describe("version switch", () => {
  beforeEach(() => { act(() => setUiVersion("current")); localStorage.clear(); window.history.replaceState(null, "", "/"); });

  it("is off by default and ignores unknown values", () => {
    expect(getUiVersion()).toBe("current");
    window.history.replaceState(null, "", "/alerts?ui=nonsense");
    applyUiVersionFromUrl();
    expect(getUiVersion()).toBe("current");
    expect(window.location.search).toBe("");
  });
  it("turns on from the address, remembers it, and keeps the rest of the address", () => {
    window.history.replaceState(null, "", "/alerts?ui=enterprise&alert=7#x");
    applyUiVersionFromUrl();
    expect(getUiVersion()).toBe("enterprise");
    expect(localStorage.getItem(UI_VERSION_KEY)).toBe("enterprise");
    expect(window.location.pathname + window.location.search + window.location.hash).toBe("/alerts?alert=7#x");
  });
  it("updates what is on screen, also from another tab", () => {
    const Probe = () => <p>{useUiVersion()}</p>;
    render(<Probe />);
    act(() => setUiVersion("enterprise"));
    expect(screen.getByText("enterprise")).toBeInTheDocument();
    localStorage.setItem(UI_VERSION_KEY, "current");
    act(() => { window.dispatchEvent(new StorageEvent("storage", { key: UI_VERSION_KEY })); });
    expect(screen.getByText("current")).toBeInTheDocument();
  });
});

describe("navigation follows role and plan", () => {
  const pro = { isValid: true, plan: "enterprise" };
  const urls = (roles: string[], license: Parameters<typeof buildNav>[1], mine = false) => buildNav(roles, license, mine).flatMap((s) => s.items.map((i) => i.url));

  it("gives settings to admins only", () => {
    expect(urls(["admin"], pro)).toEqual(expect.arrayContaining(["/", "/devices", "/alerts", "/admin", "/users"]));
    expect(urls(["manager"], pro)).toEqual(expect.arrayContaining(["/devices", "/admin/evidence"]));
    expect(urls(["manager"], pro)).not.toContain("/admin");
  });
  it("shows no monitoring pages to auditors, employees or accounts without a role", () => {
    expect(urls(["auditor"], pro)).toEqual(["/admin/audit", "/admin/policies", "/admin/system-status"]);
    expect(urls(["employee"], pro)).toEqual(["/me"]);
    expect(urls([], pro)).toEqual(["/me"]);
  });
  it("hides plan features without a valid licence, and never lists a page twice", () => {
    expect(urls(["admin"], null)).toEqual(["/admin"]);
    expect(urls(["admin"], { isValid: false, plan: "enterprise" })).not.toContain("/devices");
    const both = urls(["manager", "auditor"], pro, true);
    expect(new Set(both).size).toBe(both.length);
  });
});

describe("updateAlerts", () => {
  beforeEach(() => { db.calls = []; db.reply = (ids): Reply => ({ data: ids.map((id) => ({ id })), error: null }); });

  it("sends large selections in parts, once per alert, only for rows still in the other state", async () => {
    const ids = Array.from({ length: ALERT_CHUNK + 1 }, (_, i) => `a${i}`);
    const r = await updateAlerts([...ids, "a0"], true);
    expect(db.calls.map((c) => c.ids.length)).toEqual([ALERT_CHUNK, 1]);
    expect(db.calls.every((c) => c.resolved && !c.onlyIf)).toBe(true);
    expect(r).toMatchObject({ requested: ALERT_CHUNK + 1, error: null });
    expect(r.changed).toHaveLength(ALERT_CHUNK + 1);
  });
  it("reports rows the database skipped", async () => {
    db.reply = (): Reply => ({ data: [{ id: "a" }], error: null });
    expect(await updateAlerts(["a", "b"], true)).toEqual({ changed: ["a"], requested: 2, error: null });
  });
  it("stops at a failure and keeps what was done", async () => {
    const ids = Array.from({ length: ALERT_CHUNK * 3 }, (_, i) => `a${i}`);
    db.reply = (part): Reply => (db.calls.length === 2 ? { data: null, error: { message: "refused" } } : { data: part.map((id) => ({ id })), error: null });
    const r = await updateAlerts(ids, true);
    expect(db.calls).toHaveLength(2);
    expect(r.changed).toHaveLength(ALERT_CHUNK);
    expect(errorMessage(r.error)).toBe("refused");
  });
  it("does nothing for an empty selection", async () => {
    expect(await updateAlerts([], true)).toEqual({ changed: [], requested: 0, error: null });
    expect(db.calls).toHaveLength(0);
  });
});

describe("helpers", () => {
  it("formats ages and never invents a time", () => {
    const now = 1_800_000_000_000;
    expect([now, now - 59_000, now - 60_000, now - 3_600_000, now - 86_400_000, now + 5_000].map((t) => ago(t, now)))
      .toEqual(["Just now", "Just now", "1 min ago", "1 h ago", "1 d ago", "Just now"]);
    expect([null, 0, NaN].map((t) => ago(t, now))).toEqual(["Never", "Never", "Never"]);
    expect([null, "", "garbage"].map(isoMs)).toEqual([null, null, null]);
  });
  it("sorts unknown severities last and shows them as Unknown", () => {
    expect(["weird", "low", "critical"].sort((a, b) => severityRank(a) - severityRank(b))).toEqual(["critical", "low", "weird"]);
    render(<SeverityTag severity="constructor" />);
    expect(screen.getByText("Unknown")).toBeInTheDocument();
  });
  it("sorts text naturally without changing the source", () => {
    const rows = ["PC-10", "PC-2"];
    expect(sortRows(rows, (r) => r, "asc")).toEqual(["PC-2", "PC-10"]);
    expect(rows).toEqual(["PC-10", "PC-2"]);
  });
  it("keeps every value under the top of the axis", () => {
    for (const max of [0, 1, 59, 3600, 7199, 7200, 100_000]) {
      const s = chartScale(max);
      expect(s.top).toBeGreaterThanOrEqual(max);
      expect(s.top).toBe(s.step * 4);
      expect(s.step).toBeGreaterThan(0);
    }
  });
  it("finds commands by every word", () => {
    const items = [{ id: "1", label: "FIN-01", hint: "Dana", icon: Monitor, to: "/" }, { id: "2", label: "ENG-01", hint: "Dana", icon: Monitor, to: "/" }];
    expect(matchCommands(items, " dana fin ").map((c) => c.id)).toEqual(["1"]);
    expect(matchCommands(items, "zzz")).toEqual([]);
  });
});

describe("DataTable", () => {
  const rows = [{ id: "a", n: 2 }, { id: "b", n: 10 }];
  const table = (selected = new Set<string>()) => {
    const onOpen = vi.fn(), onSelected = vi.fn();
    render(<DataTable caption="Things" rows={rows} rowId={(r) => r.id} rowLabel={(r) => r.id} onOpen={onOpen} selected={selected} onSelected={onSelected}
      initialSort={{ key: "n", dir: "asc" }} columns={[{ key: "id", label: "Name", render: (r) => r.id }, { key: "n", label: "Number", sortValue: (r) => r.n, render: (r) => r.n }]} />);
    return { onOpen, onSelected };
  };
  const firstName = () => within(screen.getAllByRole("row")[1]).getAllByRole("cell")[1].textContent;

  it("sorts by number and says so", () => {
    table();
    expect(firstName()).toBe("a");
    fireEvent.click(screen.getByRole("button", { name: "Number" }));
    expect(firstName()).toBe("b");
    expect(screen.getByRole("columnheader", { name: "Number" })).toHaveAttribute("aria-sort", "descending");
  });
  it("opens a row from a real button, and a checkbox only selects", () => {
    const { onOpen, onSelected } = table();
    fireEvent.click(screen.getByRole("checkbox", { name: "Select a" }));
    expect(onSelected).toHaveBeenCalledWith(new Set(["a"]));
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "a" }));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });
  it("selects all, and shows a partial selection", () => {
    const { onSelected } = table(new Set(["a"]));
    const all = screen.getByRole<HTMLInputElement>("checkbox", { name: "Select all rows" });
    expect(all.indeterminate).toBe(true);
    fireEvent.click(all);
    expect(onSelected).toHaveBeenCalledWith(new Set(["a", "b"]));
  });
});
