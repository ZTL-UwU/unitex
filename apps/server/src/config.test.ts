import { expect, test } from "vitest"

import { readConfig } from "./config.ts"

const good = {
  UNITEX_URL: "https://unitex.test",
  UNITEX_SECRET: "0123456789abcdef0123456789abcdef",
  DATABASE_URL: "postgres://unitex:pg-pass@localhost/unitex",
}
const refusal = (env: Record<string, string>) => {
  try {
    readConfig(env)
  } catch (error) {
    return (error as Error).message
  }
  return "started"
}

test("starts with only the required settings, empty ones left out", () => {
  expect(readConfig({ ...good, UNITEX_PORT: "" })).toMatchObject({
    origin: "https://unitex.test",
    port: 3000,
    signUp: "invitation",
    trustedProxies: 0,
    oidc: null,
  })
})

test("names everything that is missing at once", () => {
  expect(refusal({})).toBe(
    "Cannot start:\n  UNITEX_URL is missing\n  UNITEX_SECRET is missing\n  DATABASE_URL is missing"
  )
})

test.each([
  ["UNITEX_SECRET", "short"],
  ["UNITEX_SECRET", "a".repeat(64)],
  ["UNITEX_SECRET", "please-change-this-value-0123456789"],
  ["DATABASE_URL", "mysql://unitex:pg-pass@localhost/unitex"],
  ["UNITEX_URL", "http://unitex.test"],
  ["UNITEX_URL", "https://unitex.test/app"],
  ["UNITEX_PORT", "http"],
  ["UNITEX_SIGN_UP", "everyone"],
  ["UNITEX_SIGN_UP", "oidc"],
  ["UNITEX_OIDC_CLIENT_SECRET", "oidc-s3cret"],
])("refuses %s=%s without repeating it", (name, value) => {
  const message = refusal({ ...good, [name]: value })
  expect(message).toContain(name)
  if (/SECRET|DATABASE/.test(name)) expect(message).not.toContain(value)
  expect(message).not.toContain("pg-pass")
  expect(message).not.toContain(good.UNITEX_SECRET)
})
