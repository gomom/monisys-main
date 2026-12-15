import { Info } from "lucide-react";
import { cn } from "@/lib/utils";

export function CoveragePanel({ notes, compact }: { notes: string[]; compact?: boolean }) {
  return (
    <div className="rounded-lg border border-blue-500/30 bg-blue-500/5 p-3" role="note" aria-label="Coverage and limitations">
      <p className="mb-1.5 flex items-center gap-2 text-xs font-medium text-blue-800 dark:text-blue-300"><Info className="h-3.5 w-3.5" aria-hidden />Coverage and limitations</p>
      <ul className={cn("list-disc space-y-1 pl-5 text-[11px] text-foreground/90", compact && "space-y-0.5")}>
        {(compact ? notes.slice(0, 3) : notes).map((n) => <li key={n}>{n}</li>)}
      </ul>
    </div>
  );
}
