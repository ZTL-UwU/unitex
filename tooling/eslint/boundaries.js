import path from "node:path"

/**
 * Package boundaries, from "Editor setup" and "Licensing" in
 * docs/ARCHITECTURE.md. tooling/boundaries.test.ts proves each rule.
 */

const root = path.resolve(import.meta.dirname, "../..")
const scope = "@unitex/"
const appNames = ["web", "desktop", "server", "compile-worker"]

/** The one file that may load the Texyon driver, and only on demand. */
const texyonLoader = "apps/web/src/load-texyon.ts"
/** The same for the driver of realtime-tex and LuaTeX. */
const rtexLoader = "apps/web/src/load-rtex.ts"
/** The same for the checkpoint LuaTeX engine. */
const texLoader = "apps/web/src/load-tex.ts"

/** Matches a package by bare name, subpath, CDN address or node_modules path. */
const refersTo = (name) => new RegExp(`(^|/)${name}(?=[@/?#]|$)`)
const monacoEditor = refersTo("monaco-editor(-core)?")
const texyonEngine = /@texyon\/wasm/
const rtexDriver = refersTo("@unitex/compiler-rtex")
const texDriver = refersTo("@unitex/compiler-tex")
const rtexEngine = /@unitex\/rtex-engine/
const texEngine = /@unitex\/tex-engine/

/** "packages/editor/src/a.ts" -> "packages/editor" */
function ownerOf(file) {
  return /^(apps|packages)\/[^/]+/.exec(file)?.[0]
}

/** The workspace package a specifier points at, such as "packages/editor". */
function workspaceTarget(file, specifier) {
  if (rtexDriver.test(specifier)) return "packages/compiler-rtex"
  if (texDriver.test(specifier)) return "packages/compiler-tex"
  if (specifier.startsWith(scope)) {
    const name = specifier.slice(scope.length).split("/")[0]
    return `${appNames.includes(name) ? "apps" : "packages"}/${name}`
  }
  if (specifier.startsWith(".")) {
    return ownerOf(path.posix.join(path.posix.dirname(file), specifier))
  }
}

/** Returns what is wrong with an import, or undefined. */
function checkImport(file, specifier, isDynamic) {
  const owner = ownerOf(file)
  const isBindingTest = /^packages\/monaco-yjs\/(test\/|.*\.test\.tsx?$)/.test(
    file
  )

  if (
    monacoEditor.test(specifier) &&
    owner !== "packages/editor" &&
    !isBindingTest
  ) {
    return "Only packages/editor may import monaco-editor."
  }

  // Not in this repository, but in a release of its own.
  if (rtexEngine.test(specifier) || texEngine.test(specifier)) return
  const target = workspaceTarget(file, specifier)
  if (!target || target === owner) return

  if (
    (owner === "packages/compiler-tex" &&
      target === "packages/compiler-rtex") ||
    (owner === "packages/compiler-rtex" && target === "packages/compiler-tex")
  ) {
    return `${owner} may not import ${target}.`
  }

  if (specifier.startsWith(".")) {
    return `Import ${target} by its package name, not by a relative path.`
  }
  if (owner === "packages/ui") {
    return "packages/ui may not import other workspace packages."
  }
  if (owner?.startsWith("packages/") && target.startsWith("apps/")) {
    return "Packages may not import apps."
  }
  if (owner?.startsWith("apps/") && target.startsWith("apps/")) {
    return "Apps may not import each other. packages/server-api is for what they share with the server."
  }
  if (target === "packages/workspace" && owner?.startsWith("packages/")) {
    return "Only apps may import packages/workspace."
  }
  if (
    target === "packages/compiler-texyon" &&
    // Our own code without imports, for those who serve the engine's scripts.
    specifier !== "@unitex/compiler-texyon/policy" &&
    !(file === texyonLoader && isDynamic)
  ) {
    return `Only ${texyonLoader} may load compiler-texyon, with a dynamic import().`
  }
  if (
    target === "packages/compiler-rtex" &&
    // Our own code without the engine.
    specifier !== "@unitex/compiler-rtex/policy" &&
    specifier !== "@unitex/compiler-rtex/storage" &&
    !(file === rtexLoader && isDynamic && specifier === "@unitex/compiler-rtex")
  ) {
    return `Only ${rtexLoader} may load compiler-rtex, with a dynamic import().`
  }
  if (
    target === "packages/compiler-tex" &&
    // Our own code without the engine.
    specifier !== "@unitex/compiler-tex/policy" &&
    specifier !== "@unitex/compiler-tex/storage" &&
    !(file === texLoader && isDynamic && specifier === "@unitex/compiler-tex")
  ) {
    return `Only ${texLoader} may load compiler-tex, with a dynamic import().`
  }
}

/** The value of a string or of a template without placeholders. */
function textOf(node) {
  if (node?.type === "Literal" && typeof node.value === "string") {
    return node.value
  }
  if (node?.type === "TemplateLiteral" && node.quasis.length === 1) {
    return node.quasis[0].value.cooked
  }
}

const isImportMeta = (node) => node?.type === "MetaProperty"

const boundaries = {
  meta: {
    type: "problem",
    schema: [],
    messages: { boundary: "{{reason}}" },
  },
  create(context) {
    const file = path
      .relative(root, context.filename)
      .split(path.sep)
      .join(path.posix.sep)

    const report = (node, reason) =>
      context.report({ node, messageId: "boundary", data: { reason } })

    const check = (source, isDynamic = false) => {
      const specifier = textOf(source)
      if (specifier === undefined) return
      const reason = checkImport(file, specifier, isDynamic)
      if (reason) report(source, reason)
    }

    const checkText = (node, text) => {
      if (
        typeof text === "string" &&
        texyonEngine.test(text) &&
        ownerOf(file) !== "packages/compiler-texyon"
      ) {
        report(node, "Only packages/compiler-texyon may refer to @texyon/wasm.")
      }
      if (
        typeof text === "string" &&
        rtexEngine.test(text) &&
        ownerOf(file) !== "packages/compiler-rtex"
      ) {
        report(node, "Only packages/compiler-rtex may refer to its engine.")
      }
      if (
        typeof text === "string" &&
        texEngine.test(text) &&
        ownerOf(file) !== "packages/compiler-tex"
      ) {
        report(
          node,
          "Only packages/compiler-tex may refer to @unitex/tex-engine."
        )
      }
    }

    return {
      ImportDeclaration: (node) => check(node.source),
      ExportNamedDeclaration: (node) => check(node.source),
      ExportAllDeclaration: (node) => check(node.source),
      TSExternalModuleReference: (node) => check(node.expression),
      TSImportType: (node) => check(node.source),
      ImportExpression: (node) => check(node.source, true),
      CallExpression(node) {
        const { callee } = node
        const loads =
          (callee.type === "Identifier" && callee.name === "require") ||
          (callee.type === "MemberExpression" &&
            isImportMeta(callee.object) &&
            callee.property.name === "resolve")
        if (loads) check(node.arguments[0])
      },
      // new URL("monaco-editor/worker", import.meta.url), as bundlers read it.
      NewExpression(node) {
        const base = node.arguments[1]
        if (
          node.callee.name === "URL" &&
          base?.type === "MemberExpression" &&
          isImportMeta(base.object)
        ) {
          check(node.arguments[0])
        }
      },
      Literal: (node) => checkText(node, node.value),
      TemplateElement: (node) => checkText(node, node.value.cooked),
    }
  },
}

export default { meta: { name: "unitex" }, rules: { boundaries } }
