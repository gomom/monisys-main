import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { StorageTarget } from "@/lib/storage-monitoring/types";
import { displayLocation } from "@/lib/storage-monitoring/validation";

export function PauseDialog({ target, busy, onCancel, onConfirm }: { target: StorageTarget | null; busy: boolean; onCancel: () => void; onConfirm: () => void }) {
  return (
    <AlertDialog open={!!target} onOpenChange={(o) => { if (!o && !busy) onCancel(); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Pause monitoring of "{target?.name}"?</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-2 text-sm">
              <p>While paused, the sensor stops collecting events for <span className="font-mono text-xs">{target ? displayLocation(target) : ""}</span>. Changes made during the pause are <strong>not recorded and cannot be recovered later</strong>.</p>
              <p>Policy evaluation for this path stops too. The configuration and existing events are kept. The pause is recorded in the audit log.</p>
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <Button variant="destructive" onClick={onConfirm} disabled={busy}>
            {busy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden />}Pause monitoring
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function RemoveDialog({ target, busy, onCancel, onConfirm }: { target: StorageTarget | null; busy: boolean; onCancel: () => void; onConfirm: () => void }) {
  const [typed, setTyped] = useState("");
  useEffect(() => { setTyped(""); }, [target]);
  const matches = !!target && typed.trim() === target.name;
  return (
    <AlertDialog open={!!target} onOpenChange={(o) => { if (!o && !busy) onCancel(); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Remove "{target?.name}"?</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-2 text-sm">
              <p>This deletes the monitoring configuration. The sensor stops watching <span className="font-mono text-xs">{target ? displayLocation(target) : ""}</span> on its next check-in, and pending connection tests are discarded.</p>
              <p>Events already collected are kept until their retention period ends and stay searchable, marked "removed". The removal is recorded in the audit log. To stop temporarily, pause instead.</p>
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor="rm-confirm" className="text-xs">Type the target name to confirm</Label>
          <Input id="rm-confirm" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" aria-describedby="rm-confirm-hint" />
          <p id="rm-confirm-hint" className="font-mono text-[11px] text-muted-foreground">{target?.name}</p>
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <Button variant="destructive" onClick={onConfirm} disabled={busy || !matches}>
            {busy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden />}Remove target
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
