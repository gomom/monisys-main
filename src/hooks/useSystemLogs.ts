import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import {
  appendOlder, facetsSchema, filterArgs, LIMITS, LIVE_IDLE_STOP_MS, LIVE_INTERVAL_MS, type LogCursor, type LogFilters,
  type LogGroup, logGroupsSchema, logPageSchema, type LogRow, maxRowId, mergeTail, resolveRange, type ResolvedRange,
} from "@/lib/system-logs";

const errMsg = (e: unknown) => (e instanceof Error ? e.message : typeof e === "object" && e && "message" in e ? String((e as { message: unknown }).message) : "Request failed");

interface ListState {
  range: ResolvedRange;
  rows: LogRow[];
  groups: LogGroup[];
  cursor: LogCursor | null;
  more: boolean;
  loading: boolean;
  loadingOlder: boolean;
  error: string | null;
  /** Live rows that arrived while the user was reading further down or had a row open. */
  pending: LogRow[];
  /** Newest rows dropped from the top after "Load older" went past the render cap. */
  droppedTop: number;
}

type Action =
  | { t: "start"; range: ResolvedRange }
  | { t: "page"; rows: LogRow[]; cursor: LogCursor | null; more: boolean }
  | { t: "groups"; groups: LogGroup[] }
  | { t: "older-start" }
  | { t: "older"; rows: LogRow[]; cursor: LogCursor | null; more: boolean }
  | { t: "tail"; rows: LogRow[]; show: boolean }
  | { t: "show-pending" }
  | { t: "error"; message: string };

function reducer(s: ListState, a: Action): ListState {
  switch (a.t) {
    case "start":
      return { ...s, range: a.range, loading: true, error: null, pending: [], droppedTop: 0 };
    case "page":
      return { ...s, rows: a.rows, groups: [], cursor: a.cursor, more: a.more, loading: false };
    case "groups":
      return { ...s, rows: [], groups: a.groups, cursor: null, more: false, loading: false };
    case "older-start":
      return { ...s, loadingOlder: true, error: null };
    case "older": {
      const { rows, droppedTop } = appendOlder(s.rows, a.rows);
      return { ...s, rows, cursor: a.cursor, more: a.more, loadingOlder: false, droppedTop: s.droppedTop + droppedTop };
    }
    case "tail":
      return a.show
        ? { ...s, rows: mergeTail(s.rows, a.rows) }
        : { ...s, pending: mergeTail(s.pending, a.rows) };
    case "show-pending":
      return { ...s, rows: mergeTail(s.rows, s.pending), pending: [] };
    case "error":
      return { ...s, loading: false, loadingOlder: false, error: a.message };
  }
}

export interface UseSystemLogsOptions {
  /** True while the user reads further down or has a row open: live rows wait in `pending`. */
  holdLive: boolean;
  /** Called when live mode stops itself after 30 min without interaction. */
  onLiveIdle: () => void;
}

/**
 * Rows for the Logs view. Keyset pages (newest first), "Load older", grouped mode, and a live tail
 * that polls system_logs_query(_since_id) every 5 s while the tab is visible. A response for
 * filters that have since changed is dropped (sequence number), so a slow request can't overwrite
 * a newer one.
 */
