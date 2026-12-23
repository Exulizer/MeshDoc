import*as T from"three";
import{I18n as a}from"./i18n.js?v=2.0.103";
const $=id=>document.getElementById(id);
const fmt=(v,d=1)=>v.toFixed(d).replace(".",a.currentLang==="en"?".":",");
const SNAP=.05;
/* Auswertung einer Lage: d = Richtung nach unten (Einheitsvektor). */
function evalDir(P,Nn,Ar,nT,d,thr){
let minH=1e30,maxH=-1e30;
const nv=nT*3;
for(let i=0;i<nv;i++){const h=-(P[i*3]*d[0]+P[i*3+1]*d[1]+P[i*3+2]*d[2]);if(h<minH)minH=h;if(h>maxH)maxH=h}
let contact=0,over=0,total=0;
const lim=Math.sin(thr*Math.PI/180),top=minH+SNAP;
for(let t=0;t<nT;t++){
const A=Ar[t];total+=A;
const h0=-(P[t*9]*d[0]+P[t*9+1]*d[1]+P[t*9+2]*d[2]),h1=-(P[t*9+3]*d[0]+P[t*9+4]*d[1]+P[t*9+5]*d[2]),h2=-(P[t*9+6]*d[0]+P[t*9+7]*d[1]+P[t*9+8]*d[2]);
if(h0<=top&&h1<=top&&h2<=top){contact+=A;continue}
const nd=Nn[t*3]*d[0]+Nn[t*3+1]*d[1]+Nn[t*3+2]*d[2];
if(nd>lim)over+=A}
return{contact,over,height:maxH-minH,total}}
function analyze(g,thr){
const pos=g.getAttribute("position"),idx=g.index,nT=(idx?idx.count:pos.count)/3;
const P=new Float32Array(nT*9),Nn=new Float32Array(nT*3),Ar=new Float32Array(nT);
for(let t=0;t<nT;t++){for(let k=0;k<3;k++){const i=idx?idx.getX(t*3+k):t*3+k;P[t*9+k*3]=pos.getX(i);P[t*9+k*3+1]=pos.getY(i);P[t*9+k*3+2]=pos.getZ(i)}
const ux=P[t*9+3]-P[t*9],uy=P[t*9+4]-P[t*9+1],uz=P[t*9+5]-P[t*9+2],vx=P[t*9+6]-P[t*9],vy=P[t*9+7]-P[t*9+1],vz=P[t*9+8]-P[t*9+2];
let x=uy*vz-uz*vy,y=uz*vx-ux*vz,z=ux*vy-uy*vx;const l=Math.hypot(x,y,z);
Ar[t]=l/2;if(l>0){Nn[t*3]=x/l;Nn[t*3+1]=y/l;Nn[t*3+2]=z/l}}
/* Kandidaten: Flächenrichtungen mit viel Fläche plus Achsen */
const cl=new Map;
for(let t=0;t<nT;t++){const k=Math.round(Nn[t*3]*12)+"_"+Math.round(Nn[t*3+1]*12)+"_"+Math.round(Nn[t*3+2]*12);let c=cl.get(k);if(!c){c={x:0,y:0,z:0,a:0};cl.set(k,c)}c.x+=Nn[t*3]*Ar[t];c.y+=Nn[t*3+1]*Ar[t];c.z+=Nn[t*3+2]*Ar[t];c.a+=Ar[t]}
const maxC=nT>3e5?12:24;
let dirs=[...cl.values()].sort((p,q)=>q.a-p.a).slice(0,maxC).map(c=>{const l=Math.hypot(c.x,c.y,c.z)||1;return[c.x/l,c.y/l,c.z/l]});
dirs.push([0,-1,0],[0,1,0],[1,0,0],[-1,0,0],[0,0,1],[0,0,-1]);
const uniq=[];for(const d of dirs){if(!uniq.some(u=>u[0]*d[0]+u[1]*d[1]+u[2]*d[2]>.9995))uniq.push(d)}
const cur=evalDir(P,Nn,Ar,nT,[0,-1,0],thr);
const res=uniq.map(d=>({d,...evalDir(P,Nn,Ar,nT,d,thr)}));
const hmin=Math.min(...res.map(r=>r.height),cur.height)||1;
const score=r=>r.over/r.total-.5*r.contact/r.total+.05*(r.height/hmin-1)+(r.contact<.01*r.total?.3:0);
res.forEach(r=>r.score=score(r));
res.sort((p,q)=>p.score-q.score);
const ded=[];for(const r of res)if(!ded.some(u=>Math.abs(u.contact-r.contact)<.01*r.total&&Math.abs(u.over-r.over)<.01*r.total&&Math.abs(u.height-r.height)<.01*r.height))ded.push(r);
const curS=score(cur);
return{cur:{...cur,score:curS},list:ded.filter(r=>!(r.d[0]*0+r.d[1]*-1+r.d[2]*0>.9995)).slice(0,4)}}
function quatFor(d){return new T.Quaternion().setFromUnitVectors(new T.Vector3(d[0],d[1],d[2]),new T.Vector3(0,-1,0))}
function initOrient(app){
if($("orientPanel"))return;
if(!$("orientCss")){const l=document.createElement("link");l.id="orientCss";l.rel="stylesheet";l.href=new URL("../css/orient.css?v=5",import.meta.url).href;document.head.append(l)}
const host=app.viewer?.container;if(!host)return;
const box=document.createElement("div");box.id="orientPanel";box.className="autori-panel";box.setAttribute("role","dialog");box.setAttribute("aria-label",a.t("orientTitle"));box.inert=true;
box.innerHTML='<div class="autori-head"><b id="orientHead"></b><button type="button" class="autori-x" id="orientX"></button></div><div class="autori-msg" id="orientMsg"></div><table class="autori-tab" id="orientTab"></table><div class="autori-btns"><button type="button" class="autori-btn autori-main" id="orientApply"></button><button type="button" class="autori-btn" id="orientNext"></button></div>';
host.append(box);
const q=s=>box.querySelector(s),els={head:q("#orientHead"),x:q("#orientX"),msg:q("#orientMsg"),tab:q("#orientTab"),ap:q("#orientApply"),nx:q("#orientNext")};
let res=null,i=0,open=false,undoQ=null;
const geo=()=>app.repairedGeometry||app.originalGeometry;
const uniform=()=>{const s=app.shrinkApplied||[1,1,1];return Math.abs(s[0]-s[1])<1e-9&&Math.abs(s[1]-s[2])<1e-9};
function row(l,u,c,n,f){return"<tr><th>"+l+"</th><td>"+fmt(c,f)+" "+u+"</td><td><b>"+fmt(n,f)+" "+u+"</b></td></tr>"}
function show(f){open=f;box.classList.toggle("open",f);box.inert=!f;if(!f)undoQ=null}
function texts(){els.head.textContent=a.t("orientTitle");els.x.textContent=a.t("orientClose");els.nx.textContent=a.t("orientNext")}
function render(){
texts();
if(!res)return;
const c=res.cur,r=res.list[i];
if(undoQ){els.msg.textContent=a.t("orientDone");els.tab.innerHTML="";els.ap.textContent=a.t("orientUndo");els.nx.hidden=true;return}
els.nx.hidden=res.list.length<2;
if(!r||r.score>=c.score-.02){els.msg.textContent=a.t("orientBest");els.ap.hidden=true;els.tab.innerHTML=row(a.t("orientContact"),"mm²",c.contact,c.contact,0)+row(a.t("orientOver"),"mm²",c.over,c.over,0)+row(a.t("orientHeight"),"mm",c.height,c.height,1);return}
els.ap.hidden=false;els.ap.textContent=a.t("orientApply");
els.msg.textContent=(i+1)+" / "+res.list.length;
els.tab.innerHTML="<tr><th></th><td>"+a.t("orientNow")+"</td><td>"+a.t("orientNew")+"</td></tr>"+row(a.t("orientContact"),"mm²",c.contact,r.contact,0)+row(a.t("orientOver"),"mm²",c.over,r.over,0)+row(a.t("orientHeight"),"mm",c.height,r.height,1)}
function start(){
const g=geo();
if(!g){app.showToast?.(a.t("shrinkNoModel"),"error");return}
if(!uniform()){els.msg.textContent=a.t("orientShrink");els.tab.innerHTML="";els.ap.hidden=true;els.nx.hidden=true;texts();show(true);return}
const thr=Math.min(85,Math.max(15,parseInt($("overhangAngleInput")?.value,10)||45));
els.msg.textContent=a.t("orientBusy");els.tab.innerHTML="";els.ap.hidden=true;els.nx.hidden=true;texts();show(true);
setTimeout(()=>{res=analyze(g,thr);i=0;undoQ=null;app.orient={res,thr};render()},30)}
function apply(Q,msg){return app.runTransform(g=>{const c=g.clone();c.applyQuaternion(Q);return c},msg)}
els.ap.addEventListener("click",()=>{
if(undoQ){const Q=undoQ;undoQ=null;apply(Q,null);res=null;show(false);return}
const r=res?.list[i];if(!r)return;
const Q=quatFor(r.d);if(apply(Q,a.t("orientDone"))){undoQ=Q.clone().invert();els.ap.hidden=false;render()}});
els.nx.addEventListener("click",()=>{if(res){i=(i+1)%res.list.length;render()}});
els.x.addEventListener("click",()=>show(false));
document.addEventListener("keydown",e=>{if(open&&e.key==="Escape")show(false)});
$("hudBtnOrient")?.addEventListener("click",()=>open?show(false):start());
document.querySelectorAll('[data-action="orient"]').forEach(b=>b.addEventListener("click",e=>{e.stopPropagation();start();$("mobileSheetCloseBtn")?.click()}));
["meshdoc:model-loaded","meshdoc:rescaled","meshdoc:tool"].forEach(n=>window.addEventListener(n,()=>{if(open&&!undoQ)show(false)}));
document.addEventListener("languagechange",render);
app.orientApi={analyze,get open(){return open},start,close:()=>show(false)};
texts()}
export{initOrient,analyze};
