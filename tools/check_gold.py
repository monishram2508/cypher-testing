import json,re,sys
from collections import defaultdict,Counter,deque
from itertools import combinations
from statistics import median
d=json.load(open(sys.argv[1])); N={x['id']:x for x in d['n']}
L=lambda l:[i for i,x in N.items() if x['label']==l]
A,W,G,M,LG=map(L,['Author','Work','Genre','Magazine','Language'])
wrote=defaultdict(set);by=defaultdict(set);pub=defaultdict(set);gen=defaultdict(set);lang=defaultdict(set)
for e in d['r']:
    if e['t']=='WROTE': wrote[e['a']].add(e['b']); by[e['b']].add(e['a'])
    if e['t']=='PUBLISHED_IN': pub[e['a']].add(e['b'])
    if e['t']=='HAS_GENRE': gen[e['a']].add(e['b'])
    if e['t']=='USES_LANGUAGE': lang[e['a']].add(N[e['b']]['name'])
nm=lambda i:N[i]['name']; ti=lambda i:N[i]['title']
def yr(w):
    y=N[w]['year'] or ''; return int(y[:4]) if re.match(r'^\d{4}',y) else None
kw=lambda w:{k.strip().lower() for k in (N[w]['keywords'] or [])}
inm=defaultdict(set)
for w in W:
    for m in pub[w]: inm[m].add(w)
ing=defaultdict(set)
for w in W:
    for g in gen[w]: ing[g].add(w)
mags=lambda a:{m for w in wrote[a] for m in pub[w]}
tel=[a for a in A if 'Telugu' in lang[a]]; urd=[a for a in A if 'Urdu' in lang[a]]
R={}
R[1]=[(nm(a),) for a in A if len(wrote[a])>=2 and all(yr(w) for w in wrote[a])]
R[2]=[(nm(m),) for m in M if any(yr(w) and 1990<=yr(w)<2000 for w in inm[m]) and not any(yr(w) and yr(w)<1980 for w in inm[m])]
R[3]=[(nm(a),) for a in A if wrote[a] and all(pub[w] for w in wrote[a])]
R[4]=[(nm(g),) for g in G if not any(a in tel for w in ing[g] for a in by[w])]
R[5]=[(nm(a),) for a in tel if any(gen[w] for w in wrote[a]) and not mags(a)]
mean=sum(len(wrote[a]) for a in A)/len(A); R[6]=[(nm(a),len(wrote[a])) for a in A if len(wrote[a])>3*mean]
mm=sum(len(inm[m]) for m in M)/len(M); R[7]=[(nm(m),len(inm[m])) for m in M if len(inm[m])>mm]
R[8]=[(round(100*sum(any(a in urd for a in by[w]) for w in W)/len(W),1),)]
R[9]=[(median(len(inm[m]) for m in M),)]
s=sorted((len(inm[m]) for m in M),reverse=True); R[10]=[(round(100*sum(s[:3])/sum(s),1),)]; print('3rd/4th magazine',s[2:4])
R[11]=[]
for m in M:
    if len(inm[m])>=3:
        c=Counter(a for w in inm[m] for a in by[w]); R[11]+=[(nm(m),nm(a),k) for a,k in c.items() if k==max(c.values())]
R[12]=[]
for g in G:
    ds=[(yr(w),w) for w in ing[g] if yr(w)]
    if ds: f=min(ds)[0]; R[12]+=[(nm(g),ti(w),f) for y,w in ds if y==f]
R[13]=[]
for a in A:
    if len(mags(a))>=2:
        e={m:min(yr(w) for w in wrote[a] if m in pub[w] and yr(w)) for m in mags(a)}; f=min(e.values()); R[13]+=[(nm(a),nm(m),f) for m in e if e[m]==f]
