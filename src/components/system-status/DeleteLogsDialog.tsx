import { useState } from "react";
import { Loader2, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { supabase } from "@/integrations/supabase/client";
import { SEVERITIES } from "@/lib/system-logs";
import { toLocalInputValue } from "@/lib/time-zone";
import { z } from "zod";

const resultSchema = z.object({ deleted: z.number(), more: z.boolean() });
const MAX_CALLS = 200; // 2 million rows; the dialog can be run again for more

/**
 * Platform admins only (the server refuses everyone else). Deletes entries before a time, up to a
 * severity, for one company or all; errors and criticals from the last 7 days are always kept.
 * Runs in batches of 10 000 and is audited with the reason.
 */
export function DeleteLogsDialog({ companyId, companyLabel, onDeleted }: { companyId: string | null; companyLabel: string; onDeleted: () => void }) {
  const [open, setOpen] = useState(false);
  const [before, setBefore] = useState(() => toLocalInputValue(new Date(Date.now() - 7 * 86_400_000)));
  const [maxSev, setMaxSev] = useState("20");
  const [reason, setReason] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);

  const beforeMs = Date.parse(before);
  const reasonOk = reason.trim().length >= 10 && reason.trim().length <= 500;
  const valid = Number.isFinite(beforeMs) && beforeMs < Date.now() && reasonOk && confirm === "DELETE";

  const run = async () => {
    if (!valid || busy) return;
    setBusy(true);
    setProgress(0);
    let total = 0;
    try {
      for (let i = 0; i < MAX_CALLS; i++) {
        const { data, error } = await supabase.rpc("system_logs_delete", {
          _before: new Date(beforeMs).toISOString(), _max_severity: Number(maxSev), _reason: reason.trim(), _company_id: companyId,
        });
        if (error) {
          toast.error(total > 0 ? `${error.message} (${total} entries were deleted before this)` : error.message);
          return;
        }
        const r = resultSchema.parse(data);
        total += r.deleted;
        setProgress(total);
        if (!r.more) break;
      }
      toast.success(`${total} log entries deleted`);
      setOpen(false);
      setReason("");
      setConfirm("");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Delete failed");
    } finally {
      setBusy(false);
      onDeleted();
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!busy) setOpen(o); }}>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline" className="text-destructive"><Trash2 className="h-3 w-3" /> Delete logs…</Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Delete log entries</DialogTitle>
          <DialogDescription>
            Permanently deletes entries for <strong>{companyLabel}</strong>. This cannot be undone. Errors and criticals from the last
            7 days are always kept. The deletion is recorded in the audit log with your reason.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1">
            <Label htmlFor="del-before">Delete entries before (your local time)</Label>
            <Input id="del-before" type="datetime-local" value={before} max={toLocalInputValue(new Date())} onChange={(e) => setBefore(e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="del-sev">Up to and including severity</Label>
            <Select value={maxSev} onValueChange={setMaxSev}>
              <SelectTrigger id="del-sev"><SelectValue /></SelectTrigger>
              <SelectContent>{SEVERITIES.map((s) => <SelectItem key={s.value} value={String(s.value)}>{s.label}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="del-reason">Reason (10–500 characters)</Label>
            <Textarea id="del-reason" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="del-confirm">Type DELETE to confirm</Label>
            <Input id="del-confirm" value={confirm} autoComplete="off" onChange={(e) => setConfirm(e.target.value)} />
          </div>
          {busy ? <p className="flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="h-3 w-3 animate-spin" /> {progress} deleted so far…</p> : null}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)} disabled={busy}>Cancel</Button>
          <Button variant="destructive" onClick={() => void run()} disabled={!valid || busy}>Delete</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
