FROM node:26.15.1-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS base
ENV PNPM_HOME="/pnpm" \
    PATH="/pnpm:$PATH" \
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 \
    ELECTRON_SKIP_BINARY_DOWNLOAD=1
RUN npm install --global --no-fund --no-audit pnpm@12.30.1

FROM base AS deps
WORKDIR /src
# Copy only manifests, patches, and local tarballs so this layer stays cached
# when only source files change.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches/ ./patches/
COPY tooling/tinymist/*.tgz ./tooling/tinymist/
COPY apps/compile-worker/package.json ./apps/compile-worker/
COPY apps/desktop/package.json ./apps/desktop/
COPY apps/server/package.json ./apps/server/
COPY apps/web/package.json ./apps/web/
COPY packages/app-ui/package.json ./packages/app-ui/
COPY packages/compiler-api/package.json ./packages/compiler-api/
COPY packages/compiler-node/package.json ./packages/compiler-node/
COPY packages/compiler-texyon/package.json ./packages/compiler-texyon/
COPY packages/compiler-typst/package.json ./packages/compiler-typst/
COPY packages/editor/package.json ./packages/editor/
COPY packages/language-latex/package.json ./packages/language-latex/
COPY packages/language-typst/package.json ./packages/language-typst/
COPY packages/monaco-yjs/package.json ./packages/monaco-yjs/
COPY packages/preview/package.json ./packages/preview/
COPY packages/project-model/package.json ./packages/project-model/
COPY packages/server-api/package.json ./packages/server-api/
COPY packages/ui/package.json ./packages/ui/
COPY packages/workspace/package.json ./packages/workspace/
RUN pnpm install --frozen-lockfile

FROM deps AS build
COPY . .
RUN pnpm --filter @unitex/web build \
 && pnpm --filter @unitex/server build \
 && pnpm --filter @unitex/server deploy --prod /deploy \
 && rm -rf /deploy/node_modules/@unitex /deploy/node_modules/.pnpm/@unitex+*

FROM node:26.15.1-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    UNITEX_HOST=0.0.0.0 \
    UNITEX_PORT=3000 \
    UNITEX_WEB_FOLDER=/app/web \
    UNITEX_DATA_FOLDER=/data

COPY --from=build /deploy/node_modules ./node_modules
COPY --from=build /src/apps/server/package.json ./package.json
COPY --from=build /src/apps/server/dist ./dist
COPY --from=build /src/apps/server/drizzle ./drizzle
COPY --from=build /src/apps/web/dist ./web
COPY --from=build /src/LICENSE ./LICENSE

RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 3000

HEALTHCHECK --interval=15s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.UNITEX_PORT||3000}/api/health`,{signal:AbortSignal.timeout(4000)}).then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]

ENTRYPOINT []
CMD ["node", "dist/main.js"]
