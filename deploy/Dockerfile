# API and worker share one image; the compose file picks the command.
FROM node:24-alpine AS build
RUN npm install -g pnpm@12.16.1
WORKDIR /repo
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY packages ./packages
COPY apps/api ./apps/api
COPY apps/worker ./apps/worker
RUN pnpm install --frozen-lockfile --filter @floorline/api... --filter @floorline/worker... --filter @floorline/db...
RUN pnpm --filter @floorline/api build && pnpm --filter @floorline/worker build

FROM node:24-alpine AS deps
RUN npm install -g pnpm@12.16.1
WORKDIR /app
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY packages/core/package.json packages/core/
COPY packages/db/package.json packages/db/
COPY packages/domain/package.json packages/domain/
COPY packages/telegram/package.json packages/telegram/
COPY packages/g2-ui/package.json packages/g2-ui/
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
RUN pnpm install --frozen-lockfile --prod --ignore-scripts --filter @floorline/api... --filter @floorline/worker...

FROM node:24-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY --from=deps /app ./
COPY --from=build /repo/apps/api/dist ./apps/api/dist
COPY --from=build /repo/apps/worker/dist ./apps/worker/dist
COPY packages/db/drizzle ./packages/db/drizzle
ENV MIGRATIONS_DIR=/app/packages/db/drizzle
ARG BUILD_SHA=dev
ENV BUILD_SHA=${BUILD_SHA}
USER node
EXPOSE 4100
CMD ["node", "apps/api/dist/main.js"]
