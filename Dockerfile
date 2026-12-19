# Ready by Daylight — Local Organizer Sandbox Container
FROM node:22-slim AS builder

ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable pnpm

WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/catalog/package.json packages/catalog/tsconfig.json ./packages/catalog/
COPY packages/core/package.json packages/core/tsconfig.json ./packages/core/
COPY packages/sheet/package.json packages/sheet/tsconfig.json ./packages/sheet/
COPY apps/web/package.json apps/web/tsconfig.json ./apps/web/
COPY apps/sandbox/package.json apps/sandbox/tsconfig.json ./apps/sandbox/
COPY apps/api/package.json apps/api/tsconfig.json ./apps/api/

RUN pnpm install --frozen-lockfile

COPY packages ./packages
COPY apps/web ./apps/web
COPY apps/sandbox ./apps/sandbox

RUN pnpm --filter @rbd/web build && pnpm --filter @rbd/sandbox build

FROM node:22-slim AS runtime

ENV NODE_ENV=production
ENV RBD_WEB_DIST=/app/apps/web/dist
ENV RBD_WORKSPACE=/workspace
ENV PORT=4321

WORKDIR /app
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/apps/sandbox/node_modules ./apps/sandbox/node_modules
COPY --from=builder /app/apps/sandbox/package.json ./apps/sandbox/package.json
COPY --from=builder /app/apps/sandbox/dist ./apps/sandbox/dist
COPY --from=builder /app/apps/web/dist ./apps/web/dist

VOLUME ["/workspace"]
EXPOSE 4321

ENTRYPOINT ["node", "/app/apps/sandbox/dist/cli.mjs"]
CMD ["serve", "/workspace", "--port", "4321", "--host", "0.0.0.0"]
