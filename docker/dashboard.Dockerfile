# OfflineSync dashboard image. Build from the repository root:
#   docker build -f docker/dashboard.Dockerfile -t offlinesync-dashboard .
FROM node:22-alpine AS build
WORKDIR /repo
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile --filter @offline-sync/dashboard... \
 && NEXT_TELEMETRY_DISABLED=1 pnpm --dir dashboard build

FROM node:22-alpine
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3100
WORKDIR /app
COPY --from=build /repo/dashboard/.next/standalone ./
COPY --from=build /repo/dashboard/.next/static ./dashboard/.next/static
USER node
EXPOSE 3100
CMD ["node", "dashboard/server.js"]
