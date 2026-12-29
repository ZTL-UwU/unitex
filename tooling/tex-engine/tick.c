/* What luatex.patch asks now and then: whether the host wants the engine to stop.
   A file of its own, because LuaTeX's macros break Emscripten's header. */
#include <emscripten.h>

EM_JS(int, host_tick, (void), { return Module["tick"] ? Module["tick"]() : 0; })
