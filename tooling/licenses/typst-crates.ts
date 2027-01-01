/**
 * Writes `typst-crates.txt`: the licences of the Rust crates inside the
 * WebAssembly files of typst.ts and Tinymist, which their packages do not
 * contain.
 *
 *     git clone --depth 1 --branch v<version> \
 *       https://github.com/Myriad-Dreamin/typst.ts <typst.ts>
 *     node tooling/licenses/typst-crates.ts <typst.ts> <tinymist>
 *
 * Tinymist's source is what `tooling/tinymist/build.ts` leaves in `source`.
 * Needs Cargo and cargo-about. The folders are code of others: use empty ones.
 */
import { resolve } from "node:path"

import { writeCrates } from "./crates.ts"

const [typst, tinymist] = process.argv.slice(2)
if (!typst || !tinymist) {
  throw new Error("Name the folders with the source of typst.ts and Tinymist")
}

const heading = `Typst's compiler, page renderer and language server contain these Rust crates.
The fonts named in typst-assets' notice are not in them, except Foxit's.

`
/** With the features that its own `package.json` files build with. */
writeCrates("typst-crates.txt", heading, [
  [resolve(typst, "packages/compiler"), "web,misc"],
  [resolve(typst, "packages/renderer"), "web"],
  [resolve(tinymist, "crates/tinymist"), "web,no-content-hint"],
])
