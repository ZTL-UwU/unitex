import type { ProjectFile } from "@unitex/app-ui"
import type { Diagnostic, SourceLocation } from "@unitex/compiler-api"
import {
  createDiffView,
  createEditor,
  type ProjectEditor,
  type TextModel,
} from "@unitex/editor"
import { type FileId, projectPath } from "@unitex/project-model"
import { useEffect, useRef, useState } from "react"

import { textOf } from "./texts.ts"

/** What the end-to-end tests look at. */
export interface SampleTestHooks {
  editor?: ProjectEditor
  /** Calls of the binding, in order. */
  calls: string[]
  models: TextModel[]
  places: SourceLocation[]
}
const hooks: SampleTestHooks = { calls: [], models: [], places: [] }
Object.assign(globalThis, { sample: hooks })

const open = (editor: ProjectEditor, { id, path }: ProjectFile) =>
  editor.openFile({
    id: id as FileId,
    path: projectPath(path),
    text: path.endsWith(".pdf") || path.endsWith(".png") ? "" : textOf(path),
    readOnly: /\.(pdf|png)$/.test(path) ? "binary" : undefined,
  })

/** One editor that follows the open files, as the real screens will have. */
export function useSampleEditor({
  files,
  activeId,
  problems,
}: {
  files: readonly ProjectFile[]
  activeId: string | null
  problems: readonly Diagnostic[]
}) {
  const [editor, setEditor] = useState<ProjectEditor | null>(null)
  const opened = useRef<readonly ProjectFile[]>([])

  useEffect(() => {
    let current: ProjectEditor | undefined
    let gone = false
    void createEditor({
      onShowInPreview: (place) => hooks.places.push(place),
      bind(id, model) {
        hooks.calls.push(`bind ${id}`)
        hooks.models.push(model)
        return {
          shown() {
            hooks.calls.push(`shown ${id}`)
            return () => void hooks.calls.push(`hidden ${id}`)
          },
          dispose: () => void hooks.calls.push(`dispose ${id}`),
        }
      },
    }).then((made) => {
      if (gone) return made.dispose()
      current = hooks.editor = made
      setEditor(made)
    })
    return () => {
      gone = true
      opened.current = []
      current?.dispose()
    }
  }, [])

  useEffect(() => editor?.setDiagnostics(problems), [editor, problems])
  useEffect(() => {
    if (!editor) return
    for (const file of files) open(editor, file)
    editor.show(activeId as FileId | null)
    for (const file of opened.current) {
      if (!files.includes(file)) editor.closeFile(file.id as FileId)
    }
    opened.current = files
  }, [editor, files, activeId])

  return {
    editor,
    jumpTo(file: ProjectFile, location: SourceLocation) {
      if (!editor) return
      open(editor, file)
      editor.jumpTo(location)
    },
  }
}

/** The place of the editor, or of any other element that fills its parent. */
export function EditorBox({
  editor,
}: {
  editor: { element: HTMLElement } | null
}) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!editor) return
    box.current!.append(editor.element)
    return () => editor.element.remove()
  }, [editor])
  return <div ref={box} className="size-full" />
}

export function SampleDiff() {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const path = projectPath("chapters/methods.tex")
    const after = textOf(path)
    const before = after
      .replace("six stations", "five stations")
      .replace(/% TODO.*\n/, "")
    const view = createDiffView({ path, before, after })
    void view.then(({ element }) => box.current?.append(element))
    return () => void view.then((view) => view.dispose())
  }, [])
  return <div ref={box} className="size-full" />
}
