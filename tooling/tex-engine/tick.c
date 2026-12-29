/* What LuaTeX asks its host now and then: whether it should stop.
   A file of its own, because LuaTeX's macros break Emscripten's header. */
#include <emscripten.h>

EM_JS(int, host_tick, (void), { return Module["tick"] ? Module["tick"]() : 0; })
