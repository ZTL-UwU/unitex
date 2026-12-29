import { execFile } from "node:child_process"
import { describe, expect, test } from "vitest"

const root = new URL("..", import.meta.url).pathname

interface Message {
  ruleId: string | null
  fatal?: boolean
}

/** Runs `bun lint`, with the repository's own rules, on code that is not on disk. */
function lint(filePath: string, code: string) {
  const args = ["lint", "--no-script", "--no-type-aware", "--format", "json"]
  return new Promise<Message[]>((resolve, reject) => {
    const bun = execFile(
      "bun",
      [...args, "--stdin", "--stdin-filename", filePath],
      { cwd: root },
      // It fails if it finds something. If it cannot run, it prints no JSON.
      (_error, stdout, stderr) => {
        try {
          const results = JSON.parse(stdout) as { messages: Message[] }[]
          expect(results, `${filePath} is linted`).toHaveLength(1)
          resolve(results[0]!.messages)
        } catch (error) {
          reject(new Error(stderr || stdout, { cause: error }))
        }
      }
    )
    bun.stdin!.end(code)
  })
}

async function brokenRules(filePath: string, code: string) {
  const messages = await lint(filePath, code)
  const fatal = messages.filter((message) => message.fatal)
  expect(fatal, "the sample parses").toEqual([])
  return messages
    .map((message) => message.ruleId)
    .filter(
      (id) => id === "unitex/boundaries" || id === "no-restricted-globals"
    )
}

const boundary = ["unitex/boundaries"]

describe("rejected", () => {
  test.each([
    // monaco-editor, in every form that loads a module
    ["apps/web/src/x.ts", `import { init } from "monaco-editor/editor"`],
    ["apps/web/src/x.ts", `import "monaco-editor"`],
    ["apps/web/src/x.ts", `import type { M } from "monaco-editor"`],
    ["apps/web/src/x.ts", `export * from "monaco-editor"`],
    ["apps/web/src/x.ts", `export { init } from "monaco-editor"`],
    ["apps/web/src/x.ts", `void import("monaco-editor")`],
    ["apps/web/src/x.ts", "void import(`monaco-editor`)"],
    ["apps/web/src/x.ts", `void import("https://esm.sh/monaco-editor@0.58.0")`],
    ["apps/web/src/x.ts", `export type M = import("monaco-editor").M`],
    ["apps/web/src/x.ts", `import.meta.resolve("monaco-editor")`],
    ["apps/web/src/x.ts", `new URL("monaco-editor/w.js", import.meta.url)`],
    ["packages/app-ui/src/x.tsx", `import "monaco-editor"`],
    ["packages/monaco-yjs/src/x.ts", `import "monaco-editor"`],
    // Texyon
    ["apps/web/src/x.ts", `import "@texyon/wasm"`],
    ["apps/web/src/load-texyon.ts", `void import("@texyon/wasm")`],
    ["packages/compiler-api/src/x.ts", `export const id = "@texyon/wasm"`],
    ["apps/web/src/x.ts", "export const u = `/npm/@texyon/wasm/a.wasm`"],
    ["apps/web/src/x.ts", `import "@unitex/compiler-texyon"`],
    ["apps/web/src/x.ts", `void import("@unitex/compiler-texyon")`],
    ["apps/web/src/load-texyon.ts", `import "@unitex/compiler-texyon"`],
    [
      "apps/web/src/load-texyon.ts",
      `import type { T } from "@unitex/compiler-texyon"`,
    ],
    ["packages/app-ui/src/x.ts", `void import("@unitex/compiler-texyon")`],
    ["apps/server/src/x.ts", `import "@unitex/compiler-texyon/policy/x"`],
    // realtime-tex and LuaTeX
    ["apps/web/src/x.ts", `import "@unitex/rtex-engine/host.mjs"`],
    ["apps/web/src/load-rtex.ts", `void import("@unitex/rtex-engine")`],
    ["apps/web/src/x.ts", "export const u = `/npm/@unitex/rtex-engine/a.wasm`"],
    ["apps/web/src/x.ts", `import "@unitex/compiler-rtex"`],
    ["apps/web/src/x.ts", `void import("@unitex/compiler-rtex")`],
    ["apps/web/src/load-rtex.ts", `import "@unitex/compiler-rtex"`],
    ["packages/app-ui/src/x.ts", `void import("@unitex/compiler-rtex")`],
    ["apps/server/src/x.ts", `import "@unitex/compiler-rtex/policy/x"`],
    [
      "apps/web/src/load-rtex.ts",
      `import type { T } from "@unitex/compiler-rtex"`,
    ],
    [
      "apps/web/src/load-rtex.ts",
      `void import("@unitex/compiler-rtex/driver")`,
    ],
    ["apps/web/src/x.ts", `export * from "@unitex/compiler-rtex?raw"`],
    [
      "apps/web/src/x.ts",
      `void import("https://esm.sh/@unitex/compiler-rtex@1")`,
    ],
    ["apps/web/src/x.ts", `new URL("@unitex/compiler-rtex", import.meta.url)`],
    ["apps/web/src/x.ts", `import "../../../packages/compiler-rtex/src"`],
    ["apps/web/src/x.ts", `import "@unitex/compiler-rtex/storage/x"`],
    // checkpoint LuaTeX engine
    ["apps/web/src/x.ts", `import "@unitex/tex-engine/luatex.mjs"`],
    ["apps/web/src/load-tex.ts", `void import("@unitex/tex-engine")`],
    ["apps/web/src/x.ts", "export const u = `/npm/@unitex/tex-engine/a.wasm`"],
    ["apps/web/src/load-tex.ts", `void import("@unitex/rtex-engine")`],
    ["apps/web/src/x.ts", `import "@unitex/compiler-tex"`],
    ["apps/web/src/x.ts", `void import("@unitex/compiler-tex")`],
    ["apps/web/src/load-tex.ts", `import "@unitex/compiler-tex"`],
    ["packages/app-ui/src/x.ts", `void import("@unitex/compiler-tex")`],
    [
      "apps/web/src/load-tex.ts",
      `import type { T } from "@unitex/compiler-tex"`,
    ],
    ["apps/web/src/load-tex.ts", `void import("@unitex/compiler-tex/store")`],
    ["apps/web/src/x.ts", `import "../../../packages/compiler-tex/src"`],
    ["apps/server/src/x.ts", `import "@unitex/compiler-tex/policy/x"`],
    ["apps/web/src/x.ts", `import "@unitex/compiler-tex/storage/x"`],
    // compiler-tex and compiler-rtex are completely isolated from each other
    ["packages/compiler-tex/src/x.ts", `import "@unitex/rtex-engine/host.mjs"`],
    ["packages/compiler-tex/src/x.ts", `import "@unitex/compiler-rtex"`],
    ["packages/compiler-tex/src/x.ts", `import "@unitex/compiler-rtex/policy"`],
    [
      "packages/compiler-tex/src/x.ts",
      `import "@unitex/compiler-rtex/storage"`,
    ],
    [
      "packages/compiler-rtex/src/x.ts",
      `import "@unitex/tex-engine/luatex.mjs"`,
    ],
    ["packages/compiler-rtex/src/x.ts", `import "@unitex/compiler-tex"`],
    ["packages/compiler-rtex/src/x.ts", `import "@unitex/compiler-tex/policy"`],
    [
      "packages/compiler-rtex/src/x.ts",
      `import "@unitex/compiler-tex/storage"`,
    ],
    // Workspace structure
    ["packages/ui/src/x.ts", `import "@unitex/project-model"`],
    ["packages/ui/src/x.ts", `import "../../app-ui/src/index.ts"`],
    ["packages/editor/src/x.ts", `import "@unitex/web"`],
    ["packages/app-ui/src/x.ts", `import "@unitex/workspace"`],
    ["apps/web/src/x.ts", `import "../../../packages/compiler-texyon/src"`],
    ["apps/web/src/x.ts", `import type { App } from "@unitex/server"`],
  ])("%s: %s", async (file, code) => {
    expect(await brokenRules(file, code)).toEqual(boundary)
  })

  test("app logic in packages/ui", async () => {
    expect(
      await brokenRules("packages/ui/src/x.ts", `void fetch("/api")`)
    ).toEqual(["no-restricted-globals"])
  })
})

