import{I18n as a}from"./i18n.js?v=2.0.103";
const $=id=>document.getElementById(id);
const MAT={pla:.4,petg:.6,abs:1.1,asa:.6,pcabs:.6,pa:1.4,hips:.5,pp:2};
const MIN=-5,MAX=10;
const AX=[["shrinkX",0],["shrinkY",2],["shrinkZ",1]];
const fmt=(v,d=2)=>v.toFixed(d).replace(".",a.currentLang==="en"?".":",");
const sgn=(v,d=2)=>(v>0?"+":"")+fmt(v,d);
function initShrink(app){
if(!document.getElementById("shrinkCss")){const l=document.createElement("link");l.id="shrinkCss";l.rel="stylesheet";l.href=new URL("../css/shrink.css?v=3",import.meta.url).href;document.head.append(l)}
const sel=$("shrinkMat"),prev=$("shrinkPrev"),res=$("shrinkResult"),bA=$("btnShrinkApply"),bR=$("btnShrinkReset");
if(!sel||!prev||!bA||!bR)return;
const inputs=AX.map(([id])=>$(id)),mBox=$("shrinkMeasure"),mS=["X","Y","Z"].map(c=>$("msS"+c)),mI=["X","Y","Z"].map(c=>$("msI"+c));
const geo=()=>app.repairedGeometry||app.originalGeometry;
const applied=()=>app.shrinkApplied||[1,1,1];
const parse=el=>{const s=el.value.trim().replace(",",".");return s===""?0:(/^-?(\d+\.?\d*|\.\d+)$/.test(s)?Number(s):NaN)};
const read=()=>{const p=inputs.map(parse);return p.some(v=>!Number.isFinite(v)||v<MIN||v>MAX)?null:p};
const target=p=>{const t=[1,1,1];AX.forEach(([,k],i)=>{t[k]=1/(1-p[i]/100)});return t};
const dims=g=>{if(!g.boundingBox)g.computeBoundingBox();const b=g.boundingBox;return[b.max.x-b.min.x,b.max.y-b.min.y,b.max.z-b.min.z]};
const active=()=>applied().some(v=>Math.abs(v-1)>1e-9);
function setPrev(rows){prev.textContent="";rows.forEach(r=>{const d=document.createElement("div");d.className="shrink-row";const b=document.createElement("b");b.textContent=r[0];const s=document.createElement("span");s.textContent=r[1];d.append(b,s);prev.append(d)})}
function refresh(){
const g=geo();
bR.disabled=!active();
if(!g){prev.textContent=a.t("shrinkNoModel");return}
const p=read();
if(!p){prev.textContent=a.t("shrinkRange",{min:fmt(MIN,0),max:fmt(MAX,0)});return}
const t=target(p),A=applied(),d=dims(g),rows=[["",a.t("shrinkPrevHead")]];
AX.forEach(([,k],i)=>{const base=d[k]/A[k];rows.push(["XYZ"[i],fmt(base)+" → "+fmt(base*t[k])])});
setPrev(rows)}
function showActive(){
if(!active()){res.textContent="";return}
const A=applied(),parts=AX.map(([,k],i)=>"XYZ"[i]+" "+sgn((A[k]-1)*100)+" %");
res.textContent=a.t("shrinkActive",{v:parts.join(", ")})}
const reduce=matchMedia("(prefers-reduced-motion: reduce)");
if(mBox){mBox.style.overflow="hidden";mBox.style.maxHeight="0px";mBox.style.opacity="0";mBox.style.pointerEvents="none";mBox.setAttribute("inert","");mBox.setAttribute("aria-hidden","true");mBox.style.transition=reduce.matches?"opacity .2s ease":"max-height .28s ease, opacity .22s ease"}
const showMeasure=on=>{if(!mBox)return;mBox.style.transition=reduce.matches?"opacity .2s ease":"max-height .28s ease, opacity .22s ease";if(on){mBox.removeAttribute("inert");mBox.removeAttribute("aria-hidden");mBox.style.pointerEvents="";mBox.style.maxHeight=(reduce.matches?"none":mBox.scrollHeight+"px");mBox.style.opacity="1";if(!reduce.matches)setTimeout(()=>{sel.value==="measure"&&(mBox.style.maxHeight="none")},320)}else{if(!reduce.matches){mBox.style.maxHeight=mBox.scrollHeight+"px";void mBox.offsetHeight}mBox.style.maxHeight="0px";mBox.style.opacity="0";mBox.style.pointerEvents="none";mBox.setAttribute("inert","");mBox.setAttribute("aria-hidden","true")}};
const num=el=>{const s=el.value.trim().replace(",",".");return/^(\d+\.?\d*|\.\d+)$/.test(s)?Number(s):NaN};
function fromMeasure(){inputs.forEach((f,i)=>{const so=num(mS[i]),is=num(mI[i]);f.value=so>0&&is>0?fmt((1-is/so)*100,2):""});refresh()}
[...mS,...mI].forEach(i=>i&&i.addEventListener("input",fromMeasure));
sel.addEventListener("change",()=>{showMeasure(sel.value==="measure");if(sel.value==="measure"){fromMeasure();return}const v=MAT[sel.value];if(v===undefined)return;inputs.forEach(i=>{i.value=fmt(v,1)});refresh()});
inputs.forEach(i=>i.addEventListener("input",()=>{if(sel.value!=="custom"&&sel.value!=="measure"){sel.value="custom"}refresh()}));
bA.addEventListener("click",()=>{
if(!geo()){res.textContent=a.t("shrinkNoModel");return}
const p=read();
if(!p){res.textContent=a.t("shrinkRange",{min:fmt(MIN,0),max:fmt(MAX,0)});return}
const t=target(p),A=applied(),dl=t.map((v,k)=>v/A[k]);
if(dl.every(v=>Math.abs(v-1)<1e-9)){res.textContent=a.t(active()?"shrinkSame":"shrinkNone");return}
app.applyAxisScale(dl[0],dl[1],dl[2]);
refresh();showActive();
app.showToast?.(a.t("shrinkToast"),"success")});
bR.addEventListener("click",()=>{
if(!active())return;
const A=applied();
app.applyAxisScale(1/A[0],1/A[1],1/A[2]);
app.shrinkApplied=[1,1,1];
inputs.forEach(i=>{i.value=""});[...mS,...mI].forEach(i=>{i&&(i.value="")});showMeasure(!1);sel.selectedIndex=0;
refresh();showActive();
app.showToast?.(a.t("shrinkResetToast"),"info")});
window.addEventListener("meshdoc:model-loaded",()=>{inputs.forEach(i=>{i.value=""});[...mS,...mI].forEach(i=>{i&&(i.value="")});showMeasure(!1);sel.selectedIndex=0;res.textContent="";setTimeout(refresh,0)});
window.addEventListener("meshdoc:rescaled",()=>setTimeout(()=>{refresh();showActive()},0));
window.addEventListener("meshdoc:tool",e=>{e.detail?.tool==="shrink"&&refresh()});
window.addEventListener("languagechange",()=>{refresh();showActive()});
refresh()}
export{initShrink};
