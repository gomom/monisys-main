import { Bug, Info, OctagonAlert, TriangleAlert, XCircle, type LucideIcon } from "lucide-react";

/** Colour, icon and text per severity, so severity is never shown by colour alone. */
export const SEVERITY_STYLE: Record<number, { icon: LucideIcon; text: string; fill: string }> = {
  10: { icon: Bug, text: "text-muted-foreground", fill: "hsl(var(--muted-foreground))" },
  20: { icon: Info, text: "text-primary", fill: "hsl(var(--chart-1))" },
  30: { icon: TriangleAlert, text: "text-warning", fill: "hsl(var(--warning))" },
  40: { icon: XCircle, text: "text-destructive", fill: "hsl(var(--destructive))" },
  50: { icon: OctagonAlert, text: "text-destructive font-semibold", fill: "hsl(var(--chart-4))" },
};
