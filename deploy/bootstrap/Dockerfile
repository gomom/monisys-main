FROM postgres:16-alpine
RUN apk add --no-cache bash curl jq openssl
WORKDIR /bootstrap
COPY supabase/migrations/ /bootstrap/migrations/
COPY deploy/bootstrap/bootstrap.sh deploy/bootstrap/scheduler.sh deploy/bootstrap/seed.sql /bootstrap/
# Used by the install package, so the server needs no bash or openssl of its own.
COPY deploy/scripts/generate-secrets.sh /bootstrap/scripts/generate-secrets.sh
RUN chmod +x /bootstrap/*.sh /bootstrap/scripts/*.sh
USER postgres
ENTRYPOINT ["/bootstrap/bootstrap.sh"]
