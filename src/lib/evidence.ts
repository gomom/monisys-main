import { useSyncExternalStore } from "react";
import { supabase } from "@/integrations/supabase/client";
import { API_URL } from "@/lib/apiUrl";

/**
 * Evidence (screenshot) access goes through the `evidence-url` Edge Function, which checks the
 * caller's role, requires a stated purpose and writes an audit row for every view/download.
 * The purpose is kept in memory for this browser tab only (never persisted).
 */
export const PURPOSE_MIN = 10;
export const PURPOSE_MAX = 500;

let purpose: string | null = null;
const listeners = new Set<() => void>();

export function setEvidencePurpose(value: string | null): void {
  purpose = value && value.trim().length >= PURPOSE_MIN ? value.trim().slice(0, PURPOSE_MAX) : null;
  listeners.forEach((l) => l());
}

export function useEvidencePurpose(): string | null {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => purpose,
  );
}

/** Returns a short-lived URL for one screenshot, or throws with a user-readable message. */
export async function requestScreenshotUrl(
  screenshotId: string,
  statedPurpose: string,
  disposition: "view" | "download" = "view",
): Promise<{ url: string; redaction: string; expiresIn: number }> {
  const { data, error } = await supabase.functions.invoke("evidence-url", {
    body: { screenshot_id: screenshotId, purpose: statedPurpose, disposition },
  });
  if (error) {
    // FunctionsHttpError carries the JSON error body in `context`.
    let message = error.message;
    const ctx = (error as { context?: unknown }).context;
    if (ctx instanceof Response) {
      try {
        const body: unknown = await ctx.json();
        if (body && typeof body === "object" && "error" in body && typeof (body as { error: unknown }).error === "string") {
          message = (body as { error: string }).error;
        }
      } catch {
        // keep the generic message
      }
    }
    throw new Error(message || "Access denied");
  }
  const d = (data ?? {}) as { url?: unknown; redaction?: unknown; expires_in?: unknown };
  if (typeof d.url !== "string" || d.url.length === 0) throw new Error("No image link returned");
  let url: string;
  if (d.url.startsWith("/")) url = `${API_URL}${d.url}`;
  else if (/^https:\/\//i.test(d.url)) url = d.url;
  else throw new Error("Unexpected image link");
  return {
    url,
    redaction: typeof d.redaction === "string" ? d.redaction : "none",
    expiresIn: typeof d.expires_in === "number" ? d.expires_in : 60,
  };
}
