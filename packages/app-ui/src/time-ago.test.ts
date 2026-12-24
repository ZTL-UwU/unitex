import { expect, test } from "vitest"

import { timeAgo } from "./time-ago.ts"

const now = new Date(2026, 11, 24, 12)
const [hour, day] = [60, 24 * 60]

test.each([
  [-5, "now"],
  [0, "now"],
  [0.9, "now"],
  [1, "1 minute ago"],
  [59, "59 minutes ago"],
  [2.9 * hour, "2 hours ago"],
  [day, "yesterday"],
  [6 * day, "6 days ago"],
  [7 * day, "last week"],
  [29 * day, "4 weeks ago"],
  [40 * day, "last month"],
  [364 * day, "12 months ago"],
  [800 * day, "2 years ago"],
])("%d minutes before is %s", (minutes, expected) => {
  const date = new Date(now.getTime() - minutes * 60_000)
  expect(timeAgo(date, now, "en")).toBe(expected)
})
