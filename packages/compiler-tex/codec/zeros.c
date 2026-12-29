// Fixed 64 KiB packets of 256-byte blocks. Store one mask per eight bytes,
// followed by the nonzero bytes. A vector shuffle compacts or expands a
// group. An index of 255 writes zero. The extra 16 bytes allow a final
// wide access even on incompressible data, which the caller stores raw.
#include <wasm_simd128.h>
typedef unsigned char Byte;
static Byte raw[65536], packed[65536 + 8192 + 16];
static Byte gather[256][16], scatter[256][16];

Byte *input(void) { return raw; }
Byte *output(void) { return packed; }
void init(void) {
  for (int mask = 0; mask < 256; mask++) {
    int n = 0;
    for (int i = 0; i < 8; i++) {
      scatter[mask][i] = 255;
      if (mask & (1 << i)) {
        gather[mask][n] = i;
        scatter[mask][i] = n++;
      }
    }
  }
}

unsigned encode(unsigned size) {
  unsigned at = size / 8;
  for (unsigned i = 0; i < size; i += 8) {
    v128_t v = wasm_v128_load64_zero(raw + i);
    unsigned m = wasm_i8x16_bitmask(wasm_i8x16_ne(v, wasm_i8x16_splat(0)));
    packed[i / 8] = m;
    wasm_v128_store64_lane(packed + at,
                           wasm_i8x16_swizzle(v, wasm_v128_load(gather[m])), 0);
    at += __builtin_popcount(m);
  }
  return at;
}

unsigned decode(unsigned size) {
  unsigned at = size / 8;
  for (unsigned i = 0; i < size; i += 8) {
    unsigned m = packed[i / 8];
    v128_t v = wasm_v128_load64_zero(packed + at);
    wasm_v128_store64_lane(
        raw + i, wasm_i8x16_swizzle(v, wasm_v128_load(scatter[m])), 0);
    at += __builtin_popcount(m);
  }
  return at;
}
