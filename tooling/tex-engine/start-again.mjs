/**
 * Changes the script that Emscripten writes, so that an engine starts at once
 * and can start again. Emscripten has no setting for either. Each change has to
 * match exactly once, or the build fails.
 */
import { readFileSync, writeFileSync } from "node:fs"

const file = process.argv[2]
let script = readFileSync(file, "utf8")
function change(from, to) {
  const count = script.match(new RegExp(from, "g"))?.length ?? 0
  if (count !== 1) throw new Error(`Found ${count} times: ${from}`)
  script = script.replace(from, to)
}

// Makes an engine without a promise, so that errors reach whoever starts it.
change(/async function Module\(/, "function Module(")
change(
  /await\(import\("node:module"\)\)/,
  'process.getBuiltinModule("node:module")'
)
change(
  /return new Promise\(resolve=>\{instantiateWasm\(info,\(inst,mod\)=>\{0;resolve\(receiveInstance\(inst\)\)\}\)\}\)/,
  "let made;instantiateWasm(info,inst=>{made=receiveInstance(inst)});return made"
)
change(
  /if\(instantiateWasm\)(let made;.*?return made)/,
  "if(instantiateWasm){$1}"
)
change(
  /;await async function\(args=programArgs\)\{/,
  ";(function(args=programArgs){"
)
change(/(callMain\(args\);postRun\(\)\})\(\);/, "$1)();")
change(
  /if\(runDependencies\)await resolveRunDependencies\(\);/,
  'if(runDependencies)throw new Error("Files come before the start");'
)
change(
  /var setStatus=Module\["setStatus"\];if\(setStatus\)\{.*?\}(?=if\(ABORT\))/,
  ""
)

// Reads the environment each time, not only the first.
change(/if\(!getEnvStrings\.strings\)\{/, "{")

// `beforeStart` sees the memory before the C library starts in it, and
// `startAgain` starts the library in the same instance once more.
change(
  /(wasmExports\["\w+"\])\(\);(?=FS\.ignorePermissions=false)/,
  'Module["beforeStart"]?.(Module);Module["startAgain"]=$1;$1();'
)

writeFileSync(file, script)
