import { resolve } from "node:path"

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
    google: null,
  })
})

test("TeX Live is optional and has a folder independent of the cache", () => {
  expect(
    readConfig({ ...good, UNITEX_TEXLIVE_FOLDER: "" }).texliveFolder
  ).toBeUndefined()
  expect(
    readConfig({ ...good, UNITEX_TEXLIVE_FOLDER: "bundle" }).texliveFolder
  ).toBe(resolve("bundle"))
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
  ["UNITEX_GOOGLE_CLIENT_ID", "only-the-id"],
  ["UNITEX_GOOGLE_CLIENT_SECRET", "only-the-secret"],
  ["UNITEX_OIDC_CLIENT_SECRET", "oidc-s3cret"],
  ["UNITEX_S3_SECRET_ACCESS_KEY", "s3 key with spaces"],
  ["UNITEX_S3_ENDPOINT", "https://user:pg-pass@s3.test"],
  // Without the others.
  ["UNITEX_S3_BUCKET", "papers"],
  ["UNITEX_PACKAGES_MAX_GB", "0"],
])("refuses %s=%s without repeating it", (name, value) => {
  const message = refusal({ ...good, [name]: value })
  expect(message).toContain(name)
  if (/SECRET|DATABASE|CLIENT_ID/.test(name))
    expect(message).not.toContain(value)
  expect(message).not.toContain("pg-pass")
  expect(message).not.toContain(good.UNITEX_SECRET)
})

test("Google has its own fixed issuer, even without another provider", () => {
  const google = {
    UNITEX_GOOGLE_CLIENT_ID: "test-id",
    UNITEX_GOOGLE_CLIENT_SECRET: "test-only",
  }
  expect(
    readConfig({
      ...good,
      ...google,
      UNITEX_GOOGLE_ISSUER: "https://other.test",
    })
  ).toMatchObject({
    oidc: null,
    google: {
      issuer: "https://accounts.google.com",
      clientId: "test-id",
      clientSecret: "test-only",
    },
  })
  expect(refusal({ ...good, ...google, UNITEX_SIGN_UP: "oidc" })).toContain(
    "UNITEX_OIDC_ISSUER is missing"
  )
})

test("a TeX Live mirror requires a pinned version and a clean HTTPS base", () => {
  const remote = {
    ...good,
    UNITEX_TEXLIVE_URL: "https://files.example.org/tex/",
    UNITEX_TEXLIVE_VERSION: "a".repeat(64),
  }
  expect(readConfig(remote).texliveSource).toMatchObject({
    from: "https://files.example.org/tex",
    version: remote.UNITEX_TEXLIVE_VERSION,
  })
  for (const url of [
    "",
    "http://files.example.org",
    "https://name@files.example.org",
    "https://files.example.org/?key=x",
    "https://files.example.org/#fragment",
  ]) {
    expect(refusal({ ...remote, UNITEX_TEXLIVE_URL: url })).toContain(
      "UNITEX_TEXLIVE_URL"
    )
  }
  for (const size of ["63", "100001", "much"]) {
    expect(refusal({ ...remote, UNITEX_TEXLIVE_CACHE_MB: size })).toContain(
      "UNITEX_TEXLIVE_CACHE_MB"
    )
  }
  for (const version of ["a", "A".repeat(64), "../version"]) {
    expect(refusal({ ...remote, UNITEX_TEXLIVE_VERSION: version })).toContain(
      "UNITEX_TEXLIVE_VERSION"
    )
  }
  expect(refusal({ ...remote, UNITEX_TEXLIVE_VERSION: "" })).toContain(
    "UNITEX_TEXLIVE_VERSION"
  )
  expect(refusal({ ...remote, UNITEX_TEXLIVE_FOLDER: "files" })).toContain(
    "UNITEX_TEXLIVE_FOLDER"
  )
})

test("TeX Live's files can lie in a bucket other than the uploads", () => {
  const bucket = {
    ...good,
    UNITEX_TEXLIVE_S3_ENDPOINT: "https://s3.example.org",
    UNITEX_TEXLIVE_S3_BUCKET: "tex",
    UNITEX_TEXLIVE_S3_ACCESS_KEY_ID: "reader",
    UNITEX_TEXLIVE_S3_SECRET_ACCESS_KEY: "hidden-key",
    UNITEX_TEXLIVE_VERSION: "a".repeat(64),
  }
  const config = readConfig(bucket)
  expect(config.s3).toBeNull()
  expect(config.texliveSource).toMatchObject({
    from: {
      endpoint: "https://s3.example.org",
      bucket: "tex",
      region: "us-east-1",
    },
    version: "a".repeat(64),
  })
  expect(refusal({ ...bucket, UNITEX_TEXLIVE_S3_ENDPOINT: "" })).toContain(
    "Missing: UNITEX_TEXLIVE_S3_ENDPOINT"
  )
  expect(refusal({ ...bucket, UNITEX_TEXLIVE_VERSION: "" })).toContain(
    "UNITEX_TEXLIVE_VERSION"
  )
  expect(
    refusal({ ...bucket, UNITEX_TEXLIVE_URL: "https://files.example.org" })
  ).toContain("UNITEX_TEXLIVE_URL and UNITEX_TEXLIVE_S3_BUCKET")
  const spaced = refusal({
    ...bucket,
    UNITEX_TEXLIVE_S3_SECRET_ACCESS_KEY: "hidden key",
  })
  expect(spaced).toContain("UNITEX_TEXLIVE_S3_SECRET_ACCESS_KEY")
  expect(spaced).not.toContain("hidden")
})

test("direct downloads need a bucket that browsers can reach", () => {
  const on = { ...good, UNITEX_S3_DIRECT_DOWNLOADS: "on" }
  const bucket = {
    UNITEX_S3_ENDPOINT: "https://s3.test",
    UNITEX_S3_BUCKET: "papers",
    UNITEX_S3_ACCESS_KEY_ID: "key",
    UNITEX_S3_SECRET_ACCESS_KEY: "s3-secret",
  }
  expect(readConfig({ ...good, ...bucket }).directDownloads).toBe(false)
  expect(readConfig({ ...on, ...bucket })).toMatchObject({
    directDownloads: true,
    s3: { endpoint: "https://s3.test" },
  })
  expect(refusal(on)).toContain("only works together with UNITEX_S3_ENDPOINT")
  for (const endpoint of ["http://minio:9000", "HTTP://minio:9000"]) {
    expect(
      refusal({ ...on, ...bucket, UNITEX_S3_ENDPOINT: endpoint })
    ).toContain("with https://")
  }
  expect(
    readConfig({ ...good, UNITEX_S3_DIRECT_DOWNLOADS: "off" }).s3
  ).toBeNull()
})
