import { describe, it, expect } from "vitest";
import { lazy } from "react";
import { dedupeByUrl, MONITORING_NAV_SECTIONS, navItemAllowed } from "@/components/layout/navConfig";
import { allowedViews, resolveView, type PageView } from "@/lib/pageViews";

const allItems = MONITORING_NAV_SECTIONS.flatMap((s) => s.items);
const starter = { isValid: true, plan: "starter" };
const pro = { isValid: true, plan: "pro" };

describe("monitoring navigation", () => {
  it("lists every destination once", () => {
    const urls = allItems.map((i) => i.url);
    expect(new Set(urls).size).toBe(urls.length);
    const titles = allItems.map((i) => i.title);
    expect(new Set(titles).size).toBe(titles.length);
  });

  it("no longer links the retired duplicate pages", () => {
    const urls = allItems.map((i) => i.url);
    expect(urls).not.toContain("/app-monitoring");
    expect(urls).not.toContain("/productivity");
    expect(allItems.map((i) => i.title)).not.toEqual(expect.arrayContaining(["APPs & Web Monitoring", "Productivity (classic)"]));
  });

  it("the dashboard is the home page; the old device overview is a separate classic entry", () => {
    const urls = allItems.map((i) => i.url);
    expect(urls).not.toContain("/workforce");
    expect(allItems.find((i) => i.url === "/")?.title).toBe("Dashboard");
    expect(allItems.find((i) => i.url === "/overview")?.title).toBe("Overview (classic)");
  });

  it("keeps Storage Monitoring as its own destination", () => {
    expect(allItems.find((i) => i.url === "/storage-monitoring")?.title).toBe("Storage Monitoring");
  });

  it("shows Apps & Websites on Starter (live view) and Pro (both views)", () => {
    const aw = allItems.find((i) => i.url === "/apps-websites");
    expect(aw && navItemAllowed(aw, starter)).toBe(true);
    expect(aw && navItemAllowed(aw, pro)).toBe(true);
    expect(aw && navItemAllowed(aw, { isValid: false, plan: "pro" })).toBe(false);
    expect(aw && navItemAllowed(aw, null)).toBe(false);
  });

  it("hides Pro-only items on Starter", () => {
    const pa = allItems.find((i) => i.url === "/productivity-analysis");
    expect(pa && navItemAllowed(pa, starter)).toBe(false);
    expect(pa && navItemAllowed(pa, pro)).toBe(true);
  });

  it("dedupes across sections with a shared set", () => {
    const seen = new Set<string>();
    expect(dedupeByUrl([{ url: "/a" }, { url: "/b" }, { url: "/a" }], seen)).toEqual([{ url: "/a" }, { url: "/b" }]);
    expect(dedupeByUrl([{ url: "/b" }, { url: "/c" }], seen)).toEqual([{ url: "/c" }]);
  });
});

describe("tabbed page views", () => {
  const Dummy = lazy(async () => ({ default: () => null }));
  const views: PageView[] = [
    { value: "usage", label: "Usage", description: "", feature: "Productivity Analytics", component: Dummy },
    { value: "live", label: "Live", description: "", feature: "App & Web Monitoring", component: Dummy },
  ];

  it("filters views by plan", () => {
    expect(allowedViews(views, pro).map((v) => v.value)).toEqual(["usage", "live"]);
    expect(allowedViews(views, starter).map((v) => v.value)).toEqual(["live"]);
    expect(allowedViews(views, null)).toEqual([]);
  });

  it("honours ?view= when allowed and falls back otherwise", () => {
    expect(resolveView("live", allowedViews(views, pro))?.value).toBe("live");
    expect(resolveView(null, allowedViews(views, pro))?.value).toBe("usage");
    expect(resolveView("bogus", allowedViews(views, pro))?.value).toBe("usage");
    // Starter user following an old /apps-websites link lands on the view they have.
    expect(resolveView("usage", allowedViews(views, starter))?.value).toBe("live");
    expect(resolveView("usage", [])).toBeNull();
  });
});
