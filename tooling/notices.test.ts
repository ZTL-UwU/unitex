import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "vite"
import { afterAll, describe, expect, test } from "vitest"

import { notices, noticesOf, packageFolder } from "./notices.ts"

const root = mkdtempSync(join(tmpdir(), "unitex-notices-"))
afterAll(() => rmSync(root, { recursive: true }))

function packageWith(name: string, files: Record<string, string>): string {
  const folder = join(root, name)
  for (const [path, content] of Object.entries({
    "package.json": JSON.stringify({ name, version: "1.0.0" }),
    ...files,
  })) {
    mkdirSync(join(folder, path, ".."), { recursive: true })
    writeFileSync(join(folder, path), content)
  }
  return folder
}

test.each([
  ["/w/node_modules/.bun/yjs@13.0.0/node_modules/yjs/dist/yjs.mjs", "yjs"],
  ["/w/node_modules/@base-ui/react/esm/a.js", "@base-ui/react"],
  ["\0/w/node_modules/react/index.js?commonjs-module", "react"],
  ["/w/packages/editor/src/index.ts", undefined],
  ["\0vite/preload-helper.js", undefined],
])("finds the package of %j", (module, name) => {
  expect(packageFolder(module)?.split("/node_modules/").at(-1)).toBe(name)
})

const withTexyon = { hasTexyon: true }

describe("the notices", () => {
  test("contain every licence of a package, but not of packages inside", () => {
    const notices = noticesOf(
      [
        packageWith("viewer", {
          LICENSE: "The viewer's terms",
          "fonts/LICENSE_FOXIT": "The font's terms",
          "fonts/LICENSE_LIBERATION": "Terms of a font that is replaced",
          "src/license.js": "code",
          "node_modules/other/LICENSE": "Not in the app",
        }),
      ],
      withTexyon
    )
    expect(notices).toContain("viewer 1.0.0\n\nThe viewer's terms")
    expect(notices).toContain("The font's terms")
    expect(notices).not.toContain("is replaced")
    expect(notices).not.toContain("code\n")
    expect(notices).not.toContain("Not in the app")
  })

  test("contain what isn't in npm packages", () => {
    const notices = noticesOf([], withTexyon)
    expect(notices).toContain("typst 0.15.1")
    expect(notices).toContain("Fonts for Typst 0.15.1")
    expect(notices).toContain("shipped by @unitex/editor")
    expect(notices).toContain("Liberation Fonts 2.1.5")
  })

  test("have Texyon's terms and source only if it is in the build", () => {
    const source = /github\.com\/texyon-org\/texyon\/tree\/[0-9a-f]{40}/
    expect(noticesOf([], withTexyon)).toMatch(source)
    expect(noticesOf([], { hasTexyon: false })).not.toMatch(/texyon/i)
  })

  test.each([
    ["compiler-rtex", "rtex-engine"],
    ["compiler-tex", "tex-engine"],
  ])(
    "have the texts and the source of %s if it is in the build",
    (driver, name) => {
      const engine = join(
        import.meta.dirname,
        `../packages/${driver}/node_modules/@unitex/${name}`
      )
      const { version } = JSON.parse(
        readFileSync(join(engine, "package.json"), "utf8")
      ) as { version: string }
      const source = `releases/tag/${name}-${version}\n`
      const notices = noticesOf([engine], withTexyon)
      expect(notices).toContain(source)
      expect(notices).toContain("LuaTeX, with parts of pdfTeX")
      expect(notices).toContain("\n\nFILES OF TEX LIVE FOR LUALATEX\n")
      // From a page, as text.
      expect(notices).not.toMatch(/<\/?(?:h2|pre|li)\b|&#\d+;/)
      expect(noticesOf([], withTexyon)).not.toContain(`${name}-`)
    }
  )

  test("fail if a package has no licence text", () => {
    expect(() => noticesOf([packageWith("bare", {})], withTexyon)).toThrow(
      /bare 1\.0\.0/
    )
  })

  test("contain packages that only a worker has", async () => {
    const app = packageWith("app", {
      "index.html": `<script type="module" src="/main.js"></script>`,
      "main.js": `new Worker(new URL("./worker.js", import.meta.url), { type: "module" })`,
      "worker.js": `import { text } from "inside"\npostMessage(text)`,
      "node_modules/inside/package.json": `{"name":"inside","version":"2.0.0","main":"index.js","type":"module"}`,
      "node_modules/inside/index.js": `export const text = "Hello"`,
      "node_modules/inside/LICENSE": "The worker's terms",
    })
    const { inApp, inWorkers } = notices(withTexyon)
    const result = await build({
      root: app,
      configFile: false,
      logLevel: "error",
      plugins: [inApp],
      worker: { format: "es", plugins: () => [inWorkers()] },
      build: { write: false },
    })
    const { output } = result as Extract<typeof result, { output: unknown }>
    const file = output.find(
      ({ fileName }) => fileName === "third-party-notices.txt"
    )
    expect(file?.type === "asset" && file.source).toContain(
      "inside 2.0.0\n\nThe worker's terms"
    )
  })
})
