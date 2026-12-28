"""Add dirty-byte stores to the pinned Binaryen disassembly.

Replace stores by typed calls so both operands (including effects and traps)
are evaluated once, in order. Binaryen inlines the small helpers afterwards.
The optional variants are for measuring the transformation on the same link.
"""
import re
import sys
from pathlib import Path

BASE = 1024  # --global-base reserves this through BASE + 2**24 + padding
STORE = re.compile(r"\((i32|i64|f32|f64)\.(store(?:8|16|32)?)"
                   r"((?: (?:offset|align)=\d+)*)(?=\s)")
# Treat every other operation on memory/table/segments as suspect. In
# particular an atomic RMW is a write even though it isn't called 'store'.
WRITE = re.compile(r"\((?:[\w.]*store|[\w.]*atomic|(?:data|elem)\.drop|"
                   r"table\.(?!get\b|size\b)|memory\.(?!size\b|grow\b))")
LOCAL = r"\(local\.get (\$\d+)\)"
PAIR = re.compile(r"(?m)^( +)(\(call \$mark_\d+)\n +"+LOCAL+
                  r"\n +\((?:local.get|\w+\.const) [^()\n]+\)\n\1\)\n"
                  r"\1(\(call \$mark_\d+)(?=\n +\(local.get \3\))")
FRAME = re.compile(r"\(global.set \$global\$0\s+\(local.tee (\$\d+)\s+"
                   r"\(i32.sub\s+\(global.get \$global\$0\)\s+\(i32.const (\d+)\)")
DIRECT = re.compile(r"(\(call \$mark_\d+)(?=\n +"+LOCAL+r")")


def transform(wat, variant):
    helpers, stores = {}, {}
    second = variant == "multi"
    mem = " $dirty" if second else ""
    base = 0 if second else BASE

    def replace(match):
        original = match[0]
        if original in stores:
            return stores[original]
        ty, op, args = match.groups()
        off = re.search(r"offset=(\d+)", args)
        offset = int(off[1]) if off else 0
        width = int(op[5:] or ty[1:]) // 8
        call = f"(call $mark_{len(stores)}"
        stores[original] = call
        # Fold the immediate into the flag store. If the low byte plus
        # width exceeds 257, even the third block may be touched.
        size = 2 if offset % 256 + width <= 257 else 4
        mark = "store16" if size == 2 else "store"
        body = f""" (func {call[6:]} (param $a i32) (param $v {ty})
  (i32.{mark}{mem} offset={base + offset // 256}
   (i32.shr_u (local.get $a) (i32.const 8)) (i32.const {257 if size == 2 else 16843009}))
  {original} (local.get $a) (local.get $v)))"""
        helpers[call] = (original, offset, width, size, body)
        return call

    wat = STORE.sub(replace, wat)
    wat = re.sub(r"\(memory\.(copy|fill)(?=\s)", r"(call $bulk_\1", wat)
    unknown = WRITE.search(wat)
    if unknown:
        raise ValueError("unhandled write: " + wat[unknown.start():unknown.start()+60])
    if not stores or wat.count("(mut ") != 1 or "(global $global$0 (mut i32)" not in wat:
        raise ValueError("unexpected store or mutable global layout")

    def pair(m):
        # Two sibling instructions. The first cannot branch or reassign
        # the address local. Even base % 256 == 255 must be covered.
        _, off, _, size, _ = helpers[m[2]]
        original, other, width, _, _ = helpers[m[4]]
        start = off // 256 * 256
        if start <= other and other + width <= start + (size-1)*256 + 1:
            return m[0][:-len(m[4])] + original
        return m[0]

    if variant != "all":
        wat, candidates = PAIR.subn(pair, wat)
        print("Adjacent store candidates:", candidates)
    if variant == "stack":
        # Only the unmodified frame local in the function prologue.
        def omit(func):
            frame = FRAME.search(func)
            if not frame or not re.match(r"[^\n]*\n(?:  \(local [^\n]+\n)*  $", func[:frame.start()]):
                return func
            if len(re.findall(r"\(local\.(?:tee|set) " + re.escape(frame[1]) + r"\b", func)) != 1:
                return func

            def direct(m):
                original, off, width, _, _ = helpers[m[1]]
                if m[2] == frame[1] and off + width <= int(frame[2]):
                    return original
                return m[0]
            return DIRECT.sub(direct, func)

        wat = "\n (func ".join(map(omit, wat.split("\n (func ")))
    if second:
        wat = wat.replace(" (memory $0 2048 65536)",
                          ' (memory $0 2048 65536)\n (memory $dirty 257 257)\n (export "dirty" (memory $dirty))')
    bodies = [v[-1] for v in helpers.values()]
    for op in ("copy", "fill"):
        bodies.append(f""" (func $bulk_{op} (param $a i32) (param $b i32) (param $n i32)
  (memory.{op} (local.get $a) (local.get $b) (local.get $n))
  (if (local.get $n) (then
   (memory.fill{mem}
    (i32.add (i32.const {base}) (i32.shr_u (local.get $a) (i32.const 8)))
    (i32.const 1)
    (i32.add (i32.const 1) (i32.sub
     (i32.shr_u (i32.sub (i32.add (local.get $a) (local.get $n)) (i32.const 1)) (i32.const 8))
     (i32.shr_u (local.get $a) (i32.const 8))))))))""")
    print(variant, wat.count("(call $mark_"), "scalar marks")
    return wat[:wat.rindex(")")] + "\n".join(bodies) + "\n)\n"


if __name__ == "__main__":
    Path("marked.wat").write_text(transform(Path("plain.wat").read_text(), sys.argv[1]))
