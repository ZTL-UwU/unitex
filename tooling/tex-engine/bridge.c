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
