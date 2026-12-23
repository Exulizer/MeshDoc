import{I18n as L}from"./i18n.js?v=2.0.103";
const root=document.documentElement;
const ORDER=["light","dark","braun"];
const NAME={light:"themeNameLight",dark:"themeNameDark",braun:"themeNameBraun"};
const BRAUN_BG=0x1f1611;
const current=()=>(ORDER.includes(root.dataset.theme)?root.dataset.theme:"dark");
const toggles=()=>document.querySelectorAll("#btnThemeToggle, .theme-toggle-btn");
const ICONS={
light:["M192,144a64.33,64.33,0,0,1-2,16H66a64,64,0,1,1,126-16Z","M240,152H199.55a73.54,73.54,0,0,0,.45-8,72,72,0,0,0-144,0,73.54,73.54,0,0,0,.45,8H16a8,8,0,0,0,0,16H240a8,8,0,0,0,0-16ZM72,144a56,56,0,1,1,111.41,8H72.59A56.13,56.13,0,0,1,72,144Zm144,56a8,8,0,0,1-8,8H48a8,8,0,0,1,0-16H208A8,8,0,0,1,216,200ZM72.84,43.58a8,8,0,0,1,14.32-7.16l8,16a8,8,0,0,1-14.32,7.16Zm-56,48.84a8,8,0,0,1,10.74-3.57l16,8a8,8,0,0,1-7.16,14.31l-16-8A8,8,0,0,1,16.84,92.42Zm192,15.16a8,8,0,0,1,3.58-10.73l16-8a8,8,0,1,1,7.16,14.31l-16,8a8,8,0,0,1-10.74-3.58Zm-48-55.16,8-16a8,8,0,0,1,14.32,7.16l-8,16a8,8,0,1,1-14.32-7.16Z"],
dark:["M210.69,158.18A88,88,0,1,1,97.82,45.31,96.08,96.08,0,0,0,192,160,96.78,96.78,0,0,0,210.69,158.18Z","M240,96a8,8,0,0,1-8,8H216v16a8,8,0,0,1-16,0V104H184a8,8,0,0,1,0-16h16V72a8,8,0,0,1,16,0V88h16A8,8,0,0,1,240,96ZM144,56h8v8a8,8,0,0,0,16,0V56h8a8,8,0,0,0,0-16h-8V32a8,8,0,0,0-16,0v8h-8a8,8,0,0,0,0,16Zm72.77,97a8,8,0,0,1,1.43,8A96,96,0,1,1,95.07,37.8a8,8,0,0,1,10.6,9.06A88.07,88.07,0,0,0,209.14,150.33,8,8,0,0,1,216.77,153Zm-19.39,14.88c-1.79.09-3.59.14-5.38.14A104.11,104.11,0,0,1,88,64c0-1.79,0-3.59.14-5.38A80,80,0,1,0,197.38,167.86Z"],
braun:["M232,56V200H160a32,32,0,0,0-32,32,32,32,0,0,0-32-32H24V56H96a32,32,0,0,1,32,32,32,32,0,0,1,32-32Z","M232,48H160a40,40,0,0,0-32,16A40,40,0,0,0,96,48H24a8,8,0,0,0-8,8V200a8,8,0,0,0,8,8H96a24,24,0,0,1,24,24,8,8,0,0,0,16,0,24,24,0,0,1,24-24h72a8,8,0,0,0,8-8V56A8,8,0,0,0,232,48ZM96,192H32V64H96a24,24,0,0,1,24,24V200A39.81,39.81,0,0,0,96,192Zm128,0H160a39.81,39.81,0,0,0-24,8V88a24,24,0,0,1,24-24h64Z"]
};
const SVGNS="http://www.w3.org/2000/svg";
function iconEl(k){
const s=document.createElementNS(SVGNS,"svg");
s.setAttribute("viewBox","0 0 256 256");
s.setAttribute("aria-hidden","true");
s.setAttribute("fill","currentColor");
ICONS[k].forEach((d,i)=>{
const p=document.createElementNS(SVGNS,"path");
p.setAttribute("d",d);
if(i===0)p.setAttribute("opacity",".5");
s.append(p);
});
return s;
}
const LOOK={
light:{bg:"#e9edf3",ink:"#101923",acc:"#0a6b49"},
dark:{bg:"#27344a",ink:"#f1f5fa",acc:"#4ccb97"},
braun:{bg:"#5a463a",ink:"#f7eddf",acc:"#98d68b"},
};
function labelButtons(){
const cur=current(),name=L.t(NAME[cur]);
toggles().forEach((b)=>{
b.setAttribute("aria-label",`${L.t("themeCycleAria")} ${name}`);
b.setAttribute("title",`${L.t("themeCycleAria")} ${name}`);
b.setAttribute("aria-haspopup","menu");
b.setAttribute("aria-expanded",menu&&menu.dataset.open!==undefined&&menu._for===b?"true":"false");
b.querySelectorAll(".icon-sun, .icon-moon, .icon-braun, .rb-ti").forEach((x)=>x.remove());
const ti=document.createElement("span");
ti.className="rb-ti";
ti.append(iconEl(cur));
b.prepend(ti);
let n=b.querySelector(".theme-name");
if(!n){
n=document.createElement("span");
n.className="theme-name";
n.setAttribute("aria-hidden","true");
b.append(n);
}
n.textContent=name;
if(!b.querySelector(".rb-tri")){
const t=document.createElement("i");
t.className="rb-tri";
t.setAttribute("aria-hidden","true");
b.append(t);
}
});
if(menu){
menu.querySelectorAll(".rb-opt").forEach((o)=>{
o.setAttribute("aria-checked",String(o.dataset.theme===cur));
o.querySelector(".rb-opt-n").textContent=L.t(NAME[o.dataset.theme]);
});
}
}
let menu=null;
function buildMenu(){
menu=document.createElement("div");
menu.id="rbThemeMenu";
menu.setAttribute("role","menu");
menu.setAttribute("aria-label",L.t("ariaThemeToggle"));
ORDER.forEach((k)=>{
const o=document.createElement("button");
o.type="button";
o.className="rb-opt";
o.dataset.theme=k;
o.setAttribute("role","menuitemradio");
o.style.setProperty("--o-bg",LOOK[k].bg);
o.style.setProperty("--o-ink",LOOK[k].ink);
o.style.setProperty("--o-acc",LOOK[k].acc);
const t=document.createElement("span");
t.className="rb-opt-n";
o.append(iconEl(k),t);
o.addEventListener("click",()=>{choose(k);closeMenu(true);});
menu.append(o);
});
menu.addEventListener("keydown",(e)=>{
const items=[...menu.querySelectorAll(".rb-opt")],i=items.indexOf(document.activeElement);
if(e.key==="ArrowDown"){e.preventDefault();items[(i+1)%items.length].focus();}
else if(e.key==="ArrowUp"){e.preventDefault();items[(i-1+items.length)%items.length].focus();}
else if(e.key==="Home"){e.preventDefault();items[0].focus();}
else if(e.key==="End"){e.preventDefault();items[items.length-1].focus();}
else if(e.key==="Tab")closeMenu(false);
});
document.body.append(menu);
}
function placeMenu(b){
const r=b.getBoundingClientRect();
menu.style.top=Math.round(r.bottom+8)+"px";
menu.style.right=Math.max(8,Math.round(innerWidth-r.right))+"px";
}
function openMenu(b){
if(!menu)buildMenu();
menu._for=b;
labelButtons();
placeMenu(b);
menu.dataset.open="";
b.setAttribute("aria-expanded","true");
menu.querySelector('.rb-opt[aria-checked="true"]')?.focus({preventScroll:true});
}
function closeMenu(refocus){
if(!menu||menu.dataset.open===undefined)return;
const b=menu._for;
delete menu.dataset.open;
b?.setAttribute("aria-expanded","false");
if(refocus)b?.focus({preventScroll:true});
}
const WARM={3718648:0xec9444,2240326:0x5a4739,1185828:0x2a1f19};
function tintBed(v){
v.bedGrid?.traverse?.((o)=>{
const list=Array.isArray(o.material)?o.material:o.material?[o.material]:[];
list.forEach((m)=>{
const w=m.color&&WARM[m.color.getHex()];
if(w!==undefined)m.color.setHex(w);
const gu=m.userData&&m.userData.gu;
if(gu){gu.uMin.value.setHex(0x5a4739);gu.uMid.value.setHex(0xec9444);gu.uEdge.value.setHex(0xec9444);}
});
const col=o.geometry?.attributes?.color;
const C=list[0]?.color?.constructor;
if(!col||!C||o._ribbonTinted)return;
const pairs=[[3718648,0xec9444],[2240326,0x5a4739]].map(([a,b])=>[new C(a),new C(b)]);
for(let i=0;i<col.count;i++){
const r=col.getX(i),g=col.getY(i),b=col.getZ(i);
for(const[from,to]of pairs){
if(Math.abs(from.r-r)+Math.abs(from.g-g)+Math.abs(from.b-b)<0.01){col.setXYZ(i,to.r,to.g,to.b);break;}
}
}
col.needsUpdate=true;
o._ribbonTinted=true;
});
}
function tintLabel(v){
const d=v.bedDims;
v.bedGrid?.traverse?.((o)=>{
const map=o.material?.map,cv=map?.image;
if(!d||!cv?.getContext||o._ribbonLabel)return;
const g=cv.getContext("2d");
g.clearRect(0,0,cv.width,cv.height);
g.textBaseline="alphabetic";
g.fillStyle="rgba(236,148,68,0.55)";
g.font="700 150px Inter, system-ui, sans-serif";
g.fillText("MeshDoc",8,150);
g.fillStyle="rgba(236,148,68,0.4)";
g.font="500 56px Inter, system-ui, sans-serif";
g.fillText(`${Math.round(d.x)} \u00D7 ${Math.round(d.z)} mm  \u00B7  meshdoc.de`,14,232);
map.needsUpdate=true;
o._ribbonLabel=true;
});
}
function hook(v){
if(v._ribbonHooked||!v.setupBuildBed)return;
v._ribbonHooked=true;
const orig=v.setupBuildBed.bind(v);
v.setupBuildBed=(...a)=>{
orig(...a);
if(current()==="braun"){tintBed(v);tintLabel(v);}
};
}
function tintViewer(){
const v=window.meshApp?.viewer;
if(!v)return;
hook(v);
if(current()!=="braun")return;
v.scene?.background?.set?.(BRAUN_BG);
v.renderer?.setClearColor?.(BRAUN_BG,1);
if(v.renderer?.domElement)v.renderer.domElement.style.background="#1f1611";
const m=v.materials;
if(m?.original){m.original.color.setHex(0xe9a35f);m.original.needsUpdate=true;}
if(m?.repaired){m.repaired.color.setHex(0x8fd8c6);m.repaired.needsUpdate=true;}
tintBed(v);
tintLabel(v);
v.requestRender?.();
}
function choose(n){
if(window.meshApp?.applyTheme)window.meshApp.applyTheme(n);
else{
root.setAttribute("data-theme",n);
try{localStorage.setItem("mesh3d_theme",n);}catch{}
}
labelButtons();
tintViewer();
}
document.addEventListener(
"click",
(e)=>{
const b=e.target.closest?.("#btnThemeToggle, .theme-toggle-btn");
if(b){
if(e.button!==0)return;
e.preventDefault();
e.stopImmediatePropagation();
if(menu&&menu.dataset.open!==undefined&&menu._for===b)closeMenu(false);
else openMenu(b);
return;
}
if(menu&&menu.dataset.open!==undefined&&!e.target.closest?.("#rbThemeMenu"))closeMenu(false);
},
true
);
window.addEventListener("keydown",(e)=>{
if(e.key==="Escape"&&menu&&menu.dataset.open!==undefined){
e.stopImmediatePropagation();
closeMenu(true);
}
},true);
document.addEventListener("keydown",(e)=>{
const b=e.target.closest?.("#btnThemeToggle, .theme-toggle-btn");
if(b&&e.key==="ArrowDown"){e.preventDefault();openMenu(b);}
},true);
const keepMenu=()=>{
if(!menu||menu.dataset.open===undefined)return;
const r=menu._for.getBoundingClientRect();
if(r.bottom<0||r.top>innerHeight||!r.width)closeMenu(false);else placeMenu(menu._for);
};
addEventListener("resize",keepMenu);
addEventListener("scroll",keepMenu,{passive:true});
new MutationObserver(()=>{
labelButtons();
tintViewer();
}).observe(root,{attributes:true,attributeFilter:["data-theme","lang"]});
let tries=0;
const wait=setInterval(()=>{
tries++;
if(window.meshApp?.viewer||tries>80){
clearInterval(wait);
labelButtons();
tintViewer();
}
},250);
labelButtons();
const DESK=matchMedia("(min-width: 1201px)");
const $=(id)=>document.getElementById(id);
const grid=()=>document.querySelector(".dashboard-grid");
function setDd(open,anchor){
if(open){
const g=grid();
const a=anchor||$("toolRow")?.querySelector(".tool-tile.active");
if(g&&a){
const gr=g.getBoundingClientRect();
const left=a.getBoundingClientRect().left-gr.left;
g.style.setProperty("--dd-left",Math.max(12,Math.min(left,gr.width-362))+"px");
}
root.dataset.dd="open";
if(root.dataset.left==="open")setLeft(false,undefined,true);
}else root.dataset.dd="";
}
function leftTitle(v){
const h=$("upload-heading");
if(!h)return;
let t=$("rbLeftTitle");
if(v==="find"&&!t){
t=document.createElement("span");
t.id="rbLeftTitle";t.setAttribute("data-i18n","fileFindings");t.textContent=L.t("fileFindings");
h.append(t);
}else if(v!=="find"&&t)t.remove();
}
function setLeft(open,view,noReopen){
root.dataset.left=open?"open":"";
if(open&&root.dataset.dd==="open")root.dataset.dd="";
if(!open&&!noReopen&&root.dataset.tools==="split"&&root.dataset.model!=="none"&&DESK.matches)setTimeout(()=>{if(root.dataset.left!=="open")setDd(true);},0);
if(open)root.dataset.leftview=view||"file";
const v=open?root.dataset.leftview:"";
leftTitle(v);
$("rbFind")?.setAttribute("aria-pressed",String(v==="find"));
$("rbOpen")?.setAttribute("aria-pressed",String(v==="file"));
}
function initDesktop(){
const row=$("toolRow"),tools=$("tools-section");
if(!row||!tools)return;
let was=null;
row.addEventListener("click",(e)=>{
const b=e.target.closest("[data-tool],[data-step]");
was=b?{active:b.classList.contains("active"),open:root.dataset.dd==="open"}:null;
},true);
row.addEventListener("click",(e)=>{
const b=e.target.closest("[data-tool],[data-step]");
if(!b||!was||!DESK.matches)return;
if(b.dataset.step&&b.getAttribute("aria-disabled")==="true")return;
setDd(!(was.active&&was.open),b);
});
const own=(id,fn)=>$(id)?.addEventListener("click",(e)=>{e.stopPropagation();fn();});
own("rbOpen",()=>{
if(!DESK.matches){$("fileInput")?.click();return;}
setLeft(!(root.dataset.left==="open"&&root.dataset.leftview==="file"),"file");
});
own("rbFind",()=>setLeft(!(root.dataset.left==="open"&&root.dataset.leftview==="find"),"find"));
own("rbExport",()=>{
if(root.dataset.tools!=="repair")document.getElementById("modeTabRepair")?.click();
setTimeout(()=>{
row.querySelector('[data-tool="repair"]')?.click();
setDd(true,$("rbExport"));
setTimeout(()=>$("btnExportBinarySTL")?.scrollIntoView({block:"nearest"}),150);
},120);
});
const hd=tools.querySelector(".bento-header");
if(hd&&!$("rbDdClose")){
const x=document.createElement("button");
x.type="button";x.id="rbDdClose";x.className="rb-close";
x.setAttribute("aria-label",L.t("closePanel"));
x.innerHTML='<svg viewBox="0 0 256 256" aria-hidden="true"><use href="#p-close"/></svg>';
x.addEventListener("click",()=>setDd(false));
tools.prepend(x);
}
document.addEventListener("keydown",(e)=>{
if(e.key!=="Escape"||!DESK.matches)return;
if(document.querySelector("dialog[open]"))return;
if(root.dataset.left==="open"&&root.dataset.model!=="none")setLeft(false);
else if(root.dataset.dd==="open"){setDd(false);$("toolRow")?.querySelector(".tool-tile.active")?.focus();}
});
let down=null;
const vw=$("viewportWrapper");
vw?.addEventListener("pointerdown",(e)=>{down=[e.clientX,e.clientY];},true);
vw?.addEventListener("click",(e)=>{
if(!DESK.matches||!e.target.closest("canvas"))return;
if(down&&Math.hypot(e.clientX-down[0],e.clientY-down[1])>5)return;
if(root.dataset.left==="open"&&root.dataset.model!=="none")setLeft(false);
if(root.dataset.tools!=="split")setDd(false);
});
const lf=document.querySelector(".left-sidebar");
if(lf&&!$("rbLeftClose")){
const x=document.createElement("button");
x.type="button";x.id="rbLeftClose";x.className="rb-close";
x.setAttribute("aria-label",L.t("closePanel"));
x.innerHTML='<svg viewBox="0 0 256 256" aria-hidden="true"><use href="#p-close"/></svg>';
x.addEventListener("click",()=>setLeft(false));
lf.prepend(x);
}
const closeAfterLoad=()=>setTimeout(()=>{if(DESK.matches)setLeft(false);},400);
$("fileInput")?.addEventListener("change",closeAfterLoad);
$("sampleModelSelect")?.addEventListener("change",(e)=>{if(e.target.value)closeAfterLoad();});
$("dropzone")?.addEventListener("drop",closeAfterLoad);
const tabsNav=$("modeTabs");
if(tabsNav&&!$("rbBandToggle")){
const t=document.createElement("button");
t.type="button";t.id="rbBandToggle";t.className="rb-band-toggle";
t.setAttribute("aria-controls","toolRow");
t.innerHTML='<svg viewBox="0 0 256 256" aria-hidden="true"><path d="M213.66 165.66a8 8 0 0 1-11.32 0L128 91.31l-74.34 74.35a8 8 0 0 1-11.32-11.32l80-80a8 8 0 0 1 11.32 0l80 80a8 8 0 0 1 0 11.32Z"/></svg>';
tabsNav.append(t);
const follow=()=>{const t0=performance.now();const f=()=>{window.dispatchEvent(new Event("resize"));if(performance.now()-t0<320)requestAnimationFrame(f);};requestAnimationFrame(f);};
const setBand=(off,keep)=>{
root.dataset.band=off?"off":"";
t.setAttribute("aria-expanded",String(!off));
const label=L.t(off?"bandShow":"bandHide");
t.setAttribute("aria-label",label);t.title=label;
if(off)setDd(false);document.querySelectorAll("#toolRow .tool-tile").forEach(b=>{const sp=b.querySelector(".tl-t > span")||b.querySelector("span:not(.rb-num):not(.tl-n)");if(!sp)return;if(off){if(!b.title){b.title=sp.textContent.trim();b.dataset.bt="1"}if(!b.dataset.al){b.dataset.al="1";b.setAttribute("aria-label",sp.textContent.trim())}}else if(b.dataset.bt){b.removeAttribute("title");delete b.dataset.bt}});
if(!keep){try{localStorage.setItem("meshdoc_band",off?"off":"on");}catch(e){}}
follow();
};
t.addEventListener("click",()=>setBand(root.dataset.band!=="off"));document.addEventListener("pointerover",(e)=>{if(root.dataset.band!=="off")return;const b=e.target.closest?.("#toolRow .tool-tile");if(!b||b.title)return;const sp=b.querySelector(".tl-t > span")||b.querySelector("span:not(.rb-num):not(.tl-n)");if(sp&&sp.textContent.trim()){b.title=sp.textContent.trim();b.dataset.bt="1"}});
let saved=null;try{saved=localStorage.getItem("meshdoc_band");}catch(e){}
setBand(saved==="off",true);
}
let lastTools=root.dataset.tools;
new MutationObserver(()=>{
if(root.dataset.tools===lastTools)return;
lastTools=root.dataset.tools;
if(!DESK.matches)return;
if(lastTools==="split")setDd(true);else setDd(false);
}).observe(root,{attributes:true,attributeFilter:["data-tools"]});
let hadNone=root.dataset.model==="none";
const sync=()=>{
const none=root.dataset.model==="none";
if(none)setLeft(true,"file");else if(hadNone)setLeft(false);
hadNone=none;
};
new MutationObserver(sync).observe(root,{attributes:true,attributeFilter:["data-model"]});
sync();
if(root.dataset.tools==="split")setDd(true);
const card=document.querySelector(".viewer-card");
if(card&&!card.querySelector(".rb-status")){
const st=document.createElement("div");
st.className="rb-status";
st.innerHTML='<span><span data-i18n="statTris">Dreiecke</span> <b id="rbTris">0</b></span><span class="r" data-i18n="statLocal">Alles lokal im Browser</span>';
st.querySelector("[data-i18n=statTris]").textContent=L.t("statTris");
st.querySelector(".r").textContent=L.t("statLocal");
card.append(st);
const m=$("metricTriangles");
if(m){
const up=()=>{$("rbTris").textContent=m.textContent.trim();};
new MutationObserver(up).observe(m,{childList:true,characterData:true,subtree:true});
up();
}
}
}
initDesktop();
{
const row=$("toolRow");
const auto=()=>row?.querySelector('[data-tool="repair"]');
const tiles=()=>[["open",$("rbOpen"),1],["find",$("rbFind"),2],["repair",auto(),3],["export",$("rbExport"),4]];
const CHECK='<svg viewBox="0 0 256 256" aria-hidden="true"><path d="M229.66 77.66l-128 128a8 8 0 0 1-11.32 0l-56-56a8 8 0 0 1 11.32-11.32L96 188.69 218.34 66.34a8 8 0 0 1 11.32 11.32Z"/></svg>';
const name=(t)=>t?.querySelector("span:not(.rb-sr)")?.textContent.trim()||"";
function steps(){
const none=root.dataset.model==="none";
const n=document.querySelectorAll(".issues-container .issue-item.error:not(#issueOverhangs), .issues-container .issue-item.warning:not(#issueOverhangs)").length;
const rb=document.querySelector('.mode-btn[data-mode="repaired"]');
const repaired=!!rb&&!rb.disabled;
let next=none?"open":(repaired||!n)?"export":"repair";
let shapeTile=null;
if(!none&&root.dataset.tools==="shape"){
const act=document.querySelector("#toolRow .tool-group [data-tool].active")?.dataset.tool;
const to=!repaired&&n?"repair":act==="scale"||!act?"hollow":act==="hollow"?"walls":"export";
next=to;
if(to==="hollow"||to==="walls")shapeTile=document.querySelector('#toolRow [data-tool="'+to+'"]');
}
const phoneNext=!none&&root.dataset.tools==="repair"&&repaired&&matchMedia("(max-width: 860px)").matches&&root.dataset.pageMode!=="split";
if(phoneNext)next="shape";
document.querySelectorAll("#toolRow [data-tool][data-next]").forEach((t)=>{if(t!==shapeTile)t.removeAttribute("data-next");});
if(shapeTile)shapeTile.setAttribute("data-next","");
root.dataset.next=next;
for(const[id,t,num]of tiles()){
if(!t)continue;
let num_=t.querySelector(".rb-num");
if(!num_){num_=document.createElement("i");num_.className="rb-num";num_.setAttribute("aria-hidden","true");t.append(num_);}
let sr=t.querySelector(".rb-sr");
if(!sr){sr=document.createElement("span");sr.className="rb-sr";t.append(sr);}
const done=(id==="open"||id==="find")?!none:id==="repair"?repaired:false;
const isNext=id===next;
t.toggleAttribute("data-next",isNext);
t.toggleAttribute("data-done",done&&!isNext);
if(done&&!isNext)num_.innerHTML=CHECK;else num_.textContent=String(num);
sr.textContent=isNext?" ("+L.t("nextSr")+")":done?" ("+L.t("stepDoneSr")+")":"";
}
const chipName=$("rbNextName"),tile=shapeTile||tiles().find((x)=>x[0]===next)?.[1];
if(chipName)chipName.textContent=next==="shape"?L.t("modeTabShape"):name(tile);
}
const card=document.querySelector(".viewer-card");
const left=card?.querySelector(".rb-status > span");
if(left&&!$("rbNext")){
const c=document.createElement("button");
c.type="button";c.id="rbNext";c.className="rb-next";
c.innerHTML='<span class="rb-next-l"></span> <b id="rbNextName"></b>';
c.firstElementChild.textContent=L.t("nextStep");
c.addEventListener("click",()=>{
const next=root.dataset.next;
if(next==="shape")$("modeTabShape")?.click();
else if(next==="open")$("rbOpen")?.click();
else if(next==="export")$("rbExport")?.click();
else if(next==="hollow"||next==="walls")document.querySelector('#toolRow [data-tool="'+next+'"]')?.click();
else{
if(root.dataset.tools!=="repair")document.getElementById("modeTabRepair")?.click();
setTimeout(()=>auto()?.click(),150);
}
});
left.append(c);
}
const rb=document.querySelector('.mode-btn[data-mode="repaired"]');
if(rb)new MutationObserver(steps).observe(rb,{attributes:true,attributeFilter:["disabled"]});
const ic2=document.querySelector(".issues-container");
if(ic2)new MutationObserver(steps).observe(ic2,{subtree:true,attributes:true,attributeFilter:["class"],childList:true});
new MutationObserver(steps).observe(root,{attributes:true,attributeFilter:["data-model","lang","data-tools"]});
const trow=$("toolRow");
if(trow)new MutationObserver(steps).observe(trow,{subtree:true,attributes:true,attributeFilter:["class"]});
document.addEventListener("languagechange",steps);
matchMedia("(max-width: 860px)").addEventListener?.("change",steps);
steps();
setTimeout(steps,800);
}
let shiftNow=0,shiftAnim=0;
const reduceMotion=matchMedia("(prefers-reduced-motion: reduce)");
function wantedShift(){
const cv=document.querySelector("#viewportWrapper canvas");
if(!cv||!DESK.matches)return 0;
const w=cv.clientWidth,cr=cv.getBoundingClientRect();
let l=0,r=w;
const edge=(id)=>document.getElementById(id)?.getBoundingClientRect();
if(root.dataset.left==="open")l=Math.max(l,edge("upload-section").right-cr.left);
if(root.dataset.dd==="open"){
const t=edge("tools-section");
l=Math.max(l,t.right-cr.left);
}
return Math.round((l+r) / 2-w / 2);
}
function setOffset(px){
const v=window.meshApp?.viewer,cv=document.querySelector("#viewportWrapper canvas");
if(!v?.camera||!cv)return;
const w=cv.clientWidth,h=cv.clientHeight;
if(Math.abs(px)<1)v.camera.clearViewOffset();
else v.camera.setViewOffset(w,h,-px,0,w,h);
v.camera.updateProjectionMatrix();
v.requestRender?.();
}
function glideTo(target){
cancelAnimationFrame(shiftAnim);
const from=shiftNow,t0=performance.now(),dur=reduceMotion.matches?1:240;
const step=(t)=>{
const k=Math.min(1,(t-t0) / dur),e=1-Math.pow(1-k,3);
shiftNow=from+(target-from)*e;
setOffset(shiftNow);
if(k<1)shiftAnim=requestAnimationFrame(step);
};
shiftAnim=requestAnimationFrame(step);
}
function syncShift(){setTimeout(()=>glideTo(wantedShift()),30);}
new MutationObserver(syncShift).observe(root,{attributes:true,attributeFilter:["data-dd","data-left","data-tools"]});
window.addEventListener("resize",()=>{setTimeout(()=>{shiftNow=wantedShift();setOffset(shiftNow);},120);});
DESK.addEventListener?.("change",()=>{shiftNow=wantedShift();setOffset(shiftNow);});
window.addEventListener("meshdoc:model-loaded",syncShift);
function countFindings(){
const b=$("rbFind");
if(!b)return;
const n=document.querySelectorAll(".issues-container .issue-item.error:not(#issueOverhangs), .issues-container .issue-item.warning:not(#issueOverhangs)").length;
const none=root.dataset.model==="none";
let badge=b.querySelector(".rb-badge");
if(!n||none){badge?.remove();return;}
if(!badge){badge=document.createElement("em");badge.className="rb-badge";b.append(badge);}
badge.textContent=String(n);
}
const ic=document.querySelector(".issues-container");
if(ic)new MutationObserver(countFindings).observe(ic,{subtree:true,attributes:true,attributeFilter:["class"],childList:true});
new MutationObserver(countFindings).observe(root,{attributes:true,attributeFilter:["data-model"]});
countFindings();
{
const head=document.querySelector(".app-header");
if(head&&"IntersectionObserver"in window){
new IntersectionObserver(([e])=>{root.dataset.head=e.isIntersecting?"in":"out";}).observe(head);
}
}
{
const lg=document.getElementById("colorLegend");
const lgSync=()=>{const a=document.querySelector("#toolRow [data-tool].active")?.dataset.tool||"";root.dataset.lgtool=/^(overhang|walls|shells)$/.test(a)?a:"";};
window.addEventListener("meshdoc:tool",()=>setTimeout(lgSync,0));
window.addEventListener("meshdoc:model-loaded",()=>setTimeout(lgSync,0));
const lgRow=document.getElementById("toolRow");
if(lgRow)new MutationObserver(lgSync).observe(lgRow,{subtree:true,attributes:true,attributeFilter:["class"]});
lgSync();
const fit=()=>{
if(!lg||!lg.open)return;
const ul=[...lg.querySelectorAll("ul")].find((u)=>u.getBoundingClientRect().height>0);
if(!ul)return;
ul.style.maxHeight="none";
const l=ul.getBoundingClientRect(),card=lg.offsetParent?.getBoundingClientRect();
let top=(card?card.top:0)+8;
document.querySelectorAll(".viewer-overlay-top > *, #viewerPlacementHud").forEach((el)=>{
const r=el.getBoundingClientRect(),c=getComputedStyle(el);
if(!r.width||!r.height||c.visibility==="hidden"||c.display==="none")return;
if(r.right>l.left&&r.left<l.right&&r.bottom<l.bottom)top=Math.max(top,r.bottom+8);
});
const free=lg.querySelector("summary").getBoundingClientRect().top-6-top;
ul.style.maxHeight=Math.max(90,Math.floor(free))+"px";
};
lg?.addEventListener("toggle",()=>setTimeout(fit,30));
window.addEventListener("resize",()=>setTimeout(fit,150));
new MutationObserver(()=>setTimeout(fit,250)).observe(root,{attributes:true,attributeFilter:["data-tools","data-left","data-dd","data-page-mode"]});
}
{
const card=document.querySelector(".viewer-card");
const wrap=$("viewportWrapper");
let chip,chipTimer=0;
const nudge=()=>{
if(!card)return;
if(!chip){
chip=document.createElement("div");
chip.className="rb-wheelhint";
chip.setAttribute("role","status");
card.append(chip);
}
chip.textContent=L.t("wheelHint");
chip.classList.add("on");
clearTimeout(chipTimer);
chipTimer=setTimeout(()=>chip.classList.remove("on"),1800);
};
const coarse=matchMedia("(any-pointer: coarse)");
const applyTouch=(v)=>{
if(!coarse.matches||!v?.controls)return;
const cv=v.renderer.domElement;
if(!cv._pz){cv._pz=1;const pd=e=>{e.touches&&e.touches.length>=2&&e.cancelable&&e.preventDefault()};cv.addEventListener("touchstart",pd,{passive:false});cv.addEventListener("touchmove",pd,{passive:false});["gesturestart","gesturechange"].forEach(t=>cv.addEventListener(t,e=>e.preventDefault(),{passive:false}))}
if(root.dataset.tools==="split"){v.controls.touches={ONE:0,TWO:2};cv.style.touchAction="none";delete root.dataset.touchscroll;}
else{v.controls.touches={ONE:null,TWO:3};cv.style.touchAction="none";delete root.dataset.touchscroll;}
if(!cv._sc){cv._sc=1;let y0=0,ly=0,lt=0,vel=0,on=!1,moved=!1,raf=0;
cv.addEventListener("touchstart",e=>{cancelAnimationFrame(raf);if(e.touches.length===1&&root.dataset.tools!=="split"){on=!0;moved=!1;y0=ly=e.touches[0].clientY;lt=performance.now();vel=0}else on=!1},{passive:!0});
cv.addEventListener("touchmove",e=>{if(!on||e.touches.length!==1)return;const y=e.touches[0].clientY;if(!moved&&Math.abs(y-y0)<8)return;const now=performance.now(),dy=y-ly;moved=!0;window.scrollBy(0,-dy);vel=dy/Math.max(1,now-lt);ly=y;lt=now},{passive:!0});
cv.addEventListener("touchend",()=>{if(!on)return;on=!1;if(!moved)return;let q=vel*16;const st=()=>{if(Math.abs(q)<.5)return;window.scrollBy(0,-q);q*=.95;raf=requestAnimationFrame(st)};raf=requestAnimationFrame(st)},{passive:!0});
}
if(wrap&&!wrap._tp){wrap._tp=1;let g=null;
const tt=e=>[...e.touches].filter(q=>wrap.contains(q.target));
const pt=e=>{const [a,b]=tt(e);return{d:Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY)||1,x:(a.clientX+b.clientX)/2,y:(a.clientY+b.clientY)/2}};
const fin=()=>{if(g){g.en&&(v.controls.enabled=!0);g=null}};
wrap.addEventListener("touchstart",e=>{if(tt(e).length===2){const p=pt(e);if(!g){g={en:v.controls.enabled,...p};v.controls.enabled=!1}else{g.d=p.d;g.x=p.x;g.y=p.y}}},{passive:!0});
wrap.addEventListener("touchmove",e=>{if(!g||tt(e).length!==2)return;const p=pt(e),C=v.controls,c=v.camera,t=C.target,h=cv.clientHeight||1,dx=p.x-g.x,dy=p.y-g.y,k=g.d/p.d;g.d=p.d;g.x=p.x;g.y=p.y;
let o=c.position.clone().sub(t),r=Math.max(C.minDistance||0,Math.min(C.maxDistance||1e9,o.length()*k));
if(C.touches&&C.touches.TWO===3){let th=Math.atan2(o.x,o.z),ph=Math.acos(Math.max(-1,Math.min(1,o.y/(o.length()||1))));th-=2*Math.PI*dx/h;ph-=2*Math.PI*dy/h;ph=Math.max(C.minPolarAngle||1e-4,Math.min(C.maxPolarAngle===void 0?Math.PI-1e-4:C.maxPolarAngle,ph));o.set(r*Math.sin(ph)*Math.sin(th),r*Math.cos(ph),r*Math.sin(ph)*Math.cos(th));c.position.copy(t).add(o)}
else{o.setLength(r);c.position.copy(t).add(o);c.updateMatrixWorld();const f=2*r*Math.tan((c.fov||50)*Math.PI/360)/h,e0=c.matrix.elements,mv=[-dx*f*e0[0]+dy*f*e0[4],-dx*f*e0[1]+dy*f*e0[5],-dx*f*e0[2]+dy*f*e0[6]];t.x+=mv[0];t.y+=mv[1];t.z+=mv[2];c.position.x+=mv[0];c.position.y+=mv[1];c.position.z+=mv[2]}
C.update();v.requestRender&&v.requestRender()},{passive:!0});
wrap.addEventListener("touchend",e=>{if(tt(e).length<2)fin()},{passive:!0});wrap.addEventListener("touchcancel",fin,{passive:!0})}
if(wrap&&!wrap._pz2){wrap._pz2=1;const P=new Map();let g=null;
const zoom=k=>{const t=v.controls.target,c=v.camera,dv=c.position.clone().sub(t);let n=dv.length()*k;n=Math.max(v.controls.minDistance||0,Math.min(v.controls.maxDistance||1e9,n));c.position.copy(t).add(dv.setLength(n));v.controls.update();v.requestRender&&v.requestRender()};
wrap.addEventListener("pointerdown",e=>{if(e.pointerType!=="touch")return;P.set(e.pointerId,{x:e.clientX,y:e.clientY,cv:e.target===cv});if(P.size===2){const[a,b]=[...P.values()];if(!1){g={d:Math.hypot(a.x-b.x,a.y-b.y),en:v.controls.enabled};v.controls.enabled=!1}}},!0);
wrap.addEventListener("pointermove",e=>{const p=P.get(e.pointerId);if(!p)return;p.x=e.clientX;p.y=e.clientY;if(g&&P.size===2){const[a,b]=[...P.values()],d=Math.hypot(a.x-b.x,a.y-b.y);if(d>8&&g.d>8)zoom(g.d/d);g.d=d}},!0);
const up=e=>{if(!P.delete(e.pointerId))return;if(g&&P.size<2){v.controls.enabled=g.en;g=null}};
wrap.addEventListener("pointerup",up,!0);wrap.addEventListener("pointercancel",up,!0);
}
};
const bind=(v)=>{
if(v._ribbonCtl||!v.controls||!wrap)return;
v._ribbonCtl=true;
const cv=v.renderer.domElement;
wrap.addEventListener("wheel",(e)=>{
if(e.target!==cv)return;
const z=e.ctrlKey||e.metaKey;
v.controls.enableZoom=z;
if(!z){nudge();return}
const c=v.controls,sp=Math.abs(e.deltaY)>=40?4.3:1.5;
e.preventDefault();e.stopPropagation();
const cur=c.getDistance();if(v._zt==null||!v._zRun)v._zt=cur;
v._zt=Math.max(c.minDistance||0,Math.min(c.maxDistance||1e9,v._zt*Math.pow(.95,sp*Math.abs(e.deltaY)*.01*(e.deltaY<0?1:-1))));
if(matchMedia("(prefers-reduced-motion: reduce)").matches){const dv=v.camera.position.clone().sub(c.target);v.camera.position.copy(c.target).add(dv.setLength(v._zt));c.update();v.requestRender&&v.requestRender();return}
if(v._zRun)return;v._zRun=!0;let last=performance.now();
const step=(now)=>{if(!v._zRun)return;const dt=Math.min(64,now-last);last=now;const d=c.getDistance(),k=1-Math.exp(-dt/70),n=Math.abs(v._zt-d)<d*.0015?v._zt:d+(v._zt-d)*k,dv=v.camera.position.clone().sub(c.target);v.camera.position.copy(c.target).add(dv.setLength(n));c.update();v.requestRender&&v.requestRender();if(n===v._zt){v._zRun=!1;return}requestAnimationFrame(step)};
requestAnimationFrame(step);
},true);
wrap.addEventListener("pointerdown",()=>{v.controls.enableZoom=true;v._zRun=!1;},true);
applyTouch(v);
new MutationObserver(()=>applyTouch(v)).observe(root,{attributes:true,attributeFilter:["data-tools"]});
};
const wm=document.querySelector(".viewer-watermark");
if(wm){
let busy=false;
const fixWm=()=>{
if(busy||!coarse.matches)return;
const split=root.dataset.tools==="split";
const from=L.t(split?"wmSplitTouchFrom":"wmSplitTouchTo"),to=L.t(split?"wmSplitTouchTo":"wmSplitTouchFrom");
if(!wm.textContent.includes(from))return;
busy=true;
wm.textContent=wm.textContent.replace(from,to);
busy=false;
};
new MutationObserver(fixWm).observe(wm,{childList:true,characterData:true,subtree:true});
new MutationObserver(()=>setTimeout(fixWm,50)).observe(root,{attributes:true,attributeFilter:["data-tools"]});
fixWm();
}
let n=0;
const w=setInterval(()=>{
const v=window.meshApp?.viewer;
if(v?.controls){bind(v);clearInterval(w);}else if(++n>80)clearInterval(w);
},250);
if(card&&!$("rbDown")){
const b=document.createElement("button");
b.type="button";b.id="rbDown";b.className="rb-down";
b.innerHTML='<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-arrow-up"/></svg><span data-i18n="scrollDown"></span>';
b.querySelector("span").textContent=L.t("scrollDown");
b.setAttribute("aria-label",L.t("scrollDown"));
b.addEventListener("click",()=>{
const g=grid();
const t=(g?.nextElementSibling||g);
if(!t)return;
const y=t.getBoundingClientRect().top+window.scrollY-12;
window.scrollTo({top:y,behavior:matchMedia("(prefers-reduced-motion: reduce)").matches?"auto":"smooth"});
});
card.append(b);
}
}
{
const ph=matchMedia("(max-width: 860px)");
const PI={
find:["M229.66,218.34l-50.07-50.06a88.11,88.11,0,1,0-11.31,11.31l50.06,50.07a8,8,0,0,0,11.32-11.32ZM40,112a72,72,0,1,1,72,72A72.08,72.08,0,0,1,40,112Z"],
tools:["M226.76,69a8,8,0,0,0-12.84-2.88l-40.3,37.19-17.23-3.7-3.7-17.23,37.19-40.3A8,8,0,0,0,187,29.24,72,72,0,0,0,88,96,72.34,72.34,0,0,0,94,124.94L33.79,177c-.15.12-.29.26-.43.39a32,32,0,0,0,45.26,45.26c.13-.13.27-.28.39-.42L131.06,162A72,72,0,0,0,232,96,71.56,71.56,0,0,0,226.76,69ZM160,152a56.14,56.14,0,0,1-27.07-7,8,8,0,0,0-9.92,1.77L67.11,211.51a16,16,0,0,1-22.62-22.62L109.18,133a8,8,0,0,0,1.77-9.93,56,56,0,0,1,58.36-82.31l-31.2,33.81a8,8,0,0,0-1.94,7.1L141.83,108a8,8,0,0,0,6.14,6.14l26.35,5.66a8,8,0,0,0,7.1-1.94l33.81-31.2A56.06,56.06,0,0,1,160,152Z"],
file:["M213.66,82.34l-56-56A8,8,0,0,0,152,24H56A16,16,0,0,0,40,40V216a16,16,0,0,0,16,16H200a16,16,0,0,0,16-16V88A8,8,0,0,0,213.66,82.34ZM160,51.31,188.69,80H160ZM200,216H56V40h88V88a8,8,0,0,0,8,8h48V216Z"],
};
const icon=(k)=>{
const s=document.createElementNS(SVGNS,"svg");
s.setAttribute("viewBox","0 0 256 256");s.setAttribute("aria-hidden","true");s.setAttribute("fill","currentColor");
PI[k].forEach((d)=>{const p=document.createElementNS(SVGNS,"path");p.setAttribute("d",d);s.append(p);});
return s;
};
const active=()=>ph.matches&&root.dataset.pageMode!=="split"&&!!document.querySelector(".dashboard-grid");
let tabsEl=null,grab=null,rowHome=null,ptab="file",level=1,resizeQueued=false;
const grid=()=>document.querySelector(".dashboard-grid");
const H=()=>window.innerHeight||800;
const LV=()=>[Math.max(150,Math.min(240,H()*0.24)),Math.max(200,Math.min(320,H()*0.36)),Math.max(300,Math.min(560,H()*0.6))];
const applyLevel=(l,px)=>{
level=l;
root.dataset.vsize=String(l);
root.style.setProperty("--pin-h",Math.round(px??LV()[l])+"px");
grab?.setAttribute("aria-valuenow",String(l));
grab?.setAttribute("aria-valuetext",[L.t("vsizeS"),L.t("vsizeM"),L.t("vsizeL")][l]);
if(!resizeQueued){resizeQueued=true;requestAnimationFrame(()=>{resizeQueued=false;window.dispatchEvent(new Event("resize"));});}
};
const setPtab=(t)=>{
ptab=t;root.dataset.ptab=t;
const g=grid();
const wantTools=t==="tools",hasTools=g?.classList.contains("show-tools");
if(wantTools!==hasTools)$(wantTools?"mobileTabBtnTools":"mobileTabBtnDiag")?.click();
if(!wantTools){root.dataset.leftview=t==="find"?"find":"file";leftTitle(t==="find"?"find":"file");}
else{leftTitle("");}
tabsEl?.querySelectorAll("button").forEach((b)=>{const on=b.dataset.t===t;b.setAttribute("aria-selected",String(on));b.tabIndex=on?0:-1;});
};
const build=()=>{
const g=grid();
if(!g||tabsEl)return;
tabsEl=document.createElement("div");
tabsEl.id="rbPanelTabs";tabsEl.className="rb-ptabs";tabsEl.setAttribute("role","tablist");tabsEl.setAttribute("aria-label",L.t("ariaDashTabs"));
[["file","fileOpen"],["find","fileFindings"],["tools","mobileToolsBtn"]].forEach(([k,key])=>{
const b=document.createElement("button");
b.type="button";b.dataset.t=k;b.setAttribute("role","tab");
const s=document.createElement("span");s.setAttribute("data-i18n",key);s.textContent=L.t(key);
b.append(icon(k),s);
b.addEventListener("click",()=>setPtab(k));
b.addEventListener("keydown",(e)=>{
const o=["file","find","tools"],i=o.indexOf(k);
if(e.key==="ArrowRight"||e.key==="ArrowLeft"){e.preventDefault();const n=o[(i+(e.key==="ArrowRight"?1:2))%3];setPtab(n);tabsEl.querySelector('[data-t="'+n+'"]')?.focus();}
});
tabsEl.append(b);
});
($("mobileDashboardTabs")||$("tools-section")).before(tabsEl);
const row=$("toolRow");
if(row&&!rowHome){rowHome={parent:row.parentElement,next:row.nextSibling};$("tools-section")?.before(row);}
const card=document.querySelector(".viewer-card");
if(card&&!grab){
grab=document.createElement("div");
grab.id="rbGrab";grab.className="rb-grab";grab.tabIndex=0;
grab.setAttribute("role","slider");grab.setAttribute("aria-label",L.t("vsizeAria"));
grab.setAttribute("aria-valuemin","0");grab.setAttribute("aria-valuemax","2");
const pill=document.createElement("i");pill.setAttribute("aria-hidden","true");grab.append(pill);
let sy=0,sh=0,moved=false,id=null;
grab.addEventListener("pointerdown",(e)=>{id=e.pointerId;sy=e.clientY;sh=card.getBoundingClientRect().height;moved=false;grab.setPointerCapture(id);e.preventDefault();});
grab.addEventListener("pointermove",(e)=>{
if(id!==e.pointerId)return;
const dy=e.clientY-sy;
if(Math.abs(dy)>6)moved=true;
if(moved){const v=LV();root.style.setProperty("--pin-h",Math.round(Math.max(v[0]*0.8,Math.min(v[2]*1.05,sh+dy)))+"px");}
});
const end=(e)=>{
if(id!==e.pointerId)return;
id=null;
const v=LV();
if(!moved){applyLevel((level+1)%3);}
else{
const h=card.getBoundingClientRect().height;
let best=0;
v.forEach((x,i)=>{if(Math.abs(x-h)<Math.abs(v[best]-h))best=i;});
applyLevel(best);
}
try{localStorage.setItem("meshdoc_vsize",String(level));}catch{}
};
grab.addEventListener("pointerup",end);
grab.addEventListener("pointercancel",end);
grab.addEventListener("keydown",(e)=>{
let n=level;
if(e.key==="ArrowDown"||e.key==="ArrowRight")n=Math.min(2,level+1);
else if(e.key==="ArrowUp"||e.key==="ArrowLeft")n=Math.max(0,level-1);
else if(e.key==="Enter"||e.key===" ")n=(level+1)%3;
else return;
e.preventDefault();applyLevel(n);
try{localStorage.setItem("meshdoc_vsize",String(level));}catch{}
});
card.append(grab);
let s=1;
try{const v=localStorage.getItem("meshdoc_vsize");if(v==="0"||v==="1"||v==="2")s=Number(v);}catch{}
applyLevel(s);
}
if(!$("rbNextPh")){
const n=document.createElement("button");
n.type="button";n.id="rbNextPh";n.className="rb-nextph";
n.innerHTML='<span class="rb-nextph-l"></span> <b></b><svg viewBox="0 0 256 256" aria-hidden="true" fill="currentColor"><path d="M221.66 133.66l-72 72a8 8 0 0 1-11.32-11.32L196.69 136H40a8 8 0 0 1 0-16h156.69l-58.35-58.34a8 8 0 0 1 11.32-11.32l72 72a8 8 0 0 1 0 11.32Z"/></svg>';
const fill=()=>{n.firstElementChild.textContent=L.t("nextStep");n.querySelector("b").textContent=L.t("modeTabShape");};
fill();document.addEventListener("languagechange",fill);
n.addEventListener("click",()=>$("modeTabShape")?.click());
($("rbPanelTabs"))?.after(n);
}
root.dataset.phone="1";
setPtab(root.dataset.model==="none"?"file":(g.classList.contains("show-tools")||root.dataset.tools==="shape"?"tools":"find"));
};
const teardown=()=>{
tabsEl?.remove();tabsEl=null;
$("rbNextPh")?.remove();
grab?.remove();grab=null;
const row=$("toolRow");
if(row&&rowHome){rowHome.parent.insertBefore(row,rowHome.next&&rowHome.next.parentNode===rowHome.parent?rowHome.next:null);}
rowHome=null;
root.style.removeProperty("--pin-h");
["phone","ptab","vsize"].forEach((k)=>delete root.dataset[k]);
if(root.dataset.leftview&&!DESK.matches)delete root.dataset.leftview;
leftTitle("");
};
const sync=()=>{if(active())build();else if(tabsEl||grab)teardown();};
ph.addEventListener?.("change",sync);
sync();
addEventListener("resize",()=>{if(grab&&!document.querySelector("#rbGrab:active"))root.style.setProperty("--pin-h",Math.round(LV()[level])+"px");});
new MutationObserver(()=>{if(tabsEl)setPtab(root.dataset.model==="none"?"file":(root.dataset.tools==="shape"?"tools":(ptab==="file"?"find":ptab)));}).observe(root,{attributes:true,attributeFilter:["data-model"]});
let lastMode=root.dataset.tools;
new MutationObserver(()=>{
const m=root.dataset.tools;
if(m===lastMode)return;
lastMode=m;
if(!tabsEl||root.dataset.model==="none")return;
if(root.dataset.tools==="shape")setPtab("tools");
else if(root.dataset.tools==="repair"&&ptab==="tools")setPtab("find");
}).observe(root,{attributes:true,attributeFilter:["data-tools"]});
const g0=grid();
if(g0)new MutationObserver(()=>{
if(!tabsEl)return;
const t=g0.classList.contains("show-tools");
if(t&&ptab!=="tools")setPtab("tools");
else if(!t&&ptab==="tools")$("mobileTabBtnTools")?.click();
}).observe(g0,{attributes:true,attributeFilter:["class"]});
}
{
const mq=matchMedia("(max-width: 1200px)");
const narrow=matchMedia("(max-width: 860px)");
const SEL=[".viewer-mode-selector",".viewer-tool-toggles","#viewerPlacementHud",".viewer-watermark","#colorLegend"];
const homes=new Map();
const place=()=>{
const card=document.querySelector(".viewer-card");
if(!card)return;
let strip=$("rbStrip");
if(mq.matches){
if(!strip){strip=document.createElement("div");strip.id="rbStrip";strip.className="rb-strip";}
if(narrow.matches){if(strip.parentElement!==card.parentElement)card.after(strip);}
else if(strip.parentElement!==card)card.append(strip);
SEL.forEach((s)=>{
const el=document.querySelector(s);
if(!el||el.parentElement===strip)return;
if(!homes.has(s))homes.set(s,{parent:el.parentElement,next:el.nextSibling});
strip.append(el);
});
root.dataset.strip="1";
}else{
homes.forEach((h,s)=>{
const el=document.querySelector(s);
if(el&&h.parent)h.parent.insertBefore(el,h.next&&h.next.parentNode===h.parent?h.next:null);
});
homes.clear();
strip?.remove();
delete root.dataset.strip;
}
};
mq.addEventListener?.("change",place);
narrow.addEventListener?.("change",place);
place();
const wrap=$("viewportWrapper");
if(wrap)new MutationObserver(()=>{if(mq.matches)place();}).observe(wrap,{childList:true});
let n=0;
const t=setInterval(()=>{if(mq.matches)place();if(++n>20)clearInterval(t);},500);
}
{
const btns=()=>document.querySelectorAll(".tool-toggle-btn:not(#btnResetCamera), .mode-btn[data-mode]");
const sync=(b)=>{
b.setAttribute("aria-pressed",String(b.classList.contains("active")));
const t=b.getAttribute("title");
if(t&&b.classList.contains("tool-toggle-btn")&&b.getAttribute("aria-label")!==t)b.setAttribute("aria-label",t);
};
const mo=new MutationObserver((list)=>list.forEach((m)=>sync(m.target)));
btns().forEach((b)=>{sync(b);mo.observe(b,{attributes:true,attributeFilter:["class","title"]});});
}
(()=>{
const play=()=>{
if(document.hidden)return;
document.querySelectorAll(".bmc-btn").forEach((b)=>{
if(!b.offsetParent)return;
b.classList.add("bmc-play");
setTimeout(()=>b.classList.remove("bmc-play"),3400);
});
};
setTimeout(()=>{play();setInterval(play,60000);},10000);
})();
;(()=>{const t=document.querySelector('.tt-shape'),row=document.getElementById('toolRow');if(!t||!row)return;
const set=()=>{const a=row.querySelector('.tool-tile.active[data-tool]');if(!a||a.dataset.tool==='repair'||a.dataset.tool==='shells')return;const s=a.querySelector('span'),x=s&&s.textContent.trim();if(x){t.removeAttribute('data-i18n');if(t.textContent!==x)t.textContent=x}};
new MutationObserver(set).observe(row,{subtree:true,attributes:true,attributeFilter:['class'],characterData:true,childList:true});set()})();