export function useSystemLogs(filters: LogFilters, { holdLive, onLiveIdle }: UseSystemLogsOptions) {
  const filtersKey = useMemo(() => JSON.stringify({ ...filters, live: false }), [filters]);
  const [nonce, setNonce] = useState(0);
  const [s, dispatch] = useReducer(reducer, undefined, (): ListState => ({
    range: resolveRange(filters), rows: [], groups: [], cursor: null, more: false, loading: true, loadingOlder: false,
    error: null, pending: [], droppedTop: 0,
  }));
  const seq = useRef(0);
  const stateRef = useRef(s);
  stateRef.current = s;
  const filtersRef = useRef(filters);
  filtersRef.current = filters;

  // First page (or groups) whenever the filters change or the user refreshes.
  useEffect(() => {
    const my = ++seq.current;
    const f = filtersRef.current;
    const range = resolveRange(f);
    dispatch({ t: "start", range });
    void (async () => {
      const { data, error } = await supabase.rpc("system_logs_query", {
        ...filterArgs(f, range), _group: f.group, _limit: f.group ? 200 : 100,
      });
      if (my !== seq.current) return;
      if (error) return dispatch({ t: "error", message: error.message });
      try {
        if (f.group) dispatch({ t: "groups", groups: logGroupsSchema.parse(data).rows });
        else {
          const page = logPageSchema.parse(data);
          dispatch({ t: "page", rows: page.rows, cursor: page.next_cursor, more: page.more });
        }
      } catch (e) {
        dispatch({ t: "error", message: `Unexpected response: ${errMsg(e)}` });
      }
    })();
  }, [filtersKey, nonce]);

  const loadOlder = useCallback(async () => {
    const st = stateRef.current;
    const f = filtersRef.current;
    if (!st.cursor || st.loadingOlder || f.group) return;
    const my = seq.current;
    dispatch({ t: "older-start" });
    const { data, error } = await supabase.rpc("system_logs_query", { ...filterArgs(f, st.range), _cursor: st.cursor, _limit: 100 });
    if (my !== seq.current) return;
    if (error) return dispatch({ t: "error", message: error.message });
    try {
      const page = logPageSchema.parse(data);
      dispatch({ t: "older", rows: page.rows, cursor: page.next_cursor, more: page.more });
    } catch (e) {
      dispatch({ t: "error", message: `Unexpected response: ${errMsg(e)}` });
    }
  }, []);

  // Live tail.
  const holdRef = useRef(holdLive);
  holdRef.current = holdLive;
  const idleRef = useRef(onLiveIdle);
  idleRef.current = onLiveIdle;
  const live = filters.live && !filters.group && filters.range !== "custom";
  const [liveError, setLiveError] = useState<string | null>(null);
  useEffect(() => {
    if (!live) return;
    let lastInteraction = Date.now();
    const touch = () => { lastInteraction = Date.now(); };
    const events = ["pointerdown", "keydown", "wheel", "touchstart"] as const;
    events.forEach((e) => window.addEventListener(e, touch, { passive: true }));
    let busy = false;
    const tick = async () => {
      if (Date.now() - lastInteraction > LIVE_IDLE_STOP_MS) return idleRef.current();
      if (busy || document.visibilityState === "hidden") return;
      const st = stateRef.current;
      if (st.loading) return;
      const since = maxRowId(st.rows, st.pending);
      const f = filtersRef.current;
      const my = seq.current;
      // Keep the original start; move the end to now so new rows fall inside the window.
      const range = { from: st.range.from, to: new Date(Date.now() + 60_000).toISOString() };
      busy = true;
      try {
        const { data, error } = await supabase.rpc("system_logs_query", {
          ...filterArgs(f, range), _since_id: since ?? 0, _limit: 200,
        });
        if (my !== seq.current) return;
        if (error) return setLiveError(error.message);
        setLiveError(null);
        const page = logPageSchema.parse(data);
        if (page.rows.length > 0) dispatch({ t: "tail", rows: page.rows, show: !holdRef.current });
      } catch (e) {
        setLiveError(errMsg(e));
      } finally {
        busy = false;
      }
    };
    const id = window.setInterval(() => void tick(), LIVE_INTERVAL_MS);
    return () => {
      window.clearInterval(id);
      events.forEach((e) => window.removeEventListener(e, touch));
    };
  }, [live, filtersKey]);

  // Facets: counts for chips, module/device pickers and the histogram.
  const facetArgs = useMemo(() => filterArgs(filters, s.range), [filters, s.range]);
  const facetsQ = useQuery({
    queryKey: ["system-logs-facets", facetArgs],
    refetchInterval: live ? 30_000 : false,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("system_logs_facets", facetArgs);
      if (error) throw error;
      return facetsSchema.parse(data);
    },
  });

  return {
    ...s,
    live,
    liveError,
    atRenderCap: s.rows.length >= LIMITS.rendered,
    facets: facetsQ.data,
    facetsError: facetsQ.error ? errMsg(facetsQ.error) : null,
    facetsLoading: facetsQ.isLoading,
    loadOlder,
    showPending: () => dispatch({ t: "show-pending" }),
    refresh: () => { setNonce((n) => n + 1); void facetsQ.refetch(); },
  };
}
