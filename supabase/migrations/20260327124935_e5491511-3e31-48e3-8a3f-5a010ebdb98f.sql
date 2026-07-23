UPDATE storage.buckets SET public = true WHERE id = 'screenshots';

CREATE POLICY "Public read access for screenshots"
ON storage.objects FOR SELECT
USING (bucket_id = 'screenshots');

CREATE POLICY "Service role can delete screenshots"
ON storage.objects FOR DELETE
USING (bucket_id = 'screenshots');