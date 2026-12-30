/* SPDX-License-Identifier: GPL-2.0-or-later
   Keep Emscripten headers out of translation units with TeX's macros.
   Every pointer passed to the host is borrowed until the call returns. */
#include <emscripten.h>

EM_JS(int, host_line, (int fd, unsigned char *p, int capacity, int reading), {
    return Module["sourceLine"] ? Module["sourceLine"](fd, p, capacity, reading) : -2;
})
EM_JS(int, host_recording, (void), { return Module["recording"] ? 1 : 0; })
EM_JS(void, host_event, (int kind, const void *p, int n, int a, int b, int c, int d), {
    Module["event"]?.(kind, p, n, a, b, c, d);
})

EM_JS(void, host_begin_chunk, (int kind, const char *name), {
    Module["luaChunks"]?.begin(kind, name);
})
EM_JS(void, host_chunk_caller, (const char *source, int line, int defined, int file, int tail), {
    Module["luaChunks"]?.caller(source, line, defined, file, tail);
})
EM_JS(void, host_chunk_bytes, (const char *p, size_t n), {
    Module["luaChunks"]?.write(p, n);
})
EM_JS(int, host_end_chunk, (void), {
    return Module["luaChunks"]?.end() === true ? 1 : 0;
})
