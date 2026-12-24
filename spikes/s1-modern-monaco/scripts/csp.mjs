import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"

/** The policy for a built page. Hashes the import map if the page has one. */
export function csp(index, { scheme } = {}) {
  const html = readFileSync(index, "utf8")
  const map = /<script type="importmap">([^]*?)<\/script>/.exec(html)?.[1]
  const hash = map && `'sha256-${createHash("sha256").update(map).digest("base64")}'`
  const self = scheme ?? "'self'"
  return {
    "default-src": ["'none'"],
    "script-src": [self, "'wasm-unsafe-eval'", ...(hash ? [hash] : [])],
    "worker-src": [self],
    "connect-src": [self],
    "style-src": [self, "'unsafe-inline'"],
    "font-src": ["data:"],
    "img-src": ["data:"],
    "base-uri": ["'none'"],
    "form-action": ["'none'"],
    "frame-ancestors": ["'none'"],
  }
}
export const text = (policy) =>
  Object.entries(policy).map(([k, v]) => `${k} ${v.join(" ")}`).join("; ")
