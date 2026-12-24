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
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@unitex/ui/components/field"
import { Input } from "@unitex/ui/components/input"
import { type ReactNode, useId, useRef, useState } from "react"

import { useText } from "../text.ts"

/** What `onSubmit` returns: why the text was refused, or null if it was not. */
export type Refusal = string | null

/**
 * Asks for one line of text, such as a name. It stays open, with the reason,
 * until `onSubmit` accepts it. The caller closes it.
 */
export function TextDialog({
  open,
  title,
  detail,
  label,
  hint,
  submit,
  value: initial = "",
  onSubmit,
  onClose,
  children,
}: {
  open: boolean
  title: string
  detail?: string
  label: string
  hint?: string
  /** The name of the button. */
  submit: string
  value?: string
  onSubmit: (value: string) => Refusal | Promise<Refusal>
  onClose: () => void
  /** Further fields, above this one. */
  children?: ReactNode
}) {
  return (
    <Dialog open={open} onOpenChange={(open) => !open && onClose()}>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {detail && <DialogDescription>{detail}</DialogDescription>}
        </DialogHeader>
        <TextForm
          label={label}
          hint={hint}
          submit={submit}
          initial={initial}
          onSubmit={onSubmit}
        >
          {children}
        </TextForm>
      </DialogContent>
    </Dialog>
  )
}

/** Mounts with the dialog, so it starts afresh each time. */
function TextForm({
  label,
  hint,
  submit,
  initial,
  onSubmit,
  children,
}: {
  label: string
  hint?: string
  submit: string
  initial: string
  onSubmit: (value: string) => Refusal | Promise<Refusal>
  children?: ReactNode
}) {
  const text = useText()
  const id = useId()
  const [value, setValue] = useState(initial)
  const [refusal, setRefusal] = useState<Refusal>(null)
  const [isBusy, setBusy] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const isSelected = useRef(false)

  const send = async () => {
    if (isBusy) return
    setBusy(true)
    try {
      const refusal = await onSubmit(value.trim())
      setRefusal(refusal)
      if (refusal !== null) input.current?.focus()
    } finally {
      setBusy(false)
    }
  }

  return (
    <form
      className="contents"
      onSubmit={(event) => {
        event.preventDefault()
        void send()
      }}
    >
      {children}
      <Field data-invalid={refusal !== null}>
        <FieldLabel htmlFor={id}>{label}</FieldLabel>
        <Input
          ref={input}
          id={id}
          value={value}
          autoFocus
          autoComplete="off"
          spellCheck={false}
          aria-invalid={refusal !== null}
          aria-describedby={`${id}-more`}
          onFocus={(event) => {
            // Later, it would move the caret of someone who comes back to it.
            if (!isSelected.current) selectName(event.target)
            isSelected.current = true
          }}
          onChange={(event) => {
            setValue(event.target.value)
            setRefusal(null)
          }}
        />
        <div id={`${id}-more`}>
          {refusal ? (
            <FieldError>{refusal}</FieldError>
          ) : (
            hint && <FieldDescription>{hint}</FieldDescription>
          )}
        </div>
      </Field>
      <DialogFooter>
        <DialogClose render={<Button variant="outline" type="button" />}>
          {text.cancel}
        </DialogClose>
        <Button type="submit" disabled={isBusy} focusableWhenDisabled>
          {submit}
        </Button>
      </DialogFooter>
    </form>
  )
}

/** Selects `intro` in `chapters/intro.tex`, which is what people change. */
function selectName(input: HTMLInputElement) {
  const { value } = input
  const start = value.lastIndexOf("/") + 1
  const dot = value.lastIndexOf(".")
  input.setSelectionRange(start, dot > start ? dot : value.length)
}
