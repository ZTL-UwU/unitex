import { fileURLToPath } from "node:url"
import { defineConfig, type Plugin } from "vite"
import { file, sets } from "./scripts/grammars.mjs"

const variant = process.env.VARIANT ?? "bundled"

/** Lets Vite see the one import that modern-monaco hides from bundlers. */
function modernMonaco(): Plugin {
  const hidden = /import\(\s*\/\* webpackIgnore: true \*\/\s*editorCoreModuleUrl\s*\)/
  return {
    name: "modern-monaco",
    enforce: "pre",
    transform: {
      // The dev server adds `?v=…` to the path.
      filter: { id: /modern-monaco\/dist\/core\.mjs(\?|$)/ },
      handler(code) {
        if (!hidden.test(code))
          throw new Error("modern-monaco changed how it loads its editor core")
        return { code: code.replace(hidden, `import("./editor-core.mjs")`), map: null }
      },
    },
  }
}

/** One lazy chunk per grammar. */
function grammars(): Plugin {
  const id = "\0virtual:grammars"
  return {
    name: "grammars",
    resolveId: (source) => (source === "virtual:grammars" ? id : null),
    load(source) {
      if (source !== id) return null
      const names = [...new Set(Object.values(sets).flat())]
      return `export const grammarSets = ${JSON.stringify(sets)}
const files = {${names.map((n) => `${JSON.stringify(n)}: () => import(${JSON.stringify(file(n))})`)}}
export const loadGrammar = async (name) => (await files[name]()).default`
    },
  }
}

/** The import map that modern-monaco reads out of the page. */
function importMap(): Plugin {
  return {
    name: "import-map",
    transformIndexHtml: () => [
      {
        tag: "script",
        attrs: { type: "importmap" },
        children: JSON.stringify({
          imports: { "modern-monaco/editor-core": "/vendor/modern-monaco@0.5.0/editor-core.mjs" },
        }),
        injectTo: "head-prepend",
      },
    ],
  }
}

export default defineConfig({
  publicDir: variant === "vendor" ? "public" : false,
  resolve: {
    alias: { "#setup": fileURLToPath(new URL(`src/setup-${variant}.ts`, import.meta.url)) },
  },
  plugins: [
    variant === "bundled" && modernMonaco(),
    variant !== "vendor" && grammars(),
    variant === "vendor" && importMap(),
  ],
  // Pre-bundling moves the files and breaks `new URL("./onig.wasm", import.meta.url)`.
  optimizeDeps: { exclude: ["modern-monaco"] },
  worker: { format: "es" },
  build: { outDir: `dist/${variant}`, emptyOutDir: true, target: "esnext" },
})
