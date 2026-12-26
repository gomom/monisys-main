import { TriangleAlert } from "lucide-react";

/** Says that live activity failed to load, on pages that would otherwise show too few active devices. */
export function LiveActivityError({ error, children }: { error: unknown; children: string }) {
  if (!error) return null;
  const reason = typeof error === "object" && "message" in error && typeof error.message === "string" ? error.message : "";
  return (
    <div role="status" className="mb-4 flex items-start gap-2 rounded-lg border border-warning/30 bg-warning/10 px-4 py-3 text-sm text-foreground">
      <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden />
      <span><strong className="font-medium">Live activity could not be loaded.</strong> {children} {reason}</span>
    </div>
  );
}
