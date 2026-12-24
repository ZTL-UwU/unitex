import { join } from "node:path"
import { packager } from "@electron/packager"

const root = join(import.meta.dirname, "..")
const keep = [/^$/, /^\/package\.json$/, /^\/electron(\/|$)/, /^\/dist(\/|$)/, /^\/scripts(\/csp\.mjs)?$/]
console.log(
  await packager({
    dir: root, out: join(root, "out"), name: "s1", platform: "linux", arch: "x64",
    asar: true, overwrite: true, prune: false, quiet: true,
    ignore: (path) => !keep.some((k) => k.test(path)),
  })
)
