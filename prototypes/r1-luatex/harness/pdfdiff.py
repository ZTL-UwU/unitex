import re,zlib,sys
def objs(d):
    out={}
    for m in re.finditer(rb'(?:^|\n)(\d+) 0 obj(.*?)\nendobj',d,re.S):
        x=m.group(2); s=re.search(rb'stream\r?\n(.*)\r?\nendstream',x,re.S)
        if s and b'FlateDecode' in x[:s.start()]:
            try: x=re.sub(rb'/Length \d+',b'',x[:s.start()])+zlib.decompress(s.group(1))
            except Exception: pass
        out[int(m.group(1))]=x
    return out
A,C=(objs(open(p,'rb').read()) for p in sys.argv[1:3])
d=[k for k in A if A[k]!=C.get(k)]; print(sys.argv[2],len(A),len(C),'objects, different:',len(d))
for k in d[:4]:
    x,y=A[k],C.get(k,b''); i=next((i for i in range(min(len(x),len(y))) if x[i]!=y[i]),0); print('  ',k,x[max(0,i-40):i+60],'\n     ',y[max(0,i-40):i+60])
