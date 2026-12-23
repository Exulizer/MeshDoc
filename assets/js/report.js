import{I18n as a}from"./i18n.js?v=2.0.103";
/* Änderungsbericht: protokolliert jede Modelländerung in Reihenfolge und schreibt ein PDF.
   Der PDF-Schreiber ist eigener Code (Helvetica, WinAnsi), keine Fremdbibliothek, nichts wird geladen. */

const HW=[278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584];
const BW=[278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584];
const BASE={ä:"a",ö:"o",ü:"u",Ä:"A",Ö:"O",Ü:"U",é:"e",è:"e",à:"a",â:"a",ê:"e",ô:"o",û:"u",ç:"c",ñ:"n",í:"i",á:"a",ó:"o",ú:"u"};
const clean=s=>String(s).replace(/→/g,"->").replace(/[–—]/g,"-").replace(/[‚„“”«»]/g,'"').replace(/[‘’]/g,"'").replace(/…/g,"...").replace(/[^\x20-\x7E\xA0-\xFF]/g,"?");
function wOf(s,bold,size){const T=bold?BW:HW;let w=0;for(const ch of s){let c=ch.charCodeAt(0);if(c<32)continue;if(c>126){const b=BASE[ch];if(b){c=b.charCodeAt(0)}else if(ch==="ß")w+=(bold?611:556);else if(ch==="×")w+=584;else if(ch==="°")w+=400;else if(ch==="²"||ch==="³")w+=333;else if(ch==="·")w+=278;else w+=556;if(!b)continue}w+=T[c-32]||556}return w*size/1000}
function wrap(s,bold,size,maxW){const out=[];for(const para of clean(s).split("\n")){const words=para.split(" ");let line="";for(const wd of words){const t=line?line+" "+wd:wd;if(wOf(t,bold,size)<=maxW||!line)line=t;else{out.push(line);line=wd}}out.push(line)}return out}
const esc=s=>s.replace(/\\/g,"\\\\").replace(/\(/g,"\\(").replace(/\)/g,"\\)");
const bytes=s=>{const u=new Uint8Array(s.length);for(let i=0;i<s.length;i++)u[i]=s.charCodeAt(i)&255;return u};

