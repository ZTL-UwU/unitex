FROM node:26.15.1-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS manifests
COPY --from=oven/bun:1.5.0-slim@sha256:87bb0c95059d336a4f0eeb75385e4035a6027e7323ac0d91587c2fa83e44123d /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /src
# Copy only manifests, patches, and local tarballs so this layer stays cached
# when only source files change.
COPY package.json bun.lock bunfig.toml ./
COPY patches/ ./patches/
COPY tooling/tinymist/*.tgz ./tooling/tinymist/
COPY apps/compile-worker/package.json ./apps/compile-worker/
COPY apps/desktop/package.json ./apps/desktop/
COPY apps/server/package.json ./apps/server/
COPY apps/web/package.json ./apps/web/
COPY packages/app-ui/package.json ./packages/app-ui/
COPY packages/bibtex/package.json ./packages/bibtex/
COPY packages/compiler-api/package.json ./packages/compiler-api/
COPY packages/compiler-node/package.json ./packages/compiler-node/
COPY packages/compiler-rtex/package.json ./packages/compiler-rtex/
COPY packages/compiler-tex/package.json ./packages/compiler-tex/
COPY packages/compiler-texyon/package.json ./packages/compiler-texyon/
COPY packages/compiler-typst/package.json ./packages/compiler-typst/
COPY packages/editor/package.json ./packages/editor/
COPY packages/history/package.json ./packages/history/
COPY packages/language-latex/package.json ./packages/language-latex/
COPY packages/language-typst/package.json ./packages/language-typst/
COPY packages/monaco-yjs/package.json ./packages/monaco-yjs/
COPY packages/preview/package.json ./packages/preview/
COPY packages/project-folder/package.json ./packages/project-folder/
COPY packages/project-model/package.json ./packages/project-model/
COPY packages/server-api/package.json ./packages/server-api/
COPY packages/ui/package.json ./packages/ui/
COPY packages/workspace/package.json ./packages/workspace/

# Only what the server needs to run. Its build contains our own packages. Peers
# are optional here: Better Auth would bring Vitest and more along.
FROM manifests AS production
RUN bun install --frozen-lockfile --production --omit peer \
      --filter @unitex/server --linker hoisted \
 && rm -rf node_modules/@unitex node_modules/.cache

FROM manifests AS build
RUN bun install --frozen-lockfile
COPY . .
ARG UNITEX_RTEX=on
ARG UNITEX_TEX=on
ARG UNITEX_TEXYON=on
RUN bun run --cwd apps/web build && bun run --cwd apps/server build \
 && node tooling/licences.ts --server

FROM oven/bun:1.5.0-alpine@sha256:7e147893b5d516a55e86dddb9e2613c9ff255533f43d88ae870f5fc86e897645 AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    UNITEX_HOST=0.0.0.0 \
    UNITEX_PORT=3000 \
    UNITEX_WEB_FOLDER=/app/web \
    UNITEX_DATA_FOLDER=/data

COPY --from=production /src/node_modules ./node_modules
COPY --from=build /src/apps/server/package.json ./package.json
COPY --from=build /src/apps/server/dist ./dist
COPY --from=build /src/apps/server/drizzle ./drizzle
COPY --from=build /src/apps/web/dist ./web
COPY --from=build /src/LICENSE ./LICENSE
COPY --from=build /src/tooling/licenses/bun-1.5.0.txt /usr/local/share/licenses/bun.txt

RUN mkdir -p /data && chown bun:bun /data
USER bun
EXPOSE 3000

HEALTHCHECK --interval=15s --timeout=5s --start-period=15s --retries=3 \
  CMD ["bun", "--no-env-file", "--no-install", "-e", "fetch(`http://127.0.0.1:${process.env.UNITEX_PORT||3000}/api/health`,{signal:AbortSignal.timeout(4000)}).then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]

ENTRYPOINT []
# Bun would also read `.env` files, and install packages that are missing.
CMD ["bun", "--no-env-file", "--no-install", "dist/main.js"]
