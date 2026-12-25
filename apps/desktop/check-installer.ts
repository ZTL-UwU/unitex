import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readFileSync, readdirSync, statSync } from "node:fs"
import { join, normalize, resolve, sep } from "node:path"
import { extractFile, listPackage } from "@electron/asar"
import { FuseV1Options as Fuse, getCurrentFuseWire } from "@electron/fuses"
import { FuseState } from "@electron/fuses/dist/constants.js"
import { checkNotices, checkOutput } from "../../tooling/licences.ts"

const [folder, format] = process.argv.slice(2)
assert(folder)
const root = resolve(import.meta.dirname, "../..")
const output = join(root, "node_modules/.cache/installers")
const electron = join(import.meta.dirname, "node_modules/electron/dist")
const mac = process.platform === "darwin"
const windows = process.platform === "win32"
const binary = windows ? "unitex.exe" : "unitex"
const resources = mac ? "Contents/Resources" : "resources"
const licences = mac ? join(folder, resources) : folder
const archive = join(folder, resources, "app.asar")
const read = (name: string) => readFileSync(name)
const entries = (dir: string) =>
  readdirSync(dir, { recursive: true, encoding: "utf8" }).map((name) =>
    name.split(sep).join("/")
  )

// Start with the pinned distribution. Account for the renamed executable,
// signing, icons, licences and platform installer files.
const allowed = new Set(
  entries(mac ? join(electron, "Electron.app") : electron).map((name) =>
    name
      .replace(/^electron(\.exe)?$/, binary)
      .replace(/^Contents\/MacOS\/Electron$/, "Contents/MacOS/unitex")
      .replaceAll("/Electron Helper", "/unitex Helper")
      .replaceAll("/Electron Login Helper", "/unitex Login Helper")
  )
)
allowed.delete("version")
allowed.delete(resources + "/default_app.asar")
allowed.delete("LICENSE")
allowed.add(resources + "/app.asar")
allowed.add(resources + "/LICENSE")
for (const [original, file] of [
  ["LICENSE", "LICENSE.electron.txt"],
  ["LICENSES.chromium.html", "LICENSES.chromium.html"],
] as const) {
  allowed.add(mac ? resources + "/" + file : file)
  assert(
    read(join(licences, file)).equals(read(join(electron, original))),
    file
  )
}
assert(
  read(join(folder, resources, "LICENSE")).equals(read(join(root, "LICENSE")))
)
if (mac) allowed.add(resources + "/icon.icns")
if (windows) allowed.add("Uninstall unitex.exe")
if (process.platform === "linux") allowed.add("resources/apparmor-profile")
if (format === "AppImage")
  for (const name of ["AppRun", "unitex.desktop", "unitex.png", ".DirIcon"])
    allowed.add(name)
const signature =
  /(^|\/)_CodeSignature(\/CodeResources)?$|^Contents\/CodeResources$/
for (const file of entries(folder))
  assert(
    allowed.has(file) || (mac && signature.test(file)),
    "Unexpected installed file " + file
  )
if (mac)
  execFileSync("codesign", ["--verify", "--deep", "--strict", folder], {
    stdio: "inherit",
  })

// Check the staging tree independently of the archive. Vite records all the
// desktop files, including assets emitted by workers.
const stage = join(output, "stage")
const expected = new Set(["package.json"])
for (const part of ["page", "main"]) {
  const manifest = JSON.parse(
    read(join(import.meta.dirname, "dist", part + ".licences.json")).toString()
  ) as Record<string, unknown>
  for (const file of Object.keys(manifest))
    expected.add("dist/" + part + "/" + file)
}
const staged = entries(stage).filter((name) =>
  statSync(join(stage, name)).isFile()
)
assert.deepEqual(new Set(staged), expected)
assert.deepEqual(
  listPackage(archive, { isPack: false })
    .map((file) => file.slice(1).split(sep).join("/"))
    .sort(),
  entries(stage).sort()
)
for (const name of staged) {
  const path =
    name === "package.json"
      ? join(stage, name)
      : join(import.meta.dirname, name)
  assert(extractFile(archive, normalize(name)).equals(read(path)), name)
}
checkNotices(root)
const text = extractFile(
  archive,
  join("dist", "page", "third-party-notices.txt")
).toString()
for (const file of [
  "tooling/licenses/typst-crates.txt",
  "packages/compiler-typst/fonts/LICENSES.txt",
  "packages/editor/THIRD_PARTY_NOTICES.txt",
  "packages/preview/fonts/LICENSES.txt",
  "apps/desktop/node_modules/electron/LICENSE",
])
  assert(
    text.includes(
      read(join(root, file)).toString().replace(/\r\n?/g, "\n").trim()
    ),
    "Missing the notices of " + file
  )
assert(!staged.some((name) => name.endsWith(".map")), "Contains source maps")
// It knows only paths with slashes. The build is the same on every system.
if (!windows)
  for (const part of ["page", "main"])
    checkOutput(
      root,
      import.meta.dirname,
      join(import.meta.dirname, "dist", part),
      true
    )

const wire = await getCurrentFuseWire(mac ? folder : join(folder, binary))
for (const fuse of [
  Fuse.RunAsNode,
  Fuse.EnableNodeOptionsEnvironmentVariable,
  Fuse.EnableNodeCliInspectArguments,
  Fuse.GrantFileProtocolExtraPrivileges,
])
  assert.equal(wire[fuse], FuseState.DISABLE, Fuse[fuse])
for (const fuse of [
  Fuse.EnableCookieEncryption,
  Fuse.EnableEmbeddedAsarIntegrityValidation,
  Fuse.OnlyLoadAppFromAsar,
])
  assert.equal(wire[fuse], FuseState.ENABLE, Fuse[fuse])
console.log("Installed files, licences and fuses passed")
