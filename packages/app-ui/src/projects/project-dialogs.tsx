import type { KeptAsBinary, SkippedFile } from "@unitex/project-model"
import { Button } from "@unitex/ui/components/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@unitex/ui/components/dialog"
import {
  Field,
  FieldDescription,
  FieldTitle,
} from "@unitex/ui/components/field"
import { useState } from "react"

import { PathList } from "../dialogs/confirm-dialog.tsx"
import { TextDialog, type Refusal } from "../dialogs/text-dialog.tsx"
import { Segmented } from "../segmented.tsx"
import { type Text, useText } from "../text.ts"

type Language = "latex" | "typst"
const languages = [
  { value: "latex", label: "LaTeX" },
  { value: "typst", label: "Typst" },
] as const

/** Where a project is stored. */
export type ProjectPlace = "server" | "browser"

export function NewProjectDialog({
  open,
  hasServer = false,
  onCreate,
  onClose,
}: {
  open: boolean
  /** Asks where. Otherwise, it is always the browser. */
  hasServer?: boolean
  onCreate: (
    name: string,
    language: Language,
    place: ProjectPlace
  ) => Promise<Refusal>
  onClose: () => void
}) {
  const text = useText()
  const [language, setLanguage] = useState<Language>("latex")
  const [chosenPlace, setPlace] = useState<ProjectPlace>("server")
  const place = hasServer ? chosenPlace : "browser"
  return (
    <TextDialog
      open={open}
      title={text.newProject}
      label={text.name}
      submit={text.create}
      onSubmit={(name) =>
        name ? onCreate(name, language, place) : text.nameNeeded
      }
      onClose={onClose}
    >
      {hasServer && (
        <Field>
          <FieldTitle id="new-project-place">{text.where}</FieldTitle>
          <Segmented
            aria-labelledby="new-project-place"
            segments={[
              { value: "server", label: text.onTheServer },
              { value: "browser", label: text.inThisBrowser },
            ]}
            value={place}
            onChange={setPlace}
          />
          <FieldDescription>{text.whereDetail[place]}</FieldDescription>
        </Field>
      )}
      {/* On the server, a project has no files until its content syncs. */}
      {place === "browser" && (
        <Field>
          <FieldTitle id="new-project-language">{text.language}</FieldTitle>
          <Segmented
            aria-labelledby="new-project-language"
            segments={languages}
            value={language}
            onChange={setLanguage}
          />
        </Field>
      )}
    </TextDialog>
  )
}

function whySkipped(file: SkippedFile, text: Text): string {
  return file.reason === "path"
    ? text.pathProblem(file.problem)
    : text.skippedBecause[file.reason]
}

/** What an import left out or could not read as text. */
export function ImportReport({
  open,
  title,
  skipped,
  keptAsBinary,
  onClose,
}: {
  open: boolean
  title: string
  skipped: readonly SkippedFile[]
  keptAsBinary: readonly KeptAsBinary[]
  onClose: () => void
}) {
  const text = useText()
  return (
    <Dialog open={open} onOpenChange={(open) => !open && onClose()}>
      <DialogContent showCloseButton={false} className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="wrap-anywhere">{title}</DialogTitle>
        </DialogHeader>
        {skipped.length > 0 && (
          <div className="flex flex-col gap-2">
            <p>{text.skippedFiles(skipped.length)}</p>
            <PathList
              items={skipped.map((file) => ({
                path: file.path,
                detail: whySkipped(file, text),
              }))}
            />
          </div>
        )}
        {keptAsBinary.length > 0 && (
          <div className="flex flex-col gap-2">
            <p>{text.binaryFiles(keptAsBinary.length)}</p>
            <PathList items={keptAsBinary} />
          </div>
        )}
        <DialogFooter>
          <DialogClose render={<Button />}>{text.close}</DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
