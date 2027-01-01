import {
  ConfirmDialog,
  Message,
  targetName,
  useDialog,
  useFrame,
  useText,
  type Text,
} from "@unitex/app-ui"
import { CompilerError } from "@unitex/compiler-api"
import { Button } from "@unitex/ui/components/button"
import { CircleXIcon, TriangleAlertIcon } from "lucide-react"
import { useCallback, useRef, useState, type ReactNode } from "react"

import type { CompileSession } from "../compile-session.ts"
import { fileNameOf, saveFile } from "../device-files.ts"
import { countOf } from "./build-state.ts"

type PdfProblem =
  /** The PDF was saved, but it has gaps. */
  | { type: "with-errors" }
  /** The errors left nothing to save. */
  | { type: "errors" }
  | { type: "failed"; error: unknown; isOnServer: boolean }

/** Makes the PDF people keep, and has something to say about it. */
export function usePdf(compile: CompileSession, projectName: string) {
  const text = useText()
  const [isMaking, setMaking] = useState(false)
  const [problem, setProblem] = useState<PdfProblem | null>(null)
  const { show, ...confirm } = useDialog<{ engine: string; target: string }>()
  /** Once is enough while the project is open. */
  const isWarned = useRef(false)

  const make = useCallback(async () => {
    setMaking(true)
    setProblem(null)
    const { finalChoice } = compile.getState()
    const isOnServer = finalChoice?.chosen?.place === "browser"
    try {
      const { data, diagnostics } = await compile.exportPdf()
      if (data) {
        saveFile(`${fileNameOf(projectName)}.pdf`, data, "application/pdf")
      }
      if (!data) setProblem({ type: "errors" })
      else if (countOf(diagnostics, "error") > 0) {
        setProblem({ type: "with-errors" })
      }
    } catch (error) {
      console.warn("No PDF:", error)
      setProblem({ type: "failed", error, isOnServer })
    } finally {
      setMaking(false)
    }
  }, [compile, projectName])

  const download = useCallback(() => {
    const { finalChoice, live } = compile.getState()
    const engine = finalChoice?.chosen
    const target = compile.target()
    if (engine?.mismatch && target && live && !isWarned.current) {
      show({ engine: engine.info.name, target: targetName(target) })
    } else void make()
  }, [compile, make, show])

  const dialog = (
    <ConfirmDialog
      open={confirm.open}
      title={text.approximateTitle}
      detail={
        confirm.about
          ? text.approximateDetail(confirm.about.engine, confirm.about.target)
          : ""
      }
      confirm={text.downloadPdf}
      onConfirm={() => {
        isWarned.current = true
        confirm.close()
        void make()
      }}
      onClose={confirm.close}
    />
  )
  const notice = problem && (
    <PdfNotice
      problem={problem}
      onRetry={download}
      onClose={() => setProblem(null)}
    />
  )
  return { download, isMaking, dialog, notice }
}

function PdfNotice({
  problem,
  onRetry,
  onClose,
}: {
  problem: PdfProblem
  onRetry: () => void
  onClose: () => void
}): ReactNode {
  const text = useText()
  const frame = useFrame()
  if (problem.type === "failed") {
    return (
      <Message
        layout="bar"
        icon={<CircleXIcon className="text-destructive!" />}
        title={text.pdfFailed}
        detail={whyFailed(problem, text)}
        actions={
          <Button size="xs" variant="outline" onClick={onRetry}>
            {text.tryAgain}
          </Button>
        }
        onClose={onClose}
      />
    )
  }
  return (
    <Message
      layout="bar"
      icon={<TriangleAlertIcon className="text-warning!" />}
      title={
        problem.type === "with-errors" ? text.pdfWithErrors : text.pdfErrors
      }
      actions={
        <Button size="xs" variant="outline" onClick={frame?.showProblems}>
          {text.showProblems}
        </Button>
      }
      onClose={onClose}
    />
  )
}

function whyFailed(
  { error, isOnServer }: PdfProblem & { type: "failed" },
  text: Text
): string | undefined {
  const failure = error instanceof CompilerError ? error.failure : null
  if (!failure) return
  return failure.reason === "missing"
    ? `${text.missingTitle(failure.missing, isOnServer)}.`
    : text.pdfFailedBecause[failure.reason]
}