class Pdf{
constructor(){this.pages=[];this.W=595.28;this.H=841.89;this.mx=48;this.top=56;this.bot=56;this.img=null;this.newPage()}
newPage(){this.cur={ops:[],img:null};this.pages.push(this.cur);this.y=this.H-this.top}
room(h){if(this.y-h<this.bot)this.newPage()}
text(s,x,y,size,bold,rgb){const c=rgb||[.06,.09,.16],f=bold?"F2":"F1";let o=`BT ${c[0]} ${c[1]} ${c[2]} rg /${f} ${size} Tf ${x.toFixed(2)} ${y.toFixed(2)} Td `;for(const q of clean(s).split(/([²³])/)){if(!q)continue;if(q==="²"||q==="³")o+=`/${f} ${(size*.65).toFixed(2)} Tf ${(size*.4).toFixed(2)} Ts (${q==="²"?"2":"3"}) Tj 0 Ts /${f} ${size} Tf `;else o+=`(${esc(q)}) Tj `}this.cur.ops.push(o+"ET")}
line(x1,y1,x2,y2,rgb,w){const c=rgb||[.8,.82,.86];this.cur.ops.push(`${c[0]} ${c[1]} ${c[2]} RG ${w||.6} w ${x1.toFixed(2)} ${y1.toFixed(2)} m ${x2.toFixed(2)} ${y2.toFixed(2)} l S`)}
rect(x,y,w,h,rgb){this.cur.ops.push(`${rgb[0]} ${rgb[1]} ${rgb[2]} rg ${x.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f`)}
para(s,{size=10,bold=false,x=this.mx,maxW=this.W-2*this.mx-(x-this.mx),gap=3,color}={}){const ls=wrap(s,bold,size,maxW),lh=size*1.35;for(const l of ls){this.room(lh);this.y-=lh;this.text(l,x,this.y,size,bold,color)}this.y-=gap}
image(jpeg,w,h,maxW,maxH){const k=Math.min(maxW/w,maxH/h),dw=w*k,dh=h*k;this.room(dh+6);this.y-=dh;this.cur.img={data:jpeg,w,h};this.cur.ops.push(`q ${dw.toFixed(2)} 0 0 ${dh.toFixed(2)} ${this.mx.toFixed(2)} ${this.y.toFixed(2)} cm /Im1 Do Q`);this.y-=6}
build(footer){
const N=this.pages.length;this.pages.forEach((p,i)=>{this.cur=p;this.text(footer(i+1,N),this.mx,28,8,false,[.45,.48,.55]);this.line(this.mx,40,this.W-this.mx,40,[.88,.9,.93],.5)});
const parts=[];let len=0;const offs=[];const put=x=>{const u=typeof x==="string"?bytes(x):x;parts.push(u);len+=u.length};
const obj=(n,body)=>{offs[n]=len;put(`${n} 0 obj\n`);put(body);put("\nendobj\n")};
put("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");
const kids=[];let id=5;const pageIds=[];
obj(1,"<< /Type /Catalog /Pages 2 0 R >>");
const fonts="/Font << /F1 3 0 R /F2 4 0 R >>";
const objs=[];
for(const p of this.pages){const pid=id++,cid=id++;let iid=0;if(p.img)iid=id++;pageIds.push(pid);objs.push({pid,cid,iid,p})}
obj(2,`<< /Type /Pages /Kids [${pageIds.map(x=>x+" 0 R").join(" ")}] /Count ${N} >>`);
obj(3,"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
obj(4,"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
for(const o of objs){const xo=o.iid?` /XObject << /Im1 ${o.iid} 0 R >>`:"";
obj(o.pid,`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${this.W} ${this.H}] /Resources << ${fonts}${xo} >> /Contents ${o.cid} 0 R >>`);
const st=o.p.ops.join("\n"),sb=bytes(st);offs[o.cid]=len;put(`${o.cid} 0 obj\n<< /Length ${sb.length} >>\nstream\n`);put(sb);put("\nendstream\nendobj\n");
if(o.iid){const im=o.p.img;offs[o.iid]=len;put(`${o.iid} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${im.w} /Height ${im.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${im.data.length} >>\nstream\n`);put(im.data);put("\nendstream\nendobj\n")}}
const xr=len,total=id;put(`xref\n0 ${total}\n0000000000 65535 f \n`);for(let i=1;i<total;i++)put(String(offs[i]).padStart(10,"0")+" 00000 n \n");
put(`trailer\n<< /Size ${total} /Root 1 0 R >>\nstartxref\n${xr}\n%%EOF\n`);
return new Blob(parts,{type:"application/pdf"})}}

export function initReport(app){
if(app.report)return;
const tt=(k,p)=>a.t(k,p),entries=[],pending=[];
let base=null,baseAn=null,lastSig="",last=null,dirtyAt=0,fileName="",exportsLog=[];
const geo=()=>app.repairedGeometry||app.originalGeometry;
const sigOf=g=>{if(!g)return"";const p=g.getAttribute("position");return g.uuid+"|"+p.count+"|"+p.version+"|"+(g.index?g.index.count:0)};
function stats(g){if(!g)return null;const p=g.getAttribute("position"),ix=g.index,n=(ix?ix.count:p.count)/3;g.computeBoundingBox();const b=g.boundingBox;
let vol=0;const A=[0,0,0],B=[0,0,0],C=[0,0,0];
for(let t=0;t<n;t++){const i0=ix?ix.getX(t*3):t*3,i1=ix?ix.getX(t*3+1):t*3+1,i2=ix?ix.getX(t*3+2):t*3+2;
const ax=p.getX(i0),ay=p.getY(i0),az=p.getZ(i0),bx=p.getX(i1),by=p.getY(i1),bz=p.getZ(i1),cx=p.getX(i2),cy=p.getY(i2),cz=p.getZ(i2);
vol+=(ax*(by*cz-bz*cy)-ay*(bx*cz-bz*cx)+az*(bx*cy-by*cx))/6}
return{tri:Math.round(n),x:b.max.x-b.min.x,y:b.max.z-b.min.z,z:b.max.y-b.min.y,vol:Math.abs(vol)/1000}}
const anSnap=()=>{const q=app.activeAnalysis;if(!q)return null;return{open:q.boundaryEdgesCount,nm:q.nonManifoldEdgesCount,water:q.isWatertight,parts:q.shellCount,area:q.surfaceAreaCm2,fresh:app.analyzedGeometry===geo()||app.analyzedIsOriginal}}
const f1=(v,d=2)=>Number(v).toLocaleString(a.currentLang==="de"?"de-DE":"en-US",{minimumFractionDigits:d,maximumFractionDigits:d});
const dim=s=>f1(s.x,1)+" × "+f1(s.y,1)+" × "+f1(s.z,1)+" mm";
function reset(){entries.length=0;pending.length=0;exportsLog=[];fileName=app.currentFileName||"";const g=geo();lastSig=sigOf(g);last=base=g?stats(g):null;baseAn=null;setTimeout(()=>{baseAn=baseAn||anSnap()},1800);updateBtn()}
function intent(key,detail){const now=Date.now();if(pending.length&&now-pending[0].t>2500)pending.length=0;pending.push({key,detail,t:now})}
const dom=id=>document.getElementById(id);
const opts=()=>["optCloseHoles","optFixNormals","optWeldVerts"].filter(i=>dom(i)?.checked).map(i=>{const l=dom(i).closest("label");return(l?l.textContent:i).trim()}).join(", ");
const wraps={
runAutoRepair:()=>["rpsAuto",opts()],
runFix:()=>["rpsFix",""],
runDropToBed:()=>["rpsDrop",""],
runCenterOnBed:()=>["rpsCenter",""],
runRotate:(ax)=>["rpsRotate",tt("rpAxis")+": "+String(ax).toUpperCase()],
runMirror:(ax)=>["rpsMirror",tt("rpAxis")+": "+String(ax).toUpperCase()],
runMirrorUndo:()=>["rpsMirrorUndo",""],
 runMirrorCopy:(ax)=>["rpsMirrorCopy",tt("rpAxis")+": "+String(ax).toUpperCase()+", "+tt("rpGap")+": "+String(dom("hudMirrorGap")?.value||"0")+" mm"],
runTransform:(fn,msg)=>["rpsTransform",typeof msg==="string"?msg:""],
applyScale:(f,t)=>["rpsScale",tt("rpFactor")+": "+f1(f,4)+(t?" ("+t+")":"")],
applyAxisScale:(x,y,z)=>["rpsAxisScale",tt("rpFactor")+" X "+f1(x,4)+", Y "+f1(y,4)+", Z "+f1(z,4)],
resetScale:()=>["rpsResetScale",""],
runDecimation:()=>["rpsDecimate",tt("rpRatio")+": "+(dom("decimateRatio")?dom("decimateRatio").value:"")+" %"],
runSmoothing:()=>["rpsSmooth",""],
runWeldShells:()=>["rpsWeld",""],
runUnionShells:()=>["rpsUnion",""],
runRepairShells:()=>["rpsShellRepair",""],
runDeleteSelectedShells:()=>["rpsDelShell",""],
runRemoveSplinters:()=>["rpsSplinters",""],
applyPockets:()=>["rpsPockets",""],
applyHoleContours:()=>["rpsHoleContours",""],
undoFix:()=>["rpsUndoFix",""],
undoPartEdit:()=>["rpsUndoPart",""],
partOp:()=>["rpsPartOp",""]};
for(const k of Object.keys(wraps)){const o=app[k];if(typeof o!=="function")continue;app[k]=function(...args){try{const r=wraps[k](...args);intent(r[0],r[1])}catch(e){}return o.apply(this,args)}}
const eo=app.exportModel;if(typeof eo==="function")app.exportModel=function(fmt){try{if(dirtyAt)record();exportsLog.push({t:new Date(),fmt:String(fmt)});entries.push({t:new Date(),key:"rpsExport",detail:tt("rpFormat")+": "+String(fmt),exp:true})}catch(e){}return eo.apply(this,arguments)};
window.addEventListener("meshdoc:edit",e=>{const d=e.detail||{};if(d.on&&d.kind==="drill")pending.length=0;if(d.on)intent(d.kind==="walls"?"rpsWalls":d.kind==="hollow"?"rpsHollow":d.kind==="drill"?"rpsDrill":"rpsChange","")});
window.addEventListener("meshdoc:model-loaded",reset);
function record(){const g=geo();if(!g||!last)return;const s=stats(g),it=pending.length?pending[0]:null;pending.length=0;
const e={t:new Date(),key:it?it.key:"rpsChange",detail:it?it.detail:"",before:last,after:s};
const same=s.tri===last.tri&&Math.abs(s.x-last.x)<1e-4&&Math.abs(s.y-last.y)<1e-4&&Math.abs(s.z-last.z)<1e-4&&Math.abs(s.vol-last.vol)<1e-6;
if(!(same&&!it))entries.push(e);last=s;updateBtn()}
let hadGeo=null;setInterval(()=>{if(document.hidden)return;const g=geo();if(!!g!==hadGeo){hadGeo=!!g;updateBtn()}if(!g||!last)return;const sg=sigOf(g);
if(sg!==lastSig){lastSig=sg;dirtyAt=Date.now();return}
if(dirtyAt&&Date.now()-dirtyAt>=700){dirtyAt=0;try{record()}catch(e){}}},400);
const btn=dom("btnReportPdf");
function updateBtn(){document.querySelectorAll("#btnReportPdf,#rbReport,[data-click=\"btnReportPdf\"]").forEach(b=>{b.disabled=!geo()})}
function snapshot(){const v=app.viewer;let dark=false,sv=null;try{dark=!!v.scene.background&&v.scene.background.getHex()===658708}catch(e){}
try{if(dark&&v.setTheme){const m=v.materials||{};sv=["original","repaired"].map(k=>m[k]?[k,m[k].color.getHex()]:null).filter(Boolean);v.setTheme("light");sv.forEach(([k,h])=>{m[k].color.setHex(h);m[k].needsUpdate=true})}
const r=v.renderer,c=r.domElement;r.render(v.scene,v.camera);const u=c.toDataURL("image/jpeg",.82),bin=atob(u.split(",")[1]),arr=new Uint8Array(bin.length);for(let i=0;i<bin.length;i++)arr[i]=bin.charCodeAt(i);if(arr.length<4000)return null;return{data:arr,w:c.width,h:c.height}}catch(e){return null}
finally{if(dark&&v.setTheme){try{const m=v.materials||{},keep=sv||[];v.setTheme("dark");keep.forEach(([k,h])=>{m[k]&&(m[k].color.setHex(h),m[k].needsUpdate=true)});v.requestRender&&v.requestRender()}catch(e){}}}}
function build(){
const g=geo();if(!g)return null;if(pending.length||dirtyAt){try{record()}catch(e){}}
const now=stats(g),an=anSnap(),pdf=new Pdf(),W=pdf.W-2*pdf.mx;
const D=new Date(),ds=D.toLocaleDateString(a.currentLang==="de"?"de-DE":"en-GB")+" "+D.toLocaleTimeString(a.currentLang==="de"?"de-DE":"en-GB");
const chg=(x,y)=>x!==y?" *":"",yn=v=>v==null?"-":v?tt("rpYes"):tt("rpNo"),nc=tt("rpNotChecked"),A0=baseAn,A1=an;
const rows=[[tt("rpTris"),f1(base.tri,0),f1(now.tri,0)+chg(base.tri,now.tri)],[tt("rpSize"),dim(base),dim(now)+(dim(base)!==dim(now)?" *":"")],[tt("rpVol"),f1(base.vol,2)+" cm³",f1(now.vol,2)+" cm³"+(Math.abs(base.vol-now.vol)>.005?" *":"")]];
if(A0||A1){const fr=A1&&!A1.fresh;
rows.push([tt("rpOpen"),A0?f1(A0.open,0):"-",A1?(fr?nc:f1(A1.open,0)):"-"],[tt("rpNM"),A0?f1(A0.nm,0):"-",A1?(fr?nc:f1(A1.nm,0)):"-"],[tt("rpWater"),A0?yn(A0.water):"-",A1?(fr?nc:yn(A1.water)):"-"],[tt("rpParts"),A0?f1(A0.parts,0):"-",A1?(fr?nc:f1(A1.parts,0)):"-"])}
const stepLines=e=>{const lines=[];if(e.detail)lines.push(e.detail);
if(e.before&&e.after){const b=e.before,c=e.after;
if(b.tri!==c.tri)lines.push(tt("rpTris")+": "+f1(b.tri,0)+" -> "+f1(c.tri,0));
if(dim(b)!==dim(c))lines.push(tt("rpSize")+": "+dim(b)+" -> "+dim(c));
if(Math.abs(b.vol-c.vol)>.005)lines.push(tt("rpVol")+": "+f1(b.vol,2)+" -> "+f1(c.vol,2)+" cm³")}
return lines},tmS=e=>e.t.toLocaleTimeString(a.currentLang==="de"?"de-DE":"en-GB"),GREY=[.45,.48,.55];
const fileL=tt("rpFile")+": "+(fileName||app.currentFileName||"-"),dateL=tt("rpCreated")+": "+ds;
{
const TEAL=[0,.52,.48],INK=[.06,.09,.16];
pdf.rect(0,pdf.H-12,pdf.W,12,TEAL);pdf.y=pdf.H-46;
pdf.text("MeshDoc",pdf.mx,pdf.y,9,true,TEAL);pdf.y-=28;pdf.text(tt("rpTitle"),pdf.mx,pdf.y,26,true,INK);pdf.y-=22;
pdf.text(fileL,pdf.mx,pdf.y,9.5,false);pdf.text(dateL,pdf.W-pdf.mx-wOf(dateL,false,9.5),pdf.y,9.5,false,GREY);pdf.y-=26;
const cw=(W-3*8)/4,ch=66,top=pdf.y,kp=[[rows[0],0],[rows[1],1],[rows[2],2],[null,3]];
pdf.room(ch+10);
kp.forEach(([q,k],ix)=>{const x=pdf.mx+ix*(cw+8);pdf.rect(x,top-ch,cw,ch,[.94,.97,.96]);pdf.rect(x,top-3,cw,3,TEAL);
let lab,cur,bef;if(q){lab=q[0];cur=q[2].replace(" *","");bef=q[1]}else{lab=tt("rpWater");cur=A1?(A1.fresh?yn(A1.water):nc):"-";bef=A0?yn(A0.water):"-"}
pdf.text(lab,x+8,top-17,8,false,GREY);let sz=14;while(sz>8&&wOf(cur,true,sz)>cw-14)sz-=.5;pdf.text(cur,x+8,top-38,sz,true,INK);
const bl=tt("rpStart")+": "+bef;let bs=8;while(bs>6&&wOf(bl,false,bs)>cw-14)bs-=.5;pdf.text(bl,x+8,top-55,bs,false,GREY)});
pdf.y=top-ch-18;
pdf.para(tt("rpSummary"),{size:11,bold:true,gap:4});
rows.slice(3).forEach(q=>{if(q[0]===tt("rpWater"))return;pdf.room(16);pdf.y-=16;pdf.text(q[0],pdf.mx,pdf.y+4,9.5,false);const v=q[1]+"  ->  "+q[2].replace(" *","");pdf.text(v,pdf.W-pdf.mx-wOf(v,true,9.5),pdf.y+4,9.5,true);pdf.line(pdf.mx,pdf.y,pdf.W-pdf.mx,pdf.y,[.88,.9,.92],.4)});
pdf.y-=8;pdf.para("* "+tt("rpChanged"),{size:8,color:GREY,gap:12});
pdf.para(tt("rpSteps"),{size:11,bold:true,gap:8});
if(!entries.length)pdf.para(tt("rpNone"),{size:10});
const lx=pdf.mx+58;
entries.forEach((e,i)=>{const lines=[];for(const l of stepLines(e))for(const w of wrap(l,false,9.5,W-84))lines.push(w);
const h=22+lines.length*13;pdf.room(h+4);const top2=pdf.y;
if(i<entries.length-1)pdf.line(lx+3,top2-7,lx+3,top2-h-4,[.78,.86,.85],1.2);
pdf.rect(lx,top2-13,7,7,TEAL);
pdf.text(tmS(e),pdf.mx,top2-12,8.5,false,GREY);pdf.text(tt(e.key),lx+18,top2-12,10.5,true,INK);
lines.forEach((w,k)=>pdf.text(w,lx+18,top2-27-k*13,9.5,false,[.3,.33,.4]));
pdf.y=top2-h-6});
}
const sn=snapshot();
if(sn){pdf.y-=8;pdf.room(300);pdf.para(tt("rpView"),{size:13,bold:true,gap:4});pdf.image(sn.data,sn.w,sn.h,W,260)}
pdf.y-=6;pdf.para(tt("rpNote"),{size:8,color:[.45,.48,.55]});
return pdf.build((i,n)=>"MeshDoc · "+tt("rpTitle")+" · "+tt("rpPage")+" "+i+"/"+n)}
function make(){const blob=build();if(!blob){app.showToast?.(tt("rpToastNone"),"error");return}
const nm=(app.currentFileRawName||"model")+"_"+tt("rpFileSuffix")+".pdf",u=URL.createObjectURL(blob),an=document.createElement("a");an.href=u;an.download=nm;document.body.appendChild(an);an.click();an.remove();setTimeout(()=>URL.revokeObjectURL(u),4000);app.showToast?.(tt("rpToast"),"success")}
document.querySelectorAll("#btnReportPdf,#rbReport").forEach(b=>b.addEventListener("click",make));
updateBtn();
if(geo())reset();
app.report={entries,make,build,reset,state:()=>({n:entries.length,base,last,pending:pending.length})};
}
