FROM node:24-alpine AS build
WORKDIR /src
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile && pnpm build

# The server is one bundled file, so the running image holds no node_modules.
FROM node:24-alpine
WORKDIR /app
COPY --from=build /src/apps/server/dist/server.mjs ./
COPY --from=build /src/apps/widget/dist ./widget
COPY LICENSE THIRD_PARTY_NOTICES.md ./
RUN mkdir /data && chown node:node /data
USER node
ENV KNOQ_DB=/data/knoq.db KNOQ_WIDGET_DIR=/app/widget KNOQ_SITE_FILE=/app/site.json
CMD ["node", "server.mjs"]
