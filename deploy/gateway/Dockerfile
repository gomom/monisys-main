FROM nginx:1.27-alpine
# The official entrypoint renders /etc/nginx/templates/*.template with the container env.
COPY deploy/gateway/default.conf.template /etc/nginx/templates/default.conf.template
ENV GATEWAY_RESOLVER=127.0.0.11
EXPOSE 8000
HEALTHCHECK --interval=10s --timeout=3s --retries=5 CMD wget -qO- http://127.0.0.1:8000/health || exit 1
