import { MatchLabel } from "@unitex/app-ui"
import {
  cursorColor,
  cursorColors,
  cursorForeground,
  cursorSelection,
} from "@unitex/ui/lib/cursor-colors"
import { CircleXIcon, TriangleAlertIcon } from "lucide-react"

import { people } from "./data.ts"

/** Every colour the preset does not have. */
export function Colours() {
  return (
    <div className="flex flex-col gap-6 text-sm">
      <div className="flex flex-wrap gap-6">
        <span className="inline-flex items-center gap-1 text-destructive">
          <CircleXIcon className="size-4" /> 2 errors
        </span>
        <span className="inline-flex items-center gap-1 text-warning">
          <TriangleAlertIcon className="size-4" /> 2 warnings
        </span>
        <MatchLabel match="exact" />
        <MatchLabel match="approximate" />
      </div>
      <ul className="flex flex-col gap-4 font-mono">
        {cursorColors.map((color, i) => (
          <li key={color} className="flex items-end">
            <span style={{ backgroundColor: cursorSelection(color) }}>
              Profiles are shown in Figure~\ref
            </span>
            <span
              className="w-0.5 self-stretch"
              style={{ backgroundColor: cursorColor(color) }}
            />
            <span
              className="mb-2 rounded-sm rounded-bl-none px-1 font-sans text-[0.6875rem] leading-4 font-medium"
              style={{
                backgroundColor: cursorColor(color),
                color: cursorForeground,
              }}
            >
              {people[i]!.name}
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}
