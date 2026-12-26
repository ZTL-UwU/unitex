/** Preloaded only in the test server. No production setting changes Google's issuer. */
const issuer = new URL(import.meta.url).searchParams.get("issuer")!
const send = globalThis.fetch
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input)
  if (
    url.href === "https://accounts.google.com/.well-known/openid-configuration"
  ) {
    return send(issuer + url.pathname, init)
  }
  if (url.origin !== issuer)
    throw new Error("Unexpected request outside the pretend provider")
  return send(input, init)
}
