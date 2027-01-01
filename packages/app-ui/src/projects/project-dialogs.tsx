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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@unitex/ui/components/select"
import { useId, useState } from "react"

import { PathList } from "../dialogs/confirm-dialog.tsx"
import { TextDialog, type Refusal } from "../dialogs/text-dialog.tsx"
import { LanguageIcon } from "../language-icon.tsx"
import { PlaceIcon, type PlaceKind } from "../place-icon.tsx"
import { Segmented } from "../segmented.tsx"
import { type Text, useText } from "../text.ts"

type Language = "latex" | "typst"
const languages = [
  {
    value: "latex",
    label: "LaTeX",
    icon: <LanguageIcon language="latex" />,
    iconOnly: true,
  },
  {
    value: "typst",
    label: "Typst",
    icon: <LanguageIcon language="typst" />,
    iconOnly: true,
  },
] as const

/** Where projects are stored: locally, or in the cloud on a server. */
export interface ProjectPlace {
  id: string
  name: string
  /** What it means for a project to be there. */
  detail: string
  /** Local or in the cloud, for its icon. */
  kind?: PlaceKind
}

/** The name of a server can take a whole line. */
const LONGEST_SEGMENT = 16

/** Asks for one of several places. */
export function PlaceField({
  label,
  places,
  value,
  onChange,
}: {
  label: string
  places: readonly ProjectPlace[]
  value: string
  onChange: (place: string) => void
}) {
  const id = useId()
  const isShort =
    places.length < 3 &&
    places.every(({ name }) => name.length < LONGEST_SEGMENT)
  return (
    <Field>
      <FieldTitle id={id}>{label}</FieldTitle>
      {isShort ? (
        <Segmented
          aria-labelledby={id}
          segments={places.map(({ id, name, kind }) => ({
            value: id,
            label: name,
            icon: <PlaceIcon kind={kind} />,
          }))}
          value={value}
          onChange={onChange}
        />
      ) : (
        <Select
          items={places.map(({ id, name }) => ({ value: id, label: name }))}
          value={value}
          onValueChange={(place) => place && onChange(place)}
        >
          <SelectTrigger aria-labelledby={id} className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent alignItemWithTrigger={false}>
            {places.map(({ id, name, kind }) => (
              <SelectItem key={id} value={id}>
                <PlaceIcon kind={kind} />
                <span className="wrap-anywhere whitespace-normal">{name}</span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      <FieldDescription>
        {places.find((place) => place.id === value)?.detail}
      </FieldDescription>
    </Field>
  )
}

export function NewProjectDialog({
  open,
  places,
  onCreate,
  onClose,
}: {
  open: boolean
  /** If there are several, it asks where. The first is suggested. */
  places: readonly ProjectPlace[]
  onCreate: (
    name: string,
    language: Language,
    place: string
  ) => Promise<Refusal>
  onClose: () => void
}) {
  const text = useText()
  const [language, setLanguage] = useState<Language>("latex")
  const [chosenPlace, setPlace] = useState<string | null>(null)
  const [first] = places
  // Someone can have signed out of the server that was chosen.
  const place =
    places.find(({ id }) => id === chosenPlace)?.id ?? first?.id ?? ""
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
      {places.length > 1 && (
        <PlaceField
          label={text.where}
          places={places}
          value={place}
          onChange={setPlace}
        />
      )}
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

/** What was not added. The device can refuse to read a file. */
export type LeftOutFile = SkippedFile | { path: string; reason: "unreadable" }

function whySkipped(file: LeftOutFile, text: Text): string {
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
  skipped: readonly LeftOutFile[]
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
