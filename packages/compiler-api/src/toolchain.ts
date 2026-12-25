import { latexEngineSchema } from "@unitex/project-model"
import { z } from "zod"

/**
 * A manifest describes a command-line compiler on this computer.
 *
 * It names commands to run, so it must only ever come from this computer's
 * user. Read manifests from the app's own configuration folder and nowhere
 * else: not from a project file, a document, a server or an import. This module
 * has its own entry point so that code which handles synced data stands out if
 * it imports it. Synced schemas refuse unknown keys and have no place for a
 * manifest or its ID. Which toolchain a project uses here is a local setting.
 */

/**
 * What the runner puts into arguments. It replaces each once, in a single pass,
 * so a file named `{out}.tex` stays as it is. It runs the command without a
 * shell, in the project's root folder.
 *
 * - `{main}`: the main file, relative to the project's root.
 * - `{jobname}`: the main file's name without folder and extension.
 * - `{out}`: an absolute path of an output folder outside the project.
 * - `{engineArgs}`: the arguments in `engineArgs` for the project's engine.
 * - `{shellEscape}`: the arguments in `shellEscape` for the user's choice.
 * - `{latexmkrc}`: a file of the app with which latexmk starts its tools without
 *   a shell. Only as `-r {latexmkrc}`, and required for latexmk.
 *
 * `{engineArgs}` and `{shellEscape}` are arguments of their own and become any
 * number of arguments. `{latexmkrc}` is a whole argument, too.
 */
export const placeholders = [
  "main",
  "jobname",
  "out",
  "engineArgs",
  "shellEscape",
  "latexmkrc",
] as const

const placeholdersIn = (argument: string) =>
  Array.from(argument.matchAll(/\{([A-Za-z]+)\}/g), (match) => match[1]!)

const argumentSchema = z
  .string()
  .refine((argument) => !argument.includes("\0"), "Contains a null character")
const commandSchema = z
  .array(argumentSchema)
  .min(1)
  .refine((command) => command[0] !== "", "Names no program")

const isLatexmk = (argument: string) =>
  /(^|[/\\])latexmk(\.[a-z]+)?$/i.test(argument)

const isPattern = (source: string) => {
  try {
    new RegExp(source)
    return true
  } catch {
    return false
  }
}

export const toolchainManifestSchema = z
  .strictObject({
    id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/, "Use a-z, 0-9 and -"),
    /** For people. The app shows `id` without it. */
    name: z.string().min(1).max(100).optional(),
    language: z.enum(["latex", "typst"]),
    /** Prints the version. Has no placeholders. */
    probe: commandSchema,
    /**
     * A regular expression for the output of `probe`. Its first group is the
     * TeX Live year or the Typst version. Without one, or without a match, the
     * version is unknown and results are always approximate.
     */
    version: z
      .string()
      .refine(isPattern, "Not a regular expression")
      .optional(),
    build: commandSchema,
    /** LaTeX only: the engines it has, and how to ask for each. */
    engineArgs: z
      .partialRecord(latexEngineSchema, z.array(argumentSchema))
      .optional(),
    /** Without it, approving shell escape has no effect with this toolchain. */
    shellEscape: z
      .strictObject({
        off: z.array(argumentSchema),
        on: z.array(argumentSchema),
      })
      .optional(),
    /** Where the PDF is afterwards. */
    output: argumentSchema,
    /** Where the SyncTeX file is, if the compiler writes one. */
    synctex: argumentSchema.optional(),
    /**
     * How to read errors from its output: `latex-log`, or `typst-short` for
     * `typst compile --diagnostic-format short`.
     */
    diagnostics: z.enum(["latex-log", "typst-short"]),
  })
  .superRefine((manifest, context) => {
    const report = (path: PropertyKey[], message: string) =>
      context.addIssue({ code: "custom", path, message })

    const check = (path: PropertyKey[], text: string, allowed: string[]) => {
      for (const name of placeholdersIn(text)) {
        if (!allowed.includes(name)) {
          report(path, `{${name}} cannot be used here`)
        }
      }
    }

    manifest.probe.forEach((argument, i) => check(["probe", i], argument, []))

    const inside = ["main", "jobname", "out"]
    const runsLatexmk = manifest.build.some(isLatexmk)
    manifest.build.forEach((argument, i) => {
      // The project must not choose the program.
      if (i === 0) return check(["build", 0], argument, [])
      if (argument === "{latexmkrc}") {
        if (!runsLatexmk || manifest.build[i - 1] !== "-r") {
          report(["build", i], "Only for latexmk, after -r")
        }
        return
      }
      const whole = argument === "{engineArgs}" || argument === "{shellEscape}"
      if (!whole) check(["build", i], argument, inside)
    })

    const used = manifest.build.flatMap(placeholdersIn)
    for (const name of ["main", "out"]) {
      if (!used.includes(name)) report(["build"], `{${name}} is missing`)
    }
    // Without these, files of the project could run commands.
    if (
      runsLatexmk &&
      !(manifest.build.includes("-norc") && used.includes("latexmkrc"))
    ) {
      report(["build"], "latexmk needs -norc and -r {latexmkrc}")
    }
    for (const name of ["engineArgs", "shellEscape"] as const) {
      if (used.includes(name) !== (manifest[name] !== undefined)) {
        report([name], `Needs both "${name}" and {${name}} in "build"`)
      }
    }
    if (
      (manifest.language === "latex") !==
      (manifest.engineArgs !== undefined)
    ) {
      report(["engineArgs"], "Required for LaTeX, and only for LaTeX")
    }

    for (const key of ["output", "synctex"] as const) {
      const file = manifest[key]
      if (file === undefined) continue
      check([key], file, ["jobname", "out"])
      if (!file.startsWith("{out}/") || /(^|[/\\])\.\.([/\\]|$)/.test(file)) {
        report([key], 'Must be inside "{out}/"')
      }
    }
  })
  .brand<"ToolchainManifest">()

/** Only `toolchainManifestSchema` makes one. */
export type ToolchainManifest = z.infer<typeof toolchainManifestSchema>
