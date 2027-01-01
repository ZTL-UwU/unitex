import { isRtexWorker, rtexWorkerPolicy } from "@unitex/compiler-rtex/policy"
import { isTexWorker, texWorkerPolicy } from "@unitex/compiler-tex/policy"
import {
  isTexyonWorker,
  texyonBundleUrl,
  texyonWorkerPolicy,
} from "@unitex/compiler-texyon/policy"
import { isTypstWorker, typstWorkerPolicy } from "@unitex/compiler-typst/policy"
import {
  isTinymistWorker,
  tinymistWorkerPolicy,
} from "@unitex/language-typst/policy"
import { pagePolicyWith } from "@unitex/workspace/policy"
import type { Connect, Plugin } from "vite"

/** Vite's own client and React's need scripts in the page while developing. */
const devPagePolicy = (pagePolicy: string) =>
  pagePolicy.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'")
/** There, a worker is many files, which Vite serves one by one. */
const devWorkerPolicy = (scripts: string) =>
  `default-src 'none'; script-src 'self' ${scripts}; worker-src 'self'; connect-src 'self' blob: ${texyonBundleUrl}`

const devPolicy = (path: string, _origin: string, pagePolicy: string) =>
  path.endsWith("/typst-worker.ts")
    ? devWorkerPolicy("'unsafe-eval' 'wasm-unsafe-eval'")
    : /\/(?:texyon-(?:engine-)?worker|r?tex-worker|tinymist-worker)\.ts$/.test(
          path
        )
      ? devWorkerPolicy("'wasm-unsafe-eval'")
      : devPagePolicy(pagePolicy)

const policy = (path: string, origin: string, pagePolicy: string) =>
  isTypstWorker(path)
    ? typstWorkerPolicy
    : isTexyonWorker(path)
      ? texyonWorkerPolicy([`${origin}/assets/`, texyonBundleUrl])
      : isRtexWorker(path)
        ? rtexWorkerPolicy([`${origin}/assets/`, `${origin}/api/v1/texlive/`])
        : isTexWorker(path)
          ? texWorkerPolicy([`${origin}/assets/`, `${origin}/api/v1/texlive/`])
          : isTinymistWorker(path)
            ? tinymistWorkerPolicy
            : pagePolicy

/**
 * Sends the content security policies, so that what they forbid already fails
 * here. The servers that users get send their own. `sites` are those that the page
 * may connect to.
 */
export function policies(sites: readonly string[] = []): Plugin {
  const pagePolicy = pagePolicyWith(sites)
  const send =
    (policyOf: typeof policy): Connect.NextHandleFunction =>
    (request, response, next) => {
      const { pathname, origin } = new URL(
        request.url ?? "/",
        `http://${request.headers.host}`
      )
      response.setHeader(
        "content-security-policy",
        policyOf(pathname, origin, pagePolicy)
      )
      next()
    }
  return {
    name: "unitex:policies",
    configureServer: ({ middlewares }) => void middlewares.use(send(devPolicy)),
    configurePreviewServer: ({ middlewares }) =>
      void middlewares.use(send(policy)),
  }
}
