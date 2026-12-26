import { useState } from "react";

/** A display preference remembered in this browser. The first option is the default. */
export function usePersistedChoice<T extends string>(key: string, options: readonly [T, ...T[]]): [T, (v: T) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const stored = localStorage.getItem(key);
      return options.find((o) => o === stored) ?? options[0];
    } catch {
      return options[0]; // storage blocked: use the default
    }
  });
  const set = (next: T) => {
    setValue(next);
    try {
      localStorage.setItem(key, next);
    } catch {
      // Storage blocked: the choice lasts until the page is reloaded.
    }
  };
  return [value, set];
}
