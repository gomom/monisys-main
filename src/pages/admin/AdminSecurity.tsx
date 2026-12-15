import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { CheckCircle2, Loader2, TriangleAlert } from "lucide-react";
import { AppLayout } from "@/components/layout/AppLayout";
import { supabase } from "@/integrations/supabase/client";
import { API_URL } from "@/lib/apiUrl";
import { settingsOverviewSchema } from "@/lib/settingsRegistry";

const errMsg = (e: unknown) => (e instanceof Error ? e.message : "Request failed");

function Row({ label, ok, children }: { label: string; ok: boolean | null; children: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 py-2">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={`flex items-center gap-1.5 text-right ${ok === false ? "text-warning" : ""}`}>
        {ok === true ? <CheckCircle2 className="h-4 w-4 text-success" aria-label="OK" /> : ok === false ? <TriangleAlert className="h-4 w-4" aria-label="Needs attention" /> : null}
        {children}
      </dd>
    </div>
  );
}

/** Read-only security overview; changes happen on the server (.env) or on the linked pages. */
export default function AdminSecurity() {
  const q = useQuery({
    queryKey: ["settings-overview"],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("settings_overview");
      if (error) throw error;
      return settingsOverviewSchema.parse(data);
    },
  });
  const origin = window.location.origin;
  const https = window.location.protocol === "https:";
  const sameOrigin = API_URL === origin;
  const lic = q.data?.security.license;
  return (
    <AppLayout title="Security" subtitle="How the console is reached, license, and where access is controlled">
      <div className="max-w-3xl space-y-4">
        <section aria-label="Connection" className="rounded-xl border bg-card p-4 text-sm">
          <h2 className="mb-1 font-semibold">Connection</h2>
          <dl className="divide-y">
            <Row label="Protocol" ok={https}>{https ? "HTTPS (encrypted)" : "HTTP: passwords and screenshots travel unencrypted"}</Row>
            <Row label="Console address" ok={null}><code>{origin}</code></Row>
            <Row label="API" ok={null}>{sameOrigin ? "Same address as the console (proxied to the gateway)" : <code>{API_URL}</code>}</Row>
          </dl>
          {!https ? (
            <div className="mt-3 space-y-2 text-muted-foreground">
              <p>To serve the console over HTTPS, point a DNS name at this host, open ports 80 and 443, set in <code className="rounded bg-muted px-1">deploy/.env</code>:</p>
              <pre className="overflow-x-auto rounded-lg bg-muted p-3 text-xs text-foreground">{`WEB_DOMAIN=monitor.example.com
API_DOMAIN=api.monitor.example.com     # for agents
SITE_URL=https://monitor.example.com
API_EXTERNAL_URL=https://api.monitor.example.com
PUBLIC_BIND_ADDR=127.0.0.1`}</pre>
              <pre className="overflow-x-auto rounded-lg bg-muted p-3 text-xs text-foreground">{`docker compose -p monisys --profile tls up -d caddy
docker compose -p monisys up -d web auth gateway`}</pre>
              <p>A fixed address (DNS name or reserved IP) also keeps agents connected when the server's network changes. Details: DEPLOYMENT.md, "HTTPS".</p>
            </div>
          ) : null}
        </section>

        <section aria-label="Access" className="rounded-xl border bg-card p-4 text-sm">
          <h2 className="mb-1 font-semibold">Access</h2>
          {q.isLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : q.error ? <p role="alert" className="text-destructive">Status unavailable: {errMsg(q.error)}</p> : (
            <dl className="divide-y">
              <Row label="License" ok={lic?.valid ?? false}>{lic ? `${lic.plan ?? "—"}, ${lic.status ?? "—"}${lic.valid ? "" : " (not valid)"}` : "No license"}</Row>
              <Row label="Administrators" ok={(q.data?.security.admins ?? 0) >= 1}>{q.data?.security.admins ?? 0}</Row>
              <Row label="Enabled DLP policies" ok={null}>{q.data?.security.dlp_policies_enabled ?? 0}</Row>
            </dl>
          )}
          <ul className="mt-3 list-inside list-disc space-y-1 text-muted-foreground">
            <li>Who can see what: <Link to="/admin/role-assignments" className="underline">roles and department scope</Link>.</li>
            <li>Every sensitive action and change: <Link to="/admin/audit" className="underline">audit log</Link>, with chain verification.</li>
            <li>Plan, seats and keys: <Link to="/admin/licenses" className="underline">license</Link>.</li>
          </ul>
        </section>
      </div>
    </AppLayout>
  );
}
