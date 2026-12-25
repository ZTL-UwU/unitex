/**
 * Builds Tinymist's web package without `typst-ansi-hl` (EUPL-1.2) and its
 * `ansi_colours` (LGPL-3.0-or-later). Both are only for the command
 * `tinymist.exportAnsiHighlight`, which we never use.
 *
 *     rustup toolchain install 1.92.0 --profile minimal \
 *       --target wasm32-unknown-unknown
 *     node tooling/tinymist/build.ts <empty folder outside the repository>
 *
 * Needs Linux on x86-64, Git, rustup, a C compiler, cargo-about and about 2 GB.
 * Set CARGO_BUILD_JOBS to use fewer processors. Writes `tinymist-web-<version>.tgz`
 * and says its checksum. Put it next to this script and its name into the catalog of the
 * root `package.json`. After an update, run `typst-crates.ts` in
 * `apps/web/licenses` with the folder `source`, too.
 */
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
  copyFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"

const tinymist = {
  version: "0.15.14",
  commit: "6675f020fad3fd9405a172041dbc7b03ee7797e2",
}
/** Ours, so that nobody takes one package for the other. */
const version = `${tinymist.version}-unitex.1`
const toolchain = "1.92.0"
const wasmPack = {
  url: "https://github.com/wasm-bindgen/wasm-pack/releases/download/v0.13.1/wasm-pack-v0.13.1-x86_64-unknown-linux-musl.tar.gz",
  sha256: "c539d91ccab2591a7e975bcf82c82e1911b03335c80aa83d67ad25ed2ad06539",
}

const given = process.argv[2]
if (!given) throw new Error("Name an empty folder outside the repository")
const folder = resolve(given)
mkdirSync(folder, { recursive: true })
if (readdirSync(folder).length > 0) throw new Error(`${folder} is not empty`)
const [source, tools, target] = ["source", "tools", "target"].map((name) =>
  join(folder, name)
) as [string, string, string]
mkdirSync(tools)

const sha256 = (data: Uint8Array) =>
  createHash("sha256").update(data).digest("hex")

const env: NodeJS.ProcessEnv = {
  ...process.env,
  RUSTUP_TOOLCHAIN: toolchain,
  CARGO_TARGET_DIR: target,
  PATH: `${tools}:${process.env.PATH}`,
}
function run(command: string, args: string[], cwd = source): string {
  console.log(`> ${command} ${args.join(" ")}`)
  return execFileSync(command, args, {
    cwd,
    env,
    encoding: "utf8",
    maxBuffer: 2 ** 28,
    stdio: ["ignore", "pipe", "inherit"],
  }).trim()
}

const response = await fetch(wasmPack.url)
const archive = new Uint8Array(await response.arrayBuffer())
if (sha256(archive) !== wasmPack.sha256) {
  throw new Error("wasm-pack is not the file that was checked")
}
writeFileSync(join(folder, "wasm-pack.tar.gz"), archive)
const unpackTool = ["--strip-components=1", "--no-same-owner", "-C", tools]
run("tar", ["-xzf", "wasm-pack.tar.gz", ...unpackTool], folder)

const repository = "https://github.com/Myriad-Dreamin/tinymist"
const clone = ["-c", "advice.detachedHead=false", "clone", "--depth", "1"]
run(
  "git",
  [...clone, "--branch", `v${tinymist.version}`, repository, source],
  folder
)
if (run("git", ["rev-parse", "HEAD"]) !== tinymist.commit) {
  throw new Error("The tag points to another commit than the one we checked")
}
const patch = join(import.meta.dirname, "no-ansi-highlight.patch")
run("git", ["apply", patch])

// The same file for everyone: no time of the build, and no names of folders.
env.SOURCE_DATE_EPOCH = run("git", ["log", "-1", "--format=%ct"])
env.VERGEN_GIT_DESCRIBE = `v${version}`
const cargoHome = process.env.CARGO_HOME ?? join(homedir(), ".cargo")
env.RUSTFLAGS = [
  [cargoHome, "/cargo"],
  [source, "/tinymist"],
  [target, "/target"],
]
  .map(([from, to]) => `--remap-path-prefix=${from}=${to}`)
  .join(" ")

const features = ["--no-default-features", "--features", "web,no-content-hint"]
const crate = join(source, "crates/tinymist")
const about = join(import.meta.dirname, "../../apps/web/licenses/about.toml")
// Fails if a licence is not one of those that we accept.
const licences = JSON.parse(
  run(
    "cargo",
    ["about", "generate", "--format", "json", ...features, "--config", about],
    crate
  )
) as { licenses: { used_by: { crate: { name: string } }[] }[] }
const crates = new Set(
  licences.licenses.flatMap(({ used_by }) =>
    used_by.map(({ crate }) => crate.name)
  )
)
console.log(`cargo-about accepts ${crates.size} crates`)

const start = performance.now()
run(
  "wasm-pack",
  ["build", "--target", "web", "--", "--locked", ...features],
  crate
)
console.log(`Built in ${Math.round((performance.now() - start) / 60_000)} min`)

const manifestPath = join(crate, "package.json")
const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
  version: string
  files: string[]
  [key: string]: unknown
}
writeFileSync(
  manifestPath,
  `${JSON.stringify(
    {
      ...manifest,
      version,
      description: `${String(manifest.description)} Changed by unitex: without the command tinymist.exportAnsiHighlight.`,
      files: [...manifest.files, "LICENSE", "no-ansi-highlight.patch"],
    },
    null,
    2
  )}\n`
)
copyFileSync(join(source, "LICENSE"), join(crate, "LICENSE"))
copyFileSync(patch, join(crate, "no-ansi-highlight.patch"))
const [packed] = JSON.parse(
  run(
    "npm",
    ["pack", "--json", "--ignore-scripts", "--pack-destination", folder],
    crate
  )
) as [{ filename: string }]

for (const path of [
  join(crate, "pkg/tinymist_bg.wasm"),
  join(folder, packed.filename),
]) {
  const digest = sha256(readFileSync(path))
  console.log(`${path}\n  ${statSync(path).size} bytes, sha256 ${digest}`)
}
