import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/supabase/client", () => {
  const q: Record<string, unknown> = { then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(ok) };
  for (const m of ["select", "order", "eq", "gte", "in", "limit"]) q[m] = () => q;
  return { supabase: { from: () => q } };
});
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ roles: ["admin"] }) }));

import { DeviceDetailsDialog } from "@/components/devices/DeviceDetailsDialog";
import { fetchWithTimeout } from "@/lib/apiUrl";
import { isDeviceOnline } from "@/lib/deviceStatus";
import { recordServerDate, serverNow } from "@/lib/serverClock";

describe("server clock", () => {
  const start = Date.parse("2026-12-20T12:00:00.500Z");
  const http = (ms: number) => new Date(ms).toUTCString();
  afterEach(() => { vi.useRealTimers(); const t = Math.floor(Date.now() / 1000) * 1000; recordServerDate(http(t), t + 500, t + 500); });

  it("judges online by the server's time, whichever way this computer's clock is wrong", async () => {
    vi.useFakeTimers({ now: start });
    for (const skew of [4 * 60_000, -10 * 60_000]) {
      const server = start - skew;
      const answer = (async () => new Response("[]", { headers: { date: http(server) } })) as typeof fetch;
      await fetchWithTimeout(1000, answer)("http://api/rest/v1/devices");
      expect(Math.abs(serverNow() - server)).toBeLessThan(1000);
      expect(isDeviceOnline({ last_seen: new Date(server - 10_000).toISOString() })).toBe(true);
      expect(isDeviceOnline({ last_seen: new Date(server - 4 * 60_000).toISOString() })).toBe(false);
    }
  });
  it("keeps the last good estimate when an answer says nothing useful", () => {
    vi.useFakeTimers({ now: start });
    recordServerDate(http(start - 60_000), start, start);
    const before = serverNow();
    recordServerDate(null, start, start);
    recordServerDate("garbage", start, start);
    recordServerDate(http(start), start - 20_000, start);
    recordServerDate(http(start), start + 1, start);
    expect(serverNow()).toBe(before);
  });
});

describe("editing a device while the list refreshes", () => {
  const device = {
    id: "1", device_id: "PC-1", username: "old", os: null, agent_version: null, ip_address: null, status: "online",
    last_seen: "2026-12-20T12:00:00Z", company_id: null, user_id: null, created_at: "2026-01-01T00:00:00Z", department_id: null,
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const ui = (d: typeof device, open = true) => <QueryClientProvider client={client}><DeviceDetailsDialog device={d} open={open} onOpenChange={() => {}} /></QueryClientProvider>;
  const field = () => screen.getByPlaceholderText<HTMLInputElement>("Enter username");
  const edit = () => fireEvent.click(screen.getByRole("button", { name: "Edit" }));

  it("keeps what was typed, and starts over for another device or visit", () => {
    const { rerender } = render(ui(device));
    edit();
    fireEvent.change(field(), { target: { value: "new" } });
    rerender(ui({ ...device, last_seen: "2026-12-20T12:01:00Z" }));
    expect(field().value).toBe("new");

    rerender(ui({ ...device, id: "2", device_id: "PC-2", username: "other" }));
    expect(screen.queryByPlaceholderText("Enter username")).toBeNull();
    edit();
    expect(field().value).toBe("other");

    fireEvent.change(field(), { target: { value: "unsaved" } });
    rerender(ui({ ...device, id: "2", device_id: "PC-2", username: "other" }, false));
    rerender(ui({ ...device, id: "2", device_id: "PC-2", username: "other" }));
    expect(screen.queryByPlaceholderText("Enter username")).toBeNull();
  });
});
