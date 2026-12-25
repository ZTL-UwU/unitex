/** Rejects on an error status, too. */
export async function load(
  url: string,
  options?: RequestInit
): Promise<Response> {
  const response = await fetch(url, options)
  if (!response.ok) throw new Error(`${response.status} for ${url}`)
  return response
}

/** Streaming is faster, but the server has to send the right content type. */
export async function compileModule(
  response: Response
): Promise<WebAssembly.Module> {
  const type = response.headers.get("content-type")
  return type?.startsWith("application/wasm")
    ? WebAssembly.compileStreaming(response)
    : WebAssembly.compile(await response.arrayBuffer())
}
