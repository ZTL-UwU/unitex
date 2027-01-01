import { isRtexWorker, rtexWorkerPolicy } from "@unitex/compiler-rtex/policy"
import { isTexWorker, texWorkerPolicy } from "@unitex/compiler-tex/policy"
import {
  isTexyonWorker,
  texyonBundleUrl,
  texyonWorkerPolicy,
} from "@unitex/compiler-texyon/policy"
import {
  isTypstWorker,
  typstSites,
  typstWorkerPolicy,
} from "@unitex/compiler-typst/policy"
import { createHash } from "node:crypto"

import { pagePolicyWith } from "@unitex/workspace/policy"
import { serveStatic } from "@hono/node-server/serve-static"
import { Hono } from "hono"

/** The service worker of the app has the same. */
const workerPath = /^\/assets\/(?:[\w-]+-)?worker-[\w-]+\.js$/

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
  /** Where the engines for LuaLaTeX get TeX Live's files from, if not here. */
  texliveBase?: string
): Hono {
  const ownPolicy = pagePolicyWith([
    ...typstSites,
    ...(filesOrigin ? [filesOrigin] : []),
    // The page looks for TeX Live, and has a worker that loads some of it ahead.
    ...(texliveBase ? [texliveBase] : []),
  ])
  const readable = [
    `${origin}/assets/`,
    `${origin}/api/v1/texlive/`,
    ...(texliveBase ? [texliveBase] : []),
  ]
  const policyOf = (path: string) =>
    isTypstWorker(path)
      ? typstWorkerPolicy
      : isTexyonWorker(path)
        ? texyonWorkerPolicy([`${origin}/assets/`, texyonBundleUrl])
        : isRtexWorker(path)
          ? rtexWorkerPolicy(readable)
          : isTexWorker(path)
            ? texWorkerPolicy(readable)
            : ownPolicy

  const app = new Hono()
  app.use(async (context, next) => {
    const { req } = context
    const policy = policyOf(req.path)
    context.header("content-security-policy", policy)
    context.header("cross-origin-opener-policy", "same-origin")
    // Vite puts a hash of the content into the names of these files. But the
    // settings change the policies of workers, which browsers keep with them.
    const isWorker = workerPath.test(req.path)
    context.header(
      "cache-control",
      req.path.startsWith("/assets/") && !isWorker
        ? "public, max-age=31536000, immutable"
        : "no-cache"
    )
    if (!isWorker) return next()
    const tag = createHash("sha256").update(policy).digest("hex").slice(0, 16)
    // A proxy that compresses the file may change what is around it.
    if (req.header("if-none-match")?.includes(tag))
      return context.body(null, 304)
    await next()
    if (context.res.ok) context.header("etag", `W/"${tag}"`)
    return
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
