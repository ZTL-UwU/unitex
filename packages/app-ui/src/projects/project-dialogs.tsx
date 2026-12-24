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
import { Field, FieldTitle } from "@unitex/ui/components/field"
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

export function NewProjectDialog({
  open,
  onCreate,
  onClose,
}: {
  open: boolean
  onCreate: (name: string, language: Language) => Promise<Refusal>
  onClose: () => void
}) {
  const text = useText()
  const [language, setLanguage] = useState<Language>("latex")
  return (
    <TextDialog
      open={open}
      title={text.newProject}
      label={text.name}
      submit={text.create}
      onSubmit={(name) => (name ? onCreate(name, language) : text.nameNeeded)}
      onClose={onClose}
    >
      <Field>
        <FieldTitle id="new-project-language">{text.language}</FieldTitle>
        <Segmented
          aria-labelledby="new-project-language"
          segments={languages}
          value={language}
          onChange={setLanguage}
        />
      </Field>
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
