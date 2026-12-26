import { Button } from "@unitex/ui/components/button"
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldSeparator,
} from "@unitex/ui/components/field"
import { Input } from "@unitex/ui/components/input"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@unitex/ui/components/input-group"
import { EyeIcon, EyeOffIcon } from "lucide-react"
import {
  createContext,
  useContext,
  useId,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react"

import type { FormProblem } from "../server-problem.ts"
import { useText } from "../text.ts"

export type FormValues = Record<string, string>
/** Null if it worked. */
export type SubmitForm = (values: FormValues) => Promise<FormProblem | null>

const ProblemContext = createContext<FormProblem | null>(null)

/**
 * A form whose fields belong to the browser and not to React, because password
 * managers fill them without telling anyone. It keeps what was typed until
 * whoever shows it takes it away.
 */
export function ServerForm({
  submit,
  onSubmit,
  others = [],
  children,
}: {
  /** The name of the button. */
  submit: string
  onSubmit: SubmitForm
  /** Other ways to do the same, below the button. */
  others?: {
    id: string
    icon?: ReactNode
    label: string
    onSubmit: SubmitForm
  }[]
  children: ReactNode
}) {
  const text = useText()
  const form = useRef<HTMLFormElement>(null)
  const [problem, setProblem] = useState<FormProblem | null>(null)
  const [isBusy, setBusy] = useState(false)

  const send = async (submit: SubmitForm) => {
    if (isBusy) return
    const { elements } = form.current!
    const values = Object.fromEntries(
      [...new FormData(form.current!)].map(([name, value]) => [
        name,
        String(value),
      ])
    )
    setBusy(true)
    try {
      const problem = await submit(values)
      setProblem(problem)
      const field = problem?.field && elements.namedItem(problem.field)
      if (field instanceof HTMLElement) field.focus()
    } finally {
      setBusy(false)
    }
  }

  const isAtField = Boolean(problem?.field)
  return (
    <form
      ref={form}
      // The browser's own messages look different and speak its language.
      noValidate
      aria-busy={isBusy}
      onSubmit={(event) => {
        event.preventDefault()
        void send(onSubmit)
      }}
    >
      <ProblemContext value={problem}>
        <FieldGroup className={others.length > 1 ? "gap-5" : undefined}>
          {children}
          <Field>
            {problem && !isAtField && (
              <FieldError>{problem.message}</FieldError>
            )}
            <Button type="submit" disabled={isBusy} focusableWhenDisabled>
              {submit}
            </Button>
          </Field>
          {others.length > 0 && (
            <>
              <FieldSeparator>{text.or}</FieldSeparator>
              <Field>
                {others.map(({ id, label, icon, onSubmit }) => (
                  <Button
                    key={id}
                    type="button"
                    variant="outline"
                    className={icon ? "gap-2.5" : undefined}
                    disabled={isBusy}
                    focusableWhenDisabled
                    onClick={() => void send(onSubmit)}
                  >
                    {icon}
                    <span className="truncate">{label}</span>
                  </Button>
                ))}
              </Field>
            </>
          )}
        </FieldGroup>
      </ProblemContext>
    </form>
  )
}

type FieldProps = Omit<ComponentProps<"input">, "id" | "name"> & {
  /** Problems are about a field by this name. */
  name: string
  label: string
  hint?: string
}

function useField(name: string, hint?: string) {
  const id = useId()
  const problem = useContext(ProblemContext)
  const message = problem?.field === name ? problem.message : null
  return {
    message,
    more: `${id}-more`,
    input: {
      id,
      name,
      "aria-invalid": message !== null,
      "aria-describedby": message || hint ? `${id}-more` : undefined,
    },
  }
}

function FieldFrame({
  field: { input, more, message },
  label,
  hint,
  children,
}: {
  field: ReturnType<typeof useField>
  label: string
  hint?: string
  children: ReactNode
}) {
  return (
    <Field data-invalid={message !== null}>
      <FieldLabel htmlFor={input.id}>{label}</FieldLabel>
      {children}
      {(message || hint) && (
        <div id={more}>
          {message ? (
            <FieldError>{message}</FieldError>
          ) : (
            <FieldDescription>{hint}</FieldDescription>
          )}
        </div>
      )}
    </Field>
  )
}

export function TextField({ name, label, hint, ...props }: FieldProps) {
  const field = useField(name, hint)
  return (
    <FieldFrame field={field} label={label} hint={hint}>
      <Input {...props} {...field.input} />
    </FieldFrame>
  )
}

export function EmailField(props: { autoFocus?: boolean }) {
  const text = useText()
  return (
    <TextField
      {...props}
      name="email"
      type="email"
      label={text.email}
      // What password managers look for, for an address too.
      autoComplete="username"
      autoCapitalize="none"
      spellCheck={false}
    />
  )
}

export function PasswordField({
  name,
  label,
  hint,
  autoComplete,
}: Pick<FieldProps, "name" | "label" | "hint"> & {
  autoComplete: "current-password" | "new-password"
}) {
  const text = useText()
  const field = useField(name, hint)
  const [isShown, setShown] = useState(false)
  return (
    <FieldFrame field={field} label={label} hint={hint}>
      <InputGroup>
        <InputGroupInput
          {...field.input}
          type={isShown ? "text" : "password"}
          autoComplete={autoComplete}
          autoCapitalize="none"
          spellCheck={false}
        />
        <InputGroupAddon align="inline-end">
          <InputGroupButton
            size="icon-xs"
            aria-label={text.showPassword}
            aria-pressed={isShown}
            title={text.showPassword}
            onClick={() => setShown(!isShown)}
          >
            {isShown ? <EyeOffIcon /> : <EyeIcon />}
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
    </FieldFrame>
  )
}
