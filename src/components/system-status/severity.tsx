import { severityLabel } from "@/lib/system-logs";
import { cn } from "@/lib/utils";
import { SEVERITY_STYLE } from "./severity-style";

export function SeverityBadge({ severity, className }: { severity: number; className?: string }) {
  const s = SEVERITY_STYLE[severity] ?? SEVERITY_STYLE[20];
  const Icon = s.icon;
  return (
    <span className={cn("inline-flex items-center gap-1 whitespace-nowrap text-xs", s.text, className)}>
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden />
      {severityLabel(severity)}
    </span>
  );
}
