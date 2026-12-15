import { supabase } from "@/integrations/supabase/client";

export const SCREENSHOT_BUCKET = "screenshots";
export const SIGNED_URL_TTL_SECONDS = 60 * 60;

const PUBLIC_MARKER = `/storage/v1/object/public/${SCREENSHOT_BUCKET}/`;
const SIGN_MARKER = `/storage/v1/object/sign/${SCREENSHOT_BUCKET}/`;

/**
 * Map a stored `screenshots.image_url` to a path inside the private bucket.
 * Handles bare paths (current ingest), legacy public/signed URLs from this project,
 * and returns null for anything else (external URLs are not ours to sign).
 */
export function toStoragePath(imageUrl: string | null | undefined): string | null {
  if (!imageUrl) return null;
  const raw = imageUrl.trim();
  if (raw === "") return null;

  if (!/^[a-z][a-z0-9+.-]*:/i.test(raw)) {
    const path = raw.replace(/^\/+/, "");
    return path.split("/").some((seg) => seg === ".." || seg === ".") ? null : path || null;
  }

  for (const marker of [PUBLIC_MARKER, SIGN_MARKER]) {
    const i = raw.indexOf(marker);
    if (i !== -1) {
      let path: string;
      try {
        path = decodeURIComponent(raw.slice(i + marker.length).split("?")[0]);
      } catch {
        return null; // malformed escape sequence
      }
      return path === "" ? null : path;
    }
  }
  return null;
}

/** External https URLs (legacy agents) are displayed as-is; anything else is dropped. */
function externalHttpsUrl(imageUrl: string): string | null {
  try {
    const u = new URL(imageUrl);
    return u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
}

/**
 * Replace each row's `image_url` with a short-lived signed URL.
 * Rows whose image cannot be resolved get `image_url: ""` (callers already treat falsy as "no image").
 */
export async function withSignedScreenshotUrls<T extends { image_url: string }>(rows: T[]): Promise<T[]> {
  if (rows.length === 0) return rows;

  const paths = [...new Set(rows.map((r) => toStoragePath(r.image_url)).filter((p): p is string => p !== null))];
  const signed = new Map<string, string>();

  if (paths.length > 0) {
    const { data, error } = await supabase.storage
      .from(SCREENSHOT_BUCKET)
      .createSignedUrls(paths, SIGNED_URL_TTL_SECONDS);
    if (error) throw new Error(`Could not load screenshots: ${error.message}`);
    for (const item of data ?? []) {
      if (item.path && item.signedUrl && !item.error) signed.set(item.path, item.signedUrl);
    }
  }

  return rows.map((r) => {
    const path = toStoragePath(r.image_url);
    const url = path ? signed.get(path) ?? "" : externalHttpsUrl(r.image_url) ?? "";
    return { ...r, image_url: url };
  });
}
