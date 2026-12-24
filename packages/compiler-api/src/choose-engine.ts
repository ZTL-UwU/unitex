import type { Requirement } from "@unitex/project-model"

import type { MissingItem } from "./diagnostics.ts"
import type { CompilerDriver, EngineInfo, ProvidedTarget } from "./driver.ts"
import { limitTime } from "./time.ts"

/** Where an engine runs. `local` is a toolchain on this computer. */
export type EnginePlace = "browser" | "local" | "server"

/** What `probe` said, or that it did not. */
export type ProbeResult =
  | { ok: true; info: EngineInfo }
  | { ok: false; reason: "failed" | "no-answer"; detail: string }

/** One engine on this machine or on the server. */
export interface Engine {
  driver: CompilerDriver
  place: EnginePlace
  probe: ProbeResult
}

/**
 * Names an engine, for a setting. The same driver can exist in two places. This
 * is each machine's own choice, so do not store it in the project.
 */
export interface EngineRef {
  id: string
  place: EnginePlace
}

/**
 * Why a result is only approximate:
 *
 * - `engine`: builds with another LaTeX engine, such as XeTeX for pdfLaTeX.
 * - `version`: has the right engine, from another release.
 * - `unknown-version`: cannot tell its release, or claims nothing exactly.
 */
export type Mismatch = "engine" | "version" | "unknown-version"

/** An engine that can build the project. Always show `mismatch` if it is set. */
export interface EngineOffer {
  driver: CompilerDriver
  place: EnginePlace
  info: EngineInfo
  /** Null if the result is exact. */
  mismatch: Mismatch | null
}

/** An engine for this language that cannot build now. */
export interface UnavailableEngine extends EngineRef {
  /** `missing`: works once everything in the list is installed. */
  reason: "failed" | "no-answer" | "missing"
  missing: MissingItem[]
}

export interface EngineChoice {
  /** Null if there is a `problem`. */
  chosen: EngineOffer | null
  /**
   * - `none`: nothing here builds this language. See `unavailable`.
   * - `override-unavailable`: the user picked an engine that cannot build now.
   *   Another one would be a silent switch, so the user has to pick again from
   *   `alternatives` or drop the override.
   */
  problem: "none" | "override-unavailable" | null
  /** Every other engine that can build the project, best first. */
  alternatives: EngineOffer[]
  unavailable: UnavailableEngine[]
}

export interface EngineQuestion {
  requirement: Requirement
  /** The live preview, or the PDF that the user keeps. */
  slot: "live" | "final"
  /** In order of preference among equals. Other languages are ignored. */
  engines: Engine[]
  /** The user's own pick, for this slot. */
  override?: EngineRef | null
}

/**
 * Picks an engine. It has no side effects and never changes a running engine:
 * when a new answer differs, show it and call `Scheduler.restart`.
 *
 * - Live preview: the user's override, browser, local toolchain, server. Speed
 *   comes first, so an approximate browser engine beats an exact local one.
 * - Final build: the user's override, matching local toolchain, matching
 *   browser engine, server. If there is no server either, a local toolchain and
 *   then a browser engine that do not match.
 *
 * Within one place, an exact engine comes first.
 */
export function chooseEngine(question: EngineQuestion): EngineChoice {
  const { requirement, slot, engines, override } = question
  const offers: EngineOffer[] = []
  const unavailable: UnavailableEngine[] = []

  for (const { driver, place, probe } of engines) {
    if (driver.language !== requirement.language) continue
    const ref = { id: driver.id, place }
    if (!probe.ok) {
      unavailable.push({ ...ref, reason: probe.reason, missing: [] })
    } else if (probe.info.missing.length > 0) {
      const { missing } = probe.info
      unavailable.push({ ...ref, reason: "missing", missing })
    } else {
      const { info } = probe
      const mismatch = findMismatch(requirement, info.provides)
      offers.push({ driver, place, info, mismatch })
    }
  }

  const rank = slot === "live" ? liveRank : finalRank
  // The sort is stable, so equals stay in the caller's order.
  offers.sort((a, b) => rank(a) - rank(b))

  const chosen = override
    ? offers.find((offer) => isEngine(offer, override))
    : offers[0]
  return {
    chosen: chosen ?? null,
    problem: chosen ? null : override ? "override-unavailable" : "none",
    alternatives: offers.filter((offer) => offer !== chosen),
    unavailable,
  }
}

const isEngine = ({ driver, place }: EngineOffer, ref: EngineRef) =>
  driver.id === ref.id && place === ref.place

const liveRank = ({ place, mismatch }: EngineOffer) =>
  ["browser", "local", "server"].indexOf(place) * 2 + (mismatch ? 1 : 0)

function finalRank({ place, mismatch }: EngineOffer): number {
  if (place === "server") return mismatch ? 3 : 2
  return (place === "local" ? 0 : 1) + (mismatch ? 4 : 0)
}

/** Null if one of the targets is exactly what the project needs. */
function findMismatch(
  needed: Requirement,
  provides: ProvidedTarget[]
): Mismatch | null {
  if (needed.language === "typst") {
    const versions = provides.flatMap((target) =>
      target.language === "typst" ? [target.version] : []
    )
    if (versions.includes(needed.version)) return null
    return versions.length > 0 ? "version" : "unknown-version"
  }
  const latex = provides.filter((target) => target.language === "latex")
  if (latex.length === 0) return "unknown-version"
  const releases = latex.flatMap(({ engine, texlive }) =>
    engine === needed.engine ? [texlive] : []
  )
  if (releases.includes(needed.texlive)) return null
  if (releases.length === 0) return "engine"
  return releases.some((release) => release !== null)
    ? "version"
    : "unknown-version"
}

/**
 * Asks a driver what it can do. Never rejects, and answers within `limitMs`, so
 * one broken engine does not hold up the others.
 */
export async function probeEngine(
  driver: CompilerDriver,
  place: EnginePlace,
  limitMs = 10_000
): Promise<Engine> {
  // The extra function also catches a driver that throws right away.
  const asked = (async () => driver.probe())()
  const probe = await limitTime<ProbeResult>(
    asked.then(
      (info) => ({ ok: true, info }),
      (error: unknown) => ({ ok: false, reason: "failed", detail: `${error}` })
    ),
    limitMs,
    { ok: false, reason: "no-answer", detail: `No answer in ${limitMs} ms` }
  )
  return { driver, place, probe }
}
