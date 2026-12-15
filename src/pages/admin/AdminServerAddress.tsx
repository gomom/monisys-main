import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { CheckCircle2, CircleAlert, CircleHelp, Copy, Loader2, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { AppLayout } from "@/components/layout/AppLayout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { supabase } from "@/integrations/supabase/client";
import {
  addressCommands, addressFindings, bareHost, type FindingTone, hostOfUrl, isIpLiteral, type ServerInfo, validServerName,
} from "@/lib/serverAddress";
import { settingsOverviewSchema } from "@/lib/settingsRegistry";
import { cn } from "@/lib/utils";
import { copyText } from "@/lib/clipboard";

const errMsg = (e: unknown) => (e instanceof Error ? e.message : "Request failed");
const TONE: Record<FindingTone, { icon: React.ElementType; cls: string; label: string }> = {
  ok: { icon: CheckCircle2, cls: "text-success", label: "OK" },
  attention: { icon: TriangleAlert, cls: "text-warning", label: "Needs attention" },
  problem: { icon: CircleAlert, cls: "text-destructive", label: "Problem" },
  info: { icon: CircleHelp, cls: "text-muted-foreground", label: "Info" },
};
const portOf = (url: string | null | undefined, fallback: number) => {
  try { const u = new URL(url ?? ""); return Number(u.port || (u.protocol === "https:" ? 443 : 80)); } catch { return fallback; }
};

function CopyLine({ label, text }: { label: string; text: string }) {
  return (
    <div className="grid gap-1">
      <div className="text-xs font-medium text-muted-foreground">{label}</div>
      <div className="flex items-start gap-2">
        <pre className="flex-1 overflow-x-auto rounded-lg bg-muted p-3 text-xs">{text}</pre>
        <Button size="icon" variant="outline" aria-label={`Copy: ${label}`}
          onClick={() => { void copyText(text).then(() => toast.success("Copied"), () => toast.error("Copy failed")); }}>
          <Copy className="h-4 w-4" />
        </Button>
      </div>
    </div>
  );
}

/** Settings → Server address: is the server reachable at a stable address, and do agents use it? */
export default function AdminServerAddress() {
  const infoQ = useQuery({
    queryKey: ["server-info"],
    queryFn: async () => {
      const { data, error } = await supabase.functions.invoke("server-info", { method: "GET" });
      if (error) throw error;
      return data as ServerInfo;
    },
  });
  const overviewQ = useQuery({
    queryKey: ["settings-overview"],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("settings_overview");
      if (error) throw error;
      return settingsOverviewSchema.parse(data);
    },
  });
  const server = infoQ.data ?? null;
  const agents = useMemo(() => overviewQ.data?.address.agents_by_host ?? [], [overviewQ.data]);
  const findings = infoQ.data || infoQ.error ? addressFindings(server, agents) : [];
  const configuredApi = hostOfUrl(server?.api_external_url);
  const here = window.location.hostname;
  const [name, setName] = useState(() => (here && here !== "localhost" && !isIpLiteral(here) ? here : ""));
  const [test, setTest] = useState<{ state: "idle" | "testing" | "ok" | "fail"; detail?: string }>({ state: "idle" });
  const apiPort = portOf(server?.api_external_url, 8000);
  const webPort = portOf(server?.site_url, Number(window.location.port || 80));
  const nameOk = validServerName(name);
  const cmds = nameOk ? addressCommands(name, webPort, apiPort) : null;

  const runTest = async () => {
    if (!cmds) return;
    setTest({ state: "testing" });
    try {
      // An opaque answer means the gateway answered; a network error means unreachable from here.
      await fetch(`${cmds.agentUrl}/health`, { mode: "no-cors", cache: "no-store", signal: AbortSignal.timeout(6000) });
      setTest({ state: "ok" });
    } catch (e) {
      setTest({ state: "fail", detail: errMsg(e) });
    }
  };

  return (
    <AppLayout title="Server address" subtitle="How agents and people reach this server, and how to keep that address stable">
      <div className="max-w-4xl space-y-4">
        <section aria-label="Status" className="rounded-xl border bg-card p-4">
          <h2 className="mb-2 text-sm font-semibold">Status</h2>
          {infoQ.isLoading || overviewQ.isLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
          {infoQ.error ? <p role="alert" className="mb-2 text-sm text-destructive">Server addresses unavailable: {errMsg(infoQ.error)}</p> : null}
          {overviewQ.error ? <p role="alert" className="mb-2 text-sm text-destructive">Agent data unavailable: {errMsg(overviewQ.error)}</p> : null}
          <ul className="space-y-1.5">
            {findings.map((f) => {
              const t = TONE[f.tone];
              return <li key={f.text} className={cn("flex items-start gap-2 text-sm", t.cls)}><t.icon className="mt-0.5 h-4 w-4 shrink-0" aria-label={t.label} /><span className="text-foreground">{f.text}</span></li>;
            })}
          </ul>
        </section>

        <section aria-label="Addresses" className="rounded-xl border bg-card p-4 text-sm">
          <h2 className="mb-2 font-semibold">Addresses</h2>
          <dl className="divide-y">
            <div className="flex justify-between gap-4 py-2"><dt className="text-muted-foreground">You opened the console at</dt><dd><code>{window.location.origin}</code></dd></div>
            <div className="flex justify-between gap-4 py-2"><dt className="text-muted-foreground">Console address on the server (SITE_URL)</dt><dd><code>{server?.site_url ?? "not set"}</code></dd></div>
            <div className="flex justify-between gap-4 py-2">
              <dt className="text-muted-foreground">Agent address on the server (API_EXTERNAL_URL)</dt>
              <dd className="text-right"><code>{server?.api_external_url ?? "not set"}</code>{configuredApi && isIpLiteral(configuredApi) ? <div className="text-xs text-warning">an IP address: changes with the network</div> : null}</dd>
            </div>
          </dl>
        </section>

        <section aria-label="Where agents send their data" className="rounded-xl border bg-card p-4">
          <h2 className="text-sm font-semibold">Where agents send their data</h2>
          <p className="mb-2 text-xs text-muted-foreground">The address each agent used for its last upload. An agent stuck on an old address stops reporting until it is pointed at the new one.</p>
          <div className="overflow-x-auto">
            <Table>
              <TableHeader><TableRow><TableHead>Address used</TableHead><TableHead className="text-right">Agents</TableHead><TableHead>Last upload</TableHead><TableHead>Matches the server</TableHead></TableRow></TableHeader>
              <TableBody>
                {agents.length === 0 && <TableRow><TableCell colSpan={4} className="text-sm text-muted-foreground">No agents yet.</TableCell></TableRow>}
                {agents.map((a) => {
                  const match = a.host && configuredApi ? bareHost(a.host) === bareHost(configuredApi) : null;
                  return (
                    <TableRow key={a.host ?? "unknown"}>
                      <TableCell><code>{a.host ?? "not reported yet"}</code>{a.host && isIpLiteral(a.host) ? <span className="ml-2 text-xs text-muted-foreground">IP</span> : null}</TableCell>
                      <TableCell className="text-right tabular-nums">{a.agents}</TableCell>
                      <TableCell className="text-sm">{a.last_seen ? new Date(a.last_seen).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "never"}</TableCell>
                      <TableCell className={cn("text-sm", match === false && "text-destructive", match && "text-success")}>{match === null ? "—" : match ? "Yes" : "No: old address"}</TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        </section>

        <section aria-label="Make the address stable" className="space-y-4 rounded-xl border bg-card p-4 text-sm">
          <div>
            <h2 className="font-semibold">Make the address stable</h2>
            <p className="text-muted-foreground">Pick one, in this order of effort:</p>
            <ol className="mt-2 list-decimal space-y-1 pl-5 text-muted-foreground">
              <li><strong className="text-foreground">The server's local name</strong> (<code>&lt;server name&gt;.local</code>). It needs no router change: Linux servers with Avahi announce it, and Windows 10+, macOS and most Linux agents find it on the same network. It does not cross subnets or VPNs. On the server, <code>hostnamectl --static</code> shows the name.</li>
              <li><strong className="text-foreground">A fixed IP from the router</strong> (a "DHCP reservation" for the server's network card). After that the IP never changes; use it below like a name.</li>
              <li><strong className="text-foreground">A company DNS name</strong>, ideally with HTTPS. See <Link to="/admin/security" className="underline">Security</Link>.</li>
            </ol>
          </div>
          <div className="grid gap-1.5 sm:max-w-md">
            <Label htmlFor="srv-name">Stable name or reserved IP</Label>
            <div className="flex gap-2">
              <Input id="srv-name" value={name} onChange={(e) => { setName(e.target.value); setTest({ state: "idle" }); }} placeholder="e.g. gomgom.local" aria-invalid={!!name && !nameOk} maxLength={253} />
              <Button variant="outline" onClick={() => void runTest()} disabled={!nameOk || test.state === "testing"}>
                {test.state === "testing" ? <Loader2 className="h-4 w-4 animate-spin" /> : null} Test from this computer
              </Button>
            </div>
            {name && !nameOk ? <p className="text-xs text-destructive">Use letters, digits, dots and dashes only, e.g. gomgom.local.</p> : null}
            {test.state === "ok" ? <p className="text-xs text-success">This computer reached the server at {cmds?.agentUrl}. Agents on the same network should too.</p> : null}
            {test.state === "fail" ? <p className="text-xs text-destructive">This computer could not reach {cmds?.agentUrl} ({test.detail}). Check the name, or try the router option.</p> : null}
          </div>
          {cmds ? (
            <div className="space-y-3">
              <CopyLine label="1. On the server: set the new address (backs up .env, then restarts the services that use it)" text={cmds.server} />
              <CopyLine label="2. On each agent computer, with admin rights (or set server_url in its config file)" text={cmds.agent} />
              <p className="text-xs text-muted-foreground">
                Agent config file: Windows <code>C:\ProgramData\MoniSys\config.json</code>, macOS <code>/Library/Application Support/MoniSys/config.json</code>, Linux <code>/etc/monisys/config.json</code>.
                Then open the console at <code>{cmds.consoleUrl}</code>; this page shows each agent's new address after its next upload (about a minute).
              </p>
            </div>
          ) : null}
        </section>
      </div>
    </AppLayout>
  );
}
