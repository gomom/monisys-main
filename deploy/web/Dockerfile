# ---- build the SPA with placeholder values; real URLs/keys are injected at container start
FROM node:22-slim AS build
WORKDIR /app
RUN npm install -g bun@1.2.21
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY index.html vite.config.ts tsconfig.json tsconfig.app.json tsconfig.node.json \
     tailwind.config.ts postcss.config.js components.json ./
COPY public ./public
COPY src ./src
COPY supabase/functions/_shared ./supabase/functions/_shared
ENV VITE_SUPABASE_URL=__MONISYS_API_URL__ \
    VITE_SUPABASE_PUBLISHABLE_KEY=__MONISYS_ANON_KEY__ \
    VITE_SUPABASE_PROJECT_ID=self-hosted
RUN node node_modules/vite/bin/vite.js build

# ---- serve
FROM nginx:1.27-alpine
COPY --from=build /app/dist /usr/share/nginx/html
COPY deploy/web/nginx.conf /etc/nginx/conf.d/default.conf
COPY deploy/web/40-runtime-config.sh /docker-entrypoint.d/40-runtime-config.sh
RUN chmod +x /docker-entrypoint.d/40-runtime-config.sh
EXPOSE 80
HEALTHCHECK --interval=10s --timeout=3s --retries=5 CMD wget -qO- http://127.0.0.1/ >/dev/null || exit 1
