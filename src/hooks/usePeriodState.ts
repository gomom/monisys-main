import { useMemo, useState } from "react";
import { useCompanyPrefs } from "@/hooks/useCompanyPrefs";
import { addDays, type DateStr, periodRange, type PeriodKind, type PeriodRange, shiftAnchor, todayInZone } from "@/lib/analytics";

/** Period picker state in the company time zone (shared by the analysis pages). */
export function usePeriodState(initial: PeriodKind = "week", maxDays?: number) {
  const prefs = useCompanyPrefs();
  const tz = prefs.data?.timezone ?? "UTC";
  const weekStart = prefs.data?.weekStart ?? 1;
  const today = todayInZone(tz);
  const [kind, setKindRaw] = useState<PeriodKind>(initial);
  const [anchor, setAnchor] = useState<DateStr | null>(null);
  const [customEnd, setCustomEnd] = useState<DateStr | null>(null);
  const a = anchor ?? today;
  const e = customEnd ?? a;
  const { range, error } = useMemo((): { range: PeriodRange | null; error: string | null } => {
    try {
      const r = periodRange(kind, a, tz, weekStart, e);
      if (maxDays && r.days > maxDays) return { range: null, error: `Choose at most ${maxDays} days` };
      return { range: r, error: null };
    } catch (err) {
      return { range: null, error: err instanceof Error ? err.message : "Invalid period" };
    }
  }, [kind, a, e, tz, weekStart, maxDays]);

  const onShift = (dir: 1 | -1) => {
    if (!range) return;
    const s = shiftAnchor(kind, range, dir);
    setAnchor(s.anchor);
    if (s.customEnd) setCustomEnd(s.customEnd);
  };
  const onKind = (k: PeriodKind) => {
    setKindRaw(k);
    if (k === "custom" && !customEnd && range) { setAnchor(range.start); setCustomEnd(addDays(range.end, -1)); }
  };
  return {
    ready: !prefs.isLoading, prefsError: prefs.error, tz, weekStart, today, kind, onKind, range, error, onShift,
    picker: { kind, onKind, range, onShift, anchor: a, customEnd: e, onAnchor: setAnchor, onCustomEnd: setCustomEnd, canGoForward: !!range && range.end <= today },
  };
}
