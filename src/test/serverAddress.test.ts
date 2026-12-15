import { describe, expect, it } from "vitest";
import { addressCommands, addressFindings, addressStatus, bareHost, hostOfUrl, isIpLiteral, validServerName } from "@/lib/serverAddress";

const name = { site_url: "http://gomgom.local:3080", api_external_url: "http://gomgom.local:8000" };
const ip = { site_url: "http://192.168.100.7:3080", api_external_url: "http://192.168.100.7:8000" };
const seen = "2026-12-06T10:00:00Z";

describe("server address helpers", () => {
  it("tells IP addresses from names", () => {
    expect(isIpLiteral("192.168.8.137:8000")).toBe(true);
    expect(isIpLiteral("[fe80::1]:8000")).toBe(true);
    expect(isIpLiteral("gomgom.local:8000")).toBe(false);
    expect(isIpLiteral("999.1.1.1")).toBe(false);
    expect(bareHost("GomGom.local:8000")).toBe("gomgom.local");
    expect(hostOfUrl("http://GomGom.local:8000/")).toBe("gomgom.local:8000");
    expect(hostOfUrl("not a url")).toBeNull();
  });

  it("flags an IP agent address and agents on an old address", () => {
    const f = addressFindings(ip, [{ host: "192.168.100.7:8000", agents: 1, last_seen: seen }, { host: "172.20.8.225:8000", agents: 2, last_seen: seen }]);
    expect(f.map((x) => x.tone)).toEqual(["attention", "problem"]);
    expect(f[1].text).toBe("2 agents send to 172.20.8.225:8000, not to 192.168.100.7:8000.");
    expect(addressStatus(ip, [{ host: "172.20.8.225:8000", agents: 2, last_seen: seen }])).toEqual({ tone: "problem", text: "1 agent address mismatch" });
  });

  it("is calm when every agent uses a stable name", () => {
    const agents = [{ host: "gomgom.local:8000", agents: 3, last_seen: seen }];
    expect(addressFindings(name, agents)).toEqual([{ tone: "ok", text: "All agents use gomgom.local:8000." }]);
    expect(addressStatus(name, agents)).toEqual({ tone: "ok", text: "Agents use gomgom.local:8000" });
  });

  it("explains agents that have not reported yet, and a missing setting", () => {
    expect(addressStatus(name, [{ host: null, agents: 2, last_seen: null }])).toEqual({ tone: "info", text: "Waiting for agents to report" });
    expect(addressStatus({ site_url: null, api_external_url: null }, [])).toEqual({ tone: "problem", text: "Agent address not set" });
    expect(addressStatus(ip, [])).toEqual({ tone: "attention", text: "Agent address is an IP that can change" });
  });

  it("validates names and builds the commands", () => {
    expect(validServerName("GomGom.local")).toBe(true);
    expect(validServerName("monitor.example.com")).toBe(true);
    for (const bad of ["", "gom gom.local", "-bad.local", "a;rm -rf /", "x".repeat(254)]) expect(validServerName(bad)).toBe(false);
    const c = addressCommands("GomGom.local", 3080, 8000);
    expect(c.agentUrl).toBe("http://gomgom.local:8000");
    expect(c.server).toContain("./scripts/set-address.sh --site http://gomgom.local:3080 --api http://gomgom.local:8000");
    expect(addressCommands("monitor.example.com", 80, 80).consoleUrl).toBe("http://monitor.example.com");
  });
});
