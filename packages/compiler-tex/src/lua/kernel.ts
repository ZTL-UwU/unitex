import { sha256 } from "../sha256.ts"
import review from "./review.json" with { type: "json" }

export const kernel = "/texmf-dist/tex/latex/l3kernel/expl3.lua"

// Only for the format's initial require. Do not change the file visible to
// the document. Both the original and the result are pinned, so a change
// needs a fresh review of all writes. Preserve the kernel's line numbers.
export function instrument(bytes: Uint8Array) {
  if (sha256(bytes) !== review.kernel) return bytes
  const lines = new TextDecoder().decode(bytes).split("\n")
  const after = (line: number, code: string) => {
    lines[line - 1] += " " + code
  }
  after(527, 'local watch = dofile("/unitex/states.lua")')
  after(529, "for i,t in pairs(tables) do watch.remember(i,t) end")
  after(541, "watch.remember(i,current_table)")
  after(560, "watch.written(t)") // grow with zeros
  after(570, "watch.written(t,i)") // checked assignment
  after(582, "watch.written(t,i)") // unchecked assignment
  after(588, "watch.written(t,#t > 0 and #t or nil)") // clear
  after(637, "watch.written(t,from)") // range
  after(649, "watch.install(__pdf_objects_named,__pdf_objects_indexed)")
  after(654, "watch.changed()")
  after(678, "watch.changed()") // even if the index is invalid
  return new TextEncoder().encode(lines.join("\n"))
}
