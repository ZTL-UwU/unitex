/**
 * Writes `tex-fmt-crates.txt`: the licences of the Rust crates inside the
 * WebAssembly file of tex-fmt, which its package does not contain.
 *
 *     git clone --depth 1 --branch v<version> \
 *       https://github.com/WGUNDERWOOD/tex-fmt <tex-fmt>
 *     node tooling/licenses/tex-fmt-crates.ts <tex-fmt>
 *
 * Needs Cargo and cargo-about. The folder is code of others: use an empty one.
 */
import { resolve } from "node:path"

import { writeCrates } from "./crates.ts"

const [texFmt] = process.argv.slice(2)
if (!texFmt) throw new Error("Name the folder with the source of tex-fmt")

const heading = `The formatter for LaTeX, tex-fmt, contains these Rust crates.

`
writeCrates("tex-fmt-crates.txt", heading, [[resolve(texFmt), "wasm"]])
