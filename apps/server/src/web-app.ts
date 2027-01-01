import { isRtexWorker, rtexWorkerPolicy } from "@unitex/compiler-rtex/policy"
import {
  isTexyonWorker,
  texyonWorkerPolicy,
} from "@unitex/compiler-texyon/policy"
import { isTypstWorker, typstWorkerPolicy } from "@unitex/compiler-typst/policy"
import { pagePolicy } from "@unitex/workspace/policy"
import { serveStatic } from "@hono/node-server/serve-static"
import { Hono } from "hono"

/**
 * Serves the build of the web app. Addresses inside the app, such as
 * `/projects/…`, get its page too, but only when a browser opens them: a script
 * or a package that is missing has to fail, not to arrive as a page.
 */
export function createWebApp(
  folder: string,
  origin: string,
  /** Where else the page may get files from. */
  filesOrigin?: string,
  /** Where the LaTeX engine gets TeX Live's files from, if not here. */
  texliveBase?: string
): Hono {
  // The page loads files for the LaTeX engine ahead.
  const others = new Set(
    [filesOrigin, texliveBase && new URL(texliveBase).origin].filter(Boolean)
  )
  const ownPolicy = pagePolicy.replace("connect-src 'self'", (self) =>
    [self, ...others].join(" ")
  )
  const policyOf = (path: string) =>
    isTypstWorker(path)
      ? typstWorkerPolicy
      : isTexyonWorker(path)
        ? texyonWorkerPolicy([
            `${origin}/assets/`,
            `${origin}/texlive-packages/`,
          ])
        : isRtexWorker(path)
          ? rtexWorkerPolicy([
              `${origin}/assets/`,
              `${origin}/api/v1/texlive/`,
              ...(texliveBase ? [texliveBase] : []),
            ])
          : ownPolicy

  const app = new Hono()
  app.use(async ({ req, header }, next) => {
    header("content-security-policy", policyOf(req.path))
    header("cross-origin-opener-policy", "same-origin")
    // Vite puts a hash of the content into the names of these files.
    header(
      "cache-control",
      req.path.startsWith("/assets/")
        ? "public, max-age=31536000, immutable"
        : "no-cache"
    )
    await next()
  })
  app.use(serveStatic({ root: folder }))
  const page = serveStatic({ root: folder, path: "index.html" })
  app.use((context, next) =>
    context.req.header("accept")?.includes("text/html") &&
    !context.req.path.startsWith("/assets/")
      ? page(context, next)
      : next()
  )
  app.all("*", (context) => {
    context.header("cache-control", "no-store")
    return context.text("Not found", 404)
  })
  return app
}
