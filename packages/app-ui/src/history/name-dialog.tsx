import { TextDialog, type Refusal } from "../dialogs/text-dialog.tsx"
import { useText } from "../text.ts"
import { useHistoryText } from "./text.ts"

/** As the storage takes them. */
const MAX_NAME = 200

/** Asks for the name of a tag. Also for the editor, without the history. */
export function NameVersionDialog({
  open,
  moment = null,
  value,
  onSave,
  onClose,
}: {
  open: boolean
  /** When it was, in words. Null for the present. */
  moment?: string | null
  /** The old name, if it gets a new one. */
  value?: string
  onSave: (name: string) => Refusal | Promise<Refusal>
  onClose: () => void
}) {
  const common = useText()
  const text = useHistoryText()
  const isRename = value !== undefined
  return (
    <TextDialog
      open={open}
      title={isRename ? text.renameTag : text.addATag}
      detail={!isRename && moment ? text.nameThen(moment) : undefined}
      label={text.name}
      submit={common.save}
      value={value}
      onSubmit={(name) => {
        if (!name) return text.nameMissing
        if (name.length > MAX_NAME) return text.nameTooLong
        return onSave(name)
      }}
      onClose={onClose}
    />
  )
}
