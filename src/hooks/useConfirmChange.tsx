import { useCallback, useRef, useState } from "react";
import { type ChangeRequest, ConfirmChangeDialog } from "@/components/admin/ChangeReason";

/**
 * `const { confirm, dialog } = useConfirmChange();` then render `{dialog}` once and
 * `const reason = await confirm({...}); if (reason === null) return;` before a high-risk change.
 */
export function useConfirmChange() {
  const [request, setRequest] = useState<ChangeRequest | null>(null);
  const resolver = useRef<((reason: string | null) => void) | null>(null);
  const confirm = useCallback((req: ChangeRequest) => new Promise<string | null>((resolve) => {
    resolver.current?.(null); // a dialog already open is cancelled
    resolver.current = resolve;
    setRequest(req);
  }), []);
  const onDone = useCallback((reason: string | null) => {
    resolver.current?.(reason);
    resolver.current = null;
    setRequest(null);
  }, []);
  return { confirm, dialog: <ConfirmChangeDialog request={request} onDone={onDone} /> };
}
