// The read-only Reef consumes the local board feed; message bodies never enter its model.
import { browserLocal } from '../safe_storage.js';
import { serverFetch } from '../server_base.js';
import { markHidden } from '../visible_marks.js';
document.documentElement.dataset.theme = new URLSearchParams(location.search).get('theme') === 'light' ? 'light' : 'dark';
var DEF={}, IDS=[], S, fx, selected='otto', mode='live', playing=false, speed=1, tSim=0, ART_SEGMENTS=6;
var reduced=matchMedia('(prefers-reduced-motion: reduce)'), timeline=[], baseline=[], cursor=0, windowFrom=Date.now()-3600000, windowTo=Date.now(), lastFrame=0, nextPoll=0, busy=false, generation=0;
function text(v){return markHidden(String(v || ''),{strict:true});}
function reset(){S={ag:{},tasks:{},order:[],landed:0,log:[],goalName:''};fx={bubbles:[],mentions:[],caps:{},flakes:[],bottles:[],arms:[],flash:{},feed:0};IDS.forEach(id=>{S.ag[id]={state:'idle',ctx:0,task:null,ask:null,slot:null,lastPost:'',compactUntil:-1,until:''};});}
function health(){var waits=IDS.filter(id=>S.ag[id].state==='waiting');return {score:Math.min(1,waits.length*.15),why:waits.map(id=>DEF[id].name+' is waiting'),pile:S.order.filter(id=>S.tasks[id].status==='pile').length};}
function hhmm(t,zone=false){return new Date(windowFrom+t*60000).toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit',hourCycle:'h23',...(zone?{timeZoneName:'short'}:{})});}
// Aquarium artwork and keeper controls adapted from approved Reef prototype v3.
var NS="http://www.w3.org/2000/svg";
function el(tag,attrs,parent){var e=document.createElementNS(NS,tag);for(var k in attrs)e.setAttribute(k,attrs[k]);if(parent)parent.appendChild(e);return e;}
function $(id){return document.getElementById(id);}
function clamp(v,a,b){return v<a?a:v>b?b:v;}
function mix(a,b,k){var p=function(h,i){return parseInt(h.substr(1+i*2,2),16);},o="#";for(var i=0;i<3;i++){var v=Math.round(p(a,i)+(p(b,i)-p(a,i))*k);o+=(v<16?"0":"")+v.toString(16);}return o;}
function f1(v){return (+v).toFixed(1);}
/* ---------- render objects ---------- */
var R={}, pearls={}, armEls=[], suckEls=[], cloudNow=0, nightNow=0;
function now(){return performance.now();}
var amb=[],rayEls=[];
function build(){
 var defs=document.querySelector("#tank defs");
 IDS.forEach(function(id){var d=DEF[id],lt=mix(d.color,"#ffffff",.5),dk=mix(d.color,"#1a0a2a",.38);
  var gr=d.kind==="octo"?el("radialGradient",{id:"g_"+id,cx:.35,cy:.28,r:.85},defs):el("linearGradient",{id:"g_"+id,x1:0,y1:0,x2:0,y2:1},defs);
  gr.setAttribute("data-reef-gradient", "");
  el("stop",{offset:0,"stop-color":lt},gr);el("stop",{offset:.5,"stop-color":d.color},gr);el("stop",{offset:1,"stop-color":dk},gr);
  if(d.kind!=="octo"){var hg=el("g",{class:"sway"},$(d.team==="reef"?"corals":"corals2")),sd=d.home[0];
   branch(hg,d.home[0],d.team==="reef"?474:480,17,0,2,d.color,5,function(){sd=(sd*16807)%2147483647;return sd/2147483647;});}
  var layer=d.kind==="octo"?$("lOcto"):d.team==="reef"?$("lFish"):$("lFish2");
  var g=el("g",{class:"fish","data-agent-id":id,tabindex:0,role:"button","aria-label":d.name+", "+d.role},layer);
  var o={g:g,x:d.home[0],y:d.home[1],tx:d.home[0],ty:d.home[1],dir:1,next:0,sc:1,ph:Math.random()*6};
  o.ring=el("ellipse",{rx:32,ry:22,fill:"none",stroke:"#fff","stroke-width":2,"stroke-dasharray":"4 4",opacity:0},g);
  o.body=el("g",{},g);
  var ink="#1b2330",b=o.body;
  if(d.kind==="octo"){
   for(var i=0;i<8;i++)armEls.push(el("path",{stroke:i%2?d.color:dk,"stroke-width":8,"stroke-linecap":"round",fill:"none"},b));
   for(i=0;i<8;i++)suckEls.push(el("path",{stroke:lt,"stroke-width":2.4,"stroke-linecap":"round","stroke-dasharray":"0.1 5.5",fill:"none",opacity:.8},b));
   el("path",{d:"M-25 -6 C-27 -40 27 -40 25 -6 C25 8 14 12 0 12 C-14 12 -25 8 -25 -6z",fill:"url(#g_"+id+")"},b);
   el("circle",{cx:-11,cy:-27,r:3,fill:lt,opacity:.55},b);el("circle",{cx:2,cy:-31,r:2.2,fill:lt,opacity:.55},b);el("circle",{cx:13,cy:-25,r:2.6,fill:lt,opacity:.55},b);
   el("ellipse",{cx:-18,cy:1,rx:4.5,ry:2.6,fill:"#ffb3cf",opacity:.75},b);el("ellipse",{cx:18,cy:1,rx:4.5,ry:2.6,fill:"#ffb3cf",opacity:.75},b);
   o.eyeW=el("g",{},b);el("circle",{cx:-9,cy:-8,r:6.2,fill:"#fff"},o.eyeW);el("circle",{cx:9,cy:-8,r:6.2,fill:"#fff"},o.eyeW);
   o.eye=el("g",{},o.eyeW);el("circle",{cx:-9,cy:-8,r:3,fill:ink},o.eye);el("circle",{cx:9,cy:-8,r:3,fill:ink},o.eye);el("circle",{cx:-8,cy:-9.2,r:1,fill:"#fff"},o.eye);el("circle",{cx:10,cy:-9.2,r:1,fill:"#fff"},o.eye);
   o.lid=el("path",{d:"M-14 -8 q5 4 10 0 M4 -8 q5 4 10 0",stroke:ink,"stroke-width":2,fill:"none","stroke-linecap":"round",opacity:0},b);
   el("path",{d:"M-4 2 q4 4 8 0",stroke:dk,"stroke-width":2,fill:"none","stroke-linecap":"round"},b);
  }else{
   o.tail=el("path",{d:"M2 0 L-15 -12 Q-10 0 -15 12z",fill:dk},b);
   el("path",{d:"M-9 -9 Q0 -24 11 -8z",fill:dk},b);
   el("path",{d:"M-6 9 Q-2 18 6 10z",fill:dk},b);
   el("path",{d:"M21 0 C15 -13 -5 -15 -19 -3 L-19 3 C-5 15 15 13 21 0z",fill:"url(#g_"+id+")"},b);
   var pt=el("g",{"clip-path":"url(#fishClip)"},b);
   if(d.pattern==="Builder"){el("path",{d:"M4 -15 Q0 0 4 15",stroke:"#fff","stroke-width":4.5,fill:"none",opacity:.85},pt);el("path",{d:"M-8 -15 Q-12 0 -8 15",stroke:"#fff","stroke-width":4,fill:"none",opacity:.85},pt);}
   else if(d.pattern==="Tester"){[[-10,-3,2.6],[-3,4,2.2],[-2,-6,2],[4,1,1.8],[-13,4,1.8]].forEach(function(c){el("circle",{cx:c[0],cy:c[1],r:c[2],fill:dk,opacity:.7},pt);});}
   else if(d.pattern==="Writer"){el("path",{d:"M-16 1 q4 -5 8 0 t8 0 t8 0",stroke:dk,"stroke-width":2,fill:"none","stroke-linecap":"round",opacity:.8},pt);}
   else if(d.pattern==="Reviewer"&&d.team!=="reef"){el("path",{d:"M-2 -15 Q-6 0 -2 15",stroke:"#fff","stroke-width":4,fill:"none",opacity:.6},pt);}
   el("ellipse",{cx:1,cy:9,rx:17,ry:5,fill:"#fff",opacity:.25},pt);
   el("path",{d:"M-9 -8 Q3 -12.5 14 -6.5",stroke:"#fff","stroke-width":2.4,fill:"none","stroke-linecap":"round",opacity:.4},pt);
   o.fin=el("path",{d:"M0 0 q-10 8 -12 1 q5 -3 12 -1z",fill:lt,opacity:.9},b);
   o.eyeW=el("g",{},b);el("circle",{cx:12,cy:-3,r:4.6,fill:"#fff"},o.eyeW);
   o.eye=el("g",{},o.eyeW);el("circle",{cx:13,cy:-3,r:2.5,fill:ink},o.eye);el("circle",{cx:13.9,cy:-4,r:.9,fill:"#fff"},o.eye);
   if(d.pattern==="Reviewer"&&d.team==="reef"){el("circle",{cx:12,cy:-3,r:6.4,fill:"#fff","fill-opacity":.18,stroke:ink,"stroke-width":1.5},b);el("path",{d:"M5.8 -4 L-3 -7",stroke:ink,"stroke-width":1.5,"stroke-linecap":"round"},b);}
   o.lid=el("path",{d:"M8 -3 q4 3.5 8 0",stroke:ink,"stroke-width":2,fill:"none","stroke-linecap":"round",opacity:0},b);
   el("path",{d:"M15.5 4.5 q2.5 2 4.2 -.6",stroke:dk,"stroke-width":1.6,fill:"none","stroke-linecap":"round"},b);
  }
  o.ice=el("g",{opacity:0},g);el("path",{d:"M-30 -16 l8 -8 h42 l10 8 v30 l-8 8 h-44 l-8 -8z",fill:"#d9f3ff",stroke:"#fff","stroke-width":2},o.ice);el("path",{d:"M-20 -14 l-4 16 M-10 -18 l-3 9 M18 -2 l-5 16",stroke:"#fff","stroke-width":2,"stroke-linecap":"round",fill:"none"},o.ice);
  o.weed=el("path",{d:"M-22 14 q10 -30 0 -34 M0 16 q-12 -18 6 -36 M20 14 q-10 -22 4 -30 M-12 16 q22 -14 -4 -30",stroke:"#2e8f6b","stroke-width":4,fill:"none","stroke-linecap":"round",opacity:0},g);
  o.bang=el("g",{opacity:0},g);el("circle",{cx:0,cy:0,r:10,fill:"#ffd34d",stroke:"#7a5a00"},o.bang);var bt=el("text",{x:0,y:5,"font-size":14,"font-weight":700,fill:"#3a2a00","text-anchor":"middle"},o.bang);bt.textContent="!";
  o.zz=el("text",{"font-size":13,fill:"#eaf6fb",opacity:0},g);o.zz.textContent="z z";
  o.label=el("text",{"font-size":11,fill:"#f4fbff","text-anchor":"middle","paint-order":"stroke",stroke:"#0b2c48","stroke-width":2.5},g);o.label.textContent=d.name;
  o.cap=el("text",{"font-size":11,fill:"#fff","text-anchor":"middle","paint-order":"stroke",stroke:"#0b2c48","stroke-width":3,opacity:0},$("lFx"));
  g.addEventListener("click",function(){select(id);});
  g.addEventListener("keydown",function(ev){if(ev.key==="Enter"||ev.key===" "){ev.preventDefault();select(id);}});
  R[id]=o;
  var bn=document.createElement("button");bn.textContent=d.name;bn.dataset.id=id;bn.onclick=function(){select(id);};$("chips").appendChild(bn);
 });
 for(var i=1;i<=ART_SEGMENTS;i++){var pg=el("g",{opacity:0},$("lPearls"));pearls[i]={el:pg,c:el("circle",{r:6,fill:"url(#pearl)",stroke:"#a99cc4","stroke-width":1},pg),x:402,y:462};el("circle",{cx:-2,cy:-2,r:1.6,fill:"#fff"},pg);}
 for(var p=0;p<ART_SEGMENTS;p++){var ga=(-62+p*24.8)*Math.PI/180,gl=p%2?52:62,gx=50+Math.sin(ga)*gl,gy=46-Math.cos(ga)*gl,gd="M50 46 Q"+f1(50+Math.sin(ga)*18)+" "+f1(46-gl*.45)+" "+f1(gx)+" "+f1(gy);
  el("path",{d:gd,stroke:"#cfe3ee","stroke-width":2,"stroke-dasharray":"3 5",fill:"none",opacity:.5},$("ghost"));
  var pk=el("g",{opacity:0},$("planks"));el("path",{d:gd,stroke:"#e09a2b","stroke-width":9,"stroke-linecap":"round",fill:"none"},pk);el("path",{d:gd,stroke:"#ffd166","stroke-width":5.5,"stroke-linecap":"round",fill:"none"},pk);el("circle",{cx:gx,cy:gy,r:4.5,fill:"#fff1b8"},pk);
  var fl=el("g",{transform:"translate("+f1(gx)+" "+f1(gy)+")"},$("sail"));for(var k=0;k<5;k++)el("ellipse",{cx:0,cy:-6,rx:3.4,ry:6,fill:"#ff8fab",transform:"rotate("+(k*72)+")"},fl);el("circle",{r:3.6,fill:"#fff3b0"},fl);}
 scenery($("farMain"),$("midMain"),$("floorMain"),134,756,478,486,7,function(x){return (x>268&&x<520)||(x>585&&x<760)||IDS.some(function(k){return Math.abs(DEF[k].home[0]-x)<16;});});
 scenery($("farHarbor"),$("midHarbor"),$("floorHarbor"),804,982,484,490,3,function(x){return Math.abs(x-850)<16||Math.abs(x-930)<16;});
 for(var c=0;c<6;c++){var cg=el("g",{opacity:0,transform:"translate("+(10+c*7.4)+" "+(1-(c%2)*4)+")"},$("chestPearls"));el("circle",{r:5,fill:"url(#pearl)",stroke:"#a99cc4"},cg);el("circle",{cx:-1.6,cy:-1.6,r:1.3,fill:"#fff"},cg);}
 for(var r5=0;r5<5;r5++){var rx=176+r5*122;rayEls.push(el("path",{d:"M"+rx+" 92 h"+(26+r5%2*18)+" l"+(70+r5*8)+" 408 h-"+(130+r5%3*30)+"z",fill:"url(#ray)"},$("rays")));}
 for(var m=0;m<16;m++){amb.push({sx:m%2?238:522,y:100+Math.random()*370,v:16+Math.random()*16,k:m,el:el("circle",{fill:"none",stroke:"#e4f6fc","stroke-width":1,opacity:.55},$("lAmb"))});}
}
function branch(layer,x,y,len,ang,depth,color,w,r){
 var x2=x+Math.sin(ang)*len,y2=y-Math.cos(ang)*len;
 el("path",{d:"M"+f1(x)+" "+f1(y)+" Q"+f1(x+Math.sin(ang)*len*.5+(r()-.5)*7)+" "+f1(y-Math.cos(ang)*len*.5)+" "+f1(x2)+" "+f1(y2),stroke:color,"stroke-width":f1(w),"stroke-linecap":"round",fill:"none"},layer);
 if(depth>0){branch(layer,x2,y2,len*.7,ang-.42-r()*.3,depth-1,color,w*.74,r);branch(layer,x2,y2,len*.7,ang+.42+r()*.3,depth-1,color,w*.74,r);}
 else el("circle",{cx:f1(x2),cy:f1(y2),r:f1(w*.8),fill:mix(color,"#ffffff",.45)},layer);
}
function scenery(far,mid,front,x0,x1,base,fbase,seed,skip){
 var r=function(){seed=(seed*16807)%2147483647;return seed/2147483647;};
 var FAR=["#1d6d97","#2a5f96","#1b7f8f","#35589a"],MID=["#ff8fab","#ffb37a","#c9a2ff","#7fe0c4","#ffd166","#ff7b6b","#6fd0e8"],x,g,t,c,h,k;
 for(x=x0+6;x<x1;x+=30+r()*30){c=FAR[Math.floor(r()*FAR.length)];g=el("g",{opacity:.55},far);
  if(r()<.55)branch(g,x,base,30+r()*30,(r()-.5)*.3,2,c,7,r);
  else{h=50+r()*70;el("path",{d:"M"+f1(x-34)+" "+base+" q34 -"+f1(h)+" 68 0z",fill:c},g);}}
 for(x=x0+12;x<x1-6;x+=24+r()*22){t=r();c=MID[Math.floor(r()*MID.length)];h=16+r()*16;if(skip(x))continue;
  g=el("g",{class:"sway",style:"animation-duration:"+f1(4+r()*5)+"s;animation-delay:-"+f1(r()*6)+"s"},mid);
  if(t<.38)branch(g,x,base,h,(r()-.5)*.3,2,c,5,r);
  else if(t<.6){h+=10;var a0=-.85,a1=.85;el("path",{d:"M"+x+" "+base+" L"+f1(x+Math.sin(a0)*h)+" "+f1(base-Math.cos(a0)*h)+" A"+f1(h)+" "+f1(h)+" 0 0 1 "+f1(x+Math.sin(a1)*h)+" "+f1(base-Math.cos(a1)*h)+"z",fill:c,opacity:.35},g);
   for(k=-3;k<=3;k++)el("path",{d:"M"+x+" "+base+" L"+f1(x+Math.sin(k*.28)*h)+" "+f1(base-Math.cos(k*.28)*h),stroke:c,"stroke-width":2.4,"stroke-linecap":"round"},g);}
  else if(t<.82){for(k=0;k<3;k++){var th=h*(.7+r()*.9),tx=x+(k-1)*10;el("rect",{x:f1(tx-4.5),y:f1(base-th),width:9,height:f1(th),rx:4.5,fill:c},g);el("ellipse",{cx:f1(tx),cy:f1(base-th+2.5),rx:3,ry:1.8,fill:mix(c,"#1a0a2a",.6)},g);}}
  else{for(k=0;k<8;k++){var ex=x+(k-3.5)*6+(r()-.5)*4,ey=base-16-r()*10;el("path",{d:"M"+f1(x+(k-3.5)*2.4)+" "+base+" Q"+f1(x+(k-3.5)*3)+" "+f1(base-12)+" "+f1(ex)+" "+f1(ey),stroke:c,"stroke-width":3.2,"stroke-linecap":"round",fill:"none"},g);el("circle",{cx:f1(ex),cy:f1(ey),r:2.2,fill:mix(c,"#ffffff",.55)},g);}}}
 for(x=x0;x<x1+10;x+=22+r()*16){var rad=16+r()*13,cx=Math.min(x,x1-6),cy=fbase+9+r()*4;c=MID[Math.floor(r()*MID.length)];
  el("ellipse",{cx:f1(cx),cy:f1(cy),rx:f1(rad),ry:f1(rad*.7),fill:c},front);el("ellipse",{cx:f1(cx),cy:f1(cy),rx:f1(rad),ry:f1(rad*.7),fill:"url(#shine)"},front);
  for(k=0;k<5;k++)el("circle",{cx:f1(cx-rad*.6+r()*rad*1.2),cy:f1(cy-rad*.55+r()*rad*.4),r:1.5,fill:mix(c,"#1a0a2a",.3),opacity:.6},front);}
}
function select(id){selected=id;panels();}

/* ---------- where things want to be ---------- */
function waitIndex(id){var n=0,k=0;IDS.forEach(function(i){if(DEF[i].team==="reef"&&DEF[i].kind!=="octo"&&S.ag[i].ask){if(i===id)k=n;n++;}});return k;}
function target(id,o,real){
 var a=S.ag[id],d=DEF[id];
 if(d.kind==="octo"){o.tx=d.home[0];o.ty=d.home[1]-(size(a)-.72)*26;return;}
 if(a.state==="archived"){o.tx=109;o.ty=438;return;}
 if(a.state==="asleep"){o.tx=d.home[0];o.ty=d.home[1]-8;return;}
 if(a.slot==="in"){o.tx=706;o.ty=455;return;}
 if(a.slot==="queue"){o.tx=636;o.ty=410;return;}
 if(a.state==="unknown"||a.state==="stopped"||a.state==="idle"){o.tx=d.home[0];o.ty=d.home[1]-50;return;}
 if(a.state==="waiting"){o.tx=158+2*Math.sin(real/90);o.ty=170+waitIndex(id)*62;return;}
 if(a.state==="limited"||a.state==="stuck"||a.compactUntil>=0){if(a.state==="stuck"){o.tx=220;o.ty=440;}else{o.tx=o.x;o.ty=o.y;}return;}
 if(real>o.next||Math.abs(o.tx-o.x)+Math.abs(o.ty-o.y)<6){
  if(d.team==="reef"){o.tx=180+Math.random()*540;o.ty=140+Math.random()*250;}
  else{o.tx=826+Math.random()*134;o.ty=262+Math.random()*170;}
  o.next=real+2500+Math.random()*3500;
 }
}
function pos(id){var o=R[id];return [o.x,o.y];}
function size(a){return .72+.95*a.ctx/100;}

/* ---------- effects ---------- */
function arm(to){fx.arms.push({to:to,t0:now(),dur:1900});if(fx.arms.length>8)fx.arms.shift();}
function postFx(id,text="",mention){var p=pos(id);for(var i=0;i<4;i++)fx.bubbles.push({x:p[0]+(Math.random()*16-8),y:p[1]-14-i*9,r:2.5+Math.random()*3,v:26+Math.random()*18});
 fx.caps[id]={text:text.length>38?text.slice(0,36)+"…":text,until:now()+3200};
 if(mention)fx.mentions.push({from:p,to:mention,t0:now()});}
var fxEls=[];
function fxEl(i,tag){var e=fxEls[i];if(!e||e.tagName!==tag){if(e)e.remove();e=el(tag,{},$(tag==="g"?"lTop":"lFx"));fxEls[i]=e;}e.style.display="";return e;}

function pearlTarget(i){var t=S.tasks[i];if(!t)return null;
 if(t.status==="queued"){var n=0;for(var j=0;j<S.order.length;j++){var u=S.tasks[S.order[j]];if(u.status==="queued"){if(u.id===i)break;n++;}}return [384+n*13,463];}
 if(t.status==="held"||t.status==="reviewing"){var o=R[t.holder];return [o.x+o.dir*24*o.sc,o.y+6];}
 if(t.status==="pile"){var m=0;for(var k=0;k<S.order.length;k++){var v=S.tasks[S.order[k]];if(v.status==="pile"){if(v.id===i)break;m++;}}return [462+m*13,460-(m%2)*3];}
 return [316,440];
}
function draw(real,dt){
 var ease=function(c,t,k){return c+(t-c)*Math.min(1,dt*k);};
 var allAsleep=true;
 IDS.forEach(function(id){var a=S.ag[id],d=DEF[id],o=R[id];
  target(id,o,real);
  if(d.team==="reef"&&d.kind!=="octo"){var want=$(a.state==="archived"?"lBowl":"lFish");if(o.g.parentNode!==want)want.appendChild(o.g);}
  var sp=a.state==="waiting"?2.2:a.state==="archived"?1.6:1.1;
  if(dt===0){o.x=o.tx;o.y=o.ty;}else{o.x=ease(o.x,o.tx,sp);o.y=ease(o.y,o.ty,sp);}
  if(Math.abs(o.tx-o.x)>3)o.dir=o.tx>o.x?1:-1;
  if(a.state==="waiting")o.dir=-1;
  var s=size(a);
  if(a.compactUntil>=0)s=s*(1.12+.12*Math.sin(real/70));
  if(a.state==="archived")s=.5;
  o.sc=dt===0?s:ease(o.sc,s,3);
  var bob=(a.state==="asleep"||a.state==="limited")?0:Math.sin(real/420+o.ph)*3;
  var awake=!["asleep","archived","unknown","stopped"].includes(a.state);
  if(d.team==="reef"&&awake)allAsleep=false;
  o.g.setAttribute("transform","translate("+o.x.toFixed(1)+" "+(o.y+bob).toFixed(1)+")");
  var wig=a.state==="stuck"?Math.sin(real/60)*8:0;
  o.body.setAttribute("transform","rotate("+wig.toFixed(1)+") scale("+(d.kind==="octo"?o.sc:o.dir*o.sc).toFixed(3)+" "+o.sc.toFixed(3)+")");
  o.body.setAttribute("opacity",a.state==="asleep"?.6:1);
  var blink=awake&&((real/1000+o.ph*3)%5)<.12;
  o.lid.setAttribute("opacity",awake&&!blink?0:1);o.eyeW.setAttribute("opacity",awake&&!blink?1:0);
  if(o.tail){var mv=Math.abs(o.tx-o.x)+Math.abs(o.ty-o.y)>8?1:.45,still=!awake||a.state==="limited";
   o.tail.setAttribute("transform","translate(-17 0) rotate("+(still?0:Math.sin(real/150+o.ph)*20*mv).toFixed(1)+")");
   o.fin.setAttribute("transform","translate(4 5) rotate("+(still?0:Math.sin(real/230+o.ph)*16).toFixed(1)+")");}
  o.ice.setAttribute("opacity",a.state==="limited"?.6:0);
  o.ice.setAttribute("transform","scale("+o.sc.toFixed(2)+")");
  o.weed.setAttribute("opacity",a.state==="stuck"?1:0);
  o.bang.setAttribute("opacity",a.ask?1:0);
  o.bang.setAttribute("transform","translate("+(d.kind==="octo"?-34*o.sc:14)+" "+(-24*o.sc-6)+") scale("+(1+.12*Math.sin(real/160))+")");
  o.zz.setAttribute("opacity",a.state==="asleep"?.9:0);o.zz.setAttribute("x",14);o.zz.setAttribute("y",-16*o.sc-4+Math.sin(real/600)*2);
  o.label.setAttribute("y",(d.kind==="octo"?-33*o.sc-8:15*o.sc+13));
  o.label.textContent=d.name+(a.state==="limited"?" · until "+a.until:a.compactUntil>=0?" · compacting":"");
  o.ring.setAttribute("opacity",selected===id?.9:0);o.ring.setAttribute("rx",30*o.sc+6);o.ring.setAttribute("ry",(d.kind==="octo"?34:17)*o.sc+6);
  var c=fx.caps[id];
  if(c&&real<c.until){o.cap.textContent=c.text;o.cap.setAttribute("opacity",Math.min(1,(c.until-real)/500));o.cap.setAttribute("x",clamp(o.x,250,640));o.cap.setAttribute("y",o.y-22*o.sc-(d.kind==="octo"?26:8));}
  else o.cap.setAttribute("opacity",0);
 });
 /* octopus arms */
 var ot=R.otto,oa=S.ag.otto,busy=[];
 fx.arms=fx.arms.filter(function(m){return real-m.t0<m.dur;});
 fx.arms.forEach(function(m){var p=m.to==="chest"?[316,440]:pos(m.to);busy.push({p:p,k:Math.sin(Math.PI*(real-m.t0)/m.dur)});});
 if(oa.ask)busy.push({p:[150,250],k:.92+.05*Math.sin(real/200)});
 for(var i=0;i<8;i++){
  var ang=Math.PI*(.08+.84*i/7),ix=Math.cos(ang)*44,iy=18+Math.sin(ang)*20+Math.sin(real/500+i)*4;
  var ex=ix,ey=iy,b=busy[i];
  if(b){var lx=(b.p[0]-ot.x)/ot.sc,ly=(b.p[1]-ot.y)/ot.sc;ex=ix+(lx-ix)*b.k;ey=iy+(ly-iy)*b.k;}
  if(oa.state==="asleep"){ex=ix*.7;ey=14;}
  var ad="M"+(ix*.35).toFixed(1)+" 6 Q"+((ix*.35+ex)/2+Math.sin(real/400+i)*3).toFixed(1)+" "+(Math.min(2,ey)/2-18*(b?b.k:0)+14).toFixed(1)+" "+ex.toFixed(1)+" "+ey.toFixed(1);
  armEls[i].setAttribute("d",ad);suckEls[i].setAttribute("d",ad);
 }
 S.armsBusy=busy.length;
 var lk=busy.length?busy[busy.length-1].p:null,lx2=0,ly2=0;if(lk){var ld=Math.sqrt(Math.pow(lk[0]-ot.x,2)+Math.pow(lk[1]-ot.y,2))||1;lx2=(lk[0]-ot.x)/ld*2.2;ly2=(lk[1]-ot.y)/ld*2.2;}
 ot.eye.setAttribute("transform","translate("+lx2.toFixed(1)+" "+ly2.toFixed(1)+")");
 /* pearls */
 for(var id in pearls){var pr=pearls[id],t=S.tasks[id],q=pearlTarget(+id);
  if(!t){pr.el.setAttribute("opacity",0);pr.x=402;pr.y=470;continue;}
  if(dt===0){pr.x=q[0];pr.y=q[1];}else{pr.x=ease(pr.x,q[0],4);pr.y=ease(pr.y,q[1],4);}
  var gone=t.status==="landed"&&Math.abs(pr.x-q[0])<3;
  pr.el.setAttribute("opacity",gone?0:1);pr.el.setAttribute("transform","translate("+pr.x.toFixed(1)+" "+pr.y.toFixed(1)+")");
  var fl=fx.flash[id]&&real<fx.flash[id];pr.c.setAttribute("fill",fl&&Math.floor(real/140)%2?"#ff5a4a":"url(#pearl)");pr.c.setAttribute("r",fl?8:6);
 }
 var cp=$("chestPearls").children,pl=$("planks").children;
 for(var c=0;c<cp.length;c++){cp[c].setAttribute("opacity",c<Math.floor((S.order.length?S.landed/S.order.length:0)*cp.length)?1:0);pl[c].setAttribute("opacity",c<Math.floor((S.order.length?S.landed/S.order.length:0)*cp.length)?1:0);}
 $("sail").setAttribute("opacity",S.order.length>0&&S.landed>=S.order.length?1:0);
 /* transient effects */
 var n=0,e;
 fx.bubbles=fx.bubbles.filter(function(b){b.y-=b.v*dt;return b.y>96;});
 fx.bubbles.forEach(function(b){e=fxEl(n++,"circle");e.setAttribute("cx",b.x+Math.sin(b.y/9)*2);e.setAttribute("cy",b.y);e.setAttribute("r",b.r);e.setAttribute("fill","none");e.setAttribute("stroke","#e4f6fc");e.setAttribute("stroke-width",1.4);e.setAttribute("opacity",.9);});
 fx.mentions=fx.mentions.filter(function(m){return real-m.t0<1500;});
 fx.mentions.forEach(function(m){var k=(real-m.t0)/1500,p=pos(m.to),x=m.from[0]+(p[0]-m.from[0])*k,y=m.from[1]+(p[1]-m.from[1])*k-Math.sin(Math.PI*k)*40;
  e=fxEl(n++,"circle");e.setAttribute("cx",x);e.setAttribute("cy",y);e.setAttribute("r",9);e.setAttribute("fill","#e4f6fc");e.setAttribute("stroke","#1b5e86");e.setAttribute("stroke-width",1.5);e.setAttribute("opacity",.95);
  e=fxEl(n++,"text");e.setAttribute("x",x);e.setAttribute("y",y+4);e.setAttribute("font-size",11);e.setAttribute("font-weight",700);e.setAttribute("text-anchor","middle");e.setAttribute("fill","#1b5e86");e.setAttribute("opacity",1);e.textContent="@";});
 fx.flakes=fx.flakes.filter(function(f){return real-f.t0<1800;});
 fx.flakes.forEach(function(f){var k=clamp((real-f.t0-500)/1300,0,1),p=pos(f.to),x=150+(p[0]-150)*k,y=96+(p[1]-96)*k;
  e=fxEl(n++,"circle");e.setAttribute("cx",x+Math.sin(real/80)*3);e.setAttribute("cy",y);e.setAttribute("r",4);e.setAttribute("fill","#ffb347");e.setAttribute("stroke","#a85a00");e.setAttribute("stroke-width",1);e.setAttribute("opacity",k>0?1:0);});
 for(;n<fxEls.length;n++)if(fxEls[n]&&fxEls[n].tagName!=="g")fxEls[n].style.display="none";
 /* bottles travel over the top, outside the clip */
 var top=$("lTop");while(top.firstChild)top.removeChild(top.firstChild);
 fx.bottles=fx.bottles.filter(function(b){return real-b.t0<3200;});
 fx.bottles.forEach(function(b){var k=(real-b.t0)/3200,x0=b.from==="reef"?700:880,x1=b.from==="reef"?880:700,y0=b.from==="reef"?104:238,y1=b.from==="reef"?238:104;
  var x=x0+(x1-x0)*k,y=y0+(y1-y0)*k-Math.sin(Math.PI*k)*70;
  var g=el("g",{transform:"translate("+x.toFixed(1)+" "+y.toFixed(1)+") rotate("+(Math.sin(real/200)*14-10)+")"},top);
  el("rect",{x:-17,y:-7,width:30,height:14,rx:6,fill:"#c9f5df",stroke:"#2c6b53","stroke-width":1.5},g);el("rect",{x:13,y:-3,width:7,height:6,fill:"#8a5a2b"},g);el("rect",{x:-10,y:-3,width:14,height:6,fill:"#fffbe8"},g);});
 /* keeper arm */
 var fk=fx.feed>real?Math.sin(Math.PI*(1-(fx.feed-real)/1700)):0;
 var hx=96+(154-96)*fk,hy=300+(40-300)*fk;
 $("arm").setAttribute("d","M80 222 Q"+(118-20*fk)+" "+(250-130*fk)+" "+hx+" "+hy);$("hand").setAttribute("cx",hx);$("hand").setAttribute("cy",hy);
 /* water */
 var h=health();cloudNow=dt===0?h.score:ease(cloudNow,h.score,.8);
 $("cloud").setAttribute("opacity",(cloudNow*.42).toFixed(3));
 nightNow=dt===0?(allAsleep?.45:0):ease(nightNow,allAsleep?.45:0,1);$("night").setAttribute("opacity",nightNow.toFixed(3));
 $("healthDot").setAttribute("fill",h.score<.15?"#3fb37f":h.score<.5?"#e0a030":"#d9534a");
 $("healthText").textContent="Water: "+(h.score<.15?"clear":h.score<.5?"getting cloudy":"cloudy");
 $("chestText").textContent="Landed: "+S.landed;
 $("pileText").textContent="Review line"+(h.pile?": "+h.pile:"");
 $("goalText").textContent=S.landed+" of "+S.order.length+" tasks landed in this window";
 $("hoodLight").setAttribute("opacity",(1-nightNow*1.8).toFixed(2));
 var sd="M130 92",sd2="M800 226",sx;
 for(sx=130;sx<=760;sx+=30)sd+=" L"+sx+" "+(96+Math.sin(sx/37+real/650)*1.8).toFixed(1);
 for(sx=800;sx<=990;sx+=31)sd2+=" L"+Math.min(sx,986)+" "+(230+Math.sin(sx/37+real/650)*1.8).toFixed(1);
 $("surf").setAttribute("d",sd+" L760 92z");$("surf2").setAttribute("d",sd2+" L986 226z");
 rayEls.forEach(function(e,i){e.setAttribute("transform","translate(0 92) skewX("+(Math.sin(real/3100+i*1.7)*5).toFixed(2)+") translate(0 -92)");e.setAttribute("opacity",(.55+.45*Math.sin(real/2300+i*2.1)).toFixed(2));});
 amb.forEach(function(b){b.y-=b.v*dt;if(b.y<98)b.y=470;b.el.setAttribute("cx",(b.sx+Math.sin(b.y/15+b.k)*5).toFixed(1));b.el.setAttribute("cy",b.y.toFixed(1));b.el.setAttribute("r",(1.2+(470-b.y)/370*2.2).toFixed(1));});
}

var KO={skin:["#f6d7bd","#e8bf9a","#d1a074","#a9744f","#7a4f33","#4f3222"],style:["Short","Long","Bun","Curly","None"],hair:["#1d1a1a","#3a2a22","#6b4423","#d9b25f","#a8432a","#b3b3ba","#3f7fd0"],apron:["#2e9c86","#e4572e","#7b5cd6","#d9a520","#39445a"]};
var KNAME={skin:["Very light","Light","Medium","Tan","Brown","Deep brown"],hair:["Black","Dark brown","Brown","Blond","Red","Grey","Blue"],apron:["Teal","Orange","Purple","Yellow","Slate"]};
var keeper={skin:1,style:0,hair:1,apron:0};
try{var kv=JSON.parse(browserLocal.get("reefKeeper")||"null");if(kv)for(var kk in keeper)if(typeof kv[kk]==="number"&&KO[kk][kv[kk]]!==undefined)keeper[kk]=kv[kk];}catch(e){}
var kq=/[?&]keeper=(\d)(\d)(\d)(\d)/.exec(location.search);if(kq){["skin","style","hair","apron"].forEach(function(k,i){if(KO[k][+kq[i+1]]!==undefined)keeper[k]=+kq[i+1];});}
function keeperLook(){var st=$("tank").style,sk=KO.skin[keeper.skin],sn=KO.style[keeper.style];
 st.setProperty("--kskin",sk);st.setProperty("--kskin2",mix(sk,"#3a1a0a",.16));st.setProperty("--kmouth",mix(sk,"#2a0a0a",.55));st.setProperty("--khair",KO.hair[keeper.hair]);st.setProperty("--kapron",KO.apron[keeper.apron]);
 [["hairShort","Short"],["hairLong","Long"],["hairBackLong","Long"],["hairBun","Bun"],["hairBackBun","Bun"],["hairCurly","Curly"]].forEach(function(h){$(h[0]).style.display=h[1]===sn?"":"none";});
 ["skin","style","hair","apron"].forEach(function(k){var row=$({skin:"kSkin",style:"kStyle",hair:"kHair",apron:"kApron"}[k]);Array.prototype.forEach.call(row.querySelectorAll("button"),function(b,i){b.setAttribute("aria-pressed",i===keeper[k]?"true":"false");});});}
["skin","style","hair","apron"].forEach(function(k){var row=$({skin:"kSkin",style:"kStyle",hair:"kHair",apron:"kApron"}[k]);
 KO[k].forEach(function(v,i){var b=document.createElement("button");
  if(k==="style")b.textContent=v;else{b.className="sw";b.style.background=v;b.setAttribute("aria-label",KNAME[k][i]);b.title=KNAME[k][i];}
  b.onclick=function(){keeper[k]=i;keeperLook();try{browserLocal.set("reefKeeper",JSON.stringify(keeper));}catch(e){}};row.appendChild(b);});});
keeperLook();
function panels(){
 $('clock').textContent=hhmm(tSim,true);$('seek').value=String(tSim);
 var a=S.ag[selected],d=DEF[selected];$('info').replaceChildren();
 if(d&&!d.placeholder)for(const [k,v] of [['Who',d.name],['Role',d.role],['State',a.state],['Context',a.known?Math.round(a.ctx)+'% full':'Unknown']]){const dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=k;dd.textContent=v;$('info').append(dt,dd);}
 const h=health(),headline=document.createElement('p'),glass=document.createElement('p');
 headline.className=h.score<.15?'ok':'bad';headline.textContent=h.score<.15?'The water is clear.':h.score<.5?'The water is getting cloudy.':'The water is cloudy.';
 glass.className='glass';glass.textContent='At the glass for you: '+(IDS.filter(id=>S.ag[id].state==='waiting').map(id=>DEF[id].name).join(', ')||'nobody');
 $('health').replaceChildren(headline,glass);
 $('log').replaceChildren(...S.log.slice(-7).reverse().map(e=>{const li=document.createElement('li');li.textContent=hhmm(e.t)+' '+e.x;if(e.tone)li.className=e.tone;return li;}));
 [...$('chips').children].forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.id===selected)));
}
function rolePattern(role){if(/\b(orchestrator)\b/i.test(role))return 'Orchestrator';if(/\b(qa|tester|test)\b/i.test(role))return 'Tester';if(/\b(reviewer|security)\b/i.test(role))return 'Reviewer';if(/\b(writer|documentation)\b/i.test(role))return 'Writer';if(/\b(dev|developer|engineer|builder)\b/i.test(role))return 'Builder';return ''; }
function roster(members){
 DEF={otto:{name:'',role:'',kind:'octo',team:'reef',color:'#e56b9f',home:[402,426],ctx:0,placeholder:true}};
 var colors=['#ff7b6b','#ffb14a','#c58bff','#5ee0b0','#f2e35c','#6fb7ff'];
 members.forEach((m,i)=>{const id=/orchestrator/i.test(m.role||'')&&DEF.otto.placeholder?'otto':'a'+i;DEF[id]={name:text(m.name),role:text(m.role),pattern:rolePattern(m.role||''),kind:id==='otto'?'octo':'fish',team:'reef',color:colors[i%colors.length],home:id==='otto'?[402,426]:[180+(i%6)*90,430-Math.floor(i/6)*45],ctx:0};});IDS=Object.keys(DEF);
 selected=IDS.find(id=>!DEF[id].placeholder)||'otto';
 ['chestPearls','lFx','lBowl','lTop','lOcto','lFish','lFish2','lPearls','corals','corals2','ghost','planks','sail','farMain','midMain','floorMain','farHarbor','midHarbor','floorHarbor','rays','lAmb','chips'].forEach(id=>$(id).replaceChildren());
 document.querySelectorAll('#tank defs [data-reef-gradient]').forEach(e=>e.remove());
 R={};pearls={};armEls=[];suckEls=[];amb=[];rayEls=[];reset();build();
 for(const id of IDS){if(DEF[id].placeholder){R[id].g.style.display='none';$('chips').querySelector(`[data-id="${id}"]`)?.remove();}else {R[id].g.dataset.agentName=DEF[id].name;R[id].g.dataset.rolePattern=DEF[id].pattern;}}
}
function addPearl(k){const g=el('g',{opacity:0},$('lPearls'));pearls[k]={el:g,c:el('circle',{r:6,fill:'url(#pearl)',stroke:'#a99cc4'},g),x:402,y:462};}
function includeEventMembers(members,events){
 const result=[...members],names=new Set(result.map(m=>text(m.name)));
 for(const event of events){if(event.agent&&!names.has(text(event.agent))){names.add(text(event.agent));result.push({name:event.agent,role:'',state:'unknown'});}}
 return result;
}
function refreshRoster(members,events){
 const oldDefs=DEF,oldState=S,oldSelected=DEF[selected]?.name;
 const merged=includeEventMembers([...IDS.filter(id=>!DEF[id].placeholder).map(id=>({name:DEF[id].name,role:DEF[id].role})),...members.filter(m=>!IDS.some(id=>DEF[id].name===text(m.name)))],events);
 if(merged.length===IDS.filter(id=>!DEF[id].placeholder).length)return;
 const states=new Map(Object.keys(oldDefs).map(id=>[oldDefs[id].name,oldState.ag[id]]));
 roster(merged);
 for(const id of IDS)if(states.has(DEF[id].name))S.ag[id]=states.get(DEF[id].name);else S.ag[id].state='unknown';
 S.tasks=oldState.tasks;S.order=oldState.order;S.landed=oldState.landed;S.log=oldState.log;
 for(const k of S.order){addPearl(k);}
 selected=IDS.find(id=>DEF[id].name===oldSelected)||selected;
}
function applyMembers(members){members.forEach(m=>{const id=IDS.find(id=>!DEF[id].placeholder&&DEF[id].name===text(m.name));if(!id)return;const a=S.ag[id];a.state=['working','idle','waiting','asleep','archived','stopped','unknown'].includes(m.state)?m.state:'unknown';a.known=Number.isFinite(m.context_pct);a.ctx=a.known?clamp(m.context_pct,0,100):0;a.ask=a.state==='waiting'?{t:tSim}:null;});}
function applyEvent(e,animate){
 const id=IDS.find(id=>!DEF[id].placeholder&&DEF[id].name===text(e.agent)),a=id&&S.ag[id];
 const states={'agent.working':'working','agent.idle':'idle','agent.waiting':'waiting','agent.stopped':'stopped','agent.reset':'idle','agent.slept':'asleep','agent.woke':'working','agent.launched':'working','agent.restarted':'working'};
 if(a&&states[e.kind]){a.state=states[e.kind];a.ask=a.state==='waiting'?{t:tSim}:null;R[id].next=0;}
 if(a&&e.kind==='agent.context'&&Number.isFinite(e.pct)){a.ctx=clamp(e.pct,0,100);a.known=true;}
 if(a&&e.kind==='agent.compact'){a.ctx=0;if(animate)postFx(id);}
 if(e.task&&Number.isSafeInteger(e.task.id)){
  const k=e.task.id;if(!S.tasks[k]){S.tasks[k]={id:k,status:'queued',holder:null};S.order.push(k);}
  const t=S.tasks[k];if(e.kind==='task.assigned'&&id){t.holder=id;t.status='held';a.task=k;if(animate)arm(id);}
  if(e.kind==='review.requested'){t.status='pile';t.holder=null;}
  if(e.kind==='task.completed'||e.kind==='review.verdict'&&e.verdict==='approved'){if(t.status!=='landed')S.landed++;t.status='landed';t.holder=null;}
  if(e.kind==='review.verdict'&&e.verdict==='rejected')t.status='queued';
  if(!pearls[k]){addPearl(k);}
 }
 if(e.kind==='post'&&id&&animate)postFx(id);
 if(e.kind==='crossboard'&&animate)fx.bottles.push({from:e.dir==='in'?'harbor':'reef',to:e.dir==='in'?'reef':'harbor',t0:now()});
 const who=text(e.by||e.agent||'An agent');
 const sentences={
  'task.assigned':[who+' took a task'], 'review.requested':[who+' sent a task for review'],
  'task.completed':[who+' finished a task','ok'], 'agent.waiting':[who+' is waiting for you','bad'],
  'agent.slept':[who+' went to sleep'], 'agent.woke':[who+' woke up'], 'agent.launched':[who+' joined'],
  'agent.stopped':[who+' stopped'], 'agent.compact':[who+' is compacting'], 'post':[who+' posted'],
  'crossboard':[e.dir==='in'?'A message came from another team':'A message went to another team']
 };
 const sentence=e.kind==='review.verdict'?(e.verdict==='approved'?[who+' approved a task: landed','ok']:e.verdict==='rejected'?[who+' sent a task back','bad']:null):sentences[e.kind];
 if(sentence)S.log.push({t:(Date.parse(e.t)-windowFrom)/60000,x:sentence[0],tone:sentence[1]||''});
}
function seek(t){tSim=t;reset();applyMembers(baseline);cursor=0;while(cursor<timeline.length&&Date.parse(timeline[cursor].t)<=windowFrom+t*60000)applyEvent(timeline[cursor++],false);draw(0,0);panels();}
async function read(path){const r=await serverFetch('local', '/api/board/'+encodeURIComponent($('reef-team').value)+'/reef'+path);if(!r.ok)throw Error(r.status===404?'Reef feed is not available for this team yet.':'Could not read the Reef ('+r.status+').');return r.json();}
function windowRange(){windowTo=Date.now();windowFrom=$('reef-window').value==='today'?new Date().setHours(0,0,0,0):windowTo-3600000;$('seek').max=String((windowTo-windowFrom)/60000);}
async function history(from,to,version){let out=[],seen=new Set(),at=from;for(let page=0;page<20;page++){const data=await read('?'+new URLSearchParams({from:new Date(at).toISOString(),to:new Date(to).toISOString(),limit:'2000'}));if(version!==generation)return null;for(const e of data.events||[])if(!seen.has(e.id)&&Number.isFinite(Date.parse(e.t))){seen.add(e.id);out.push(e);}if(!data.truncated)return {...data,events:out};const next=Date.parse(data.next);if(!Number.isFinite(next)||next<=at)throw Error('Replay history could not advance.');at=next;}throw Error('This window has too many events. Choose the last hour.');}
async function load(){const version=++generation;busy=true;playing=false;$('reef-status').textContent='Reading the Reef…';try{windowRange();if(mode==='live'){const data=await read('/now');if(version!==generation)return;baseline=data.members||[];roster(baseline);applyMembers(baseline);timeline=[];nextPoll=Date.parse(data.now)||Date.now();tSim=(nextPoll-windowFrom)/60000;draw(0,0);panels();}else{const data=await history(windowFrom,windowTo,version);if(!data)return;baseline=(data.members||[]).map(m=>({...m,...(m.state_at_from||{state:'unknown'}),context_pct:m.state_at_from?.context_pct}));timeline=data.events.sort((a,b)=>Date.parse(a.t)-Date.parse(b.t));baseline=includeEventMembers(baseline,timeline);roster(baseline);seek(0);} $('reef-status').textContent=baseline.length?'Names and roles only. No message text.':'No members in this team.';}catch(e){if(version===generation)$('reef-status').textContent=e.message;}finally{if(version===generation)busy=false;}}
var seenEvents=new Set();
async function poll(){if(mode!=='live'||busy||document.hidden)return;const version=generation;busy=true;try{const to=Date.now(),data=await history(nextPoll,to,version);if(!data)return;tSim=(to-windowFrom)/60000;refreshRoster(data.members||[],data.events);for(const e of data.events)if(!seenEvents.has(e.id)){seenEvents.add(e.id);applyEvent(e,!reduced.matches);}nextPoll=Date.parse(data.to)||to;while(seenEvents.size>4000)seenEvents.delete(seenEvents.values().next().value);draw(reduced.matches?0:performance.now(),0);panels();$('reef-status').textContent='Live · updated '+hhmm((Date.now()-windowFrom)/60000,true);}catch(e){$('reef-status').textContent=e.message+' Retrying.';}finally{if(version===generation)busy=false;}}
function setMode(m){mode=m;seenEvents.clear();$('mReplay').setAttribute('aria-pressed',String(m==='replay'));$('mLive').setAttribute('aria-pressed',String(m==='live'));['play','window-control','speed-control'].forEach(id=>$(id).hidden=m==='live');$('seek').hidden=m==='live';$('restart').hidden=m==='live';$('livePill').hidden=m!=='live';$('play').disabled=m==='live'||reduced.matches;$('play').textContent='Play';load();}
$('mReplay').onclick=()=>setMode('replay');$('mLive').onclick=()=>setMode('live');$('play').onclick=()=>{playing=!playing;$('play').textContent=playing?'Pause':'Play';};$('restart').onclick=()=>seek(0);$('seek').oninput=()=>{playing=false;$('play').textContent='Play';seek(Number($('seek').value));};$('reef-window').onchange=()=>load();$('reef-team').onchange=()=>load();
document.querySelectorAll('.sp').forEach(b=>{b.onclick=()=>{speed=Number(b.dataset.s);document.querySelectorAll('.sp').forEach(x=>x.setAttribute('aria-pressed',String(x===b)));};});
function frame(real){const dt=Math.min(.05,(real-lastFrame)/1000||0);lastFrame=real;if(document.hidden)return requestAnimationFrame(frame);if(!reduced.matches&&IDS.length){if(mode==='replay'&&playing){tSim=Math.min(Number($('seek').max),tSim+dt*speed);while(cursor<timeline.length&&Date.parse(timeline[cursor].t)<=windowFrom+tSim*60000)applyEvent(timeline[cursor++],true);if(tSim>=Number($('seek').max)){playing=false;$('play').textContent='Play';}panels();}draw(real,dt);}requestAnimationFrame(frame);}
reduced.addEventListener('change',()=>{playing=false;$('play').disabled=mode==='live'||reduced.matches;if(IDS.length){draw(0,0);panels();}});
try{const response=await serverFetch('local', '/api/board/projects');if(!response.ok)throw Error('Could not read teams.');const data=await response.json(),rows=Array.isArray(data)?data:data.projects||[];for(const row of rows){const name=typeof row==='string'?row:row.name||row.project||row.board_id;if(!name)continue;const o=document.createElement('option');o.value=name;o.textContent=text(name);$('reef-team').append(o);}const initial=new URLSearchParams(location.search).get('board');if([...$('reef-team').options].some(o=>o.value===initial))$('reef-team').value=initial;if($('reef-team').value)setMode('live');else $('reef-status').textContent='No teams on this computer.';}catch(e){$('reef-status').textContent=e.message;}
setInterval(poll,3000);requestAnimationFrame(frame);
