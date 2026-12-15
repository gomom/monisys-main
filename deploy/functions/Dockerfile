FROM supabase/edge-runtime:v1.67.4
COPY supabase/functions /home/deno/functions
COPY deploy/functions/main /home/deno/functions/main
# Download the functions' dependencies (esm.sh) into the image now, so a server without internet
# access can run them and every server runs the same versions. Fails the build if one is missing.
RUN set -e; for f in /home/deno/functions/*/index.ts; do \
      edge-runtime bundle --quiet --entrypoint "$f" --output /tmp/check.eszip; \
    done; rm -f /tmp/check.eszip
EXPOSE 9000
CMD ["start", "--main-service", "/home/deno/functions/main"]
