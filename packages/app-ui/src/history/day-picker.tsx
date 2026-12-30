import { Calendar } from "@unitex/ui/components/calendar"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@unitex/ui/components/popover"
import { CalendarDaysIcon } from "lucide-react"
import { type RefObject, useMemo, useState } from "react"

import { IconButton } from "../icon-button.tsx"
import { useHistory } from "./history-context.ts"

const dayKey = (date: Date) => date.toDateString()

/** A month of days. Those without changes cannot be chosen. */
export function DayCalendar({
  selected,
  onChoose,
}: {
  selected?: Date
  onChoose: (day: Date) => void
}) {
  const { history, now } = useHistory()
  const { sittings } = history
  const days = useMemo(
    () => new Set(sittings.map(({ start }) => dayKey(new Date(start)))),
    [sittings]
  )
  // By the clocks of several computers, which can be wrong.
  const times = [now.getTime(), ...sittings.map(({ start }) => start)]
  const first = new Date(times.reduce((a, b) => Math.min(a, b)))
  const last = new Date(times.reduce((a, b) => Math.max(a, b)))
  return (
    <Calendar
      mode="single"
      autoFocus
      weekStartsOn={1}
      selected={selected}
      defaultMonth={selected ?? now}
      startMonth={first}
      endMonth={last}
      captionLayout="dropdown"
      disabled={(day) => !days.has(dayKey(day))}
      onSelect={(day) => day && onChoose(day)}
    />
  )
}

/** The calendar in the header of the list. */
export function DayButton({
  selected,
  onChoose,
}: {
  selected?: Date
  onChoose: (day: Date) => void
}) {
  const { text } = useHistory()
  const [isOpen, setOpen] = useState(false)
  return (
    <Popover open={isOpen} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <IconButton label={text.goToDay}>
            <CalendarDaysIcon />
          </IconButton>
        }
      />
      <PopoverContent
        align="end"
        aria-label={text.goToDay}
        className="w-auto p-0"
      >
        <DayCalendar
          selected={selected}
          onChoose={(day) => {
            setOpen(false)
            onChoose(day)
          }}
        />
      </PopoverContent>
    </Popover>
  )
}

/** The same below a button that has another menu of its own. */
export function DayPopover({
  open,
  anchor,
  selected,
  onChoose,
  onClose,
}: {
  open: boolean
  anchor: RefObject<HTMLElement | null>
  selected?: Date
  onChoose: (day: Date) => void
  onClose: () => void
}) {
  const { text } = useHistory()
  return (
    <Popover open={open} onOpenChange={(isOpen) => !isOpen && onClose()}>
      <PopoverContent
        anchor={anchor}
        align="start"
        aria-label={text.anotherDay}
        finalFocus={anchor}
        className="w-auto p-0"
      >
        <DayCalendar
          selected={selected}
          onChoose={(day) => {
            onClose()
            onChoose(day)
          }}
        />
      </PopoverContent>
    </Popover>
  )
}
