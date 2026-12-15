/**
 * Settings Phase 3 (tasks/settings-phase3.md): is the server reachable at a stable address, and do
 * agents use it? Pure helpers for the Server address page and its Settings card.
 */
export interface AgentsByHost { host: string | null; agents: number; last_seen: string | null }
export interface ServerInfo { site_url: string | null; api_external_url: string | null }

const IPV4 = /^(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

/** Host part without the port, lower-case; brackets kept off IPv6. */
export function bareHost(hostWithPort: string): string {
  const h = hostWithPort.trim().toLowerCase();
  if (h.startsWith("[")) return h.slice(1, h.indexOf("]"));
  return h.replace(/:\d+$/, "");
}

/** True for an IPv4 or IPv6 literal: these change when the network hands out a new address. */
export function isIpLiteral(host: string): boolean {
  const h = bareHost(host);
  return IPV4.test(h) || (h.includes(":") && /^[0-9a-f:.]+$/.test(h));
}

export function hostOfUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try { return new URL(url).host.toLowerCase(); } catch { return null; }
}

export type FindingTone = "ok" | "attention" | "problem" | "info";
export interface Finding { tone: FindingTone; text: string }

/** What is wrong (or fine) with the server address, most serious first. */
export function addressFindings(server: ServerInfo | null, agents: readonly AgentsByHost[]): Finding[] {
  const out: Finding[] = [];
  const configured = hostOfUrl(server?.api_external_url);
  if (!configured) {
    out.push({ tone: "problem", text: "The agent address (API_EXTERNAL_URL) is not set on the server." });
  } else if (isIpLiteral(configured)) {
    out.push({ tone: "attention", text: `Agents are told to use ${configured}, an IP address. It breaks whenever the network hands this server a new address.` });
  }
  const reported = agents.filter((a) => a.host);
  const elsewhere = configured ? reported.filter((a) => bareHost(a.host as string) !== bareHost(configured)) : [];
  for (const a of elsewhere) {
    out.push({ tone: "problem", text: `${a.agents} ${a.agents === 1 ? "agent sends" : "agents send"} to ${a.host}, not to ${configured}.` });
  }
  const unknown = agents.filter((a) => !a.host).reduce((n, a) => n + a.agents, 0);
  if (unknown > 0) out.push({ tone: "info", text: `${unknown} ${unknown === 1 ? "agent has" : "agents have"} not reported since this check was added; their address shows after their next upload.` });
  if (out.length === 0) {
    out.push({ tone: "ok", text: reported.length ? `All agents use ${configured}.` : `Agents are told to use ${configured}.` });
  }
  return out;
}

/** One-line status for the Settings card. */
export function addressStatus(server: ServerInfo | null, agents: readonly AgentsByHost[]): { tone: FindingTone; text: string } {
  const f = addressFindings(server, agents);
  const order: FindingTone[] = ["problem", "attention", "info", "ok"];
  const worst = [...f].sort((a, b) => order.indexOf(a.tone) - order.indexOf(b.tone))[0];
  if (worst.tone === "problem") {
    const n = f.filter((x) => x.tone === "problem").length;
    return { tone: "problem", text: hostOfUrl(server?.api_external_url) ? `${n} agent address ${n === 1 ? "mismatch" : "mismatches"}` : "Agent address not set" };
  }
  if (worst.tone === "attention") return { tone: "attention", text: "Agent address is an IP that can change" };
  if (worst.tone === "info") return { tone: "info", text: "Waiting for agents to report" };
  return { tone: "ok", text: `Agents use ${hostOfUrl(server?.api_external_url)}` };
}

/** A host name an admin may type: letters, digits, dots and dashes (e.g. gomgom.local). */
export function validServerName(name: string): boolean {
  return /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,62})(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,62}))*$/.test(name.trim());
}

/** The commands to move this deployment and its agents to `name`. */
export function addressCommands(name: string, webPort: number, apiPort: number): { server: string; agent: string; agentUrl: string; consoleUrl: string } {
  const n = name.trim().toLowerCase();
  const consoleUrl = `http://${n}${webPort === 80 ? "" : `:${webPort}`}`;
  const agentUrl = `http://${n}${apiPort === 80 ? "" : `:${apiPort}`}`;
  return {
    consoleUrl,
    agentUrl,
    server: `cd /path/to/monisys/deploy && ./scripts/set-address.sh --site ${consoleUrl} --api ${agentUrl}`,
    agent: `monisys-agent --configure --server-url ${agentUrl} --api-key <this agent's key>`,
  };
}
