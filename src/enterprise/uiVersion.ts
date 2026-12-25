/**
 * The switch between the current console and the enterprise version. The current one is the default;
 * a browser opts in with `?ui=enterprise` on any address and back out with `?ui=current` (or from the
 * account menu). Only the look changes: permissions, plan checks and data access are the same.
 */
import { useSyncExternalStore } from "react";

export type UiVersion = "current" | "enterprise";

export const UI_VERSION_KEY = "monisys-ui-version";
const PARAM = "ui";

const isUiVersion = (v: unknown): v is UiVersion => v === "current" || v === "enterprise";

const listeners = new Set<() => void>();
let version: UiVersion = readStored();

function readStored(): UiVersion {
  try {
    const v = localStorage.getItem(UI_VERSION_KEY);
    return isUiVersion(v) ? v : "current";
  } catch {
    // Storage blocked (privacy mode): the choice lasts until the page is reloaded.
    return "current";
  }
}

export const getUiVersion = (): UiVersion => version;

export function setUiVersion(next: UiVersion): void {
  try {
    localStorage.setItem(UI_VERSION_KEY, next);
  } catch {
    // As above: kept in memory only.
  }
  if (next === version) return;
  version = next;
  listeners.forEach((l) => l());
}

/** Applies `?ui=` from the address and removes it, keeping the rest. Unknown values change nothing. */
export function applyUiVersionFromUrl(): void {
  const url = new URL(window.location.href);
  const requested = url.searchParams.get(PARAM);
  if (requested === null) return;
  if (isUiVersion(requested)) setUiVersion(requested);
  url.searchParams.delete(PARAM);
  window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
}

function subscribe(listener: () => void): () => void {
  // Follow a change made in another tab.
  const onStorage = (e: StorageEvent) => {
    if (e.key !== UI_VERSION_KEY && e.key !== null) return;
    version = readStored();
    listener();
  };
  listeners.add(listener);
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function useUiVersion(): UiVersion {
  return useSyncExternalStore(subscribe, getUiVersion);
}
