import type { Moment } from "@unitex/history"
import type { FileId } from "@unitex/project-model"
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
import { BookmarkIcon, TriangleAlertIcon } from "lucide-react"
import {
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react"

import { Problem } from "../dialogs/dialog-parts.tsx"
import { baseName } from "../files/file-name.tsx"
import { describeProblem } from "../problem-text.ts"
import { useText } from "../text.ts"
import { Authors } from "./authors.tsx"
import { useHistory } from "./history-context.ts"
import type {
  RestoreAnswer,
  RestoreRequest,
  WrittenMeanwhile,
} from "./types.ts"

/** What someone wants to go back to. */
export interface RestoreTarget {
  /** Another one each time, so that nothing is left of the last dialog. */
  id: number
  moment: Moment
  /** Only this one is ticked at first. Null for all. */
  file: FileId | null
}
export type Restored = Extract<RestoreAnswer, { ok: true }>

/** Nobody has read a warning in less time than this. */
const READ_MS = 1_000

/** Says what going back does to each file, and lets people leave some out. */
export function RestoreDialog({
  open,
  target,
  meanwhile,
  othersHere,
  onRestore,
  onRestored,
  onLateProblem,
  onClose,
  focusAfter,
}: {
  open: boolean
  target: RestoreTarget | null
  meanwhile: readonly WrittenMeanwhile[]
  othersHere: readonly string[]
  onRestore: (request: RestoreRequest) => RestoreAnswer | Promise<RestoreAnswer>
  /** With what was restored, to say so. The dialog can be closed by then. */
  onRestored: (answer: Restored, message: string, isOpen: boolean) => void
  /** Why nothing was restored, if the dialog cannot say so any more. */
  onLateProblem: (message: string) => void
  onClose: () => void
  /** Takes the focus once something was restored. */
  focusAfter: () => HTMLElement | null
}) {
  const isRestored = useRef(false)
  const cancel = useRef<HTMLButtonElement>(null)
  /** The dialog that is open now. */
  const current = useRef<RestoreTarget>(null)
  useLayoutEffect(() => {
    if (!open) return
    current.current = target
    isRestored.current = false
    return () => {
      current.current = null
    }
  }, [open, target])
  /** Another object each time that someone gets the role. */
  const role = useRef<object>(null)
  const { canEdit } = useHistory()
  useLayoutEffect(() => {
    if (!canEdit) return
    role.current = {}
    return () => {
      role.current = null
    }
  }, [canEdit])

  /** Returns what tells where an answer can still be shown. */
  const begin = () => {
    const before = role.current
    return () => {
      if (!before || role.current !== before) return "nowhere"
      return current.current === target ? "dialog" : "screen"
    }
  }
  return (
    <Dialog open={open} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        showCloseButton={false}
        initialFocus={cancel}
        finalFocus={() => (isRestored.current && focusAfter()) || true}
        className="max-h-[calc(100svh-2rem)] grid-rows-[auto_minmax(5rem,1fr)_auto_auto] gap-4 overflow-y-auto max-sm:p-4 sm:max-w-lg"
      >
        {target && (
          <RestoreForm
            key={target.id}
            target={target}
            meanwhile={meanwhile}
            othersHere={othersHere}
            onRestore={onRestore}
            begin={begin}
            onRestored={(answer, message, isOpen) => {
              if (isOpen) isRestored.current = true
              onRestored(answer, message, isOpen)
            }}
            onLateProblem={onLateProblem}
            cancel={cancel}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}

function RestoreForm({
  target: { moment, file },
  meanwhile,
  othersHere,
  onRestore,
  begin,
  onRestored,
  onLateProblem,
  cancel,
}: {
  target: RestoreTarget
  meanwhile: readonly WrittenMeanwhile[]
  othersHere: readonly string[]
  onRestore: (request: RestoreRequest) => RestoreAnswer | Promise<RestoreAnswer>
  begin: () => () => "dialog" | "screen" | "nowhere"
  onRestored: (answer: Restored, message: string, isOpen: boolean) => void
  onLateProblem: (message: string) => void
  cancel: RefObject<HTMLButtonElement | null>
}) {
  const common = useText()
  const { text, history, timeline, names, files } = useHistory()
  const plan = useMemo(() => history.restorePlan(moment), [history, moment])
  /** What someone changed. Others can write in more files meanwhile. */
  const [choices, setChoices] = useState<ReadonlyMap<FileId, boolean>>(
    new Map()
  )
  /** Closing does not stop what has begun. */
  const [isBusy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  /** What was in the way when someone tried, which the plan did not know. */
  const [found, setFound] = useState<FileId | null>(null)
  const confirm = useRef<HTMLButtonElement>(null)

  const picked = useMemo(
    () =>
      new Set(
        plan
          .filter(
            (step) => choices.get(step.file) ?? (!file || file === step.file)
          )
          .map((step) => step.file)
      ),
    [plan, choices, file]
  )
  const missing = useMemo(
    () => (picked.size > 0 ? history.missingAfter(moment, picked) : []),
    [history, moment, picked]
  )
  const pick = (files: readonly FileId[], isPicked: boolean) => {
    setChoices(
      new Map([...choices, ...files.map((id) => [id, isPicked] as const)])
    )
    setProblem(null)
    setFound(null)
  }

  const [read, setRead] = useState<readonly WrittenMeanwhile[]>([])
  useEffect(() => {
    const timer = setTimeout(() => setRead(meanwhile), READ_MS)
    return () => clearTimeout(timer)
  }, [meanwhile])
  const isLosing = meanwhile.some(({ file }) => picked.has(file))
  // The last thing that was written in each file.
  const written = [
    ...new Map(meanwhile.map((text) => [text.file, text])).values(),
  ]

  const name = timeline.nameOf(moment)
  const whenWas = timeline.whenWas(moment)
  const pathOf = (id: FileId) =>
    plan.find((step) => step.file === id)?.path ?? files.get(id)?.path ?? ""
  const blocked = plan.flatMap(({ file, path, willBe, inTheWay }) => {
    if (!picked.has(file)) return []
    return inTheWay
      .filter((other) => !picked.has(other))
      .map((other) => ({ file, path: willBe ?? path, other }))
  })
  /** These, what is in their way in turn, and so on. Null if one has to stay. */
  const withBlockers = (ids: readonly FileId[]): FileId[] | null => {
    const all = new Set(ids)
    // A set also goes through what is added meanwhile.
    for (const id of all) {
      const step = plan.find(({ file }) => file === id)
      if (!step) return null
      for (const other of step.inTheWay) if (!picked.has(other)) all.add(other)
    }
    return [...all]
  }
  const blockers = withBlockers(blocked.map(({ other }) => other))
  const toLeave = [...new Set(blocked.map(({ file }) => file))]
  const namesOf = (ids: readonly FileId[]) =>
    ids.map((id) => baseName(pathOf(id)))
  const fixes = [...new Set(missing.flatMap(({ fix }) => fix))]

  const restore = async () => {
    if (isBusy || blocked.length > 0) return
    if (isLosing && read !== meanwhile) return
    const whereNow = begin()
    setBusy(true)
    setProblem(null)
    setFound(null)
    let answer: RestoreAnswer
    try {
      answer = await onRestore({ moment, files: picked, seen: meanwhile })
    } catch (error) {
      console.error(error)
      answer = { ok: false, reason: "failed" }
    }
    setBusy(false)
    const where = whereNow()
    if (where === "nowhere") return
    const isOpen = where === "dialog"
    if (answer.ok) {
      const [only] = picked
      const what =
        picked.size === plan.length
          ? "all"
          : picked.size === 1
            ? { file: baseName(pathOf(only!)) }
            : picked.size
      return onRestored(answer, text.restored(what, name), isOpen)
    }
    if (answer.reason === "written-meanwhile") {
      // The dialog shows what was written.
      if (!isOpen) onLateProblem(text.writtenMeanwhile)
      return
    }
    if (answer.reason === "failed") {
      return (isOpen ? setProblem : onLateProblem)(text.restoreFailed)
    }
    const { problem, inTheWay } = answer
    if (problem.type === "no-main") {
      const why = text.hasToStay(inTheWay && baseName(pathOf(inTheWay)))
      if (!isOpen) return onLateProblem(why)
      setProblem(why)
    } else {
      const why = describeProblem(problem, common)
      if (!isOpen) return onLateProblem(text.notRestored(why))
      setProblem(why)
    }
    setFound(inTheWay)
  }
  /** What can be done about the file that was found. */
  const isFoundPicked = found !== null && picked.has(found)
  const toChange = found && (isFoundPicked ? [found] : withBlockers([found]))

  return (
    <>
      <DialogHeader>
        <DialogTitle className="leading-snug wrap-anywhere">
          {text.restoreTo(file && baseName(pathOf(file)), name)}
        </DialogTitle>
        <DialogDescription>
          {plan.length === 0
            ? text.nothingToRestore
            : text.restoreDetail(
                // The name can be the time already.
                whenWas && text.capital(whenWas) !== name ? whenWas : null,
                names.isShown
              )}
        </DialogDescription>
      </DialogHeader>
      <ul
        role="list"
        aria-label={common.files}
        className="-mx-2 max-h-80 min-h-0 overflow-y-auto"
      >
        {plan.map((step) => (
          <StepRow
            key={step.file}
            path={step.path}
            detail={text.step(step)}
            isPicked={picked.has(step.file)}
            isDisabled={isBusy}
            onPick={(isPicked) => pick([step.file], isPicked)}
          />
        ))}
      </ul>
      <div className="flex flex-col gap-2.5">
        <div role="status" className="flex flex-col gap-2.5 empty:hidden">
          {blocked.length > 0 && (
            <Warning
              isBusy={isBusy}
              lead={<TriangleAlertIcon className="size-4 text-warning" />}
              title={text.isInTheWay}
              action={{
                label: blockers
                  ? text.restoreToo(namesOf(blockers))
                  : text.leaveFiles(namesOf(toLeave)),
                onClick: () => {
                  pick(blockers ?? toLeave, blockers !== null)
                  confirm.current?.focus()
                },
              }}
            >
              {blocked.slice(0, 2).map(({ file, path, other }) => (
                <p key={`${file} ${other}`}>
                  {text.inTheWay(path, pathOf(other))}
                </p>
              ))}
              {blocked.length > 2 && (
                <p>{common.andMore(blocked.length - 2)}</p>
              )}
            </Warning>
          )}
          {missing.length > 0 && (
            <Warning
              isBusy={isBusy}
              lead={<TriangleAlertIcon className="size-4 text-warning" />}
              title={text.wouldNotBuild}
              action={
                fixes.length > 0 && {
                  label: text.restoreToo(namesOf(fixes)),
                  onClick: () => {
                    pick(fixes, true)
                    confirm.current?.focus()
                  },
                }
              }
            >
              {missing.slice(0, 2).map(({ by, path, now }) => (
                <p key={`${by} ${path}`}>{text.missing(by, path, now)}</p>
              ))}
              {missing.length > 2 && (
                <p>{common.andMore(missing.length - 2)}</p>
              )}
            </Warning>
          )}
          {written.map(({ author, file, path, kind, text: sentence }) => (
            <Warning
              isBusy={isBusy}
              key={file}
              lead={<Authors authors={[author]} />}
              title={
                kind && kind !== "written"
                  ? text.fileChange(kind, path, sentence)
                  : text.hasWritten(
                      text.capital(names.sayShort([author])),
                      baseName(path)
                    )
              }
              action={
                picked.has(file) && {
                  label: text.leaveFile(baseName(path)),
                  onClick: () => {
                    pick([file], false)
                    confirm.current?.focus()
                  },
                }
              }
            >
              {kind !== "renamed" && sentence.trim() && (
                <p className="line-clamp-3">{text.quote(sentence.trim())}</p>
              )}
              <p className="text-muted-foreground">
                {text.notRestoredYet}{" "}
                {picked.has(file) ? text.goesToo : text.staysThere}
              </p>
            </Warning>
          ))}
        </div>
        {plan.length > 0 && (
          <Fact lead={<BookmarkIcon className="size-4" />}>
            {text.keptAsBefore}
          </Fact>
        )}
        {plan.length > 0 && othersHere.length > 0 && written.length === 0 && (
          <Fact lead={<Authors authors={othersHere} />}>
            {text.othersHere(names.names(othersHere))}
          </Fact>
        )}
        <Problem>{problem}</Problem>
        {toChange && (
          <Button
            variant="outline"
            size="sm"
            className="max-w-full self-start"
            onClick={() => {
              pick(toChange, !isFoundPicked)
              confirm.current?.focus()
            }}
          >
            <span className="truncate">
              {isFoundPicked
                ? text.leaveFiles(namesOf(toChange))
                : text.restoreToo(namesOf(toChange))}
            </span>
          </Button>
        )}
      </div>
      <DialogFooter className="max-sm:flex-row max-sm:justify-end">
        <DialogClose ref={cancel} render={<Button variant="outline" />}>
          {isBusy ? common.close : common.cancel}
        </DialogClose>
        <Button
          ref={confirm}
          disabled={
            isBusy ||
            picked.size === 0 ||
            blocked.length > 0 ||
            (isLosing && read !== meanwhile)
          }
          focusableWhenDisabled
          className="aria-disabled:opacity-50"
          onClick={() => void restore()}
        >
          {isLosing
            ? text.restoreAnyway
            : picked.size === plan.length && plan.length > 0
              ? text.restoreAll
              : text.restoreSome(picked.size)}
        </Button>
      </DialogFooter>
    </>
  )
}

function StepRow({
  path,
  detail,
  isPicked,
  isDisabled,
  onPick,
}: {
  path: string
  detail: string
  isPicked: boolean
  isDisabled: boolean
  onPick: (isPicked: boolean) => void
}) {
  const id = useId()
  return (
    <li>
      <label
        htmlFor={id}
        className="flex items-start gap-2.5 rounded-lg px-2 py-1.5 hover:bg-muted"
      >
        <Checkbox
          id={id}
          className="mt-0.5"
          aria-labelledby={`${id}-path`}
          aria-describedby={`${id}-detail`}
          checked={isPicked}
          disabled={isDisabled}
          onCheckedChange={onPick}
        />
        <span className="flex min-w-0 flex-col">
          <span id={`${id}-path`} className="font-medium wrap-anywhere">
            {path}
          </span>
          <span id={`${id}-detail`} className="text-muted-foreground">
            {detail}
          </span>
        </span>
      </label>
    </li>
  )
}

function Warning({
  lead,
  title,
  children,
  action,
  isBusy,
}: {
  lead: ReactNode
  title: string
  children: ReactNode
  action: false | { label: string; onClick: () => void }
  /** It cannot be changed any more what is restored. */
  isBusy: boolean
}) {
  return (
    <div className="flex gap-2.5 rounded-xl border px-3 py-2.5">
      <span className="flex w-6 shrink-0 justify-center pt-0.5">{lead}</span>
      <div className="flex min-w-0 flex-col gap-0.5 wrap-anywhere">
        <p className="font-medium">{title}</p>
        {children}
        {action && (
          <Button
            variant="outline"
            size="sm"
            className="mt-1.5 max-w-full self-start"
            disabled={isBusy}
            onClick={action.onClick}
          >
            <span className="truncate">{action.label}</span>
          </Button>
        )}
      </div>
    </div>
  )
}

function Fact({ lead, children }: { lead: ReactNode; children: ReactNode }) {
  return (
    <div className="-ml-1 flex gap-1.5">
      <span className="flex w-6 shrink-0 justify-center pt-0.5">{lead}</span>
      <p className="min-w-0">{children}</p>
    </div>
  )
}
