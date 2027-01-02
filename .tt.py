import io,sys
def sub(p,a,b,c=1):
    s=io.open(p,encoding='utf8',newline='').read()
    assert s.count(a)==c,(p,a,s.count(a))
    io.open(p,'w',encoding='utf8',newline='').write(s.replace(a,b))
