#define _GNU_SOURCE
#include <dlfcn.h>
#include <stdio.h>
#include <stdlib.h>
#include <fcntl.h>
#include <stdarg.h>
#include <string.h>
#include <unistd.h>
static void note(const char*p,int ok){ if(!ok||!p) return; const char*o=getenv("TRACE_OUT"); if(!o) return; char r[4096]; if(!realpath(p,r)) return; int(*op)(const char*,int,...)=dlsym(RTLD_NEXT,"open"); int f=op(o,O_WRONLY|O_CREAT|O_APPEND,0644); char b[9000]; char cwd[4096]; getcwd(cwd,4096); int n = p[0]=='/'?snprintf(b,9000,"%s\n",p):snprintf(b,9000,"%s/%s\n",cwd,p); write(f,b,n); close(f);}
FILE*fopen(const char*p,const char*m){FILE*(*f)(const char*,const char*)=dlsym(RTLD_NEXT,"fopen");FILE*r=f(p,m);note(p,r&&m[0]=='r');return r;}
FILE*fopen64(const char*p,const char*m){FILE*(*f)(const char*,const char*)=dlsym(RTLD_NEXT,"fopen64");FILE*r=f(p,m);note(p,r&&m[0]=='r');return r;}
