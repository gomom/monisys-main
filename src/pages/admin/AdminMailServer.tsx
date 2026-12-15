import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { CheckCircle2, Loader2, TriangleAlert } from "lucide-react";
import { AppLayout } from "@/components/layout/AppLayout";
import { supabase } from "@/integrations/supabase/client";

type NotifyStatus = { smtp: { configured: boolean; from: string | null; security: string | null; problem: string | null }; webhook_allow_private: boolean };
const errMsg = (e: unknown) => (e instanceof Error ? e.message : "Request failed");

/**
 * Read-only: SMTP lives in the deployment .env (never in the database or the browser), so this page
 * shows whether it is set and how to change it. Sending is tested from a notification channel.
 */
export default function AdminMailServer() {
  const q = useQuery({
    queryKey: ["er-notify-status"],
    queryFn: async () => {
      const { data, error } = await supabase.functions.invoke("notify-status", { method: "GET" });
      if (error) throw error;
      return data as NotifyStatus;
    },
  });
  const smtp = q.data?.smtp;
  return (
    <AppLayout title="Mail server" subtitle="Outgoing email for notifications, scheduled reports and account emails">
      <div className="max-w-3xl space-y-4">
        <section aria-label="Status" className="rounded-xl border bg-card p-4">
          <h2 className="mb-3 text-sm font-semibold">Status</h2>
          {q.isLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : q.error ? (
            <p role="alert" className="text-sm text-destructive">Status unavailable: {errMsg(q.error)}</p>
          ) : smtp?.configured ? (
            <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-1 text-sm">
              <dt className="text-muted-foreground">State</dt><dd className="flex items-center gap-1.5 text-success"><CheckCircle2 className="h-4 w-4" aria-hidden />Configured</dd>
              <dt className="text-muted-foreground">Sender</dt><dd>{smtp.from}</dd>
              <dt className="text-muted-foreground">Encryption</dt><dd>{smtp.security === "tls" ? "TLS" : smtp.security === "starttls" ? "STARTTLS" : "None (credentials are refused without TLS)"}</dd>
            </dl>
          ) : (
            <p className="flex items-start gap-1.5 text-sm text-warning"><TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
              Email is not configured: {smtp?.problem ?? "unknown reason"}. Notifications and scheduled reports are queued and fail after retries until it is.</p>
          )}
        </section>

        <section aria-label="How to change it" className="space-y-2 rounded-xl border bg-card p-4 text-sm">
          <h2 className="font-semibold">How to change it</h2>
          <p className="text-muted-foreground">
            The mail server is set on the server, not here, so its password never reaches the database or the browser. On the MoniSys host, edit
            <code className="mx-1 rounded bg-muted px-1">deploy/.env</code>:
          </p>
          <pre className="overflow-x-auto rounded-lg bg-muted p-3 text-xs">{`SMTP_HOST=smtp.example.com
SMTP_PORT=587
SMTP_SECURITY=starttls        # starttls, tls (port 465) or none
SMTP_USER=monisys@example.com # leave empty for no authentication
SMTP_PASS=...
SMTP_ADMIN_EMAIL=monisys@example.com   # the sender address`}</pre>
          <p className="text-muted-foreground">Then restart the services that send mail:</p>
          <pre className="overflow-x-auto rounded-lg bg-muted p-3 text-xs">docker compose -p monisys up -d functions auth</pre>
          <p className="text-muted-foreground">
            To test it, add an email channel in <Link to="/admin/event-rules" className="underline">Events &amp; notifications</Link> and press Test; the
            delivery log there shows the result. Credentials are only sent over an encrypted connection.
          </p>
        </section>
      </div>
    </AppLayout>
  );
}
