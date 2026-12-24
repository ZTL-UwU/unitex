import {
  type CursorColor,
  cursorColor,
  cursorForeground,
  cursorSelection,
} from "@unitex/ui/lib/cursor-colors"
import type { ReactNode } from "react"

import { marks, people, source } from "./data.ts"

/** Stand-ins for the editor (C4) and the page viewer (C9). */

function Cursor({ name, color }: { name: string; color: CursorColor }) {
  return (
    <span className="relative inline-block h-[1.25em] w-0 align-text-bottom">
      <span
        className="absolute inset-y-0 -left-px w-0.5"
        style={{ backgroundColor: cursorColor(color) }}
      />
      <span
        className="absolute bottom-full -left-px rounded-sm rounded-bl-none px-1 font-sans text-[0.6875rem] leading-4 font-medium whitespace-nowrap"
        style={{ backgroundColor: cursorColor(color), color: cursorForeground }}
      >
        {name}
      </span>
    </span>
  )
}

function line(text: string, number: number, showError: boolean): ReactNode {
  if (number === marks.cursor) {
    const at = text.indexOf("45")
    return (
      <>
        {text.slice(0, at)}
        <Cursor name={people[0]!.name} color={people[0]!.color} />
        {text.slice(at)}
      </>
    )
  }
  if (number === marks.selection) {
    const at = text.indexOf(String.raw`\overline`)
    return (
      <>
        {text.slice(0, at)}
        <span style={{ backgroundColor: cursorSelection(people[1]!.color) }}>
          {text.slice(at)}
        </span>
        <Cursor name={people[1]!.name} color={people[1]!.color} />
      </>
    )
  }
  if (number === marks.error && showError) {
    const [before, after] = text.split(String.raw`\salinty`)
    return (
      <>
        {before}
        <span className="underline decoration-destructive decoration-wavy underline-offset-3">
          {String.raw`\salinty`}
        </span>
        {after}
      </>
    )
  }
  if (text.startsWith("%")) {
    return <span className="text-muted-foreground">{text}</span>
  }
  return text || " "
}

export function SampleEditor({ showError = false }: { showError?: boolean }) {
  return (
    <div
      tabIndex={0}
      role="group"
      aria-label="Sample text"
      className="size-full overflow-y-auto py-2 font-mono text-[0.8125rem] leading-6 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      {source.split("\n").map((text, index) => (
        <div key={index} className="flex">
          <span
            aria-hidden
            className="w-12 shrink-0 pr-4 text-right text-muted-foreground select-none"
          >
            {index + 1}
          </span>
          <span className="min-w-0 flex-1 pr-4 wrap-anywhere whitespace-pre-wrap">
            {line(text, index + 1, showError)}
          </span>
        </div>
      ))}
    </div>
  )
}

const curves = [0, 1, 2].map((station) =>
  Array.from({ length: 49 }, (_, i) => {
    const y = 62 - station * 14 - 22 * Math.sin((i / 48) * 6.28 - station * 0.5)
    return `${i ? "L" : "M"}${30 + i * 5} ${y.toFixed(1)}`
  }).join("")
)

/** Sizes are in `cqw`, hundredths of the page's width, so pages scale whole. */
function Page({ number, children }: { number: number; children: ReactNode }) {
  return (
    <div className="@container w-full bg-white text-black shadow-sm ring-1 ring-black/10">
      <div className="relative flex aspect-[1/1.414] flex-col gap-[1.6cqw] px-[13cqw] pt-[11cqw] text-justify font-serif text-[1.75cqw] leading-[1.45] hyphens-auto">
        {children}
        <span className="absolute inset-x-0 bottom-[6cqw] text-center">
          {number}
        </span>
      </div>
    </div>
  )
}

export function SamplePages({ zoom = 100 }: { zoom?: number }) {
  return (
    <div
      tabIndex={0}
      role="group"
      aria-label="Sample pages"
      className="size-full overflow-auto p-4 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      <div
        className="mx-auto flex max-w-4xl flex-col gap-4"
        style={{ width: `${zoom}%`, maxWidth: `${zoom * 0.56}rem` }}
      >
        <Page number={3}>
          <h3 className="text-[2.6cqw] font-bold">2 Methods</h3>
          <p>
            We measured salinity and temperature at six stations along the north
            channel during one spring tide and one neap tide in 2026. Each
            station was visited every 45 minutes for 13 hours, which covers a
            full semidiurnal cycle.
          </p>
          <h4 className="text-[2.1cqw] font-bold">2.1 Mixing efficiency</h4>
          <p>The buoyancy flux follows from salinity and the shear as</p>
          <p className="relative text-center text-[2cqw] italic">
            Γ = B / ε,&ensp; B = −(g / ρ₀) w′ρ′
            <span className="absolute right-0 not-italic">(1)</span>
          </p>
          <p>
            where ε is the dissipation rate. Profiles are shown in Figure 1,
            with the stations ordered from the mouth of the estuary to its head.
          </p>
          <figure className="flex flex-col gap-[1cqw]">
            <svg
              viewBox="0 0 280 100"
              role="img"
              aria-label="Salinity over one tidal cycle at three stations"
              className="mx-auto w-[92%] fill-none stroke-black"
            >
              <path d="M30 4V88H272" strokeWidth=".7" />
              {curves.map((path, i) => (
                <path
                  key={path}
                  d={path}
                  strokeWidth="1"
                  strokeDasharray={["", "4 2", "1 2"][i]}
                />
              ))}
              <g className="fill-black stroke-none text-[6px]">
                <text x="130" y="97">
                  Time (hours)
                </text>
                <text transform="translate(22 62) rotate(-90)">Salinity</text>
              </g>
            </svg>
            <figcaption className="text-center">
              Figure 1: Salinity at mid depth over one tidal cycle.
            </figcaption>
          </figure>
          <p>
            Casts closer than two metres to the bed were left out, because the
            sensor cage disturbs the flow there. This removes 4% of all data and
            does not change the tidal mean.
          </p>
        </Page>
        <Page number={4}>
          <h3 className="text-[2.6cqw] font-bold">3 Results</h3>
          <p>
            Mixing was strongest on the late ebb at every station. At the mouth
            the water column was mixed from surface to bed for two hours, and at
            the head it stayed layered through the whole cycle.
          </p>
          <p>
            Between spring and neap tide the efficiency changed by a factor of
            three. Most of this change happened within two days.
          </p>
        </Page>
      </div>
    </div>
  )
}