describe("allowed", () => {
  test.each([
    ["packages/editor/src/x.ts", `import "monaco-editor/editor"`],
    ["packages/monaco-yjs/src/x.test.ts", `import "monaco-editor"`],
    ["packages/monaco-yjs/test/x.ts", `import "monaco-editor-core"`],
    ["packages/compiler-texyon/src/x.ts", `import "@texyon/wasm"`],
    ["apps/web/src/load-texyon.ts", `void import("@unitex/compiler-texyon")`],
    ["apps/server/src/x.ts", `import "@unitex/compiler-texyon/policy"`],
    [
      "packages/compiler-rtex/src/x.ts",
      `import "@unitex/rtex-engine/host.mjs"`,
    ],
    ["apps/web/src/load-rtex.ts", `void import("@unitex/compiler-rtex")`],
    ["apps/web/src/x.ts", `import "@unitex/compiler-rtex/storage"`],
    ["apps/server/src/x.ts", `import "@unitex/compiler-rtex/policy"`],
    [
      "packages/compiler-tex/src/x.ts",
      `import "@unitex/tex-engine/luatex.mjs"`,
    ],
    ["apps/web/src/load-tex.ts", `void import("@unitex/compiler-tex")`],
    ["apps/web/src/x.ts", `import "@unitex/compiler-tex/storage"`],
    ["apps/server/src/x.ts", `import "@unitex/compiler-tex/policy"`],
    ["apps/web/src/x.ts", `import "@unitex/server-api"`],
    ["packages/app-ui/src/x.ts", `import "@unitex/ui/components/button"`],
    ["packages/ui/src/components/x.tsx", `import "@unitex/ui/lib/utils"`],
    ["packages/ui/src/components/x.tsx", `import "../lib/utils.ts"`],
    ["apps/web/src/x.ts", `import "./monaco-editor-panel.ts"`],
  ])("%s: %s", async (file, code) => {
    expect(await brokenRules(file, code)).toEqual([])
  })
})
