import*as T from"three";
import{I18n as a}from"./i18n.js?v=2.0.103";
const $=id=>document.getElementById(id);
const fmt=(v,d=2)=>v.toFixed(d).replace(".",a.currentLang==="en"?".":",");
function initMeasure(app){
const v=app.viewer;
if(!v||!v.renderer||$("measureReadout"))return;
if(!$("measureCss")){const l=document.createElement("link");l.id="measureCss";l.rel="stylesheet";l.href=new URL("../css/measure.css?v=15",import.meta.url).href;document.head.append(l)}
const cv=v.renderer.domElement,host=v.container;
const box=document.createElement("div");
box.id="measureReadout";box.className="measure-readout";box.setAttribute("role","status");box.setAttribute("aria-live","polite");box.inert=true;
const txt=document.createElement("div");txt.className="measure-text";
const val=document.createElement("b");val.className="measure-val";
const sub=document.createElement("span");sub.className="measure-sub";
const tag=document.createElement("span");tag.className="measure-tag";tag.hidden=true;
const secs=document.createElement("div");secs.className="measure-secs";secs.hidden=true;
txt.append(val,sub,tag,secs);
const bNew=document.createElement("button");bNew.type="button";bNew.className="measure-btn";bNew.id="measureNew";
const bWall=document.createElement("button");bWall.type="button";bWall.className="measure-btn";bWall.id="measureWall";bWall.setAttribute("aria-pressed","false");
const bLen=document.createElement("button");bLen.type="button";bLen.className="measure-btn";bLen.id="measureLen";bLen.setAttribute("aria-pressed","false");
const bAll=document.createElement("button");bAll.type="button";bAll.className="measure-btn";bAll.id="measureLenAll";bAll.hidden=true;bAll.disabled=true;
const bUndo=document.createElement("button");bUndo.type="button";bUndo.className="measure-btn";bUndo.id="measureLenUndo";bUndo.hidden=true;
const bOff=document.createElement("button");bOff.type="button";bOff.className="measure-btn";bOff.id="measureOff";
box.append(txt,bLen,bAll,bUndo,bWall,bNew,bOff);host.append(box);
const grp=new T.Group();grp.renderOrder=999;
const c=document.createElement("canvas");c.width=c.height=64;
const g2=c.getContext("2d");g2.fillStyle="#fff";g2.beginPath();g2.arc(32,32,30,0,7);g2.fill();
const dot=new T.CanvasTexture(c);
const COL=0xf59e0b;
const pm=new T.PointsMaterial({color:COL,size:12,sizeAttenuation:false,map:dot,alphaTest:.5,depthTest:false,transparent:true});
const lm=new T.LineBasicMaterial({color:COL,depthTest:false,transparent:true});
const ray=new T.Raycaster(),ndc=new T.Vector2();
const tmp=new T.Mesh(new T.BufferGeometry(),new T.MeshBasicMaterial({side:T.DoubleSide}));
let on=false,pts=[],sig="",timer=0,sheetBtns=[];
const geo=()=>v.activeMeshType==="repaired"&&app.repairedGeometry?app.repairedGeometry:(app.originalGeometry||app.repairedGeometry);
const sigOf=()=>{const g=geo();if(!g)return"";const p=g.getAttribute("position");return g.uuid+":"+(p?p.version+":"+p.count:"")};
const mode=()=>document.querySelector(".mode-tab.active")?.dataset.mode||"repair";
function tt(k,p){return a.t(k,p)}
const kindT=k=>tt(k==="hole"?"measureHole":k==="cyl"?"measureCyl":k==="curv"?"measureCurv":k==="circle"?"measureCircle":"measureArc");
const infoVal=i=>i.kind==="curv"?"R "+fmt(i.r)+(i.r2?" · R "+fmt(i.r2):""):"Ø "+fmt(i.r*2);
function ringGeo(i,seg=72){const a=[];for(let k=0;k<seg;k++){const t=k/seg*Math.PI*2;a.push(i.c.clone().addScaledVector(i.u,Math.cos(t)*i.r).addScaledVector(i.w,Math.sin(t)*i.r))}return new T.BufferGeometry().setFromPoints(a)}
const rm=new T.LineBasicMaterial({color:0x06b6d4,depthTest:false,transparent:true});
const hring2=new T.LineLoop(new T.BufferGeometry(),rm);hring2.renderOrder=1000;hring2.frustumCulled=false;hring2.visible=false;
const hring=new T.LineLoop(new T.BufferGeometry(),rm);hring.renderOrder=1000;hring.frustumCulled=false;hring.visible=false;
const AX_COL={X:0xef4444,Y:0x22c55e,Z:0x3b82f6};
function orient(d){
const L=d.length();if(L<1e-9)return null;
const X=Math.abs(d.x),Y=Math.abs(d.z),Z=Math.abs(d.y),sm=c=>c<L*.0262;
if(sm(X)&&sm(Y))return{t:tt("measureVerZ"),c:AX_COL.Z};
if(sm(Y)&&sm(Z))return{t:tt("measureHorX"),c:AX_COL.X};
if(sm(X)&&sm(Z))return{t:tt("measureHorY"),c:AX_COL.Y};
const deg=r=>fmt(r*180/Math.PI,0)+"°";
if(sm(Z))return{t:tt("measureHorD")+" "+deg(Math.atan2(Y,X))+" "+tt("measureToX"),c:COL};
return{t:tt("measureSlope")+" "+deg(Math.asin(Math.min(1,Z/L)))+" "+tt("measureIncl"),c:COL}}
const lvm=new T.LineBasicMaterial({color:COL,depthTest:false,transparent:true,opacity:.9});
const lv=new T.Line(new T.BufferGeometry().setFromPoints([new T.Vector3(),new T.Vector3()]),lvm);lv.renderOrder=999;lv.frustumCulled=false;lv.visible=false;
let live=null,frozen=null,rundNow=null;
const rLines=r=>{const a=[];for(const h of r.hits)a.push(r.p,h.p);return new T.LineSegments(new T.BufferGeometry().setFromPoints(a),lm)};
const rText=r=>({val:tt('measureInside')+' '+r.nA+' '+fmt(r.tA)+' × '+r.nB+' '+fmt(r.tB)+' mm',sub:r.nA+'− '+fmt(r.hits[1].d)+'  '+r.nA+'+ '+fmt(r.hits[0].d)+'  '+r.nB+'− '+fmt(r.hits[3].d)+'  '+r.nB+'+ '+fmt(r.hits[2].d)});
const rh=new T.LineSegments(new T.BufferGeometry(),new T.LineBasicMaterial({color:COL,depthTest:false,transparent:true}));rh.renderOrder=999;rh.frustumCulled=false;rh.visible=false;
const dm=new T.PointsMaterial({color:COL,size:4,sizeAttenuation:false,map:dot,alphaTest:.5,depthTest:false,transparent:true});
const lblTex=(t,k)=>{const c=document.createElement("canvas"),x=c.getContext("2d"),f="600 26px system-ui,sans-serif";x.font=f;const w=Math.ceil(x.measureText(t).width)+20;const S=Math.max(w,110);c.width=c.height=S;const y0=(S-40)/2+(k%2?30:-30);x.font=f;x.fillStyle="rgba(15,23,42,.88)";x.beginPath();const x0=(S-w)/2;x.roundRect?x.roundRect(x0,y0,w,40,8):x.rect(x0,y0,w,40);x.fill();x.fillStyle="#fff";x.textBaseline="middle";x.fillText(t,x0+10,y0+21);const tx=new T.CanvasTexture(c);tx.colorSpace=T.SRGBColorSpace;return{tx,w:S}};
function secLabel(pts,a,b,t,k){let L=0;for(let i=a;i<b;i++)L+=pts[i].distanceTo(pts[i+1]);let h=L/2,q=pts[a].clone();for(let i=a;i<b;i++){const d=pts[i].distanceTo(pts[i+1]);if(h<=d){q=pts[i].clone().lerp(pts[i+1],d>0?h/d:0);break}h-=d}
const{tx,w}=lblTex(t,k),m=new T.PointsMaterial({map:tx,size:w*.5,sizeAttenuation:false,transparent:true,alphaTest:.02,depthTest:false}),sp=new T.Points(new T.BufferGeometry().setFromPoints([q]),m);sp.isLbl=true;return sp}
function draw(){
while(grp.children.length){const o=grp.children.pop();o.geometry?.dispose();if(o.isLbl){o.material.map?.dispose();o.material.dispose()}}
if(pts.length){const p=new T.BufferGeometry().setFromPoints(pts);grp.add(new T.Points(p,pm));
if(pts.length===2){const o=orient(pts[1].clone().sub(pts[0]));lm.color.set(o?o.c:COL);grp.add(new T.Line(new T.BufferGeometry().setFromPoints(pts),lm))}for(const q of pts)if(q.info){grp.add(new T.LineLoop(ringGeo(q.info),lm));if(q.info.ring2)grp.add(new T.LineLoop(ringGeo(q.info.ring2),lm))}}
if(frozen)grp.add(rLines(frozen));
if(lenPts.length)grp.add(new T.Points(new T.BufferGeometry().setFromPoints(lenPts.map(q=>q.p)),pm));
if(lenRes){if(lenRes.parts)for(const q of lenRes.parts){if(q.direct){const a=q.pts[0],b=q.pts[q.pts.length-1],n=Math.min(150,Math.max(4,Math.round(a.distanceTo(b)/Math.max(.3,lenRes.len/90)))),dp=[];for(let k=0;k<=n;k++)dp.push(a.clone().lerp(b,k/n));grp.add(new T.Points(new T.BufferGeometry().setFromPoints(dp),dm))}else grp.add(new T.Line(new T.BufferGeometry().setFromPoints(q.pts),lm))}else grp.add(new T.Line(new T.BufferGeometry().setFromPoints(lenRes.pts),lm));grp.add(new T.Points(new T.BufferGeometry().setFromPoints([lenRes.a,lenRes.b]),pm));if(lenRes.bnd.length)grp.add(new T.Points(new T.BufferGeometry().setFromPoints(lenRes.bnd),bm));if(lenRes.secs.length>1||lenRes.secs[0]?.t==='arc')lenRes.secs.forEach((q,j)=>{if(q.L<.04*lenRes.len)return;const bi=lenRes.bi;grp.add(secLabel(lenRes.pts,bi[j],bi[j+1],q.direct?tt('measureDirect')+' '+fmt(q.L):q.t==='line'?fmt(q.L):'R '+fmt(q.R)+' · '+fmt(q.ang,0)+'°',j))})}
grp.children.forEach(o=>{o.renderOrder=999;o.frustumCulled=false});
v.requestRender?.()}
function setTag(o){if(!o){tag.hidden=true;return}tag.hidden=false;tag.textContent=o.t;tag.style.setProperty("--tc","#"+o.c.toString(16).padStart(6,"0"))}
function text(){setTag(null);sub.dataset.k="";
const open=on;
box.classList.toggle("open",open);box.inert=!open;
bNew.textContent=tt("measureNew");bLen.textContent=tt("btnLen");bLen.title=tt("measureLenTitle");bLen.setAttribute("aria-label",tt("measureLenTitle"));bAll.textContent=tt("measureLenAll");bUndo.textContent=tt("measureLenUndo");bAll.title=tt("measureLenAllTitle");bAll.setAttribute("aria-label",tt("measureLenAllTitle"));bWall.textContent=tt("measureWall");bWall.title=tt("measureWallTitle");bWall.setAttribute("aria-label",tt("measureWallTitle"));bOff.textContent=tt("measureOff");
bNew.disabled=lenMode?!(lenPts.length||lenRes):!pts.length;
if(!open)return;
bAll.hidden=!lenMode;bUndo.hidden=!(lenMode&&lenPts.length);
if(lenMode){
if(lenRes){val.textContent=tt("measureLength")+" "+fmt(lenRes.len)+" mm";sub.textContent=(lenRes.chord>1e-6?tt("measureChord")+" "+fmt(lenRes.chord)+" · ":tt("measureClosed")+" · ")+tt("measureSecs")+" "+lenRes.secs.length;
secs.textContent="";let cum=0;for(const q of lenRes.secs){const d=document.createElement("div");cum+=q.L;d.textContent=(q.t==="line"?tt(q.direct?"measureDirect":"measureLine")+" "+fmt(q.L)+" mm":tt("measureArcSec")+" "+fmt(q.ang,1)+"° (R "+fmt(q.R)+") "+fmt(q.L)+" mm")+"  ·  "+tt("measureSum")+" "+fmt(cum);secs.append(d)}secs.hidden=false}
else{secs.hidden=true;val.textContent=lenPts.length?(liveLenVal!=null?tt("measureLength")+" "+fmt(liveLenVal)+" mm":tt("measureLenPick2")):tt("measureLenPick1");sub.textContent=""}
return}
secs.hidden=true;
if(frozen){const t=rText(frozen);val.textContent=t.val;sub.textContent=t.sub;return}
if(rundNow&&!pts.length){const t=rText(rundNow);val.textContent=t.val;sub.textContent=t.sub;return}
if(pts.length===1&&pts[0].info&&(!live||live.distanceTo(pts[0])<1e-3)){const i=pts[0].info;val.textContent=infoVal(i)+" mm";sub.textContent=(i.kind==="curv"?"":"R "+fmt(i.r)+"  ")+kindT(i.kind);return}
if(pts.length===1&&live&&!wall){const d=live.clone().sub(pts[0]),o=orient(d);val.textContent=fmt(d.length())+" mm";sub.textContent="X "+fmt(Math.abs(d.x))+"  Y "+fmt(Math.abs(d.z))+"  Z "+fmt(Math.abs(d.y))+"";sub.dataset.k="xyz";setTag(o);return}
if(pts.length<2){val.textContent=tt(wall?"measurePickWall":pts.length?"measurePick2":"measurePick1");sub.textContent="";return}
const d=pts[1].clone().sub(pts[0]);
const x=Math.abs(d.x),y=Math.abs(d.z),z=Math.abs(d.y);
val.textContent=(lab?tt(lab)+" ":"")+fmt(d.length())+" mm";
const oo=!lab&&orient(d);setTag(oo||null);sub.textContent="X "+fmt(x)+"  Y "+fmt(y)+"  Z "+fmt(z)+pts.filter(q=>q.info).map(q=>"  "+infoVal(q.info)).join("");pts.some(q=>q.info)||(sub.dataset.k="xyz")}
function clear(){lenPts=[];lenWhole=false;lenRes=null;lastChain=null;liveLenVal=null;bAll.disabled=true;bUndo.hidden=true;hch.visible=false;lenLive.visible=false;pts=[];frozen=null;rundNow=null;rh.visible=false;lab=null;live=null;lv.visible=false;sig=sigOf();draw();text()}
function setOn(f){
f=!!f&&!!geo()&&mode()==="repair";
if(f===on)return;
on=f;
if(on){v.scene.add(grp);v.scene.add(hm);v.scene.add(hring);v.scene.add(hring2);v.scene.add(lv);v.scene.add(rh);v.scene.add(hch);v.scene.add(lenLive);sig=sigOf();cv.classList.add("measuring");timer=setInterval(()=>{if(pts.length&&sigOf()!==sig)clear()},250)}
else{wall=false;lenMode=false;lenPts=[];lenWhole=false;lenRes=null;lastChain=null;hch.visible=false;lenLive.visible=false;v.scene.remove(hch);v.scene.remove(lenLive);bLen.setAttribute("aria-pressed","false");bWall.setAttribute("aria-pressed","false");clearInterval(timer);v.scene.remove(grp);v.scene.remove(hm);v.scene.remove(hring);v.scene.remove(hring2);hring2.visible=false;v.scene.remove(lv);v.scene.remove(rh);rh.visible=false;frozen=null;rundNow=null;lv.visible=false;live=null;hm.visible=false;hring.visible=false;tip.classList.remove("show");cv.classList.remove("measuring");pts=[];draw()}
[$("hudBtnMeasure"),...sheetBtns].forEach(b=>b?.setAttribute("aria-pressed",on?"true":"false"));
text()}
const q3=(x,y,z)=>Math.round(x*1e3)+"_"+Math.round(y*1e3)+"_"+Math.round(z*1e3);
let feat=null;
function features(g){
if(feat&&feat.g===g&&feat.sig===sigOf())return feat;
const pos=g.getAttribute("position"),idx=g.index,n=idx?idx.count:pos.count;
feat={g,sig:sigOf(),edges:new Set(),verts:new Set(),ok:n/3<=6e5,nb:null,nrm:null,reg:null,regs:[]};
if(!feat.ok)return feat;
const key=i=>q3(pos.getX(i),pos.getY(i),pos.getZ(i)),I=k=>idx?idx.getX(k):k;
const nT=n/3;feat.nb=new Int32Array(nT*3).fill(-1);feat.nrm=new Float32Array(nT*3);feat.reg=new Int32Array(nT).fill(-1);
const seen=new Map(),A=new T.Vector3(),B=new T.Vector3(),C=new T.Vector3(),N=new T.Vector3();
const cos=Math.cos(30*Math.PI/180);
for(let f=0;f<n;f+=3){
const i0=I(f),i1=I(f+1),i2=I(f+2);
A.fromBufferAttribute(pos,i0);B.fromBufferAttribute(pos,i1);C.fromBufferAttribute(pos,i2);
N.crossVectors(B.clone().sub(A),C.clone().sub(A)).normalize();
feat.nrm[f]=N.x;feat.nrm[f+1]=N.y;feat.nrm[f+2]=N.z;const ti=f/3,k=[key(i0),key(i1),key(i2)];
for(let e=0;e<3;e++){const x=k[e],y=k[(e+1)%3],ek=x<y?x+"|"+y:y+"|"+x;
const o=seen.get(ek);
if(!o){const Pq=[A,B,C],E1=Pq[e],E2=Pq[(e+1)%3];seen.set(ek,{n:N.clone(),a:x,b:y,c:1,t:ti,e,q:[E1.x,E1.y,E1.z,E2.x,E2.y,E2.z]})}else{o.c++;if(o.c===2){feat.nb[o.t*3+o.e]=ti;feat.nb[ti*3+e]=o.t}if(o.c>2||o.n.dot(N)<cos)o.s=1}}}
const sg=[],vp=[],vk=new Set();
for(const[ek,o]of seen)if(o.s||o.c===1){feat.edges.add(ek);feat.verts.add(o.a);feat.verts.add(o.b);sg.push(...o.q);
if(!vk.has(o.a)){vk.add(o.a);vp.push(o.q[0],o.q[1],o.q[2])}if(!vk.has(o.b)){vk.add(o.b);vp.push(o.q[3],o.q[4],o.q[5])}}
feat.segs=Float32Array.from(sg);
{const vm=new Map,adj=new Map;const kk=(x,y,z)=>q3(x,y,z);
for(let i=0;i<sg.length/6;i++){const a=[sg[i*6],sg[i*6+1],sg[i*6+2]],b=[sg[i*6+3],sg[i*6+4],sg[i*6+5]];
for(const[pp,qq]of[[a,b],[b,a]]){const k=kk(...pp);let e=vm.get(k);if(!e){e={p:pp,d:[]};vm.set(k,e)}e.d.push([qq[0]-pp[0],qq[1]-pp[1],qq[2]-pp[2]]);let l=adj.get(k);if(!l){l=[];adj.set(k,l)}l.push(i)}}
const cn=[];
for(const e of vm.values()){let c=e.d.length!==2;if(!c){const u=e.d[0],w=e.d[1],lu=Math.hypot(...u),lw=Math.hypot(...w);if(lu>0&&lw>0)c=(u[0]*w[0]+u[1]*w[1]+u[2]*w[2])/(lu*lw)>-.906}
if(c)cn.push(...e.p)}
feat.vp=Float32Array.from(cn);feat.adj=adj}
return feat}

function eig3(M){
const V=[[1,0,0],[0,1,0],[0,0,1]],A=M.map(r=>r.slice());
for(let it=0;it<30;it++){let p=0,q=1,m=Math.abs(A[0][1]);
if(Math.abs(A[0][2])>m){p=0;q=2;m=Math.abs(A[0][2])}if(Math.abs(A[1][2])>m){p=1;q=2;m=Math.abs(A[1][2])}
if(m<1e-12)break;
const th=(A[q][q]-A[p][p])/(2*A[p][q]),t=Math.sign(th||1)/(Math.abs(th)+Math.sqrt(th*th+1)),c=1/Math.sqrt(t*t+1),sn=t*c;
for(let k=0;k<3;k++){const a=A[k][p],b=A[k][q];A[k][p]=c*a-sn*b;A[k][q]=sn*a+c*b}
for(let k=0;k<3;k++){const a=A[p][k],b=A[q][k];A[p][k]=c*a-sn*b;A[q][k]=sn*a+c*b}
for(let k=0;k<3;k++){const a=V[k][p],b=V[k][q];V[k][p]=c*a-sn*b;V[k][q]=sn*a+c*b}}
return[0,1,2].map(i=>({l:A[i][i],v:new T.Vector3(V[0][i],V[1][i],V[2][i])})).sort((x,y)=>x.l-y.l)}
function roundAt(F,g,t0){
if(!F.ok||!F.nb)return null;
if(F.reg[t0]>=0)return F.regs[F.reg[t0]];
const id=F.regs.length,cs=Math.cos(35*Math.PI/180),nrm=F.nrm,nb=F.nb,list=[t0];
F.reg[t0]=id;
for(let h=0;h<list.length;h++){
if(list.length>6e4)break;
const t=list[h];
for(let e=0;e<3;e++){const u=nb[t*3+e];if(u<0||F.reg[u]>=0)continue;
if(nrm[t*3]*nrm[u*3]+nrm[t*3+1]*nrm[u*3+1]+nrm[t*3+2]*nrm[u*3+2]>cs){F.reg[u]=id;list.push(u)}}}
let out=null;
if(list.length>=8&&list.length<=6e4)out=fitRound(F,g,list,t0);
F.regs.push(out);return out}
function fitRound(F,g,list,t0){
const nrm=F.nrm,M=[[0,0,0],[0,0,0],[0,0,0]];
for(const t of list){const x=nrm[t*3],y=nrm[t*3+1],z=nrm[t*3+2];M[0][0]+=x*x;M[0][1]+=x*y;M[0][2]+=x*z;M[1][1]+=y*y;M[1][2]+=y*z;M[2][2]+=z*z}
M[1][0]=M[0][1];M[2][0]=M[0][2];M[2][1]=M[1][2];
const n=list.length;for(const r of M)for(let k=0;k<3;k++)r[k]/=n;
const E=eig3(M);
if(E[0].l>.01||E[1].l<.04)return null;
const ax=E[0].v.clone().normalize(),pos=g.getAttribute("position"),idx=g.index;
const pts=[],step=Math.max(1,Math.floor(list.length/4000)),mean=new T.Vector3();
for(let k=0;k<list.length;k+=step){const t=list[k];for(let j=0;j<3;j++){const i=idx?idx.getX(t*3+j):t*3+j;const q=new T.Vector3().fromBufferAttribute(pos,i);pts.push(q);mean.add(q)}}
mean.multiplyScalar(1/pts.length);
const u=Math.abs(ax.x)<.9?new T.Vector3(1,0,0):new T.Vector3(0,1,0);u.cross(ax).normalize();const w=ax.clone().cross(u);
const xy=pts.map(q=>{const d=q.clone().sub(mean);return[d.dot(u),d.dot(w)]});
let sx=0,sy=0,sxx=0,sxy=0,syy=0,sz=0,sxz=0,syz=0;
for(const[x,y]of xy){const z=x*x+y*y;sx+=x;sy+=y;sxx+=x*x;sxy+=x*y;syy+=y*y;sz+=z;sxz+=x*z;syz+=y*z}
const m=xy.length,D=(a,b,c,d,e,f,g2,h,i)=>a*(e*i-f*h)-b*(d*i-f*g2)+c*(d*h-e*g2);
const det=D(sxx,sxy,sx,sxy,syy,sy,sx,sy,m);if(Math.abs(det)<1e-12)return null;
const Aa=D(sxz,sxy,sx,syz,syy,sy,sz,sy,m)/det,Bb=D(sxx,sxz,sx,sxy,syz,sy,sx,sz,m)/det,Cc=D(sxx,sxy,sxz,sxy,syy,syz,sx,sy,sz)/det;
const cx=Aa/2,cy=Bb/2,r=Math.sqrt(Math.max(0,Cc+cx*cx+cy*cy));
if(!(r>.05&&r<1000))return null;
let se=0;const ang=[];for(const[x,y]of xy){const d=Math.hypot(x-cx,y-cy);se+=(d-r)*(d-r);ang.push(Math.atan2(y-cy,x-cx))}
if(Math.sqrt(se/m)>.03*r)return null;
ang.sort((a,b)=>a-b);let gap=ang[0]+2*Math.PI-ang[ang.length-1];for(let k=1;k<ang.length;k++)gap=Math.max(gap,ang[k]-ang[k-1]);
const span=(2*Math.PI-gap)*180/Math.PI;
if(span<40)return null;
const c3=mean.clone().addScaledVector(u,cx).addScaledVector(w,cy);
const t=t0,n0=new T.Vector3(nrm[t*3],nrm[t*3+1],nrm[t*3+2]),i0=idx?idx.getX(t*3):t*3,p0=new T.Vector3().fromBufferAttribute(pos,i0);
const hole=n0.dot(c3.clone().sub(p0))>0;
return{r,c:c3,u,w,ax,kind:span>=300?(hole?"hole":"cyl"):"arc"}}
const clipPl=()=>{const o=v.originalMesh,r=v.repairedMesh,m=(o?.visible&&!r?.visible?o:r||o)?.material;return m?.clippingPlanes||[]};
const firstHit=ry=>{const pl=clipPl();return ry.intersectObject(tmp,false).find(h=>pl.every(q=>q.distanceToPoint(h.point)>=-1e-3))};
let lastH=null,wall=false,lab=null;
const ray2=new T.Raycaster();
function wallInfo(h){
const g=geo(),F=features(g);let n;
if(F.ok&&F.nrm&&h.faceIndex!=null){const t=h.faceIndex;n=new T.Vector3(F.nrm[t*3],F.nrm[t*3+1],F.nrm[t*3+2])}else if(h.face)n=h.face.normal.clone();else return{};
if(n.lengthSq()<.5)return{};
const o={p:h.point.clone(),n};
const cast=dir=>{ray2.set(h.point.clone().addScaledVector(dir,2e-3),dir);const r=ray2.intersectObject(tmp,false)[0];return r?{p2:r.point.clone(),d:r.point.distanceTo(h.point)}:null};
o.gap=cast(n);o.thick=cast(n.clone().negate());return o}
let cont=null;
function contour(g,pl){
const key=pl.normal.x+","+pl.normal.y+","+pl.normal.z+","+pl.constant+"|"+sigOf();
if(cont&&cont.key===key)return cont;
const pos=g.getAttribute("position"),idx=g.index,n=(idx?idx.count:pos.count)/3;
cont={key,segs:new Float32Array(0),corn:new Float32Array(0)};
if(n>6e5)return cont;
const d=[0,0,0],P=[new T.Vector3(),new T.Vector3(),new T.Vector3()],sg=[],sn=[],pn=pl.normal,tn=new T.Vector3();
for(let t=0;t<n;t++){
for(let k=0;k<3;k++){const i=idx?idx.getX(t*3+k):t*3+k;P[k].fromBufferAttribute(pos,i);d[k]=pl.distanceToPoint(P[k])}
if((d[0]>0)===(d[1]>0)&&(d[1]>0)===(d[2]>0))continue;
const q=[];for(let k=0;k<3;k++){const a=k,b=(k+1)%3;if((d[a]>0)!==(d[b]>0)){const u=d[a]/(d[a]-d[b]);q.push(P[a].clone().lerp(P[b],u))}}
if(q.length===2){sg.push(q[0].x,q[0].y,q[0].z,q[1].x,q[1].y,q[1].z);tn.crossVectors(P[1].clone().sub(P[0]),P[2].clone().sub(P[0])).normalize();tn.addScaledVector(pn,-tn.dot(pn));const l=tn.length();l>1e-6?tn.multiplyScalar(1/l):tn.set(0,0,0);sn.push(tn.x,tn.y,tn.z)}}
const mp=new Map,add=(a,b)=>{const k=q3(a[0],a[1],a[2]);let e=mp.get(k);if(!e){e={p:a,d:[]};mp.set(k,e)}e.d.push([b[0]-a[0],b[1]-a[1],b[2]-a[2]])};
for(let i=0;i<sg.length;i+=6){const a=[sg[i],sg[i+1],sg[i+2]],b=[sg[i+3],sg[i+4],sg[i+5]];add(a,b);add(b,a)}
const cn=[];
for(const e of mp.values()){let c=e.d.length!==2;if(!c){const u=e.d[0],w=e.d[1],lu=Math.hypot(...u),lw=Math.hypot(...w);if(lu>0&&lw>0)c=(u[0]*w[0]+u[1]*w[1]+u[2]*w[2])/(lu*lw)>-.978}
if(c)cn.push(...e.p)}
cont.segs=Float32Array.from(sg);cont.corn=Float32Array.from(cn);cont.nrm=Float32Array.from(sn);cont.snrm=cont.nrm;
const adj=new Map;for(let i=0;i<sg.length/6;i++)for(let e=0;e<2;e++){const k=q3(sg[i*6+e*3],sg[i*6+e*3+1],sg[i*6+e*3+2]);let a=adj.get(k);if(!a){a=[];adj.set(k,a)}a.push(i)}
cont.adj=adj;return cont}

let wcache=null;
function finishSrc(sg,sn,key){
const src={key,segs:Float32Array.from(sg),nrm:Float32Array.from(sn)};src.snrm=src.nrm;
const mp=new Map,add=(a,b)=>{const k=q3(a[0],a[1],a[2]);let e=mp.get(k);if(!e){e={p:a,d:[]};mp.set(k,e)}e.d.push([b[0]-a[0],b[1]-a[1],b[2]-a[2]])};
for(let i=0;i<sg.length;i+=6){const a=[sg[i],sg[i+1],sg[i+2]],b=[sg[i+3],sg[i+4],sg[i+5]];add(a,b);add(b,a)}
const cn=[];for(const e of mp.values()){let c=e.d.length!==2;if(!c){const u=e.d[0],w=e.d[1],lu=Math.hypot(...u),lw=Math.hypot(...w);if(lu>0&&lw>0)c=(u[0]*w[0]+u[1]*w[1]+u[2]*w[2])/(lu*lw)>-.978}if(c)cn.push(...e.p)}
src.corn=Float32Array.from(cn);
const adj=new Map;for(let i=0;i<sg.length/6;i++)for(let e=0;e<2;e++){const k=q3(sg[i*6+e*3],sg[i*6+e*3+1],sg[i*6+e*3+2]);let a=adj.get(k);if(!a){a=[];adj.set(k,a)}a.push(i)}
src.adj=adj;return src}
function wallsSrc(g,pl){
if(!v.hasWallTubes?.())return null;
const C=contour(g,pl),wt=v._wallTubes,im=wt&&wt.im;if(!im||!C.segs.length)return null;
const key=C.key+"|"+im.count;if(wcache&&wcache.key===key)return wcache;
const M=new T.Matrix4,X=new T.Vector3,Y=new T.Vector3,Zc=new T.Vector3,col=new T.Color,yc=pl.constant,tb=[];
let w=0,h=0;
for(let i=0;i<im.count;i++){im.getMatrixAt(i,M);const py=M.elements[13];
if(Math.abs(py-yc)>.35*Math.max(.05,new T.Vector3().setFromMatrixColumn(M,2).length()))continue;
if(im.instanceColor){im.getColorAt(i,col);if(!(col.r>.8&&col.g>.5&&col.b<.3))continue}
X.setFromMatrixColumn(M,0);Y.setFromMatrixColumn(M,1);Zc.setFromMatrixColumn(M,2);w=X.length();h=Zc.length();
const L=Y.length(),dx=Y.x/L,dz=Y.z/L,cx=M.elements[12],cz=M.elements[14];
tb.push([cx-dx*L/2,cz-dz*L/2,cx+dx*L/2,cz+dz*L/2])}
if(!tb.length||!(w>0)){wcache={key,segs:new Float32Array(0),corn:new Float32Array(0),adj:new Map,nrm:new Float32Array(0),snrm:new Float32Array(0)};return wcache}
const sp1=w-h*(1-Math.PI/4),cell=Math.max(1,w*3),grid=new Map,gk=(a,b)=>a+","+b;
tb.forEach((q,i)=>{const x0=Math.floor(Math.min(q[0],q[2])/cell),x1=Math.floor(Math.max(q[0],q[2])/cell),z0=Math.floor(Math.min(q[1],q[3])/cell),z1=Math.floor(Math.max(q[1],q[3])/cell);for(let a=x0;a<=x1;a++)for(let b=z0;b<=z1;b++){const k=gk(a,b);let l=grid.get(k);if(!l){l=[];grid.set(k,l)}l.push(i)}});
const near=(x,z)=>{const a=Math.floor(x/cell),b=Math.floor(z/cell);let best=1e9;for(let i=-1;i<=1;i++)for(let j=-1;j<=1;j++){const l=grid.get(gk(a+i,b+j));if(!l)continue;for(const id of l){const q=tb[id],dx=q[2]-q[0],dz=q[3]-q[1],l2=dx*dx+dz*dz;let u=l2>0?((x-q[0])*dx+(z-q[1])*dz)/l2:0;u=Math.max(0,Math.min(1,u));const d=Math.hypot(q[0]+dx*u-x,q[1]+dz*u-z);if(d<best)best=d}}return best};
const sg=[],sn=[],seen=new Set,tol=.4*w;
for(let i=0;i<C.segs.length/6;i++){if(seen.has(i))continue;const ch=chainOf(C,i);ch.segs.forEach(e=>seen.add(e.i));
const m0=ch.segs.length;if(m0<3)continue;
let so=0;for(let j=0;j<m0;j++){const A=ch.pts[j],B=ch.pts[j+1],dx=B.x-A.x,dz=B.z-A.z,l=Math.hypot(dx,dz);if(l<.05)continue;const e=ch.segs[j];so+=l*((dz/l)*C.nrm[e.i*3]-(dx/l)*C.nrm[e.i*3+2])}
const sgn=so>=0?1:-1,Q=[];
for(let j=0;j<(ch.closed?m0:m0+1);j++){const q=ch.pts[j];if(!Q.length||Math.hypot(q.x-Q[Q.length-1].x,q.z-Q[Q.length-1].z)>.08)Q.push(q)}
if(ch.closed&&Q.length>2&&Math.hypot(Q[0].x-Q[Q.length-1].x,Q[0].z-Q[Q.length-1].z)<=.08)Q.pop();
const m=Q.length;if(m<3)continue;
const un=(a,b)=>{const dx=b.x-a.x,dz=b.z-a.z,l=Math.hypot(dx,dz)||1;return[dz/l*sgn,-dx/l*sgn]};
const nvs=[];
for(let j=0;j<m;j++){const hasP=ch.closed||j>0,hasN=ch.closed||j<m-1;
const n1=hasP?un(Q[(j-1+m)%m],Q[j]):un(Q[j],Q[j+1]),n2=hasN?un(Q[j],Q[(j+1)%m]):n1;
let x=n1[0]+n2[0],z=n1[1]+n2[1];const l=Math.hypot(x,z);if(l<1e-6){x=n2[0];z=n2[1]}else{x/=l;z/=l}
nvs.push([x,0,z,1/Math.max(.5,x*n1[0]+z*n1[1])])}
for(let k=1;k<=8;k++){let any=false;const ok=[],P=[];
for(let j=0;j<m;j++){const pt=Q[j],nv=nvs[j],f=nv[3],dF=k*sp1*f,dC=(k*sp1+w/2)*f;
const cx=pt.x-nv[0]*dC,cz=pt.z-nv[2]*dC;ok.push(near(cx,cz)<=tol);P.push([pt.x-nv[0]*dF,pt.y,pt.z-nv[2]*dF])}
for(let j=0;j<(ch.closed?m:m-1);j++){const j2=(j+1)%m;if(!ok[j]||!ok[j2])continue;const a=P[j],b=P[j2];if(Math.hypot(a[0]-b[0],a[2]-b[2])<1e-5)continue;sg.push(a[0],a[1],a[2],b[0],b[1],b[2]);const e=un(Q[j],Q[j2]);sn.push(e[0],0,e[1]);any=true}
if(!any)break}}
wcache=finishSrc(sg,sn,key);return wcache}
const PM=new T.Matrix4();
function snapScreen(px,py,W,H,R,lp){
const g=geo(),F=features(g);
const pl=lp||clipPl()[0],C=pl&&n3(g)?contour(g,pl):null;
v.camera.updateMatrixWorld();PM.multiplyMatrices(v.camera.projectionMatrix,v.camera.matrixWorldInverse);
const e=PM.elements,cam=v.camera.position;
const pr=(x,y,z)=>{const w=e[3]*x+e[7]*y+e[11]*z+e[15];if(w<=0)return null;return[(((e[0]*x+e[4]*y+e[8]*z+e[12])/w)+1)/2*W,(1-((e[1]*x+e[5]*y+e[9]*z+e[13])/w))/2*H,w]};
const K=4,vc=[],sc=[];
const keep=(L,c,k)=>{L.push(c);L.sort((a,b)=>a.d-b.d);if(L.length>k)L.pop()};
const verts=(arr,type)=>{for(let i=0;i<arr.length;i+=3){const q=pr(arr[i],arr[i+1],arr[i+2]);if(!q)continue;const d=Math.hypot(q[0]-px,q[1]-py);if(d<=R&&(vc.length<K||d<vc[vc.length-1].d))keep(vc,{d,type,p:[arr[i],arr[i+1],arr[i+2]]},K)}};
const segs=(arr,type)=>{for(let i=0;i<arr.length;i+=6){const A=pr(arr[i],arr[i+1],arr[i+2]),B=pr(arr[i+3],arr[i+4],arr[i+5]);if(!A||!B)continue;
const dx=B[0]-A[0],dy=B[1]-A[1],l2=dx*dx+dy*dy;let s=l2>0?((px-A[0])*dx+(py-A[1])*dy)/l2:0;s=Math.max(0,Math.min(1,s));
const d=Math.hypot(A[0]+dx*s-px,A[1]+dy*s-py);
if(d<=R*.75&&(sc.length<K||d<sc[sc.length-1].d)){const t=s*A[2]/(B[2]+s*(A[2]-B[2])),len=Math.sqrt(l2);
let ty=type,tt2=t;if(type==="edge"&&Math.abs(s-.5)*len<=R*.6){ty="mid";tt2=.5}
keep(sc,{d,type:ty,si:i/6,p:[arr[i]+(arr[i+3]-arr[i])*tt2,arr[i+1]+(arr[i+4]-arr[i+1])*tt2,arr[i+2]+(arr[i+5]-arr[i+2])*tt2]},K)}}};
if(F.ok&&!lp){verts(F.vp,"corner");segs(F.segs,"edge")}
if(C){verts(C.corn,"cutcorner");segs(C.segs,"cutedge")}
if(lp&&C){const WS=wallsSrc(g,lp);if(WS&&WS.segs.length){verts(WS.corn,"cutcorner");segs(WS.segs,"cutedge")}}
const vis=p=>{if(lp)return true;const P=new T.Vector3(...p),dir=P.clone().sub(cam),dist=dir.length();dir.normalize();ray2.set(cam,dir);const h=firstHit(ray2);return!h||h.distance>=dist-Math.max(.6,dist*.008)};
let tries=0;
for(const c of[...vc,...sc]){if(tries++>=4)break;if(vis(c.p))return{p:new T.Vector3(...c.p),type:c.type,si:c.si}}
return null}
const n3=g=>(g.index?g.index.count:g.getAttribute("position").count)/3<=6e5;

const layerPl=()=>{if(!v.hasWallTubes?.())return null;const w=v._wallTubes,pl=w?.mesh?.material?.clippingPlanes?.[0];if(!pl)return null;
let h=.2;try{const m=new T.Matrix4;w.im.getMatrixAt(0,m);h=new T.Vector3().setFromMatrixColumn(m,2).length()||.2}catch(e){}
return new T.Plane(pl.normal.clone(),pl.constant-h/2)};
const sgPt=(C,i,e)=>new T.Vector3(C.segs[i*6+e*3],C.segs[i*6+e*3+1],C.segs[i*6+e*3+2]);
function castPlane(C,pn,P0,D){
let best=null;const E=new T.Vector3,A=new T.Vector3,AP=new T.Vector3,t1=new T.Vector3;
for(let i=0;i<C.segs.length/6;i++){
const sg=C.segs;A.set(sg[i*6],sg[i*6+1],sg[i*6+2]);E.set(sg[i*6+3]-sg[i*6],sg[i*6+4]-sg[i*6+1],sg[i*6+5]-sg[i*6+2]);
const den=t1.crossVectors(D,E).dot(pn);if(Math.abs(den)<1e-9)continue;
AP.subVectors(A,P0);const t=t1.crossVectors(AP,E).dot(pn)/den,u=t1.crossVectors(AP,D).dot(pn)/den;
if(t>1e-4&&u>=-1e-6&&u<=1+1e-6&&(!best||t<best.t))best={t,i}}
return best}
function nearK(C,px,py,W,H,R,K){
v.camera.updateMatrixWorld();PM.multiplyMatrices(v.camera.projectionMatrix,v.camera.matrixWorldInverse);
const e=PM.elements,pr=(x,y,z)=>{const w=e[3]*x+e[7]*y+e[11]*z+e[15];if(w<=0)return null;return[(((e[0]*x+e[4]*y+e[8]*z+e[12])/w)+1)/2*W,(1-((e[1]*x+e[5]*y+e[9]*z+e[13])/w))/2*H,w]};
const out=[],sg=C.segs;
for(let i=0;i<sg.length;i+=6){const A=pr(sg[i],sg[i+1],sg[i+2]),B=pr(sg[i+3],sg[i+4],sg[i+5]);if(!A||!B)continue;
const dx=B[0]-A[0],dy=B[1]-A[1],l2=dx*dx+dy*dy;let u=l2>0?((px-A[0])*dx+(py-A[1])*dy)/l2:0;u=Math.max(0,Math.min(1,u));
const d=Math.hypot(A[0]+dx*u-px,A[1]+dy*u-py);if(d>R)continue;
if(out.length>=K&&d>=out[out.length-1].d)continue;
const t=u*A[2]/(B[2]+u*(A[2]-B[2])),a=sgPt(C,i/6,0),b=sgPt(C,i/6,1);
out.push({d,si:i/6,t,p:a.clone().lerp(b,t)});out.sort((x,y)=>x.d-y.d);if(out.length>K)out.pop()}
return out}
function nearSeg(C,px,py,W,H){
v.camera.updateMatrixWorld();PM.multiplyMatrices(v.camera.projectionMatrix,v.camera.matrixWorldInverse);
const e=PM.elements,pr=(x,y,z)=>{const w=e[3]*x+e[7]*y+e[11]*z+e[15];if(w<=0)return null;return[(((e[0]*x+e[4]*y+e[8]*z+e[12])/w)+1)/2*W,(1-((e[1]*x+e[5]*y+e[9]*z+e[13])/w))/2*H,w]};
let b=null;const sg=C.segs;
for(let i=0;i<sg.length;i+=6){const A=pr(sg[i],sg[i+1],sg[i+2]),B=pr(sg[i+3],sg[i+4],sg[i+5]);if(!A||!B)continue;
const dx=B[0]-A[0],dy=B[1]-A[1],l2=dx*dx+dy*dy;let u=l2>0?((px-A[0])*dx+(py-A[1])*dy)/l2:0;u=Math.max(0,Math.min(1,u));
const d=Math.hypot(A[0]+dx*u-px,A[1]+dy*u-py);
if(!b||d<b.d){const t=u*A[2]/(B[2]+u*(A[2]-B[2]));b={d,si:i/6,t}}}
if(!b)return null;
const A=sgPt(C,b.si,0),B=sgPt(C,b.si,1);b.p=A.clone().lerp(B,b.t);b.dir=B.clone().sub(A).normalize();return b}
function kasa(xy){
let sx=0,sy=0,sxx=0,sxy=0,syy=0,sz=0,sxz=0,syz=0;
for(const[x,y]of xy){const z=x*x+y*y;sx+=x;sy+=y;sxx+=x*x;sxy+=x*y;syy+=y*y;sz+=z;sxz+=x*z;syz+=y*z}
const m=xy.length,D=(a,b,c,d,e,f,g2,h,i)=>a*(e*i-f*h)-b*(d*i-f*g2)+c*(d*h-e*g2),det=D(sxx,sxy,sx,sxy,syy,sy,sx,sy,m);
if(Math.abs(det)<1e-12)return null;
const Aa=D(sxz,sxy,sx,syz,syy,sy,sz,sy,m)/det,Bb=D(sxx,sxz,sx,sxy,syz,sy,sx,sz,m)/det,Cc=D(sxx,sxy,sxz,sxy,syy,syz,sx,sy,sz)/det;
const cx=Aa/2,cy=Bb/2,r=Math.sqrt(Math.max(0,Cc+cx*cx+cy*cy));
let se=0;for(const[x,y]of xy){const d=Math.hypot(x-cx,y-cy);se+=(d-r)*(d-r)}
return{cx,cy,r,rms:Math.sqrt(se/m)}}
function arcAt(C,si,pn){
const sg=C.segs,adj=C.adj,key=(i,e)=>q3(sg[i*6+e*3],sg[i*6+e*3+1],sg[i*6+e*3+2]),cs=Math.cos(35*Math.PI/180);
const walk=(start,atEnd)=>{const out=[],seen=new Set([start]);let k=key(start,atEnd),prev=sgPt(C,start,atEnd).sub(sgPt(C,start,1-atEnd)).normalize(),closed=false;
for(let n=0;n<5000;n++){const nb=(adj.get(k)||[]).filter(j=>!seen.has(j));
if(nb.length!==1){if(nb.length===0&&(adj.get(k)||[]).includes(start)&&n>2)closed=true;break}
const j=nb[0],eIn=key(j,0)===k?0:1,d=sgPt(C,j,1-eIn).sub(sgPt(C,j,eIn)).normalize();
if(prev.dot(d)<cs)break;seen.add(j);out.push(sgPt(C,j,1-eIn));k=key(j,1-eIn);prev=d}
return{out,closed}};
const f=walk(si,1),b=walk(si,0),chain=[...b.out.reverse(),sgPt(C,si,0),sgPt(C,si,1),...f.out];
if(chain.length<4)return null;
const mean=new T.Vector3;chain.forEach(q=>mean.add(q));mean.multiplyScalar(1/chain.length);
if(!pn){const M=[[0,0,0],[0,0,0],[0,0,0]];for(const q of chain){const d=q.clone().sub(mean);M[0][0]+=d.x*d.x;M[0][1]+=d.x*d.y;M[0][2]+=d.x*d.z;M[1][1]+=d.y*d.y;M[1][2]+=d.y*d.z;M[2][2]+=d.z*d.z}M[1][0]=M[0][1];M[2][0]=M[0][2];M[2][1]=M[1][2];pn=eig3(M)[0].v.clone().normalize()}
const u=Math.abs(pn.x)<.9?new T.Vector3(1,0,0):new T.Vector3(0,1,0);u.cross(pn).normalize();const w=pn.clone().cross(u);
const xy=chain.map(q=>{const d=q.clone().sub(mean);return[d.dot(u),d.dot(w)]});
const ft=kasa(xy);if(!ft||!(ft.r>.05&&ft.r<1000)||ft.rms>.03*ft.r)return null;
if(!C.snrm){let mo=0;for(const q of chain)mo=Math.max(mo,Math.abs(q.clone().sub(mean).dot(pn)));if(mo>.03*ft.r)return null}
let turn=0;for(let i=1;i<chain.length-1;i++){const a=chain[i].clone().sub(chain[i-1]).normalize(),c=chain[i+1].clone().sub(chain[i]).normalize();turn+=Math.acos(Math.max(-1,Math.min(1,a.dot(c))))}
if(turn<.45)return null;
const c3=mean.clone().addScaledVector(u,ft.cx).addScaledVector(w,ft.cy),full=f.closed||b.closed||turn>5.2;
if(!C.snrm)return{r:ft.r,c:c3,u,w,ax:pn.clone(),kind:full?"circle":"arc"};
const o=new T.Vector3(C.snrm[si*3],C.snrm[si*3+1],C.snrm[si*3+2]),mid=sgPt(C,si,0).add(sgPt(C,si,1)).multiplyScalar(.5),hole=o.dot(c3.clone().sub(mid))>0;
return{r:ft.r,c:c3,u,w,ax:pn.clone(),kind:full?(hole?"hole":"cyl"):"arc"}}
const axName=d=>{const L=d.length();if(Math.abs(d.x)>.985*L)return"X";if(Math.abs(d.z)>.985*L)return"Y";if(Math.abs(d.y)>.985*L)return"Z";return null};
function rundum(C,pn,p0,ns){
let A=ns&&ns.d<=90?ns.dir.clone():new T.Vector3(1,0,0);
A.addScaledVector(pn,-A.dot(pn));if(A.length()<.2){A.set(0,0,1);A.addScaledVector(pn,-A.dot(pn))}A.normalize();
const B=pn.clone().cross(A).normalize(),dirs=[A,A.clone().negate(),B,B.clone().negate()],hits=[];
for(const D of dirs){const h=castPlane(C,pn,p0,D);if(!h)return null;
const o=new T.Vector3(C.nrm[h.i*3],C.nrm[h.i*3+1],C.nrm[h.i*3+2]);if(o.dot(D)>=0)return null;
hits.push({p:p0.clone().addScaledVector(D,h.t),d:h.t})}
const nA=axName(A)||"A",nB=axName(B)||"B";
return{p:p0.clone(),hits,nA,nB,tA:hits[0].d+hits[1].d,tB:hits[2].d+hits[3].d}}
function layerSnap(px,py,W,H,pl,ev){
const g=geo(),C=contour(g,pl),pn=pl.normal;
ndc.set(px/W*2-1,-(py/H)*2+1);ray.setFromCamera(ndc,v.camera);
const p0=ray.ray.intersectPlane(pl,new T.Vector3);
const R=ev.pointerType==="touch"?32:20,S=snapScreen(px,py,W,H,R,pl);
if(S&&S.type==="cutcorner")return S;
const WS=wallsSrc(g,pl),ns0=C.segs.length?nearSeg(C,px,py,W,H):null,nw=WS&&WS.segs.length?nearSeg(WS,px,py,W,H):null,useW=nw&&nw.d<=R&&(!ns0||nw.d<ns0.d-.5),ns=useW?nw:ns0,CC=useW?WS:C,near=ns&&ns.d<=R;
if(near){const ar=arcAt(CC,ns.si,pn);if(ar)return{p:ar.c.clone(),type:"round",info:ar}}
if(wall){
if(near){const o=new T.Vector3(C.nrm[ns.si*3],C.nrm[ns.si*3+1],C.nrm[ns.si*3+2]);
if(o.lengthSq()>.5){const mk=D=>{const h=castPlane(C,pn,ns.p.clone().addScaledVector(D,2e-3),D);return h?{p2:ns.p.clone().addScaledVector(D,h.t+2e-3),d:h.t+2e-3}:null};
const w={p:ns.p.clone(),gap:mk(o),thick:mk(o.clone().negate())};if(w.gap||w.thick)return{p:w.p,type:"face",wall:w}}}
if(!near&&p0){const r=rundum(C,pn,p0,ns);if(r)return{p:r.p,type:"rund",rund:r}}
return S}
return S||null}

function curvAt(F,g,h){
if(!F.ok||!F.nb||h.faceIndex==null)return null;
const t0=h.faceIndex;F.curv=F.curv||new Map;if(F.curv.has(t0))return F.curv.get(t0);
const pos=g.getAttribute("position"),idx=g.index,nrm=F.nrm,nb=F.nb,P=h.point.clone(),cs=Math.cos(40*Math.PI/180);
const tri=t=>[0,1,2].map(j=>new T.Vector3().fromBufferAttribute(pos,idx?idx.getX(t*3+j):t*3+j));
const tv=tri(t0),el=(tv[0].distanceTo(tv[1])+tv[1].distanceTo(tv[2])+tv[2].distanceTo(tv[0]))/3;
const n=new T.Vector3(nrm[t0*3],nrm[t0*3+1],nrm[t0*3+2]);
let res=null;
for(let att=0,rho=2*el;att<3&&!res;att++,rho*=1.6){
const big=rho*2.3,seen=new Set([t0]),list=[t0];
for(let k=0;k<list.length&&list.length<5000;k++){const t=list[k];for(let e=0;e<3;e++){const u=nb[t*3+e];if(u<0||seen.has(u))continue;
if(nrm[t*3]*nrm[u*3]+nrm[t*3+1]*nrm[u*3+1]+nrm[t*3+2]*nrm[u*3+2]<cs)continue;
const uv=tri(u);if(Math.min(...uv.map(q=>q.distanceTo(P)))>big)continue;seen.add(u);list.push(u)}}
const vm=new Map,T3=list.map(t=>tri(t));
for(const vs of T3){const c=new T.Vector3().crossVectors(vs[1].clone().sub(vs[0]),vs[2].clone().sub(vs[0]));for(const q of vs){const k=q3(q.x,q.y,q.z);let e=vm.get(k);if(!e){e={p:q,n:new T.Vector3};vm.set(k,e)}e.n.add(c)}}
for(const e of vm.values())e.n.normalize();
const u1=Math.abs(n.x)<.9?new T.Vector3(1,0,0):new T.Vector3(0,1,0);u1.cross(n).normalize();const w1=n.clone().cross(u1);
const M=[[0,0,0],[0,0,0],[0,0,0]],rhs=[0,0,0];let cnt=0;
const addEq=(row,y)=>{for(let i=0;i<3;i++){rhs[i]+=row[i]*y;for(let j=0;j<3;j++)M[i][j]+=row[i]*row[j]}};
for(const vs of T3)for(let e=0;e<3;e++){const A=vs[e],B=vs[(e+1)%3];
if(A.distanceTo(P)>rho||B.distanceTo(P)>rho)continue;
const nA=vm.get(q3(A.x,A.y,A.z)).n,nB=vm.get(q3(B.x,B.y,B.z)).n,de=B.clone().sub(A),dn=nB.clone().sub(nA),dx=de.dot(u1),dy=de.dot(w1);
addEq([dx,dy,0],dn.dot(u1));addEq([0,dx,dy],dn.dot(w1));cnt++}
if(cnt<6)continue;
const sol=solve(M,rhs);if(!sol)continue;
const[e,f,gg]=sol,tr=(e+gg)/2,df=Math.sqrt(((e-gg)/2)**2+f*f),k1=tr+df,k2=tr-df,th=.5*Math.atan2(2*f,e-gg);
const d1=u1.clone().multiplyScalar(Math.cos(th)).addScaledVector(w1,Math.sin(th)),d2=n.clone().cross(d1);
const ks=[[k1,d1],[k2,d2]].sort((a,b)=>Math.abs(b[0])-Math.abs(a[0]));
if(Math.abs(ks[0][0])<.002)break;
const mk=(k,d)=>({r:1/Math.abs(k),c:P.clone().addScaledVector(n,-1/k),u:d.clone().normalize(),w:n.clone(),ax:null});
const i1=mk(ks[0][0],ks[0][1]);i1.kind="curv";i1.r2=null;
if(Math.abs(ks[1][0])>=.002&&1/Math.abs(ks[1][0])<1000){i1.ring2=mk(ks[1][0],ks[1][1]);i1.r2=1/Math.abs(ks[1][0])}
res=i1}
F.curv.set(t0,res);return res}
function solve(A,b){const n=b.length;for(let i=0;i<n;i++){let m=i;for(let r=i+1;r<n;r++)if(Math.abs(A[r][i])>Math.abs(A[m][i]))m=r;if(Math.abs(A[m][i])<1e-12)return null;[A[i],A[m]]=[A[m],A[i]];[b[i],b[m]]=[b[m],b[i]];
for(let r=i+1;r<n;r++){const f=A[r][i]/A[i][i];for(let c=i;c<n;c++)A[r][c]-=f*A[i][c];b[r]-=f*b[i]}}
const x=new Array(n);for(let i=n-1;i>=0;i--){let sm=b[i];for(let c=i+1;c<n;c++)sm-=A[i][c]*x[c];x[i]=sm/A[i][i]}return x}
function snapAt(ev){
const g=geo();if(!g)return null;
const r=cv.getBoundingClientRect(),px=ev.clientX-r.left,py=ev.clientY-r.top;
const lp=layerPl();if(lp){lastH=null;return layerSnap(px,py,r.width,r.height,lp,ev)}
ndc.set(px/r.width*2-1,-(py/r.height)*2+1);
ray.setFromCamera(ndc,v.camera);
tmp.geometry=g;tmp.matrixWorld.identity();
const h=firstHit(ray);lastH=h;
if(!wall||!h){const S=snapScreen(px,py,r.width,r.height,ev.pointerType==="touch"?32:20);
if(S){if(S.si!=null&&(S.type==="edge"||S.type==="mid")){const F0=features(g),ar=F0.ok?arcAt(F0,S.si,null):null;if(ar)return{p:ar.c.clone(),type:"round",info:ar}}
if(S.si!=null&&S.type==="cutedge"&&cont){const pl0=clipPl()[0],ar=pl0?arcAt(cont,S.si,pl0.normal):null;if(ar)return{p:ar.c.clone(),type:"round",info:ar}}
return S}}
if(!h)return null;
const p=h.point.clone();
if(!h.face)return{p,type:"face"};
const F=features(g);let ri=F.ok&&h.faceIndex!=null?roundAt(F,g,h.faceIndex):null;
if(!ri&&!wall)ri=curvAt(F,g,h);
if(ri){if(ri.kind==="curv")return{p:ri.c.clone(),type:"round",info:ri};const c=ri.c.clone().addScaledVector(ri.ax,p.clone().sub(ri.c).dot(ri.ax));return{p:c,type:"round",info:{...ri,c}}}
const out={p,type:"face"};
if(wall){const w=wallInfo(h);if(w.gap||w.thick){out.wall=w;out.p=w.p}}
return out}

/* ===== Längenmodus: Kette entlang Kante/Kontur ===== */
let lenMode=false,lenPts=[],lenWhole=false,lenRes=null,lastChain=null,liveLenVal=null;
const hch=new T.Line(new T.BufferGeometry(),new T.LineBasicMaterial({color:0x06b6d4,depthTest:false,transparent:true,opacity:.8}));hch.renderOrder=998;hch.frustumCulled=false;hch.visible=false;
const lenLive=new T.Line(new T.BufferGeometry(),new T.LineBasicMaterial({color:COL,depthTest:false,transparent:true}));lenLive.renderOrder=999;lenLive.frustumCulled=false;lenLive.visible=false;
const bm=new T.PointsMaterial({color:0xffffff,size:9,sizeAttenuation:false,map:dot,alphaTest:.5,depthTest:false,transparent:true});
const scrP=(P,W,H)=>{const e=PM.elements,w=e[3]*P.x+e[7]*P.y+e[11]*P.z+e[15];if(w<=0)return null;return[(((e[0]*P.x+e[4]*P.y+e[8]*P.z+e[12])/w)+1)/2*W,(1-((e[1]*P.x+e[5]*P.y+e[9]*P.z+e[13])/w))/2*H]};
const isVis=P=>{if(layerPl())return true;const cam=v.camera.position,dir=P.clone().sub(cam),dist=dir.length();dir.normalize();ray2.set(cam,dir);const h=firstHit(ray2);return!h||h.distance>=dist-Math.max(.6,dist*.008)};
function chainOf(src,si){
src._ch=src._ch||new Map;if(src._ch.has(si))return src._ch.get(si);
const sg=src.segs,adj=src.adj,key=(i,e)=>q3(sg[i*6+e*3],sg[i*6+e*3+1],sg[i*6+e*3+2]),seen=new Set([si]);
const fw=[],bw=[];let closed=false;
{let cur=si,k=key(si,1);for(let n=0;n<2e5;n++){const nb=(adj.get(k)||[]).filter(j=>j!==cur);if(nb.length!==1)break;const j=nb[0];if(j===si){closed=true;break}if(seen.has(j))break;
const eIn=key(j,0)===k?0:1;seen.add(j);fw.push({i:j,rev:eIn===1});cur=j;k=key(j,1-eIn)}}
if(!closed){let cur=si,k=key(si,0);for(let n=0;n<2e5;n++){const nb=(adj.get(k)||[]).filter(j=>j!==cur);if(nb.length!==1)break;const j=nb[0];if(seen.has(j))break;
const eIn=key(j,0)===k?0:1;seen.add(j);bw.push({i:j,rev:eIn===0});cur=j;k=key(j,1-eIn)}}
const segs=[...bw.reverse(),{i:si,rev:false},...fw],pts=[],len=[],cum=[0],map=new Map;
segs.forEach((e,k)=>{const a=sgPt(src,e.i,e.rev?1:0),b=sgPt(src,e.i,e.rev?0:1);if(k===0)pts.push(a);pts.push(b);const l=a.distanceTo(b);len.push(l);cum.push(cum[k]+l);map.set(e.i,k)});
const ch={segs,pts,len,cum,total:cum[cum.length-1],closed,map,src};
{const a=pts[0],b=pts[pts.length-1],d=b.clone().sub(a),dl=d.length();let st=!closed&&dl>1e-6;if(st){d.multiplyScalar(1/dl);const tl=Math.max(.02,.002*ch.total);for(const q of pts){const w=q.clone().sub(a);w.sub(d.clone().multiplyScalar(w.dot(d)));if(w.length()>tl){st=false;break}}}ch.straight=st}
for(const e of segs)src._ch.set(e.i,ch);
return ch}
function chainPos(ch,i,t){const k=ch.map.get(i),e=ch.segs[k],tt=e.rev?1-t:t;return{s:ch.cum[k]+tt*ch.len[k],p:ch.pts[k].clone().lerp(ch.pts[k+1],tt)}}
function pointAtS(ch,s){let lo=0,hi=ch.segs.length-1;while(lo<hi){const m=(lo+hi+1)>>1;if(ch.cum[m]<=s)lo=m;else hi=m-1}const t=ch.len[lo]>0?(s-ch.cum[lo])/ch.len[lo]:0;return ch.pts[lo].clone().lerp(ch.pts[lo+1],Math.max(0,Math.min(1,t)))}
function pathFwd(ch,sa,sb){
const n=ch.segs.length,e=sb,out=[];
const vp=[];for(let m=0;m<=n;m++)vp.push([ch.cum[m],ch.pts[m]]);
if(ch.closed)for(let m=1;m<=n;m++)vp.push([ch.cum[m]+ch.total,ch.pts[m]]);
out.push(pointAtS(ch,sa%ch.total||sa));
for(const[c,q]of vp)if(c>sa+1e-9&&c<e-1e-9)out.push(q.clone());
out.push(pointAtS(ch,e>ch.total?e-ch.total:e));return out}
function pathBetween(ch,s1,s2){
if(!ch.closed){const lo=Math.min(s1,s2),hi=Math.max(s1,s2),pts=pathFwd(ch,lo,hi);if(s1>s2)pts.reverse();return{pts,len:hi-lo}}
const LA=((s2-s1)%ch.total+ch.total)%ch.total,LB=ch.total-LA;
if(LA<=LB)return{pts:pathFwd(ch,s1,s1+LA),len:LA};
const pts=pathFwd(ch,s2,s2+LB);pts.reverse();return{pts,len:LB}}
function analyzePath(P){
const n=P.length,out={secs:[],bnd:[]};if(n<2)return out;
const cum=[0];for(let i=1;i<n;i++)cum.push(cum[i-1]+P[i].distanceTo(P[i-1]));
const dr=[];for(let i=0;i<n-1;i++){const d=P[i+1].clone().sub(P[i]),l=d.length();dr.push(l>1e-9?d.multiplyScalar(1/l):d)}
const th=new Array(n).fill(0);for(let i=1;i<n-1;i++)th[i]=Math.acos(Math.max(-1,Math.min(1,dr[i-1].dot(dr[i]))));
const mean=new T.Vector3;P.forEach(q=>mean.add(q));mean.multiplyScalar(1/n);
let ext=0;for(const q of P)ext=Math.max(ext,q.distanceTo(mean));
const tol=Math.max(.02,.0015*ext),CORNER=25*Math.PI/180;
const cov=(pp)=>{const m=new T.Vector3;pp.forEach(q=>m.add(q));m.multiplyScalar(1/pp.length);const M=[[0,0,0],[0,0,0],[0,0,0]];for(const q of pp){const d=q.clone().sub(m);M[0][0]+=d.x*d.x;M[0][1]+=d.x*d.y;M[0][2]+=d.x*d.z;M[1][1]+=d.y*d.y;M[1][2]+=d.y*d.z;M[2][2]+=d.z*d.z}M[1][0]=M[0][1];M[2][0]=M[0][2];M[2][1]=M[1][2];return{m,n:eig3(M)[0].v.clone().normalize()}};
const g0=cov(P),pn=g0.n;let mo=0;for(const q of P)mo=Math.max(mo,Math.abs(q.clone().sub(g0.m).dot(pn)));
const planar=mo<=Math.max(.01*ext,tol)+1e-6;
const lineOK=(a,b)=>{const d=P[b].clone().sub(P[a]),l=d.length();if(l<1e-9)return true;d.multiplyScalar(1/l);for(let i=a+1;i<b;i++){const w=P[i].clone().sub(P[a]);w.sub(d.clone().multiplyScalar(w.dot(d)));if(w.length()>tol)return false}return true};
const arcFit=(a,b)=>{if(b-a<3)return null;const pp=P.slice(a,b+1),c=cov(pp),nr=planar?pn:c.n;
for(const q of pp)if(Math.abs(q.clone().sub(c.m).dot(nr))>tol)return null;
const u=Math.abs(nr.x)<.9?new T.Vector3(1,0,0):new T.Vector3(0,1,0);u.cross(nr).normalize();const w=nr.clone().cross(u);
const xy=pp.map(q=>{const d=q.clone().sub(c.m);return[d.dot(u),d.dot(w)]}),ft=kasa(xy);
if(!ft||!(ft.r>.05)||ft.r>1500)return null;
for(const[x,y]of xy)if(Math.abs(Math.hypot(x-ft.cx,y-ft.cy)-ft.r)>tol)return null;
const ang=(cum[b]-cum[a])/ft.r;if(ang<4*Math.PI/180||ang>2*Math.PI+.2)return null;
let sm=0;for(let i=a+1;i<b;i++)sm+=dr[i-1].clone().cross(dr[i]).dot(nr);
return{R:ft.r,ang:ang*180/Math.PI,dir:planar?(sm>=0?1:-1):0}};
const cuts=[0];for(let i=1;i<n-1;i++)if(th[i]>CORNER)cuts.push(i);cuts.push(n-1);
const pcs=[];
for(let c=0;c<cuts.length-1;c++){const A=cuts[c],B=cuts[c+1];let i=A;
while(i<B){let jl=i+1;while(jl+1<=B&&lineOK(i,jl+1))jl++;
let ja=0,fa=null,miss=0;for(let j=i+3;j<=B;j++){const f=arcFit(i,j);if(f){ja=j;fa=f;miss=0}else{miss++;if(ja?miss>2:j>i+8)break}}
if(fa&&cum[ja]-cum[i]>(cum[jl]-cum[i])*1.05+tol){pcs.push({a:i,b:ja,t:"arc",R:fa.R,ang:fa.ang,dir:fa.dir});i=ja}
else{pcs.push({a:i,b:jl,t:"line"});i=jl}}}
for(let k=1;k<pcs.length;k++){const p0=pcs[k-1],p1=pcs[k];if(p0.t==="arc"&&p1.t==="arc"&&p0.b===p1.a&&p0.dir===p1.dir){const f=arcFit(p0.a,p1.b);if(f&&Math.abs(f.R-p0.R)<=.08*p0.R){pcs.splice(k-1,2,{a:p0.a,b:p1.b,t:"arc",R:f.R,ang:f.ang,dir:f.dir});k--}}}
for(let k=0;k<pcs.length;k++){const q=pcs[k];if(q.t!=="arc")continue;const pr=pcs[k-1],nx=pcs[k+1];
while(pr&&pr.t==="line"&&q.a-1>pr.a){const f=arcFit(q.a-1,q.b);if(f&&Math.abs(f.R-q.R)<=.06*q.R){q.a--;pr.b=q.a;q.R=f.R;q.ang=f.ang;q.dir=f.dir}else break}
while(nx&&nx.t==="line"&&q.b+1<nx.b){const f=arcFit(q.a,q.b+1);if(f&&Math.abs(f.R-q.R)<=.06*q.R){q.b++;nx.a=q.b;q.R=f.R;q.ang=f.ang;q.dir=f.dir}else break}}
for(let k=pcs.length-1;k>=0;k--)if(pcs.length>1&&cum[pcs[k].b]-cum[pcs[k].a]<.01)pcs.splice(k,1);
for(const q of pcs)out.secs.push(q.t==="line"?{t:"line",L:cum[q.b]-cum[q.a]}:{t:"arc",L:cum[q.b]-cum[q.a],R:q.R,ang:q.ang,dir:q.dir});
out.bnd=[pcs[0].a,...pcs.map(q=>q.b)];
return out}

function lenFind(ev){
const g=geo();if(!g)return null;
const r=cv.getBoundingClientRect(),px=ev.clientX-r.left,py=ev.clientY-r.top,W=r.width,H=r.height,R=ev.pointerType==="touch"?32:20,lp=layerPl(),srcs=[];
if(lp){srcs.push(contour(g,lp));const WS=wallsSrc(g,lp);if(WS&&WS.segs.length)srcs.push(WS)}else{const F=features(g);if(F.ok&&F.segs&&F.segs.length)srcs.push(F);const pl=clipPl()[0];if(pl&&n3(g))srcs.push(contour(g,pl))}
v.camera.updateMatrixWorld();PM.multiplyMatrices(v.camera.projectionMatrix,v.camera.matrixWorldInverse);
for(let i=0;i<lenPts.length;i++){const q=lenPts[i],sp=scrP(q.p,W,H);if(sp&&Math.hypot(sp[0]-px,sp[1]-py)<=R+4)return{ch:q.ch,pos:{s:q.s,p:q.p.clone()},vertex:true,src:q.src,si:q.si,t:q.t,snapIdx:i}}
const lastCh=lenPts.length?lenPts[lenPts.length-1].ch:null,cand=[];
for(const src of srcs){if(!src.segs||!src.segs.length)continue;for(const h of nearK(src,px,py,W,H,R,8))cand.push({src,h,d:h.d-(lastCh&&chainOf(src,h.si)===lastCh?5:0)})}
cand.sort((a,b)=>a.d-b.d);
let best=cand.find(c=>lp||c.src.key||isVis(c.h.p)),hidden=false;
if(!best&&cand.length&&cand[0].h.d<=R*.7){best=cand[0];hidden=true}
if(!best)return null;
const{src,h}=best,ch=chainOf(src,h.si);let t=h.t;
const A=sgPt(src,h.si,0),B=sgPt(src,h.si,1),sa=scrP(A,W,H),sb=scrP(B,W,H);
if(sa&&Math.hypot(sa[0]-px,sa[1]-py)<=R*.8)t=0;else if(sb&&Math.hypot(sb[0]-px,sb[1]-py)<=R*.8)t=1;
return{ch,pos:chainPos(ch,h.si,t),vertex:t===0||t===1,src,si:h.si,t,hidden}}
function lenHover(e){
const f=lenFind(e);
if(!f){hch.visible=false;lenLive.visible=false;hm.visible=false;hring.visible=false;hring2.visible=false;tip.classList.remove("show");if(liveLenVal!=null){liveLenVal=null;text()}v.requestRender?.();return}
lastChain=f.ch;bAll.disabled=false;
if(hch.userData.ch!==f.ch){hch.geometry.dispose();hch.geometry=new T.BufferGeometry().setFromPoints(f.ch.pts);hch.userData.ch=f.ch}
hch.visible=true;hm.visible=true;hm.geometry.setFromPoints([f.pos.p]);hm.material.color.set(f.hidden?0x94a3b8:f.vertex?0x22c55e:0x06b6d4);hring.visible=false;hring2.visible=false;
let tx;
if(lenPts.length&&!lenWhole){const sg=segFor(lenPts[lenPts.length-1],{ch:f.ch,s:f.pos.s,p:f.pos.p.clone()});lenLive.geometry.dispose();lenLive.geometry=new T.BufferGeometry().setFromPoints(sg.pts);lenLive.visible=true;liveLenVal=(lenRes?lenRes.len:0)+sg.len;tx=(f.snapIdx===0&&lenPts.length>1?tt("measureCloseTip")+" · ":"")+tt("measureLength")+" "+fmt(liveLenVal)+" mm"}
else{lenLive.visible=false;liveLenVal=null;tx=tt(f.ch.closed?"measureLoop":"measureChain")+" "+fmt(f.ch.total)+" mm"}
if(f.hidden)tx=tt("measureHidden")+" · "+tx;const hr=host.getBoundingClientRect();tip.textContent=tx;tip.style.left=(e.clientX-hr.left+14)+"px";tip.style.top=(e.clientY-hr.top-30)+"px";tip.classList.add("show");text();v.requestRender?.()}

function heapPush(h,k,v){h.push([k,v]);let i=h.length-1;while(i>0){const p=(i-1)>>1;if(h[p][0]<=h[i][0])break;[h[p],h[i]]=[h[i],h[p]];i=p}}
function heapPop(h){const t=h[0],l=h.pop();if(h.length){h[0]=l;let i=0;for(;;){let a=2*i+1,b=a+1,m=i;if(a<h.length&&h[a][0]<h[m][0])m=a;if(b<h.length&&h[b][0]<h[m][0])m=b;if(m===i)break;[h[m],h[i]]=[h[i],h[m]];i=m}}return t}
function graphPath(A,B){
const src=A.src;if(!src||src!==B.src||A.si==null||B.si==null||A.si===B.si)return null;
const sg=src.segs,adj=src.adj,nS=sg.length/6,key=(i,e)=>q3(sg[i*6+e*3],sg[i*6+e*3+1],sg[i*6+e*3+2]);
if(!src._L){src._L=new Float32Array(nS);for(let i=0;i<nS;i++)src._L[i]=Math.hypot(sg[i*6+3]-sg[i*6],sg[i*6+4]-sg[i*6+1],sg[i*6+5]-sg[i*6+2])}
const L=src._L,gb=geo();gb.computeBoundingBox();const diag=gb.boundingBox.min.distanceTo(gb.boundingBox.max),pk=.02*diag;
const dirv=(i,d)=>{const a=d?3:0,b=d?0:3;const x=sg[i*6+b]-sg[i*6+a],y=sg[i*6+b+1]-sg[i*6+a+1],z=sg[i*6+b+2]-sg[i*6+a+2],l=Math.hypot(x,y,z)||1;return[x/l,y/l,z/l]};
const cost=new Float64Array(nS*2).fill(Infinity),prev=new Int32Array(nS*2).fill(-1),h=[];
const st=(i,d)=>i*2+d;
cost[st(A.si,0)]=(1-A.t)*L[A.si];heapPush(h,cost[st(A.si,0)],st(A.si,0));
cost[st(A.si,1)]=A.t*L[A.si];heapPush(h,cost[st(A.si,1)],st(A.si,1));
let best=Infinity,bestFrom=-1;
while(h.length){const[c,s0]=heapPop(h);if(c>cost[s0])continue;if(c>=best)break;
const i=s0>>1,d=s0&1,endE=d?0:1,k=key(i,endE),dv=dirv(i,d);
for(const j of adj.get(k)||[]){if(j===i)continue;if(j!==B.si){const cj=chainOf(src,j);if(cj.straight&&cj!==A.ch&&cj!==B.ch)continue}const d2=key(j,0)===k?0:1,wv=dirv(j,d2);
const th=Math.acos(Math.max(-1,Math.min(1,dv[0]*wv[0]+dv[1]*wv[1]+dv[2]*wv[2])));if(th>2.6)continue;const pen=pk*th/Math.PI;
if(j===B.si){const part=d2===0?B.t*L[j]:(1-B.t)*L[j],tot=c+pen+part;if(tot<best){best=tot;bestFrom=s0}continue}
const nc=c+pen+L[j],ns=st(j,d2);if(nc<cost[ns]){cost[ns]=nc;prev[ns]=s0;heapPush(h,nc,ns)}}}
if(bestFrom<0)return null;
const seq=[];for(let s0=bestFrom;s0>=0;s0=prev[s0])seq.push(s0);seq.reverse();
const pts=[A.p.clone()];for(const s0 of seq){const i=s0>>1,d=s0&1;pts.push(sgPt(src,i,d?0:1))}pts.push(B.p.clone());
let len=0;for(let i=1;i<pts.length;i++)len+=pts[i].distanceTo(pts[i-1]);
return{pts,len,kind:"path"}}
function segFor(a,b){if(a.ch===b.ch){const pb=pathBetween(a.ch,a.s,b.s);return{pts:pb.pts,len:pb.len,kind:"path"}}const gp=graphPath(a,b);if(gp)return gp;return{pts:[a.p.clone(),b.p.clone()],len:a.p.distanceTo(b.p),kind:"line",direct:true}}
function buildLen(list){
let pts=[],secs=[],bi=[],parts=[];
for(let i=1;i<list.length;i++){const sg=segFor(list[i-1],list[i]);if(sg.len<.01)continue;
const off=pts.length?pts.length-1:0;if(pts.length)pts.push(...sg.pts.slice(1));else pts.push(...sg.pts);
let ss,bb;if(sg.kind==="line"){ss=[{t:"line",L:sg.len,direct:true}];bb=[0,1]}else{const an=analyzePath(sg.pts);ss=an.secs;bb=an.bnd.length?an.bnd:[0,sg.pts.length-1]}
if(!ss.length)continue;parts.push({pts:sg.pts,direct:!!sg.direct});secs.push(...ss);if(bi.length)bi.push(...bb.slice(1).map(x=>x+off));else bi.push(...bb)}
if(!secs.length)return null;
let len=0;for(const q of secs)len+=q.L;
const a=pts[0],b=pts[pts.length-1];return{pts,len,secs,bi,parts,bnd:bi.map(i=>pts[i]),chord:a.distanceTo(b),a:a.clone(),b:b.clone()}}
function finishLen(pts,len,a,b){const an=analyzePath(pts);lenRes={pts,len,secs:an.secs,bi:an.bnd.length?an.bnd:[0,pts.length-1],bnd:an.bnd.map(i=>pts[i]),chord:a.distanceTo(b),a:a.clone(),b:b.clone()};lenPts=[];lenWhole=true;lenLive.visible=false;liveLenVal=null;draw();text()}
function lenPick(ev){
const f=lenFind(ev);if(!f)return;
if(lenWhole){lenWhole=false;lenRes=null;lenPts=[]}
const q={ch:f.ch,s:f.pos.s,p:f.pos.p.clone(),src:f.src,si:f.si,t:f.t},l=lenPts[lenPts.length-1];
if(l&&l.p.distanceTo(q.p)<1e-6)return;
lenPts.push(q);lenRes=lenPts.length>1?buildLen(lenPts):null;liveLenVal=null;draw();text()}
function lenUndo(){if(lenWhole){lenWhole=false;lenRes=null}else lenPts.pop();lenRes=lenPts.length>1?buildLen(lenPts):null;lenLive.visible=false;liveLenVal=null;draw();text()}
function setLen(f){lenMode=!!f;bLen.setAttribute("aria-pressed",lenMode?"true":"false");if(lenMode){wall=false;bWall.setAttribute("aria-pressed","false")}clear();hch.visible=false;lenLive.visible=false;hm.visible=false;hring.visible=false;hring2.visible=false;tip.classList.remove("show")}
function pick(ev){
if(lenMode){lenPick(ev);return}
const s=snapAt(ev);if(!s)return;
if(sigOf()!==sig){pts=[];sig=sigOf()}
if(s.rund){frozen=s.rund;pts=[];lab=null;rh.visible=false;rundNow=null;draw();text();return}
frozen=null;
if(s.wall){const q=s.wall.gap||s.wall.thick;lab=s.wall.gap?"measureGap":"measureThick";const a0=s.p.clone();a0.info=null;const b0=q.p2.clone();b0.info=null;pts=[a0,b0];draw();text();return}
lab=null;
if(pts.length>=2)pts=[];
s.p.info=s.info||null;pts.push(s.p);lv.visible=false;live=null;draw();text()}
const tip=document.createElement("div");tip.className="measure-tip";tip.setAttribute("aria-hidden","true");host.append(tip);
const hm=new T.Points(new T.BufferGeometry().setFromPoints([new T.Vector3()]),new T.PointsMaterial({color:0xffffff,size:16,sizeAttenuation:false,map:dot,alphaTest:.5,depthTest:false,transparent:true}));
hm.renderOrder=1000;hm.frustumCulled=false;hm.visible=false;
let mv=null,raf=0;
function hover(){
raf=0;if(!on||!mv){return}
if(lenMode){lenHover(mv);return}
const s=snapAt(mv);
if(!s){hm.visible=false;hring.visible=false;hring2.visible=false;if(rundNow){rundNow=null;rh.visible=false;text()}if(lv.visible){lv.visible=false;live=null;text()}tip.classList.remove("show");v.requestRender?.();return}
if(s.type==='rund'){rundNow=s.rund;rh.geometry.dispose();rh.geometry=rLines(s.rund).geometry;rh.visible=true;text()}else if(rundNow){rundNow=null;rh.visible=false;text()}
if(pts.length===1&&!wall){live=s.p.clone();const o=orient(live.clone().sub(pts[0]));lvm.color.set(o?o.c:COL);lv.geometry.dispose();lv.geometry=new T.BufferGeometry().setFromPoints([pts[0],live]);lv.visible=true;text()}else if(lv.visible){lv.visible=false;live=null;text()}
hm.visible=true;hm.geometry.setFromPoints([s.p]);hm.material.color.set(s.type==="face"?0xffffff:(s.type==="corner"||s.type==="cutcorner")?0x22c55e:s.type==="mid"?0x38bdf8:s.type==="round"?0x06b6d4:0xa78bfa);
if(s.type==="round"){hring.geometry.dispose();hring.geometry=ringGeo(s.info);hring.visible=true;if(s.info.ring2){hring2.geometry.dispose();hring2.geometry=ringGeo(s.info.ring2);hring2.visible=true}else hring2.visible=false}else{hring.visible=false;hring2.visible=false}
const r=cv.getBoundingClientRect(),hr=host.getBoundingClientRect();
const wt=s.type==='rund'?tt('measureInside')+' '+s.rund.nA+' '+fmt(s.rund.tA)+' × '+s.rund.nB+' '+fmt(s.rund.tB):s.wall?(s.wall.gap?tt("measureGap")+" "+fmt(s.wall.gap.d)+" mm":tt("measureThick")+" "+fmt(s.wall.thick.d)+" mm"):"";
tip.textContent=wt?wt:s.type==="round"?kindT(s.info.kind)+" "+infoVal(s.info)+" mm":tt("measureSnap_"+s.type);tip.style.left=(mv.clientX-hr.left+14)+"px";tip.style.top=(mv.clientY-hr.top-30)+"px";tip.dataset.t=s.type;tip.classList.add("show");
v.requestRender?.()}
cv.addEventListener("pointermove",e=>{if(!on||e.pointerType==="touch"||e.buttons)return;mv=e;if(!raf)raf=requestAnimationFrame(hover)});
cv.addEventListener("pointerleave",()=>{mv=null;hring2.visible=false;if(rundNow){rundNow=null;rh.visible=false;text()}if(lv.visible){lv.visible=false;live=null;text()}hm.visible=false;hring.visible=false;tip.classList.remove("show");v.requestRender?.()});
let dn=null;
cv.addEventListener("pointerdown",e=>{dn=on&&(e.pointerType!=="mouse"||e.button===0)?{x:e.clientX,y:e.clientY,t:performance.now()}:null});
cv.addEventListener("pointerup",e=>{if(!on||!dn)return;const m=Math.hypot(e.clientX-dn.x,e.clientY-dn.y),t=performance.now()-dn.t;dn=null;if(m<=5&&t<=600)pick(e)});
cv.addEventListener("pointercancel",()=>{dn=null});
const toRepair=()=>{if(mode()==="repair")return false;document.querySelector('.mode-tabs [data-mode="repair"]')?.click();return true};
$("hudBtnMeasure")?.addEventListener("click",()=>{if(!on&&toRepair()){setTimeout(()=>setOn(true),120);return}setOn(!on)});
sheetBtns=[...document.querySelectorAll('[data-action="measure"]')];
sheetBtns.forEach(b=>b.addEventListener("click",e=>{e.stopPropagation();if(!on&&toRepair()){setTimeout(()=>{setOn(true);$("mobileSheetCloseBtn")?.click()},120);return}setOn(!on);if(on)$("mobileSheetCloseBtn")?.click()}));
bNew.addEventListener("click",clear);
bLen.addEventListener("click",()=>setLen(!lenMode));bUndo.addEventListener("click",lenUndo);
bAll.addEventListener("click",()=>{if(!lastChain)return;const ch=lastChain,pts=ch.pts.slice();finishLen(pts,ch.total,pts[0],pts[pts.length-1])});
bWall.addEventListener("click",()=>{if(lenMode)setLen(false);wall=!wall;bWall.setAttribute("aria-pressed",wall?"true":"false");clear();hm.visible=false;hring.visible=false;tip.classList.remove("show")});
bOff.addEventListener("click",()=>setOn(false));
document.addEventListener("keydown",e=>{if(on&&e.key==="Escape")setOn(false);else if(on&&lenMode&&e.key==="Backspace"&&(lenPts.length||lenWhole)){e.preventDefault();lenUndo()}});
["meshdoc:model-loaded","meshdoc:rescaled","meshdoc:tool"].forEach(n=>window.addEventListener(n,e=>{if(n==="meshdoc:tool"||n==="meshdoc:model-loaded")setOn(false);else clear()}));
document.addEventListener("click",e=>{if(on&&e.target.closest?.(".mode-tab"))setTimeout(()=>{if(mode()!=="repair")setOn(false)},0)});
document.addEventListener("languagechange",text);
app.measure={walls(){const lp=layerPl();if(!lp)return null;const W=wallsSrc(geo(),lp);if(!W)return null;const seen=new Set,ch=[];for(let i=0;i<W.segs.length/6;i++){if(seen.has(i))continue;const c=chainOf(W,i);c.segs.forEach(e=>seen.add(e.i));ch.push([c.segs.length,+c.total.toFixed(2),c.closed,c.pts.map(q=>+Math.hypot(q.x,q.z-20).toFixed(2)).join(' ')])}return{n:W.segs.length/6,ch}},chains(){const g=geo(),F=features(g),seen=new Set,out=[];for(let i=0;i<F.segs.length/6;i++){if(seen.has(i))continue;const c=chainOf(F,i);c.segs.forEach(e=>seen.add(e.i));out.push([c.segs.length,+c.total.toFixed(1),c.closed])}out.sort((a,b)=>b[1]-a[1]);return{n:out.length,top:out.slice(0,25),segs:F.segs.length/6}},lenState(){return{n:lenPts.length,len:lenRes&&lenRes.len,secs:lenRes&&lenRes.secs.length}},lenAt(x,y){const f=lenFind({clientX:x,clientY:y});if(!f)return null;const an=analyzePath(f.ch.pts);return{total:f.ch.total,closed:f.ch.closed,n:f.ch.segs.length,secs:an.secs,vertex:f.vertex,s:f.pos.s}},probe(x,y){const r=snapAt({clientX:x,clientY:y});return r&&{type:r.type,p:r.p.toArray(),r:r.info?.r,r2:r.info?.r2,kind:r.info?.kind,c:r.info?.c?.toArray(),ax:r.info?.ax?.toArray()}},get active(){return on},get points(){return pts.map(p=>p.clone())},set:setOn,clear};
text()}
export{initMeasure};
