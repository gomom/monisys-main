import { useCallback } from "react";
import { useSearchParams } from "react-router-dom";

/** The item open in the detail panel, kept in the address so it can be linked to and survives a reload. */
export function useOpenItem(param: string): [string | null, (id: string | null) => void] {
  const [params, setParams] = useSearchParams();
  const setOpen = useCallback((id: string | null) => {
    setParams((current) => {
      const next = new URLSearchParams(current);
      if (id === null) next.delete(param);
      else next.set(param, id);
      return next;
    }, { replace: true });
  }, [param, setParams]);
  return [params.get(param) || null, setOpen];
}
