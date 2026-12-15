import { format } from "date-fns";
import { Copy } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { ATTRIBUTION_HELP, LABELS } from "@/lib/storage-monitoring/capabilities";
import type { StorageEvent } from "@/lib/storage-monitoring/types";
import { AttributionBadge, BasisBadge, SeverityBadge } from "./badges";
import { copyText } from "@/lib/clipboard";

const OP = LABELS.operation;

function Row({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[120px_1fr] gap-2 border-b border-border/40 py-2 text-xs last:border-0">
      <dt className="text-muted-foreground">{k}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  );
}

function fmt(iso: string) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : `${format(d, "yyyy-MM-dd HH:mm:ss")} (${iso})`;
}

/** Details hold small structured metadata. Render scalars only; nested values are summarised. */
function detailValue(v: unknown): string {
  if (v === null || v === undefined) return "—";
  if (typeof v === "string") return v.length > 300 ? `${v.slice(0, 300)}…` : v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return Array.isArray(v) ? `[${v.length} items]` : "{…}";
}

export function EventDetailSheet({ event, onClose }: { event: StorageEvent | null; onClose: () => void }) {
  const copyId = async (v: string) => {
    try {
      await copyText(v);
      toast.success("Copied");
    } catch {
      toast.error("Clipboard not available");
    }
  };
  return (
    <Sheet open={!!event} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-lg">
        {event && (
          <>
            <SheetHeader>
              <SheetTitle>{OP[event.operation]} — {event.objectKind === "directory" ? "directory" : event.objectKind === "file" ? "file" : "object"}</SheetTitle>
              <SheetDescription className="break-all font-mono text-xs">{event.objectPath}</SheetDescription>
            </SheetHeader>
            <div className="mt-3 flex flex-wrap gap-1.5">
              <BasisBadge basis={event.operationBasis} />
              <AttributionBadge attribution={event.attribution} />
              {event.policyMatch && <SeverityBadge severity={event.severity} />}
            </div>
            {event.operationBasis === "inferred" && (
              <p className="mt-3 rounded-md border border-dashed border-blue-500/40 bg-blue-500/5 p-2 text-[11px]">
                {event.operation === "copy"
                  ? "Copy is inferred from correlated events (e.g. a read and a create with matching size/hash). It is not proof that a copy took place."
                  : "This operation was derived by comparing state or correlating events; it was not reported directly by the source."}
              </p>
            )}
            <dl className="mt-4">
              <Row k="Event ID">
                <span className="inline-flex items-center gap-1 font-mono">{event.id}
                  <Button variant="ghost" size="icon" className="h-6 w-6" onClick={() => copyId(event.id)} aria-label="Copy event ID"><Copy className="h-3 w-3" /></Button>
                </span>
              </Row>
              {event.traceId && <Row k="Trace ID"><span className="font-mono">{event.traceId}</span></Row>}
              <Row k="Occurred">{fmt(event.occurredAt)}</Row>
              <Row k="Received">{fmt(event.receivedAt)}</Row>
              {event.destPath && <Row k="Destination"><span className="font-mono">{event.destPath}</span></Row>}
              <Row k="Actor">
                {event.actor ?? <span className="text-muted-foreground">Unknown</span>}
                {event.actorKind !== "unknown" && <span className="text-muted-foreground"> ({event.actorKind})</span>}
                <p className="mt-1 text-[11px] text-muted-foreground">{ATTRIBUTION_HELP[event.attribution]}</p>
              </Row>
              <Row k="Source">{LABELS.source[event.eventSource]}</Row>
              <Row k="Monitored path">{event.targetName}{event.targetId === null && <span className="text-muted-foreground"> (target since removed)</span>}</Row>
              {event.deviceId && <Row k="Sensor / device"><span className="font-mono">{event.deviceId}</span></Row>}
              <Row k="Result"><span className="capitalize">{event.result}</span></Row>
              <Row k="Policy">{event.policyMatch ? (event.policyName ?? event.policyId ?? "Matched") : "No match"}</Row>
              {event.correlationId && <Row k="Correlation ID"><span className="font-mono">{event.correlationId}</span></Row>}
            </dl>
            {Object.keys(event.details).length > 0 && (
              <div className="mt-4">
                <h3 className="mb-1 text-xs font-semibold">Metadata</h3>
                <dl>
                  {Object.entries(event.details).slice(0, 30).map(([k, v]) => <Row key={k} k={k}><span className="font-mono">{detailValue(v)}</span></Row>)}
                </dl>
              </div>
            )}
            <p className="mt-4 text-[11px] text-muted-foreground">File contents are never collected or shown here.</p>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}
