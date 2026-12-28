"""Build gates for a new Binaryen or an unexpected store opcode."""
import runpy
import subprocess
from tempfile import TemporaryDirectory
from pathlib import Path

transform = runpy.run_path(str(Path(__file__).parents[1] / "marks.py"))["transform"]
head = """(module
 (global $global$0 (mut i32) (i32.const 32))
 (func $0 (param $0 i32)
  (i32.store
   (local.get $0)
   (i32.const 1)
  )
"""
for op in ("i64.atomic.rmw8.add_u", "v128.store", "v128.store8_lane",
           "memory.init", "memory.discard", "table.set", "table.copy",
           "table.fill", "table.init", "table.grow", "data.drop", "elem.drop"):
    try:
        transform(head + f"  ({op})\n ))")
    except ValueError as e:
        assert "unhandled write" in str(e)
    else:
        raise AssertionError(op)
for offset, redundant in [(249, True), (250, False)]:
    wat = head + f"  (i64.store offset={offset}\n   (local.get $0)\n   (i64.const 0)\n  )\n ))"
    result = transform(wat)
    assert result.count("(call $mark_") == (1 if redundant else 2)

# Exercise the transformed code in a real module. Keep the original
# names and shape used by wasm-dis so this uses exactly the build pass.
if __name__ == "__main__":
    with TemporaryDirectory() as work:
        wat = Path(work) / "bulk.wat"
        wasm = wat.with_suffix(".wasm")
        wat.write_text(transform(head + """ )
 (memory (export "memory") 2)
 (func (export "copy") (param i32 i32 i32)
  (memory.copy (local.get 0) (local.get 1) (local.get 2)))
 (func (export "fill") (param i32 i32 i32)
  (memory.fill (local.get 0) (local.get 1) (local.get 2)))
)
"""))
        subprocess.run(["wasm-as", "--all-features", wat, "-o", wasm], check=True)
        subprocess.run(["node", Path(__file__).with_name("bulk.mjs"), wasm], check=True)
