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
import { useState } from "react"

import { PlaceIcon } from "../place-icon.tsx"
import { PlaceField, type ProjectPlace } from "../projects/project-dialogs.tsx"
import { useText } from "../text.ts"
import { useComputerText } from "./text.ts"

/** Asks to which server a project goes. */
export function UploadDialog({
  open,
  projectName,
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
        <UploadForm servers={servers} onUpload={onUpload} />
      </DialogContent>
    </Dialog>
  )
}

export interface UploadDialogProps {
  open: boolean
  projectName: string
  /** Where the person is signed in. */
  servers: readonly ProjectPlace[]
  onUpload: (server: string) => void
  onClose: () => void
}

/** Mounts with the dialog, so that it does not keep an old choice. */
function UploadForm({
  servers,
  onUpload,
}: {
  servers: readonly ProjectPlace[]
  onUpload: (server: string) => void
}) {
  const { cancel } = useText()
  const text = useComputerText()
  const [chosen, setChosen] = useState<string | null>(null)
  const server = servers.find(({ id }) => id === chosen) ?? servers[0]
  return (
    <form
      className="contents"
      onSubmit={(event) => {
        event.preventDefault()
        if (server) onUpload(server.id)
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
          <span className="inline-flex items-center gap-1.5 align-middle">
            <PlaceIcon kind={server?.kind} className="size-4" />
            {server?.name}
          </span>
        </p>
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
