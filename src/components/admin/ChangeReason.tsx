import { useId, useState } from "react";
import { TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { REASON_MAX, reasonProblem } from "@/lib/changeReason";

/** Reason input for a high-risk change; the reason is saved in the audit log. */
export function ReasonField({ value, onChange, autoFocus }: { value: string; onChange: (v: string) => void; autoFocus?: boolean }) {
  const id = useId();
  const problem = value ? reasonProblem(value) : null;
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>Reason <span className="font-normal text-muted-foreground">(saved in the audit log)</span></Label>
      <Textarea id={id} value={value} onChange={(e) => onChange(e.target.value)} maxLength={REASON_MAX} autoFocus={autoFocus} rows={3}
        placeholder="e.g. Agreed with HR on 6 Dec; ticket 1423" aria-describedby={`${id}-help`} aria-invalid={!!problem} />
      <p id={`${id}-help`} className={problem ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
        {problem ?? "Say why, for whoever reads the audit log later. Don't include passwords or personal details."}
        <span className="float-right tabular-nums text-muted-foreground">{value.trim().length}/{REASON_MAX}</span>
      </p>
    </div>
  );
}

export interface ChangeRequest {
  title: string;
  /** What will happen, in plain sentences (one per line). */
  consequences: string[];
  actionLabel: string;
  destructive?: boolean;
}

/**
 * Confirmation for a high-risk change: what happens, plus a required reason. Resolves with the
 * reason, or null when cancelled. Driven by useConfirmChange().
 */
export function ConfirmChangeDialog({ request, onDone }: { request: ChangeRequest | null; onDone: (reason: string | null) => void }) {
  const [reason, setReason] = useState("");
  const close = (value: string | null) => { setReason(""); onDone(value); };
  const problem = reasonProblem(reason);
  return (
    <Dialog open={!!request} onOpenChange={(open) => { if (!open) close(null); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {request?.destructive ? <TriangleAlert className="h-4 w-4 text-destructive" aria-hidden /> : null}{request?.title}
          </DialogTitle>
          <DialogDescription asChild>
            <ul className="list-disc space-y-1 pl-5 text-sm">
              {(request?.consequences ?? []).map((c) => <li key={c}>{c}</li>)}
            </ul>
          </DialogDescription>
        </DialogHeader>
        <ReasonField value={reason} onChange={setReason} autoFocus />
        <DialogFooter>
          <Button variant="outline" onClick={() => close(null)}>Cancel</Button>
          <Button variant={request?.destructive ? "destructive" : "default"} disabled={!!problem} onClick={() => close(reason.trim())}>
            {request?.actionLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
