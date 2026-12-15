import { useEffect, useRef, useState } from "react";
import { CheckCircle2, Clock, Loader2, XCircle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useConnectionTest, useStorageMutations } from "@/hooks/useStorageMonitoring";
import type { StorageTarget, TargetInput } from "@/lib/storage-monitoring/types";
import { displayLocation } from "@/lib/storage-monitoring/validation";
import { remediationFor } from "@/lib/storage-monitoring/health";

export function ConnectionTestPanel({ testId, stale, onResult }: { testId: string; stale?: boolean; onResult?: (ok: boolean) => void }) {
  const q = useConnectionTest(testId);
  const reported = useRef<string | null>(null);
  const status = q.data?.status;

  useEffect(() => {
    if (!status || reported.current === status) return;
    if (status === "passed" || status === "failed" || status === "expired") {
      reported.current = status;
      onResult?.(status === "passed");
      if (status === "passed") toast.success("Connection test passed");
      else if (status === "failed") toast.error("Connection test failed — see the checks");
      else toast.warning("No sensor answered the test");
    }
  }, [status, onResult]);

  if (q.error) return <p className="text-xs text-destructive" role="alert">Could not read the test result: {(q.error as Error).message}</p>;
  if (!q.data) return <p className="flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />Requesting…</p>;

  const t = q.data;
  return (
    <div className="space-y-2" aria-live="polite">
      {stale && <p className="text-[11px] text-amber-700 dark:text-amber-400">The configuration changed after this test. Run it again to validate the current settings.</p>}
      {(t.status === "pending" || t.status === "running") && (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
          {t.status === "pending" ? "Waiting for the sensor to pick up the test (it checks in about once a minute)…" : "Sensor is running checks…"}
        </p>
      )}
      {t.status === "expired" && (
        <div className="rounded-md border border-amber-500/40 bg-amber-500/5 p-2 text-xs" role="alert">
          <p className="flex items-center gap-2 font-medium"><Clock className="h-3.5 w-3.5" aria-hidden />No answer within 2 minutes</p>
          <p className="mt-1 text-muted-foreground">The assigned sensor did not pick up the test. Check that it is online, runs an agent version with storage monitoring support, and can reach the console.</p>
        </div>
      )}
      {t.status === "passed" && <p className="flex items-center gap-2 text-xs font-medium text-emerald-700 dark:text-emerald-400"><CheckCircle2 className="h-3.5 w-3.5" aria-hidden />All checks passed</p>}
      {t.status === "failed" && <p className="flex items-center gap-2 text-xs font-medium text-destructive"><XCircle className="h-3.5 w-3.5" aria-hidden />Test failed</p>}
      {t.checks.length > 0 && (
        <ul className="space-y-1">
          {t.checks.map((c) => (
            <li key={c.name} className="flex items-start gap-2 text-xs">
              {c.ok ? <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" aria-label="Passed" /> : <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-destructive" aria-label="Failed" />}
              <span><span className="font-medium">{c.name}</span>{c.detail && <span className="text-muted-foreground"> — {c.detail}</span>}
                {!c.ok && /^[A-Z_]+$/.test(c.detail) && <span className="block text-muted-foreground">{remediationFor({ code: c.detail, message: "" }).steps[0]}</span>}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function toInput(t: StorageTarget): TargetInput {
  const { id, version, createdAt, updatedAt, status, recentEventCount, ...rest } = t;
  return rest;
}

/** Row action: re-test a saved target with its stored configuration. */
export function TestTargetDialog({ target, onClose }: { target: StorageTarget | null; onClose: () => void }) {
  const { requestTest } = useStorageMutations();
  const [testId, setTestId] = useState<string | null>(null);

  useEffect(() => { setTestId(null); }, [target]);

  const run = async () => {
    if (!target) return;
    try {
      setTestId(await requestTest.mutateAsync({ input: toInput(target), targetId: target.id }));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not request a test");
    }
  };

  return (
    <Dialog open={!!target} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Test connection</DialogTitle>
          <DialogDescription>
            {target ? <>Asks <span className="font-mono">{target.sensorDeviceId}</span> to verify it can reach <span className="font-mono">{displayLocation(target)}</span> with the saved settings.</> : null}
          </DialogDescription>
        </DialogHeader>
        {testId ? <ConnectionTestPanel key={testId} testId={testId} /> : <p className="text-xs text-muted-foreground">Nothing is changed by a test. The request is recorded in the audit log.</p>}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Close</Button>
          <Button onClick={run} disabled={requestTest.isPending || !target}>
            {requestTest.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden />}{testId ? "Run again" : "Run test"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
