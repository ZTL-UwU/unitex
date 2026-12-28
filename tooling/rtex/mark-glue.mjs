// Review all aliases of the heap whenever Emscripten or the imports change.
// Pin the *unmodified* glue as well as the finished script. Otherwise a new
// typed-array alias could silently bypass this pass.
import { createHash } from "node:crypto"
import { readFileSync, writeFileSync } from "node:fs"

const file = process.argv[2]
let js = readFileSync(file, "utf8")
const expected =
  "5e504b8f0370d6b418cbf1e1756dd4966d7bd5ff3290f0063d8a98f5c0ed2cca"
const hash = createHash("sha256").update(js).digest("hex")
if (hash !== expected) throw Error("Review host writes in new glue " + hash)

function once(from, to) {
  if (js.split(from).length !== 2) throw Error("Expected once " + from)
  js = js.replace(from, to)
}

// Wrapping the index preserves evaluation order and the assignment result.
js = js.replace(
  /(HEAPU?(8|16|32|64))\[([^\]]+)\](?==[^=])/g,
  (_, view, bits, index) => `${view}[markIndex(${index},${bits / 8})]`
)
once(
  "var HEAP8;",
  `var HEAP8;
function markBytes(p,n){
  if (n <= 0) return
  const dirty = Module["dirty"]
  const flags = dirty || HEAPU8
  const base = dirty ? 0 : 1024
  flags.fill(1,base+(p>>>8),base+1+((p+n-1)>>>8))
}
Module["markBytes"]=markBytes
function markIndex(i,size){markBytes(i*size,size);return i}
`
)
once(
  "return outIdx-startIdx",
  "if(heap===HEAPU8)markBytes(startIdx,outIdx-startIdx+1);return outIdx-startIdx"
)
once(
  "return bytesRead},write(stream,buffer,offset,length,position,canOwn",
  "if(buffer.buffer===HEAPU8.buffer)markBytes(buffer.byteOffset+offset,bytesRead);return bytesRead},write(stream,buffer,offset,length,position,canOwn"
)
once(
  "HEAPU8.fill(0,ptr,ptr+size)",
  "(markBytes(ptr,size),HEAPU8.fill(0,ptr,ptr+size))"
)
once(
  "HEAP8.set(contents,ptr>>>0)",
  "markBytes(ptr,contents.length);HEAP8.set(contents,ptr>>>0)"
)
once(
  "writeChunks(stream,HEAP8,ptr,length,position)",
  "markBytes(ptr,length);writeChunks(stream,HEAP8,ptr,length,position)"
)
once(
  "HEAPU8.set(msg.buffer,buf>>>0)",
  "markBytes(buf,msg.buffer.byteLength);HEAPU8.set(msg.buffer,buf>>>0)"
)
writeFileSync(file, js)
