import { createSign, generateKeyPairSync, randomUUID } from "node:crypto"
import { once } from "node:events"
import { createServer, type IncomingMessage } from "node:http"
import type { AddressInfo } from "node:net"
import { text } from "node:stream/consumers"

const encode = (value: object) =>
  Buffer.from(JSON.stringify(value)).toString("base64url")

/** A provider that signs in one invented person without asking anything. */
export async function startProvider(person: { name: string; email: string }) {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
  })
  const nonces = new Map<string, string>()
  const clientId = "unitex-test"
  const http = createServer((request, response) => {
    void answer(request).then(({ to, json }) => {
      if (to) return void response.writeHead(302, { location: to }).end()
      response.writeHead(200, { "content-type": "application/json" })
      response.end(JSON.stringify(json))
    })
  })
  async function answer(
    request: IncomingMessage
  ): Promise<{ to?: string; json?: object }> {
    const { pathname, searchParams: query } = new URL(request.url!, issuer)
    const claims = { ...person, sub: "1", email_verified: true }
    switch (pathname) {
      case "/authorize": {
        const code = randomUUID()
        nonces.set(code, query.get("nonce")!)
        const to = new URL(query.get("redirect_uri")!)
        to.searchParams.set("code", code)
        to.searchParams.set("state", query.get("state")!)
        return { to: to.href }
      }
      case "/token": {
        const code = new URLSearchParams(await text(request)).get("code")!
        const now = Math.floor(Date.now() / 1000)
        const signed = [
          encode({ alg: "RS256", kid: "1", typ: "JWT" }),
          encode({
            ...claims,
            iss: issuer,
            aud: clientId,
            nonce: nonces.get(code),
            iat: now,
            exp: now + 300,
          }),
        ].join(".")
        const signature = createSign("RSA-SHA256")
          .update(signed)
          .sign(privateKey, "base64url")
        return {
          json: {
            access_token: "only-for-the-provider",
            token_type: "Bearer",
            expires_in: 300,
            id_token: `${signed}.${signature}`,
          },
        }
      }
      case "/keys": {
        const key = publicKey.export({ format: "jwk" })
        return {
          json: { keys: [{ ...key, kid: "1", alg: "RS256", use: "sig" }] },
        }
      }
      case "/me":
        return { json: claims }
      default:
        return {
          json: {
            issuer,
            authorization_endpoint: `${issuer}/authorize`,
            token_endpoint: `${issuer}/token`,
            userinfo_endpoint: `${issuer}/me`,
            jwks_uri: `${issuer}/keys`,
            response_types_supported: ["code"],
            subject_types_supported: ["public"],
            id_token_signing_alg_values_supported: ["RS256"],
          },
        }
    }
  }
  http.listen(0, "127.0.0.1")
  await once(http, "listening")
  const issuer = `http://127.0.0.1:${(http.address() as AddressInfo).port}`
  const preload = new URL("./google-discovery.ts", import.meta.url)
  preload.searchParams.set("issuer", issuer)
  return {
    issuer,
    google: {
      UNITEX_GOOGLE_CLIENT_ID: clientId,
      UNITEX_GOOGLE_CLIENT_SECRET: "only-for-this-test",
      NODE_OPTIONS: `--import=${preload.href}`,
    },
    /** For the server. */
    settings: {
      UNITEX_OIDC_NAME: "Lab",
      UNITEX_OIDC_ISSUER: issuer,
      UNITEX_OIDC_CLIENT_ID: clientId,
      UNITEX_OIDC_CLIENT_SECRET: "only-for-this-test",
    },
    async stop() {
      http.closeAllConnections()
      http.close()
      await once(http, "close")
    },
  }
}