c=Counter(yr(w)//10*10 for w in W if yr(w)); print('decades',c.most_common(3)); R[14]=[c.most_common(1)[0]]
t={a:len(wrote[a]) for a in A if mags(a)}; s2=sorted(set(t.values()))[-2]; R[15]=[(nm(a),k) for a,k in t.items() if k==s2]
R[16]=[(nm(a),len(wrote[a]),len(mags(a)),len({g for w in wrote[a] for g in gen[w]})) for a in A if mags(a)]
R[17]=[(l,len(x),len({w for a in x for w in wrote[a]}),len({m for a in x for m in mags(a)})) for l,x in(('Telugu',tel),('Urdu',urd))]
R[18]=[(nm(m),len(inm[m]),sum(not by[w] for w in inm[m])) for m in M]
R[19]=[(ty,sum(N[g]['type']==ty for g in G),len({w for g in G if N[g]['type']==ty for w in ing[g]})) for ty in {N[g]['type'] for g in G}]
R[20]=[(nm(a),len(wrote[a]),len(set().union(*[kw(w) for w in wrote[a]]))) for a in urd]
nb={a:{b for m in mags(a) for w in inm[m] for b in by[w]}-{a} for a in A}; F={nm(a):a for a in A}
x=F['Achanta Sarada Devi']; R[21]=[(nm(c),) for c in {c for b in nb[x] for c in nb[b]}-nb[x]-{x}]
adj=defaultdict(set)
for w in W:
    for z in by[w]|pub[w]: adj[w].add(z); adj[z].add(w)
def bfs(s):
    D={s:0};q=deque([s])
    while q:
        u=q.popleft()
        for v in adj[u]:
            if v not in D: D[v]=D[u]+1;q.append(v)
    return D
R[22]=[(bfs(F['Dvivedula Vishalakshi'])[x],)]
R[23]=[]
for m,n in combinations(sorted(M,key=nm),2):
    k=sum(m in mags(a) and n in mags(a) for a in A)
    if k>=2: R[23].append((nm(m),nm(n),k))
R[24]=list({(nm(a),nm(b),nm(m),yr(v)) for m in M for v in inm[m] for w in inm[m] for a in by[v] for b in by[w] if nm(a)<nm(b) and yr(v) and yr(v)==yr(w)})
seen={F['T.V Ratnavali']};q=deque(seen)
while q:
    for v in nb[q.popleft()]-seen: seen.add(v);q.append(v)
R[25]=[(len(seen)-1,)]
sp=sorted(((max(y)-min(y),nm(a)) for a in A for y in [[yr(w) for w in wrote[a] if yr(w)]] if y),reverse=True); print('spans',sp[:4]); R[26]=[(n,k) for k,n in sp[:3]]
R[27]=list(Counter(yr(w)//10*10 for w in {w for a in tel for w in wrote[a]} if yr(w)).items())
ym=defaultdict(set)
for m in M:
    for w in inm[m]:
        if yr(w): ym[yr(w)].add(m)
R[28]=[(y,len(v)) for y,v in ym.items() if len(v)>=2]
R[29]=[]
for m in M:
    y=sorted(yr(w) for w in inm[m] if yr(w))
    if len(y)>=2: R[29].append((nm(m),max(b-a for a,b in zip(y,y[1:]))))
R[30]=[(nm(a),y) for a in A for ys in [{yr(w) for w in wrote[a] if yr(w)}] for y in ys if y+1 in ys]
ka=defaultdict(set)
for a in A:
    for w in wrote[a]:
        for k in kw(w)-{'women','telugu',"women's writing"}: ka[k].add(a)
b=max(map(len,ka.values())); R[31]=[(k,b) for k,v in ka.items() if len(v)==b]
R[32]=[(k,) for k in set.intersection(*[set().union(*[kw(w) for w in wrote[a]]) for a in urd])]
P=[(len(kw(v)&kw(w)),*sorted((ti(v),ti(w)))) for v,w in combinations(W,2) if any(a!=b for a in by[v] for b in by[w])]; b=max(P)[0]; R[33]=[(v,w,k) for k,v,w in P if k==b]
R[34]=[(ti(w),) for w in W if by[w] and 'hyderabad' in kw(w) and not any((kw(v)&kw(w))-{'hyderabad'} for v in W if by[v]-by[w])]
R[35]=[(nm(g),round(sum(len(N[w]['keywords'] or []) for w in ing[g])/len(ing[g])+1e-9,1)) for g in G if ing[g]]
R[36]=[(ti(w),N[w]['magazine']) for w in W if (N[w]['magazine'] or '').strip() and not pub[w]]
R[37]=[(ti(w),N[w]['genre'],nm(g)) for w in W for g in gen[w] if N[w]['genre'] is not None and N[w]['genre']!=nm(g)]
R[38]=[(ti(w),nm(a)) for w in W if not by[w] for a in A if nm(a).strip().lower()==(N[w]['author'] or '').strip().lower()]
tc=Counter(ti(w) for w in W); R[39]=[(t,k,len({a for w in W if ti(w)==t for a in by[w]})) for t,k in tc.items() if k>1]
R[40]=[(nm(a),len(wrote[a]),sum(yr(w) is not None for w in wrote[a])) for a in A if not lang[a]]
nz=lambda rows:sorted({json.dumps([float(v) if isinstance(v,(int,float)) else v for v in r],ensure_ascii=False) for r in rows})
bad=[i for i in R if nz(R[i])!=nz(d['gold'][f'h{i:02d}'])]
print(len(R),'checked; mismatches:',bad)
for i in bad: print(i,'PY',nz(R[i])[:12],'\n   CY',nz(d['gold'][f'h{i:02d}'])[:12])
print('works with repeated keywords',sum(len(N[w]['keywords'] or [])!=len(kw(w)) for w in W),'authors with no works',sum(not wrote[a] for a in A),'non-author-linked hyderabad works',sum('hyderabad' in kw(w) and not by[w] for w in W))
