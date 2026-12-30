import { lazyDriver, type AvailableEngine } from "@unitex/workspace"

import type { Compilers } from "../messages.ts"
import { projectKeySchema, type ProjectKey } from "../project-key.ts"
import { connectCompilers } from "./compiler-client.ts"
import { desktop } from "./desktop.ts"

const driverOf = connectCompilers(desktop)

/**
 * Without Texyon: see Licensing in docs/ARCHITECTURE.md. This Typst gets no
 * packages, because nothing downloads them.
 */
const typst: AvailableEngine = {
  name: "Typst",
  place: "browser",
  driver: lazyDriver({ id: "typst-wasm", language: "typst" }, async () => {
    const { createTypstDriver } = await import("@unitex/compiler-typst")
    return createTypstDriver()
  }),
}

/** What builds a project: the app itself, and the compilers around it. */
export const enginesFor = (
  project: ProjectKey,
  { compilers }: Compilers
): AvailableEngine[] => [
  typst,
  ...compilers.map((compiler) => ({
    name: compiler.name,
    place: "local" as const,
    driver: driverOf(project, compiler),
    past: driverOf(project, compiler, true),
  })),
]

/** Whether a compiler is there has nothing to do with a project. */
const noProject = projectKeySchema.parse("00000000-0000-0000-0000-000000000000")
export const probe = (compiler: Compilers["compilers"][number]) =>
  driverOf(noProject, compiler).probe()
