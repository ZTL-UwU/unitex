import type { Target } from "@unitex/project-model"
import { Button } from "@unitex/ui/components/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@unitex/ui/components/dialog"
import { Field, FieldGroup, FieldLabel } from "@unitex/ui/components/field"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@unitex/ui/components/select"
import { useId, useState } from "react"

import { useText } from "../text.ts"

const compilerNames = {
  pdflatex: "pdfLaTeX",
  xelatex: "XeLaTeX",
  lualatex: "LuaLaTeX",
  typst: "Typst",
}
type Compiler = keyof typeof compilerNames

const compilerOf = (target: Target): Compiler =>
  target.language === "latex" ? target.engine : "typst"
const versionOf = (target: Target) =>
  target.language === "latex" ? target.texlive : target.version

/** Such as "pdfLaTeX, TeX Live 2026" or "Typst 0.15.1". */
export function targetName(target: Target): string {
  const name = compilerNames[compilerOf(target)]
  return target.language === "latex"
    ? `${name}, TeX Live ${target.texlive}`
    : `${name} ${target.version}`
}

export interface ProjectSettings {
  mainId: string | null
  target: Target | null
}

/** What the project needs. Unlike the engine, it is the same for everyone. */
export function SettingsDialog({
  open,
  settings,
  files,
  versions,
  onSave,
  onClose,
}: {
  open: boolean
  settings: ProjectSettings
  /** Those that can be the main file. */
  files: readonly { id: string; path: string }[]
  /** Those to choose from, best first. Another one in use is added. */
  versions: { latex: readonly string[]; typst: readonly string[] }
  onSave: (settings: ProjectSettings) => void
  onClose: () => void
}) {
  const text = useText()
  return (
    <Dialog open={open} onOpenChange={(open) => !open && onClose()}>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{text.projectSettings}</DialogTitle>
          <DialogDescription>{text.projectSettingsDetail}</DialogDescription>
        </DialogHeader>
        <SettingsForm
          settings={settings}
          files={files}
          versions={versions}
          onSave={onSave}
        />
      </DialogContent>
    </Dialog>
  )
}

function SettingsForm({
  settings,
  files,
  versions,
  onSave,
}: Pick<
  Parameters<typeof SettingsDialog>[0],
  "settings" | "files" | "versions" | "onSave"
>) {
  const text = useText()
  const [mainId, setMainId] = useState(settings.mainId)
  const [target, setTarget] = useState(settings.target)

  const offered = (of: Target) => {
    const known = versions[of.language]
    const own = versionOf(of)
    return known.includes(own) ? known : [own, ...known]
  }
  const chooseCompiler = (compiler: Compiler) => {
    if (compiler === "typst") {
      if (target?.language !== "typst")
        setTarget({ language: "typst", version: versions.typst[0]! })
      return
    }
    const texlive =
      target?.language === "latex" ? target.texlive : versions.latex[0]!
    setTarget({ language: "latex", engine: compiler, texlive })
  }
  const chooseVersion = (version: string) => {
    if (target?.language === "latex") {
      setTarget({ ...target, texlive: version })
    } else if (target) setTarget({ ...target, version })
  }

  return (
    <form
      className="contents"
      onSubmit={(event) => {
        event.preventDefault()
        onSave({ mainId, target })
      }}
    >
      <FieldGroup>
        <Choice
          label={text.mainFile}
          none={text.noMainFile}
          value={mainId}
          items={files.map(({ id, path }) => ({ value: id, label: path }))}
          onChange={setMainId}
        />
        <Choice
          label={text.compiler}
          none={text.noMainFile}
          value={target && compilerOf(target)}
          items={Object.entries(compilerNames).map(([value, label]) => ({
            value,
            label,
          }))}
          onChange={(value) => chooseCompiler(value as Compiler)}
        />
        {target && (
          <Choice
            label={text.version}
            none={text.noMainFile}
            value={versionOf(target)}
            items={offered(target).map((version) => ({
              value: version,
              label:
                target.language === "latex" ? `TeX Live ${version}` : version,
            }))}
            onChange={chooseVersion}
          />
        )}
      </FieldGroup>
      <DialogFooter>
        <DialogClose render={<Button variant="outline" type="button" />}>
          {text.cancel}
        </DialogClose>
        <Button type="submit">{text.save}</Button>
      </DialogFooter>
    </form>
  )
}

function Choice({
  label,
  none,
  value,
  items,
  onChange,
}: {
  label: string
  /** Shown while nothing is chosen. */
  none: string
  value: string | null
  items: { value: string; label: string }[]
  onChange: (value: string) => void
}) {
  const id = useId()
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Select
        items={items}
        value={value}
        onValueChange={(value) => value !== null && onChange(value)}
      >
        <SelectTrigger id={id} className="w-full">
          <SelectValue placeholder={none} />
        </SelectTrigger>
        <SelectContent alignItemWithTrigger={false}>
          {items.map(({ value, label }) => (
            <SelectItem key={value} value={value}>
              {label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  )
}
