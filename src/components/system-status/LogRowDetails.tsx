import { useQuery } from "@tanstack/react-query";
import { Bug, Copy, Link2, Clock } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { copyText } from "@/lib/clipboard";
import { clockSkewMs, hasClockSkew, type LogRow } from "@/lib/system-logs";
import { formatDuration, formatInZone } from "@/lib/time-zone";

const errMsg = (e: unknown) => (e instanceof Error ? e.message : "Request failed");

async function copy(label: string, text: string) {
  try {
    await copyText(text);
    toast.success(`${label} copied`);
  } catch (e) {
    toast.error(`Could not copy: ${errMsg(e)}`);
  }
}

/**
 * Everything about one entry: full message, stack, context and where it came from, with shortcuts to
 * the entries around it. Text from logs is shown as text only (never as HTML).
 */
export function LogRowDetails({ row, tz, canSetDebug, onCorrelation, onAround }: {
  row: LogRow;
  tz: string;
  canSetDebug: boolean;
  onCorrelation: (id: string) => void;
  onAround: (row: LogRow) => void;
}) {
  const setDebug = async () => {
    if (!row.device_id) return;
    const { error } = await supabase.rpc("set_device_log_level", { _device_id: row.device_id, _level: "debug", _minutes: 60 });
    if (error) return void toast.error(error.message);
    toast.success(`Debug logging on for ${row.device_id} for 1 hour (applies at its next check-in, within about a minute)`);
  };
  // Who it happened to (web console rows): name from profiles when this account may read it.
  const actorQ = useQuery({
    queryKey: ["log-actor", row.actor_id], enabled: !!row.actor_id, staleTime: 10 * 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.from("profiles").select("username, email").eq("user_id", row.actor_id as string).maybeSingle();
      if (error) throw error;
      return data;
    },
  });
  const skew = clockSkewMs(row);
  const contextText = Object.keys(row.context).length > 0 ? JSON.stringify(row.context, null, 2) : null;

  return (
    <div className="space-y-3 p-3 text-sm">
      <div className="flex flex-wrap gap-2">
        {row.correlation_id ? (
          <Button size="sm" variant="outline" onClick={() => onCorrelation(row.correlation_id as string)}>
            <Link2 className="h-3 w-3" /> Same request (correlation ID)
          </Button>
        ) : null}
        {row.device_id ? (
          <Button size="sm" variant="outline" onClick={() => onAround(row)}>
            <Clock className="h-3 w-3" /> ±5 min on this device
          </Button>
        ) : null}
        {row.device_id && row.source === "agent" && canSetDebug ? (
          <Button size="sm" variant="outline" onClick={() => void setDebug()} title="Back to normal automatically after 1 hour">
            <Bug className="h-3 w-3" /> Debug logging for this device (1 h)
          </Button>
        ) : null}
      </div>

      <dl className="grid gap-x-4 gap-y-1 text-xs sm:grid-cols-[max-content_1fr]">
        <dt className="text-muted-foreground">Happened ({tz})</dt>
        <dd className="tabular-nums">{formatInZone(row.occurred_at, tz)}.{String(new Date(row.occurred_at).getMilliseconds()).padStart(3, "0")}</dd>
        <dt className="text-muted-foreground">Received</dt>
        <dd className="tabular-nums">
          {formatInZone(row.received_at, tz)}
          {hasClockSkew(row) ? <span className="ml-2 text-warning">device clock is {formatDuration(Math.abs(skew) / 1000)} {skew > 0 ? "behind" : "ahead"}</span> : null}
        </dd>
        {row.repeat_count > 1 ? (<><dt className="text-muted-foreground">Repeats</dt><dd>×{row.repeat_count} within a minute (merged into this entry)</dd></>) : null}
        {row.event ? (<><dt className="text-muted-foreground">Event</dt><dd className="font-mono">{row.event}</dd></>) : null}
        {row.device_id ? (<><dt className="text-muted-foreground">Device</dt><dd>{row.device_id}{row.agent_version ? `, agent ${row.agent_version}` : ""}</dd></>) : null}
        {row.actor_id ? (
          <>
            <dt className="text-muted-foreground">User</dt>
            <dd>{actorQ.data ? [actorQ.data.username, actorQ.data.email].filter(Boolean).join(" · ") : <span className="font-mono">{row.actor_id}</span>}</dd>
          </>
        ) : null}
        {typeof row.context.route === "string" ? (<><dt className="text-muted-foreground">Page</dt><dd className="font-mono">{row.context.route}</dd></>) : null}
        {row.correlation_id ? (<><dt className="text-muted-foreground">Correlation ID</dt><dd className="font-mono">{row.correlation_id}</dd></>) : null}
        {row.company_id === null ? (<><dt className="text-muted-foreground">Scope</dt><dd>Platform-wide (not tied to a company)</dd></>) : null}
      </dl>

      <section>
        <h4 className="mb-1 text-xs font-medium text-muted-foreground">Message</h4>
        <p className="whitespace-pre-wrap break-words">{row.message}</p>
      </section>

      {row.stack ? (
        <section>
          <div className="mb-1 flex items-center justify-between">
            <h4 className="text-xs font-medium text-muted-foreground">Stack trace</h4>
            <Button size="sm" variant="ghost" onClick={() => void copy("Stack trace", row.stack as string)}><Copy className="h-3 w-3" /> Copy</Button>
          </div>
          <pre className="max-h-80 overflow-auto rounded bg-muted p-2 font-mono text-xs leading-relaxed">{row.stack}</pre>
        </section>
      ) : null}

      {contextText ? (
        <section>
          <div className="mb-1 flex items-center justify-between">
            <h4 className="text-xs font-medium text-muted-foreground">Context</h4>
            <Button size="sm" variant="ghost" onClick={() => void copy("Context", contextText)}><Copy className="h-3 w-3" /> Copy</Button>
          </div>
          <pre className="max-h-60 overflow-auto rounded bg-muted p-2 font-mono text-xs">{contextText}</pre>
        </section>
      ) : null}
    </div>
  );
}
