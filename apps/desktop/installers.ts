import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
  chmodSync,
  closeSync,
  copyFileSync,
  cpSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs"
import { basename, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { download } from "@electron/get"
import { Resvg } from "@resvg/resvg-js"
import { getAppImageTools } from "app-builder-lib/out/toolsets/linux.js"
import { Arch, build } from "electron-builder"
import checksums from "electron/checksums.json" with { type: "json" }
import electron from "electron/package.json" with { type: "json" }
import desktop from "./package.json" with { type: "json" }

const root = resolve(import.meta.dirname, "../..")
const output = join(root, "node_modules/.cache/installers")
const stage = join(output, "stage")
const icons = join(output, "icons")
const { productName, version, description, license, main } = desktop
const manifest = {
  name: productName,
  desktopName: "unitex.desktop",
  productName,
  version,
  description,
  license,
  main,
  author: "unitex",
  homepage: "https://github.com/ZTL-UwU/unitex",
}
const linux = process.platform === "linux"
const mac = process.platform === "darwin"

// Fix the SVG's system fallback so the glyph doesn't vary between runners.
// Builder converts the padded master PNG on macOS and Windows. Linux desktops
// look only in the folders of the usual sizes, so it gets one file for each.
function icon() {
  const svg = readFileSync(
    join(root, "apps/web/public/icon.svg"),
    "utf8"
  ).replace(/font-family="[^"]+"/, 'font-family="Liberation Sans"')
  const padding = mac ? 12 : linux ? 0 : 4
  const size = 64 + 2 * padding
  const padded = svg.replace(
    'viewBox="0 0 64 64"',
    `viewBox="-${padding} -${padding} ${size} ${size}"`
  )
  const fontFiles = [
    join(root, "packages/preview/fonts/LiberationSans-Bold.ttf"),
  ]
  mkdirSync(icons, { recursive: true })
  for (const value of linux ? [16, 24, 32, 48, 64, 128, 256, 512] : [1024]) {
    const image = new Resvg(padded, {
      font: { loadSystemFonts: false, fontFiles },
      fitTo: { mode: "width", value },
    })
    writeFileSync(join(icons, `${value}x${value}.png`), image.render().asPng())
  }
  return linux ? icons : join(icons, "1024x1024.png")
}

// Builder's script removes the link and the AppArmor profile on upgrades too.
// If the upgrade then fails, the old version stays installed without them.
function afterRemove() {
  const template = readFileSync(
    fileURLToPath(
      import.meta.resolve("app-builder-lib/templates/linux/after-remove.tpl")
    ),
    "utf8"
  )
  const file = join(output, "after-remove.tpl")
  writeFileSync(
    file,
    template.replace(
      "#!/bin/bash\n",
      '#!/bin/bash\ncase "$1" in remove | purge) ;; *) exit 0 ;; esac\n'
    )
  )
  return file
}

// The AppImage starts the same program with the same arguments. Where Ubuntu
// keeps programs without an AppArmor profile from making namespaces, Chromium
// stops with advice that can't work in an image, so say what does.
async function appImage() {
  const { mksquashfs, runtime } = await getAppImageTools("1.0.3", Arch.x64)
  const dir = join(output, "linux-unpacked")
  const file = join(output, `unitex-${version}-linux-x64.AppImage`)
  copyFileSync(join(icons, "512x512.png"), join(dir, "unitex.png"))
  copyFileSync(join(dir, "unitex.png"), join(dir, ".DirIcon"))
  writeFileSync(
    join(dir, "unitex.desktop"),
    [
      "[Desktop Entry]",
      "Type=Application",
      "Name=unitex",
      `Comment=${description}`,
      "Exec=unitex",
      "Icon=unitex",
      "Terminal=false",
      "StartupWMClass=unitex",
      "Categories=Office;",
      "",
    ].join("\n")
  )
  writeFileSync(
    join(dir, "AppRun"),
    `#!/bin/sh
app="\${APPDIR:-\${0%/*}}/unitex"
restricted=$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null)
[ "$restricted" = 1 ] || exec "$app" "$@"
[ "$app" != /opt/unitex/unitex ] || exec "$app" "$@"
"$app" "$@"
status=$?
if [ "$status" -gt 128 ]; then
  echo "unitex stopped. This system may not let an AppImage use the sandbox that unitex needs. Install the Debian package (.deb) of unitex instead." >&2
fi
exit "$status"
`,
    { mode: 0o755 }
  )
  const header = readFileSync(runtime)
  execFileSync(
    mksquashfs,
    [
      dir,
      file,
      "-offset",
      String(header.length),
      "-all-root",
      "-noappend",
      "-no-xattrs",
      "-no-progress",
      "-processors",
      "2",
      "-comp",
      "zstd",
    ],
    { stdio: "inherit" }
  )
  const fd = openSync(file, "r+")
  writeSync(fd, header)
  closeSync(fd)
  chmodSync(file, 0o755)
}

rmSync(output, { recursive: true, force: true })
mkdirSync(stage, { recursive: true })
writeFileSync(join(stage, "package.json"), JSON.stringify(manifest))
cpSync(join(import.meta.dirname, "dist"), join(stage, "dist"), {
  recursive: true,
  filter: (file) => !file.endsWith(".licences.json"),
})
const zip = await download(electron.version, { checksums })
const sha256 = (file: string) =>
  createHash("sha256").update(readFileSync(file)).digest("hex")
assert.equal(sha256(zip), (checksums as Record<string, string>)[basename(zip)])
const given = (key: string) => Boolean(process.env[key]?.trim())
assert(
  ["", "0", "1"].includes(process.env.UNITEX_SIGN ?? ""),
  "UNITEX_SIGN must be 1 or 0"
)
const signing = process.env.UNITEX_SIGN === "1" && !linux
if (signing) {
  // Builder would leave the app unsigned there and still succeed.
  assert.notEqual(process.env.GITHUB_EVENT_NAME, "pull_request")
  for (const key of mac
    ? ["CSC_LINK", "CSC_KEY_PASSWORD"]
    : ["WIN_CSC_LINK", "WIN_CSC_KEY_PASSWORD"])
    assert(given(key), "Missing " + key)
  if (mac)
    assert(
      ["APPLE_API_KEY", "APPLE_API_KEY_ID", "APPLE_API_ISSUER"].every(given) ||
        ["APPLE_ID", "APPLE_APP_SPECIFIC_PASSWORD", "APPLE_TEAM_ID"].every(
          given
        ),
      "Missing the App Store Connect key or the Apple ID for notarisation"
    )
} else {
  for (const key of ["CSC_LINK", "WIN_CSC_LINK"])
    assert(!given(key), key + " is set without UNITEX_SIGN=1")
  process.env.CSC_IDENTITY_AUTO_DISCOVERY = "false"
  // Lets pull requests sign ad hoc, as releases without a certificate do.
  process.env.CSC_FOR_PULL_REQUEST = "true"
}
await build({
  projectDir: stage,
  publish: "never",
  config: {
    appId: "org.unitex.desktop",
    productName,
    directories: { output, buildResources: icons },
    artifactName: "unitex-${version}-${os}-${arch}.${ext}",
    electronVersion: electron.version,
    electronDist: zip,
    npmRebuild: false,
    asar: true,
    files: ["dist/**/*", "package.json"],
    extraResources: [{ from: join(root, "LICENSE"), to: "LICENSE" }],
    afterPack: async ({ appOutDir, packager }) => {
      rmSync(join(packager.getResourcesDir(appOutDir), "default_app.asar"), {
        force: true,
      })
      rmSync(join(appOutDir, "version"), { force: true })
    },
    electronFuses: {
      runAsNode: false,
      enableCookieEncryption: true,
      enableNodeOptionsEnvironmentVariable: false,
      enableNodeCliInspectArguments: false,
      enableEmbeddedAsarIntegrityValidation: true,
      onlyLoadAppFromAsar: true,
      grantFileProtocolExtraPrivileges: false,
    },
    icon: icon(),
    publish: null,
    forceCodeSigning: signing,
    linux: {
      target: ["deb"],
      syncDesktopName: true,
      category: "Office",
      maintainer: "unitex",
      synopsis: description,
    },
    deb: { afterRemove: linux ? afterRemove() : undefined },
    mac: {
      target: ["dmg"],
      identity: signing ? undefined : "-",
      hardenedRuntime: signing,
      notarize: signing,
      entitlements: join(import.meta.dirname, "entitlements.mac.plist"),
      entitlementsInherit: join(import.meta.dirname, "entitlements.mac.plist"),
      category: "public.app-category.productivity",
    },
    win: {
      target: ["nsis"],
      signExecutable: signing,
      signtoolOptions: { signingHashAlgorithms: ["sha256"] },
    },
    nsis: {
      oneClick: true,
      packElevateHelper: false,
      perMachine: false,
      allowElevation: false,
      deleteAppDataOnUninstall: false,
    },
  },
})
if (linux) await appImage()
const files = readdirSync(output).filter((file) =>
  /\.(AppImage|deb|dmg|exe)$/.test(file)
)
assert.equal(files.length, linux ? 2 : 1)
writeFileSync(
  join(output, "SHA256SUMS"),
  files
    .map((file) => {
      const path = join(output, file)
      console.log(file, statSync(path).size, "bytes")
      return `${sha256(path)}  ${file}\n`
    })
    .join("")
)
