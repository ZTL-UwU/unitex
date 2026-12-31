// Test-only notifications from the real worker. Keep the protocol and the
// production worker free of timing hooks. The tests send normal requests.
import "../src/tex-worker.ts"
import { LiveEdits } from "../src/live.ts"
import { TexSession } from "../src/session.ts"

let pass = 0
const { compile } = TexSession.prototype
TexSession.prototype.compile = function (...args) {
  pass = 0
  return compile.apply(this, args)
}

const { begin, observe } = LiveEdits.prototype
LiveEdits.prototype.begin = function (...args) {
  begin.apply(this, args)
  if (++pass > 1) postMessage({ phase: "further run" })
}
LiveEdits.prototype.observe = function (...args) {
  const checked = this.stats.checked
  const diagnostics = observe.apply(this, args)
  const page = args[1].pages[0]
  if (diagnostics) postMessage({ phase: "waiting" })
  else if (checked !== this.stats.checked) postMessage({ phase: "checking" })
  else if (page?.number === 1) postMessage({ phase: "visible page" })
  else if (page?.number === 3) postMessage({ phase: "continuing" })
  return diagnostics
}
