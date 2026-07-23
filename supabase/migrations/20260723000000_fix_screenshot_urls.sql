-- agent-ingest previously stored screenshots.image_url as an absolute URL built
-- via storage.getPublicUrl(), which bakes in SUPABASE_URL as seen *inside* the
-- edge function's Docker container. On the Supabase CLI stack that's the
-- internal Kong service address (http://kong:8000), not reachable from any
-- browser — every screenshot rendered as a blank/broken image. The edge
-- function now stores a bucket-relative path instead, and the frontend
-- resolves it against the browser's own reachable Supabase URL
-- (resolveScreenshotUrl in src/lib/runtime-config.ts). Normalize existing rows
-- to the same relative-path format for consistency.
UPDATE public.screenshots
SET image_url = substring(image_url from '/storage/v1/object/public/screenshots/(.*)$')
WHERE image_url LIKE '%/storage/v1/object/public/screenshots/%';
