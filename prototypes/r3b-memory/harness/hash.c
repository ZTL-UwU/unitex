// A hash of one block of the memory that this module imports, which is the engine's. It writes nothing.
#include <wasm_simd128.h>
#include <stdint.h>
// Half of the result stays here, because a 64-bit result would be an object in JavaScript.
// It is a global of the module, not a place in the engine's memory.
__asm__(".globaltype rest, i32\nrest:\n");
__attribute__((export_name("high"))) uint32_t high(void) { uint32_t x; __asm__("global.get rest\nlocal.set %0" : "=r"(x)); return x; }
__attribute__((export_name("hash"))) uint32_t hash(const v128_t *p) {
  const v128_t k = wasm_i64x2_const(0x9E3779B97F4A7C15LL, 0xC2B2AE3D27D4EB4FLL);
  v128_t a = wasm_i64x2_const(1, 2), b = wasm_i64x2_const(3, 4), c = wasm_i64x2_const(5, 6), d = wasm_i64x2_const(7, 8);
#define STEP(x, i) x = wasm_i64x2_mul(wasm_v128_xor(x, p[i]), k); x = wasm_v128_xor(x, wasm_u64x2_shr(x, 32));
  for (const v128_t *e = p + 256; p < e; p += 4) { STEP(a, 0) STEP(b, 1) STEP(c, 2) STEP(d, 3) }
#define MIX(x, y) x = wasm_i64x2_mul(wasm_v128_xor(x, wasm_i64x2_add(y, wasm_i64x2_shl(x, 7))), k); x = wasm_v128_xor(x, wasm_u64x2_shr(x, 29));
  MIX(a, b) MIX(a, c) MIX(a, d)
  uint64_t x = wasm_i64x2_extract_lane(a, 0), y = wasm_i64x2_extract_lane(a, 1);
  x = (x ^ (y << 31 | y >> 33)) * 0x9E3779B97F4A7C15ULL; x ^= x >> 32; uint32_t h = x >> 32; __asm__ volatile("local.get %0\nglobal.set rest" : : "r"(h)); return x;
}
