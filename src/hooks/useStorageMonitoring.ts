import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { storageApi } from "@/lib/storage-monitoring/api";
import type { EventFilters, StorageTarget, TargetInput } from "@/lib/storage-monitoring/types";

const KEY = ["storage-monitoring"] as const;
export const storageKeys = {
  targets: [...KEY, "targets"] as const,
  counts: (from: string, to: string) => [...KEY, "counts", from, to] as const,
  events: (f: EventFilters) => [...KEY, "events", f] as const,
  history: (id: string) => [...KEY, "history", id] as const,
  test: (id: string) => [...KEY, "test", id] as const,
  policies: [...KEY, "policies"] as const,
  sensors: [...KEY, "sensors"] as const,
};

// Reads are idempotent: react-query retries them with backoff. Mutations are never retried.
export function useStorageTargets() {
  return useQuery({ queryKey: storageKeys.targets, queryFn: () => storageApi.listTargets(), refetchInterval: 30_000 });
}

export function useStorageEventCounts(from: string, to: string, enabled = true) {
  return useQuery({ queryKey: storageKeys.counts(from, to), queryFn: () => storageApi.eventCounts(from, to), enabled, refetchInterval: 60_000 });
}

export function useStorageEvents(filters: EventFilters, enabled = true) {
  return useQuery({ queryKey: storageKeys.events(filters), queryFn: () => storageApi.listEvents(filters), enabled, placeholderData: (prev) => prev });
}

export function useTargetHistory(targetId: string | null, enabled: boolean) {
  return useQuery({
    queryKey: storageKeys.history(targetId ?? ""),
    queryFn: () => storageApi.targetHistory(targetId as string),
    enabled: enabled && !!targetId,
    retry: false,
  });
}

export function useStoragePolicies(enabled = true) {
  return useQuery({ queryKey: storageKeys.policies, queryFn: () => storageApi.listPolicies(), enabled, staleTime: 60_000 });
}

export function useStorageSensors(enabled = true) {
  return useQuery({ queryKey: storageKeys.sensors, queryFn: () => storageApi.listSensors(), enabled, staleTime: 30_000 });
}

/** Polls a connection test until it reaches a final state. */
export function useConnectionTest(testId: string | null) {
  return useQuery({
    queryKey: storageKeys.test(testId ?? ""),
    queryFn: () => storageApi.getTest(testId as string),
    enabled: !!testId,
    refetchInterval: (q) => {
      const s = q.state.data?.status;
      return s === "pending" || s === "running" || s === undefined ? 2_000 : false;
    },
  });
}

export function useStorageMutations() {
  const qc = useQueryClient();
  const invalidate = () => qc.invalidateQueries({ queryKey: KEY });
  const replace = (t: StorageTarget) =>
    qc.setQueryData<StorageTarget[]>(storageKeys.targets, (old) => old?.map((x) => (x.id === t.id ? t : x)));

  const create = useMutation({
    mutationFn: (input: TargetInput) => storageApi.createTarget(input),
    onSettled: invalidate,
  });
  const update = useMutation({
    mutationFn: (v: { id: string; version: number; input: TargetInput }) => storageApi.updateTarget(v.id, v.version, v.input),
    onSuccess: replace,
    onSettled: invalidate,
  });
  const setEnabled = useMutation({
    mutationFn: (v: { id: string; version: number; enabled: boolean }) => storageApi.setEnabled(v.id, v.version, v.enabled),
    onSuccess: replace,
    onSettled: invalidate,
  });
  const remove = useMutation({
    mutationFn: (targetId: string) => storageApi.removeTarget(targetId),
    onSettled: invalidate,
  });
  const requestTest = useMutation({
    mutationFn: (v: { input: TargetInput; targetId: string | null }) => storageApi.requestTest(v.input, v.targetId),
  });
  return { create, update, setEnabled, remove, requestTest };
}
