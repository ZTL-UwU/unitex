import {
  ComputerSettingsDialog,
  useDialog,
  useComputerText,
  useText,
  type ComputerCompiler,
  type ProjectOnComputer,
  type TexyonState,
} from "@unitex/app-ui"
import { CompilerError } from "@unitex/compiler-api"
import { useStore } from "@unitex/workspace"
import { useCallback, useEffect, useMemo, useState } from "react"

import type { Compilers } from "../messages.ts"
import { desktop } from "./desktop.ts"
import { probe } from "./engines.ts"
import { downloadTexlab, findTexlab, texlabState } from "./texlab-download.ts"

/** The dialog with everything that is only for this computer. */
export function useComputerSettings(
  /** The person asked to look for compilers again. */
  onCompilersChecked?: () => void
) {
  const text = useText()
  const { open, show: showDialog, close } = useDialog<true>()
  const [problem, setProblem] = useState<string | null>(null)
  const [known, setKnown] = useState<Compilers | null>(null)
  const [states, setStates] = useState<
    Readonly<Record<string, ComputerCompiler["state"]>>
  >({})
  const [sites, setSites] = useState<string[]>([])
  const [texyon, setTexyon] = useState<TexyonState>("hidden")
  const texlab = useStore(texlabState)

  const failed = useCallback(
    (error: unknown) => {
      console.error(error)
      setProblem(text.somethingFailed)
    },
    [text]
  )

  const check = useCallback(async () => {
    setStates({})
    const found = await desktop.getCompilers()
    setKnown(found)
    await Promise.all(
      found.compilers.map(async (compiler) => {
        const state = await stateOf(compiler)
        setStates((states) => ({ ...states, [compiler.id]: state }))
      })
    )
  }, [])

  const show = useCallback(() => {
    setProblem(null)
    showDialog(true)
    check().catch(failed)
    desktop.getSites({}).then(setSites, failed)
    findTexlab().catch(failed)
    desktop.texyon({ offer: false }).then(setTexyon, failed)
  }, [showDialog, check, failed])

  return {
    isOpen: open,
    show,
    /** In the dialog. Null takes it away. */
    setProblem,
    dialog: (project?: ProjectOnComputer) => (
      <ComputerSettingsDialog
        open={open}
        problem={problem}
        project={project}
        system={known?.system ?? null}
        compilers={(known?.compilers ?? []).map((compiler) => ({
          ...compiler,
          state: states[compiler.id] ?? null,
        }))}
        descriptions={known?.problems ?? []}
        sites={sites}
        texlab={texlab}
        texyon={texyon}
        onCheckCompilers={() => {
          onCompilersChecked?.()
          void check().catch(failed)
        }}
        onForgetSite={(forget) =>
          void desktop.getSites({ forget }).then(setSites, failed)
        }
        onDownloadTexlab={() => void downloadTexlab().catch(console.error)}
        onCancelTexlab={() =>
          void desktop.cancelTexlabDownload().catch(console.error)
        }
        onDownloadTexyon={() =>
          void desktop.texyon({ offer: true }).then(setTexyon, failed)
        }
        onClose={close}
      />
    ),
  }
}

async function stateOf(
  compiler: Compilers["compilers"][number]
): Promise<ComputerCompiler["state"]> {
  try {
    const { version, missing } = await probe(compiler)
    return missing.length > 0
      ? { is: "missing", programs: missing.map(({ name }) => name) }
      : { is: "found", version }
  } catch (error) {
    return {
      is: "broken",
      detail:
        error instanceof CompilerError ? error.data.detail : String(error),
    }
  }
}

/** The latest link that did not open, to show it like any other report. */
export function useRefusedLink() {
  const text = useComputerText()
  const [refusal, setRefusal] = useState<{
    title: string
    detail: string
  } | null>(null)
  useEffect(
    () =>
      desktop.onLinkRefused(({ reason, address }) =>
        setRefusal({
          title: text.linkRefused,
          detail: `${text.linkRefusedBecause[reason]} ${address}`,
        })
      ),
    [text]
  )
  const close = useCallback(() => setRefusal(null), [])
  return useMemo(() => ({ report: refusal, close }), [refusal, close])
}
