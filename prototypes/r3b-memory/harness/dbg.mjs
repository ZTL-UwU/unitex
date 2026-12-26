import fs from "node:fs"; import create from "../web/host.mjs"
const module=new WebAssembly.Module(fs.readFileSync("../web/host.wasm"))
const M=create({noInitialRun:true,noExitRuntime:true,thisProgram:"/usr/bin/luahbtex",instantiateWasm:(i,done)=>{const a=i.a??i.env; for(const k in a){const f=a[k]; if(typeof f==="function"&&/environ/i.test(f.name+f.toString().slice(0,200))) a[k]=(...x)=>{const r=f(...x);console.log("environ call",f.name,x,r);return r}} done(new WebAssembly.Instance(module,i),module)},preRun:[(M)=>{Object.assign(M.ENV,{PATH:"/usr/bin",FOO:"1"});console.log("prerun",Object.keys(M.ENV))}]})
M.FS.mkdir("/usr");M.FS.mkdir("/usr/bin");M.FS.writeFile("/usr/bin/luahbtex","x");M.FS.writeFile("/a.lua","print(os.getenv('PATH'),os.getenv('FOO'),os.getenv('HOME'))")
console.log(M.callMain(["--luaonly","/a.lua"]))
