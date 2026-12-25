import { Button } from "@unitex/ui/components/button"
import { Checkbox } from "@unitex/ui/components/checkbox"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@unitex/ui/components/dialog"
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
} from "@unitex/ui/components/field"
import { useId, useState } from "react"

import { PlaceField, type ProjectPlace } from "../projects/project-dialogs.tsx"
import { useText } from "../text.ts"
import { useComputerText } from "./text.ts"

/** Asks to which server a project goes, and what goes along. */
export function UploadDialog({
  open,
  projectName,
  versions,
  servers,
  onUpload,
  onClose,
}: UploadDialogProps) {
  const text = useComputerText()
  return (
    <Dialog open={open} onOpenChange={(open) => !open && onClose()}>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle className="wrap-anywhere">
            {text.uploadTitle(projectName)}
          </DialogTitle>
          <DialogDescription>{text.uploadDetail}</DialogDescription>
        </DialogHeader>
        <UploadForm versions={versions} servers={servers} onUpload={onUpload} />
      </DialogContent>
    </Dialog>
  )
}

export interface UploadDialogProps {
  open: boolean
  projectName: string
  /** How many saved versions it has. */
  versions: number
  /** Where the person is signed in. */
  servers: readonly ProjectPlace[]
  onUpload: (server: string, withVersions: boolean) => void
  onClose: () => void
}

/** Mounts with the dialog, so that nobody sends versions by an old choice. */
function UploadForm({
  versions,
  servers,
  onUpload,
}: {
  versions: number
  servers: readonly ProjectPlace[]
  onUpload: (server: string, withVersions: boolean) => void
}) {
  const { cancel } = useText()
  const text = useComputerText()
  const id = useId()
  const [chosen, setChosen] = useState<string | null>(null)
  const [withVersions, setWithVersions] = useState(false)
  const server = servers.find(({ id }) => id === chosen) ?? servers[0]
  return (
    <form
      className="contents"
      onSubmit={(event) => {
        event.preventDefault()
        if (server) onUpload(server.id, withVersions)
      }}
    >
      {servers.length > 1 ? (
        <PlaceField
          label={text.server}
          places={servers}
          value={server?.id ?? ""}
          onChange={setChosen}
        />
      ) : (
        <p className="text-sm wrap-anywhere">
          <span className="text-muted-foreground">{text.server}</span>{" "}
          {server?.name}
        </p>
      )}
      {versions > 0 && (
        <Field orientation="horizontal">
          <Checkbox
            id={id}
            aria-describedby={`${id}-more`}
            checked={withVersions}
            onCheckedChange={setWithVersions}
          />
          <FieldContent>
            <FieldLabel htmlFor={id}>{text.alsoVersions(versions)}</FieldLabel>
            <FieldDescription id={`${id}-more`}>
              {text.alsoVersionsDetail}
            </FieldDescription>
          </FieldContent>
        </Field>
      )}
      <DialogFooter>
        <DialogClose render={<Button variant="outline" type="button" />}>
          {cancel}
        </DialogClose>
        <Button type="submit" disabled={!server}>
          {text.upload}
        </Button>
      </DialogFooter>
    </form>
  )
}
