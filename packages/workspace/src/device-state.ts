import type { FrameLayout } from "@unitex/app-ui"
import type { EngineRef } from "@unitex/compiler-api/choose-engine"
import type { FileId, ProjectId } from "@unitex/project-model"
import { z } from "zod"

const placeSchema = z.object({
  line: z.int().min(1),
  column: z.int().min(1),
  /** The first line in view. */
  top: z.int().min(1),
})
/** Where someone was in a file. Lines and columns count from 1. */
export type Place = z.infer<typeof placeSchema>

const fileId = z.string().transform((id) => id as FileId)

/** What does not fit, from another version of the app, is left out. */
const projectSchema = z.object({
  /** Null if the project was never open here. */
  openFiles: z.array(fileId).nullable().catch(null),
  activeFile: fileId.nullable().catch(null),
  expandedFolders: z.array(z.string()).catch([]),
  places: z.record(z.string(), placeSchema).catch({}),
  /** This person's choice on this machine, which is never synced. */
  engine: z
    .object({ id: z.string(), place: z.enum(["browser", "local", "server"]) })
    .nullable()
    .catch(null) satisfies z.ZodType<EngineRef | null>,
})
/** How a project was left on this device. */
export type ProjectState = z.infer<typeof projectSchema>

const layoutSchema = z
  .object({
    view: z.enum(["editor", "split", "preview"]),
    filesOpen: z.boolean(),
    filesWidth: z.number().positive(),
    editorShare: z.number().gt(0).lt(1),
    problemsOpen: z.boolean(),
    problemsHeight: z.number().positive().nullable(),
  })
  .partial()
  .catch({}) satisfies z.ZodType<Partial<FrameLayout>>

const projectKey = (id: ProjectId) => `unitex-project-${id}`
const LAYOUT_KEY = "unitex-layout"
const EXPERIMENTS_KEY = "unitex-experiments"
const experimentsSchema = z.object({ engines: z.boolean().catch(false) })

/**
 * Small things that make the app look as it was left. None of it is worth an
 * error, so what cannot be read or stored is as if it was never there.
 */
function read(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "{}") ?? {}
  } catch {
    return {}
  }
}

function write(key: string, value: object | null): void {
  try {
    if (value) localStorage.setItem(key, JSON.stringify(value))
    else localStorage.removeItem(key)
  } catch {
    // The storage is full or not allowed.
  }
}

export const readLayout = () => layoutSchema.parse(read(LAYOUT_KEY))
export const writeLayout = (layout: FrameLayout) => write(LAYOUT_KEY, layout)
/** Whether this person wants engines that are experimental, on this device. */
export const hasExperiments = (): boolean =>
  experimentsSchema.parse(read(EXPERIMENTS_KEY)).engines
export const setExperiments = (engines: boolean) =>
  write(EXPERIMENTS_KEY, engines ? { engines } : null)
export const forgetProjectState = (id: ProjectId) => write(projectKey(id), null)

export interface ProjectMemory {
  readonly state: ProjectState
  set(changes: Partial<ProjectState>): void
  /** Writes what still waits. */
  flush(): void
}

/** Where the state of one project is kept. */
export interface ProjectMemoryPlace {
  stored: unknown
  write(state: ProjectState): void
}

/** For projects in this browser. */
export const memoryPlace = (id: ProjectId): ProjectMemoryPlace => ({
  stored: read(projectKey(id)),
  write: (state) => write(projectKey(id), state),
})

/** Collects changes, because a caret moves with every key. */
export function openProjectMemory(place: ProjectMemoryPlace): ProjectMemory {
  let timer: ReturnType<typeof setTimeout> | undefined
  const stored = projectSchema.safeParse(place.stored ?? {})
  const memory = {
    state: stored.data ?? projectSchema.parse({}),
    set(changes: Partial<ProjectState>) {
      memory.state = { ...memory.state, ...changes }
      timer ??= setTimeout(memory.flush, 300)
    },
    flush() {
      if (timer === undefined) return
      clearTimeout(timer)
      timer = undefined
      place.write(memory.state)
    },
  }
  return memory
}
