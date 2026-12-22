FROM node:24-slim AS deps
WORKDIR /app
COPY --from=oven/bun:1.4.4 /usr/local/bin/bun /usr/local/bin/bun
COPY package.json bun.lock ./

FROM deps AS production
RUN bun install --production --frozen-lockfile

FROM deps AS build
RUN bun install --frozen-lockfile
COPY . .
ENV ASTRO_TELEMETRY_DISABLED=1
RUN NODE_OPTIONS=--max-old-space-size=1536 bun run build

FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4321
COPY --from=production /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
COPY migrations ./migrations
COPY scripts/migrate.mjs scripts/import-d1.mjs ./scripts/
USER node
EXPOSE 4321
CMD ["sh", "-c", "node scripts/migrate.mjs && exec node dist/server/entry.mjs"]
