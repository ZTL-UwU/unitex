#ifdef __EMSCRIPTEN__
#include <emscripten.h>
EM_JS(int, host_tick, (void), { return Module["tick"] ? Module["tick"]() : 0; })
#else
int host_tick(void) { return 0; }
#endif
