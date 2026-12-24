const units = [
  ["year", 365 * 24 * 60],
  ["month", 30 * 24 * 60],
  ["week", 7 * 24 * 60],
  ["day", 24 * 60],
  ["hour", 60],
  ["minute", 1],
] as const

/** Such as "now", "2 hours ago" or "last week". A clock can run ahead. */
export function timeAgo(date: Date, now: Date, language: string): string {
  const minutes = Math.max(0, (now.getTime() - date.getTime()) / 60_000)
  const format = new Intl.RelativeTimeFormat(language, { numeric: "auto" })
  const [unit, length] = units.find(([, length]) => minutes >= length) ?? [
    "second" as const,
    Infinity,
  ]
  return format.format(-Math.floor(minutes / length), unit)
}
