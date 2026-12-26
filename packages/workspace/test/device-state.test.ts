import type { FileId, ProjectId } from "@unitex/project-model"
import { expect, test } from "vitest"

import {
  forgetProjectState,
  hasExperiments,
  memoryPlace,
  openProjectMemory,
  readLayout,
  setExperiments,
} from "../src/device-state.ts"

const id = "00000000-0000-4000-8000-00000000000a" as ProjectId
const file = "00000000-0000-4000-8000-00000000000f" as FileId
const key = `unitex-project-${id}`

test("remembers a project until it is told to forget it", () => {
  const memory = openProjectMemory(memoryPlace(id))
  expect(memory.state.openFiles).toBeNull()
  memory.set({
    openFiles: [file],
    places: { [file]: { line: 3, column: 1, top: 2 } },
  })
  memory.flush()
  expect(openProjectMemory(memoryPlace(id)).state).toEqual(memory.state)
  forgetProjectState(id)
  expect(openProjectMemory(memoryPlace(id)).state.openFiles).toBeNull()
})

test("uses what it can of what another version left", () => {
  const empty = openProjectMemory(memoryPlace(id)).state
  for (const damaged of ["{", "null", "[]", "3", '"x"']) {
    localStorage.setItem(key, damaged)
    expect(openProjectMemory(memoryPlace(id)).state, damaged).toEqual(empty)
  }
  localStorage.setItem(
    key,
    JSON.stringify({ openFiles: [file], places: 7, engine: { id: 1 } })
  )
  expect(openProjectMemory(memoryPlace(id)).state).toEqual({
    ...empty,
    openFiles: [file],
  })
  localStorage.setItem("unitex-layout", '{"view":"upside down"}')
  expect(readLayout()).toEqual({})
  localStorage.clear()
})

test("uses experimental engines only if someone asked for them", () => {
  expect(hasExperiments()).toBe(false)
  setExperiments(true)
  expect(hasExperiments()).toBe(true)
  setExperiments(false)
  expect(hasExperiments()).toBe(false)
  localStorage.setItem("unitex-experiments", '{"engines":"yes"}')
  expect(hasExperiments()).toBe(false)
  localStorage.clear()
})
