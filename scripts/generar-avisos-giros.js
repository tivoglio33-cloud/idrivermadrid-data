// ------------------------------------------------------------------
// AVISOS DE GIRO DE TODAS LAS LÍNEAS — iDriverMadrid (29/12/2026)
//
// Coge el recorrido de cada línea, lo casa con las calles de OpenStreetMap
// y saca los avisos: giros, glorietas contando salidas, tramos donde solo
// puede seguir el bus, carriles bus en contra dirección, laterales,
// bifurcaciones y cruces grandes.
//
// Está pensado para que lo haga GitHub en el repo idrivermadrid-data, porque
// nadie puede repasar 238 líneas calle por calle. No necesita ninguna clave.
//
//   node scripts/generar-avisos-giros.js
//
//   DATOS_DIR   carpeta con routes_shapes.gtfsdata y web/parades
//               (si no se pone, los baja del repo de datos)
//   SALIDA_DIR  dónde deja avisos_giros.json
//   LINEAS      solo estas, separadas por comas (para probar)
//
// Si no consigue bajar todas las calles termina con error y NO escribe
// nada: la app se queda con los avisos que ya hubiera.
//
// Casar el recorrido, sacar los avisos y pulirlos son las tres funciones
// del final. Van apretadas porque vienen tal cual de las pruebas hechas en
// el navegador (26-27/12/2026) y así se puede comprobar que son las mismas.
// Cambios del 29/12/2026: "Cruzas..." se pone en el cruce y no al principio
// del tramo; en las plazas se dice la calle de salida; "Glorieta" en vez de
// "Rotonda".
//
// Datos de calles: © colaboradores de OpenStreetMap (ODbL).
// ------------------------------------------------------------------
const fs = require('fs');
const path = require('path');

const DATOS_URL = 'https://raw.githubusercontent.com/tivoglio33-cloud/idrivermadrid-data/main/';
const DATOS_DIR = process.env.DATOS_DIR || '';
const SALIDA = process.env.SALIDA_DIR || path.join(__dirname, '..', 'salida');
const SERVIDORES = [
  'https://overpass-api.de/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];
const CELDA_LAT = 0.03, CELDA_LON = 0.04;   // Madrid sale en unos 40 trozos
const MAX_INTENTOS = 12;                    // por trozo
const SEPARADO_M = 18;                      // recorrido más separado de la calle que esto: aviso dudoso
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- Cuentas en metros ----------
const LAT0 = 40.42, KX = 111320 * Math.cos((LAT0 * Math.PI) / 180), KY = 110940;
const BB = {
  XY: (lat, lon) => [(lon + 3.7) * KX, (lat - LAT0) * KY],
  LL: (p) => [p[1] / KY + LAT0, p[0] / KX - 3.7],
  // Diferencia entre dos rumbos, en radianes (0 a PI).
  ad: (a, b) => { const d = Math.abs(a - b) % (2 * Math.PI); return d > Math.PI ? 2 * Math.PI - d : d; },
  // Distancia de un punto a un tramo y en qué parte del tramo cae (0 a 1).
  proj: (p, a, b) => {
    const dx = b[0] - a[0], dy = b[1] - a[1], q = dx * dx + dy * dy || 1;
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / q));
    return [Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy), t];
  },
  // El recorrido, con un punto cada "paso" metros.
  res: (P, paso) => {
    const o = [P[0]]; let falta = paso;
    for (let i = 1; i < P.length; i++) {
      const a = P[i - 1], b = P[i], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      let d = falta;
      while (d <= L) { o.push([a[0] + ((b[0] - a[0]) * d) / L, a[1] + ((b[1] - a[1]) * d) / L]); d += paso; }
      falta = d - L;
    }
    return o;
  },
};

// ---------- Plazas redondas con semáforos ----------
// OpenStreetMap no las marca como glorieta. Es la misma lista que
// src/data/glorietasExtra.ts: [lat, lon, radio en metros].
const GLORIETAS_EXTRA = [
  [40.463864, -3.616295, 35], [40.450998, -3.626498, 34], [40.48514, -3.615382, 26], [40.381436, -3.659609, 23],
  [40.428113, -3.668673, 42], [40.407747, -3.652539, 25], [40.47287, -3.648912, 33], [40.509982, -3.668271, 57],
  [40.419979, -3.68872, 40], [40.445196, -3.685524, 30], [40.440451, -3.680586, 29], [40.451854, -3.685923, 33],
  [40.452799, -3.680748, 21], [40.458624, -3.67679, 28], [40.452103, -3.690728, 48], [40.459046, -3.689999, 54],
  [40.394212, -3.694705, 43], [40.39114, -3.695156, 33], [40.405051, -3.702707, 32], [40.400783, -3.71432, 29],
  [40.470883, -3.711971, 37], [40.480547, -3.713048, 29], [40.481663, -3.705029, 35], [40.486576, -3.730617, 28],
  [40.485751, -3.716584, 23], [40.395503, -3.743573, 18],
];
function marcarGlorietas(W) {
  for (const [la, lo, r] of GLORIETAS_EXTRA) {
    const c = BB.XY(la, lo);
    for (const w of W.values()) {
      const t = w.tags;
      if (t.junction || t.oneway !== 'yes' || !/^(Plaza|Glorieta)/i.test(t.name || '') || !/primary|secondary|tertiary|residential|unclassified/.test(t.highway)) continue;
      if (Math.abs(w.geometry[0].lat - la) > 0.002 || Math.abs(w.geometry[0].lon - lo) > 0.002) continue;
      const enCirculo = w.geometry.every((p) => {
        const q = BB.XY(p.lat, p.lon);
        return Math.abs(Math.hypot(q[0] - c[0], q[1] - c[1]) - r) <= Math.max(6, r * 0.15);
      });
      if (enCirculo) t.junction = 'circular';
    }
  }
}

// ---------- Solo las calles de alrededor de cada recorrido ----------
const CUADRO_LAT = 0.003, CUADRO_LON = 0.004;
function prepararCuadros(W) {
  const ix = new Map();
  for (const w of W.values()) {
    for (const c of new Set(w.geometry.map((p) => Math.floor(p.lat / CUADRO_LAT) + '_' + Math.floor(p.lon / CUADRO_LON)))) {
      if (!ix.has(c)) ix.set(c, new Set());
      ix.get(c).add(w.id);
    }
  }
  return ix;
}
function callesCerca(R, W, ix) {
  const s = new Set();
  for (let i = 0; i < R.length; i++) {
    const a = R[Math.max(0, i - 1)], b = R[i];
    const n = Math.max(1, Math.ceil(Math.hypot((a[0] - b[0]) * KY, (a[1] - b[1]) * KX) / 150));
    for (let k = 0; k <= n; k++) {
      const y = Math.floor((a[0] + ((b[0] - a[0]) * k) / n) / CUADRO_LAT), x = Math.floor((a[1] + ((b[1] - a[1]) * k) / n) / CUADRO_LON);
      for (let u = -1; u < 2; u++) for (let v = -1; v < 2; v++) for (const id of ix.get((y + u) + '_' + (x + v)) || []) s.add(id);
    }
  }
  return new Map([...s].map((id) => [id, W.get(id)]));
}

// ---------- Un sentido de una línea ----------
// Ante la duda, no se inventa nada:
//  - Las salidas de una glorieta solo se cuentan si todas tienen nombre y el
//    número cuadra con el ángulo; si no, se dice hacia dónde se sale.
//  - Donde el recorrido no casa bien con las calles, el aviso lleva dud: 1 y
//    la app pone ahí su aviso sencillo de siempre.
function salidaClara(a) {
  const n = /segunda/.test(a.t) ? 2 : /tercera/.test(a.t) ? 3 : 4;
  if ((a.ex || []).some((x) => /sin nombre/.test(x))) return false;
  return n === 2 ? a.g <= 60 && a.g >= -75 : a.g <= -20;
}
const HACIA = { gr: 'sigue recto', gd: 'a la derecha', gi: 'a la izquierda', ui: 'cambio de sentido' };

function procesarSentido(R, paradas, W) {
  const st = paradas.map(([lat, lon]) => ({ p: BB.XY(lat, lon) }));
  const t = casar(R, st, W);
  const z = pulir(motor(t.M, W, t.S), t, W);
  const P5 = BB.res(t.M.R, 5);
  const lejos = t.M.ch.map((c, i) => BB.proj(t.M.P[i], t.S[c.s].a, t.S[c.s].b)[0]);
  const A = z.A.filter((a, i) => {   // "sigue recto por X" dos veces seguidas
    const b = z.A[i - 1];
    return !(b && /^(Mantente|Sigue recto)/.test(a.t) && a.t === b.t && a.c === b.c && a.m - b.m < 250);
  });
  const avisos = A.map((a) => {
    if (a.rot && /salida/.test(a.t) && !salidaClara(a)) a.t = a.t.replace(/(segunda|tercera|cuarta) salida/, HACIA[a.k]);
    let sep = 0;
    for (let m = a.m; m <= a.m + (a.rot ? 90 : 60); m += 10) sep = Math.max(sep, lejos[Math.min(lejos.length - 1, Math.round(m / 10))]);
    const dud = sep > SEPARADO_M || z.corte.some((c) => c >= a.m - 30 && c <= a.m + 70);
    const [lat, lon] = BB.LL(P5[Math.max(0, Math.min(P5.length - 1, Math.round(a.m / 5)))]);
    const x = { m: a.m, k: a.k, t: a.t, c: a.c || '', p: [+lat.toFixed(5), +lon.toFixed(5)] };
    if (a.rot) x.g = a.g;            // ángulo de salida, para el dibujo de la glorieta
    if (a.mas) x.mas = 1;            // aviso de relleno ("sigue recto")
    if (a.hasta) x.hasta = a.hasta;  // hasta dónde llega el carril bus
    if (dud) x.dud = 1;
    return x;
  });
  return { largo: P5.length * 5, avisos };
}

// ---------- Datos ----------
async function leer(ruta) {
  if (DATOS_DIR) return JSON.parse(fs.readFileSync(path.join(DATOS_DIR, ruta), 'utf8'));
  const r = await fetch(DATOS_URL + ruta);
  if (!r.ok) throw new Error('Error ' + r.status + ' en ' + ruta);
  return r.json();
}

async function bajarCalles(celdas) {
  const W = new Map();
  let srv = 0;
  for (const c of celdas) {
    const [a, o] = c.split('_').map(Number);
    const caja = [a * CELDA_LAT - 0.0005, o * CELDA_LON - 0.0005, (a + 1) * CELDA_LAT + 0.0005, (o + 1) * CELDA_LON + 0.0005].map((x) => x.toFixed(4)).join();
    const q = '[out:json][timeout:90];way[highway~"^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|service|busway|pedestrian|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link)$"][service!~"parking_aisle|driveway"](' + caja + ');out body geom qt;';
    let bien = false, ultimo = '';
    for (let i = 0; i < MAX_INTENTOS && !bien; i++) {
      try {
        const r = await fetch(SERVIDORES[srv % SERVIDORES.length], {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'iDriverMadrid (idriversupport@gmail.com)' },
          body: 'data=' + encodeURIComponent(q),
          signal: AbortSignal.timeout(120000),
        });
        if (!r.ok) throw new Error('Error ' + r.status);
        const j = await r.json();
        if (j.remark) throw new Error(j.remark);
        for (const w of j.elements) W.set(w.id, w);
        bien = true;
        await esperar(3000);
      } catch (e) {
        ultimo = String(e?.message ?? e);
        srv++;
        await esperar(10000 + 5000 * i);
      }
    }
    if (!bien) throw new Error('No se pudo bajar el trozo ' + c + ': ' + ultimo);
    console.log('Trozo ' + c + ' (' + W.size + ' calles)');
  }
  return W;
}

async function main() {
  const shapes = await leer('routes_shapes.gtfsdata');
  const codigos = Object.fromEntries((await leer('web/lineas.json')).features.map((f) => [f.properties.NOM_LINIA, f.properties.CODI_LINIA]));
  const solo = (process.env.LINEAS || '').split(',').map((x) => x.trim().toUpperCase()).filter(Boolean);
  const nombres = Object.keys(shapes).filter((n) => !solo.length || solo.includes(n));
  const celdas = new Set();
  for (const n of nombres) for (const v of shapes[n].variantes || []) for (const d of ['ida', 'vuelta']) for (const p of v[d] || []) {
    celdas.add(Math.floor(p[0] / CELDA_LAT) + '_' + Math.floor(p[1] / CELDA_LON));
  }
  console.log(nombres.length + ' líneas, ' + celdas.size + ' trozos de mapa');
  const W = await bajarCalles([...celdas]);
  marcarGlorietas(W);
  const cuadros = prepararCuadros(W);

  const lineas = {}, fallos = [];
  let total = 0, dudosos = 0;
  for (const n of nombres) {
    let paradas = [];
    try { paradas = (await leer('web/parades/' + codigos[n] + '.json')).features; } catch (e) { console.warn('Sin paradas de la ' + n + ': ' + e.message); }
    const v = (shapes[n].variantes || [])[0];
    if (!v) continue;
    lineas[n] = {};
    for (const d of ['ida', 'vuelta']) {
      if (!v[d] || v[d].length < 2) continue;
      try {
        const st = paradas.filter((f) => f.properties.ID_SENTIT === (d === 'ida' ? 1 : 2)).sort((a, b) => a.properties.ORDRE - b.properties.ORDRE)
          .map((f) => [f.geometry.coordinates[1], f.geometry.coordinates[0]]);
        const r = procesarSentido(v[d], st, callesCerca(v[d], W, cuadros));
        lineas[n][d] = r;
        total += r.avisos.length;
        dudosos += r.avisos.filter((a) => a.dud).length;
      } catch (e) {
        fallos.push(n + ' ' + d + ': ' + (e?.message ?? e));
      }
    }
  }
  console.log(total + ' avisos, ' + dudosos + ' dudosos, ' + fallos.length + ' fallos');
  fallos.forEach((f) => console.warn('FALLO ' + f));
  if (fallos.length > nombres.length * 0.1) throw new Error('Demasiados fallos: no se escribe nada');
  fs.mkdirSync(SALIDA, { recursive: true });
  fs.writeFileSync(path.join(SALIDA, 'avisos_giros.json'), JSON.stringify({ generado: new Date().toISOString(), fuente: 'OpenStreetMap (ODbL)', lineas }));
}

// ---------- Casar el recorrido con las calles ----------
const casar = function(R,st,W){/* prepara calles y casa el recorrido; devuelve M y S */const XY=BB.XY,S=[],out=new Map();
for(const w of W.values()){const t=w.tags,h=t.highway,bus=/yes|designated/.test(t.bus||'')||/yes|designated/.test(t.psv||'')||h==='busway';if(/no|private/.test(t.access||'')&&!bus)continue;if(h==='service'&&/parking_aisle|driveway/.test(t.service||''))continue;const one=t.oneway==='yes'||t.oneway==='1'||/roundabout|circular/.test(t.junction||'')||/motorway/.test(h),rev=t.oneway==='-1',bn=t['oneway:psv']==='no'||t['oneway:bus']==='no'||/opposite/.test((t.busway||'')+(t['busway:left']||''));const pen=h==='pedestrian'&&!bus?14:h==='service'&&!bus?5:h==='living_street'?2:0,g=w.geometry.map(p=>XY(p.lat,p.lon));for(let i=1;i<g.length;i++){const mk=(a,b,na,nb,c)=>{const L=Math.hypot(b[0]-a[0],b[1]-a[1]);if(L>.01)S.push({a,b,na,nb,L,h:Math.atan2(b[0]-a[0],b[1]-a[1]),w:w.id,pen:pen+(c?3:0)})};if(!rev)mk(g[i-1],g[i],w.nodes[i-1],w.nodes[i]);if(rev||!one||bn)mk(g[i],g[i-1],w.nodes[i],w.nodes[i-1],one&&bn)}}
S.forEach((s,i)=>{(out.get(s.na)||out.set(s.na,[]).get(s.na)).push(i)});const rej=new Map(),K=60;S.forEach((s,i)=>{for(let x=Math.floor((Math.min(s.a[0],s.b[0])-40)/K);x<=Math.floor((Math.max(s.a[0],s.b[0])+40)/K);x++)for(let y=Math.floor((Math.min(s.a[1],s.b[1])-40)/K);y<=Math.floor((Math.max(s.a[1],s.b[1])+40)/K);y++){const k=x+'_'+y;(rej.get(k)||rej.set(k,[]).get(k)).push(i)}});
const RR=R.map(p=>XY(p[0],p[1])),P=BB.res(RR,10),n=P.length,near={};let j=0;for(const s of st){let bd=1e9,bi=j;for(let i=j;i<n;i++){const d=Math.hypot(P[i][0]-s.p[0],P[i][1]-s.p[1]);if(d<bd-1&&(bd>60||i<bi+30)){bd=d;bi=i}}s.i=bi;if(bd<60){j=bi;for(let q=bi-2;q<=bi+2;q++)near[q]=s.p}}
const hd=P.map((p,i)=>{const a=P[Math.max(0,i-1)],b=P[Math.min(n-1,i+1)];return Math.atan2(b[0]-a[0],b[1]-a[1])});const bk=[];let prev=null;
for(let i=0;i<n;i++){const p=P[i],c=[];for(const s of rej.get(Math.floor(p[0]/K)+'_'+Math.floor(p[1]/K))||[]){const z=S[s],[d,t]=BB.proj(p,z.a,z.b),da=BB.ad(hd[i],z.h);if(d>40||da>1.6)continue;let e=(d/9)**2+(da/.6)**2+z.pen;if(near[i])e+=Math.min(6,(BB.proj(near[i],z.a,z.b)[0]/9)**2*.5);c.push({s,t,e})}c.sort((a,b)=>a.e-b.e);const cur=c.slice(0,9).map(c=>({...c,c:prev?1e9:c.e,b:-1}));
if(prev)prev.forEach((q,qi)=>{const z=S[q.s],D=new Map([[z.nb,z.L*(1-q.t)]]),Q=[z.nb];while(Q.length){const u=Q.shift(),du=D.get(u);if(du>70)continue;for(const e of out.get(u)||[]){const v=S[e].nb,nd=du+S[e].L;if(nd<(D.get(v)??1e9)){D.set(v,nd);Q.push(v)}}}cur.forEach(c=>{let nd=1e9;if(c.s===q.s&&c.t>=q.t-.001)nd=(c.t-q.t)*z.L;const y=D.get(S[c.s].na);if(y!==undefined)nd=Math.min(nd,y+c.t*S[c.s].L);if(c.s===q.s&&c.t<q.t)nd=0;const v=q.c+(nd>90?30:Math.abs(nd-10)/6)+c.e;if(v<c.c){c.c=v;c.b=qi}})});if(cur.length)prev=cur;bk.push(cur)}
const ch=[];let i=n-1;while(i>0&&!bk[i].length)i--;let ix=bk[i].reduce((m,c,q)=>c.c<bk[i][m].c?q:m,0),vac=0;for(;i>=0;i--){const c=bk[i][ix];if(!c){vac++;ch[i]=null;continue}ch[i]=c;ix=c.b;if(ix<0)ix=0}
for(let i=0;i<n;i++)if(!ch[i])ch[i]=ch.slice(i).find(x=>x)||ch.slice(0,i).reverse().find(x=>x);
return{M:{R:RR,P,ch,hd,st,vac,dmed:ch.map((c,i)=>BB.proj(P[i],S[c.s].a,S[c.s].b)[0]).sort((a,b)=>a-b)[Math.floor(n*.95)]},S}};

// ---------- Sacar los avisos ----------
const motor = function(M,W,S){
const T=w=>W.get(w).tags,G=(a,b)=>{let x=(a-b)*180/Math.PI;return Math.round(((x+540)%360+360)%360-180)};
const cl={motorway:5,trunk:5,primary:4,secondary:3,tertiary:2,unclassified:1,residential:1,living_street:1};
const isR=t=>/roundabout|circular/.test(t.junction||'');const base=n=>(n||'').replace(/\s*\(.*?\)/g,'').trim();
const outN=new Map();S.forEach((s,i)=>{(outN.get(s.na)||outN.set(s.na,[]).get(s.na)).push(i)});
// 1. camino completo tramo a tramo
const seq=[];M.ch.forEach((c,i)=>{if(c&&seq.at(-1)?.s!==c.s)seq.push({s:c.s,m:i*10})});const E=[seq[0]];
for(let i=1;i<seq.length;i++){const a=S[seq[i-1].s],b=seq[i],t=S[b.s].na;if(a.nb!==t){const D=new Map([[a.nb,[0]]]),Q=[a.nb];while(Q.length){const u=Q.shift(),du=D.get(u)[0];if(du>80)continue;for(const e of outN.get(u)||[]){const v=S[e].nb,nd=du+S[e].L;if(nd<(D.get(v)?.[0]??1e9)){D.set(v,[nd,u,e]);Q.push(v)}}}if(D.has(t)){const ed=[];let u=t;while(D.get(u)[2]!==undefined){ed.unshift(D.get(u)[2]);u=D.get(u)[1]}ed.forEach(e=>E.push({s:e,m:b.m-5}))}else E.corte=(E.corte||[]).concat(b.m)}E.push(b)}
// salidas que se dejan en cada nudo, también las pequeñas (parking), con su lado
const nod=new Map();for(const w of W.values()){const t=w.tags;if(/pedestrian/.test(t.highway)||/driveway/.test(t.service||'')||(/no|private/.test(t.access||'')&&!/yes|designated/.test((t.psv||'')+(t.bus||''))))continue;w.nodes.forEach((n,i)=>{(nod.get(n)||nod.set(n,[]).get(n)).push([w,i])})}
const xy=p=>BB.XY(p.lat,p.lon);
const sal=(n,desde,mios)=>{const o=[];for(const[w,i]of nod.get(n)||[]){if(mios.has(w.id))continue;const t=w.tags,one=t.oneway==='yes'||isR(t)||/motorway/.test(t.highway),c=cl[t.highway.replace('_link','')]||0;for(const d of[1,-1]){const j=i+d;if(j<0||j>=w.nodes.length)continue;const va=t.oneway==='-1'?d<0:(!one||d>0);if(!va)continue;const a=xy(w.geometry[i]),b=xy(w.geometry[j]);o.push({n:base(t.name),c,ang:G(Math.atan2(b[0]-a[0],b[1]-a[1]),desde),w:w.id,anillo:isR(t),srv:t.highway==='service',bus:/designated/.test((t.psv||'')+(t.bus||''))})}}return o};
const mios=new Set(E.map(e=>S[e.s].w));
// 2. propiedades por metro
const P=BB.res(M.R,5),n=P.length,at=i=>P[Math.max(0,Math.min(n-1,i))],hh=(i,j)=>{const a=at(i),b=at(j);return Math.atan2(b[0]-a[0],b[1]-a[1])};
const tg=m=>{const c=M.ch[Math.max(0,Math.min(M.ch.length-1,Math.round(m/10)))];return T(S[c.s].w)},nom=m=>base(tg(m).name);
const pza=n=>/^(plaza|glorieta|plazuela)\b/i.test(n);const nomLargo=(m)=>{for(let q=m;q<m+150;q+=10)if(nom(q)&&!isR(tg(q))&&!pza(nom(q)))return nom(q);for(let q=m;q<m+90;q+=10)if(nom(q)&&!isR(tg(q)))return nom(q);return nom(m)};
const solo=m=>{const c=M.ch[Math.round(m/10)];if(!c)return false;const z=S[c.s],w=W.get(z.w),t=w.tags,k=w.nodes[w.nodes.indexOf(z.na)+1]===z.nb?'forward':'backward';const L=t['psv:lanes:'+k]||t['bus:lanes:'+k]||(t.oneway==='yes'?t['psv:lanes']||t['bus:lanes']:'')||'';return L?L.split('|').every(x=>x==='designated'):(/designated/.test((t.psv||'')+(t.bus||''))||t.highway==='busway')&&!t['psv:lanes:'+(k==='forward'?'backward':'forward')]};
const A=[],add=(m,k,t,c,x)=>A.push({m:Math.max(0,Math.round(m/5)*5),k,t,c:c||'',...x});
// 3. rotondas y plazas: se cuentan las salidas que se dejan atrás
const rot=[];E.forEach((e,i)=>{if(!isR(T(S[e.s].w)))return;const r=rot.at(-1);if(r&&e.m-r.b<=40)r.b=e.m,r.j=i;else rot.push({a:e.m,b:e.m,i,j:i})});
for(const r of rot){let i0=r.i;while(i0>0&&r.a-E[i0-1].m<=35)i0--;const ex=[];let ult='';for(let i=i0;i<=r.j;i++){const z=S[E[i].s],sg=E[i+1]&&S[E[i+1].s];for(const s of sal(z.nb,z.h,mios)){const yo=sg?G(sg.h,z.h):0;if(s.anillo||s.ang<yo+8||s.ang>165)continue;if(!s.c&&!s.srv)continue;const id=s.n||'#'+s.w;if(id===ult||ex.some(x=>x.id===id))continue;ult=id;ex.push({id,n:s.n,ang:s.ang,m:E[i].m})}}
let g=G(hh((r.b+15)/5,(r.b+60)/5),hh((r.a-60)/5,(r.a-15)/5));const ca=nomLargo(r.b+15);r.ex=ex;const dir=Math.abs(g)<35?['gr','sigue recto']:g>150||g<-150?['ui','cambio de sentido']:g>0?['gd','a la derecha']:['gi','a la izquierda'];
const ord=['primera','segunda','tercera','cuarta','quinta','sexta','séptima'][ex.length];add(r.a-30,dir[0],'Glorieta: '+(ex.length&&ex.length<4&&dir[0]!=='ui'&&!ex.some(x=>x.n&&x.n===ca)?ord+' salida':dir[1]),ca,{rot:1,g,ex:ex.map(x=>x.n||'(calle sin nombre)')})}
const enR=m=>rot.some(r=>m>=r.a-45&&m<=r.b+45);
// 4. giros
const dh=[];for(let i=0;i<n;i++)dh[i]=G(hh(i+1,i+7),hh(i-7,i-1));let i=0;while(i<n){if(Math.abs(dh[i])<28){i++;continue}let j=i,p=i;while(j<n&&Math.abs(dh[j])>=28&&Math.sign(dh[j])===Math.sign(dh[i])){if(Math.abs(dh[j])>Math.abs(dh[p]))p=j;j++}const m=p*5,to=G(hh(j+1,j+7),hh(i-7,i-1)),a=nom(i*5-25),b=nomLargo(j*5+15),g=Math.abs(to)<Math.abs(dh[p])?dh[p]:to;if(!enR(m)&&i>1&&j<n-3){if(Math.abs(g)>=58)add(m-10,g>0?'d':'i',Math.abs(g)>150?'Cambio de sentido':'Gira a la '+(g>0?'derecha':'izquierda'),b,{g});else if(a!==b)add(m-10,g>0?'ld':'li','Ligero a la '+(g>0?'derecha':'izquierda'),b,{g})}i=j}
// 5. solo puede seguir el bus: siempre se avisa
let q=null;for(let m=0;m<M.ch.length*10;m+=10){const s=solo(m);if(s&&q===null)q=m;if((!s||m>=M.ch.length*10-10)&&q!==null){let f=m;while(f<m+60&&!solo(f))f+=10;if(solo(f)&&f<M.ch.length*10-10){m=f;continue}{const uno=x=>{const c=M.ch[Math.round(x/10)];if(!c)return 0;const z=S[c.s],w=W.get(z.w),t=w.tags,k=w.nodes[w.nodes.indexOf(z.na)+1]===z.nb?'forward':'backward';return t['lanes:'+k]==='1'&&nom(x)===nom(q+10)};let b=q;while(b>q-100&&b>0&&uno(b-10))b-=10;if(b>q-100)q=b}if(m-q>=30)A.push({m:Math.max(0,q-5),k:'bus',t:'Sigue por el carril bus',c:nom(q+10),hasta:m,solo:1});q=null}}
// 6. la calle se parte en dos
for(let i=1;i<E.length-1;i++){const z=S[E[i].s],v=S[E[i+1].s],yo=G(v.h,z.h),m=E[i+1].m;if(enR(m))continue;for(const s of sal(z.nb,z.h,mios)){if(!(s.c>=1||s.bus)||Math.abs(s.ang)>40||Math.abs(yo)>45||Math.abs(s.ang-yo)<10||s.c<(cl[T(z.w).highway.replace('_link','')]||0)-2)continue;if(solo(m+10)&&solo(m-30)&&!s.bus)continue;if(Math.abs(yo)<10&&Math.abs(s.ang)>=20){if(s.c>=2&&!A.some(a=>Math.abs(a.m-m)<90))add(m-10,'r','Sigue recto',s.n&&s.n!==nom(m+20)?'No cojas '+s.n:nomLargo(m+10),{mas:1});continue}const la=yo>s.ang?'derecha':'izquierda';if(!A.some(a=>Math.abs(a.m-m)<45))add(m-10,'l'+la[0],'Mantente a la '+la,nomLargo(m+10),{horq:s.n})}}
// 7. cruces grandes y cambios de nombre
for(let i=0;i<E.length-1;i++){const z=S[E[i].s],m=E[i+1].m;if(enR(m))continue;for(const[w]of nod.get(z.nb)||[]){const t=w.tags,c=cl[t.highway.replace('_link','')]||0;if(mios.has(w.id)||c<3||!base(t.name)||base(t.name)===nom(m)||base(t.name)===nom(m+40)||base(t.name)===nom(m-40))continue;if(!A.some(a=>a.m>m-160&&a.m<m+110))add(m-10,'r','Sigue recto','Cruzas '+base(t.name),{mas:1})}}
for(let m=30;m<M.ch.length*10-250;m+=10){const a=nom(m-10),b=nom(m);if(a&&b&&a!==b&&!enR(m)){let l=0;while(l<300&&nom(m+l)===b)l+=10;if(l>=240&&!A.some(x=>Math.abs(x.m-m)<90))add(m-5,'r','Sigue recto',b,{mas:1})}}
A.sort((a,b)=>a.m-b.m);
// carril bus pegado a otro aviso: se juntan
for(let i=A.length-1;i>=0;i--){const a=A[i];if(!a.solo)continue;const p=A.filter(x=>x!==a&&!x.solo&&x.k!=='r'&&a.m-x.m<=40&&x.m-a.m<=45).sort((x,y)=>Math.abs(x.m-a.m)-Math.abs(y.m-a.m))[0];if(p){p.bus=1;p.t+=', por el carril bus';A.splice(i,1)}}
return{A,corte:E.corte||[],rot}};

// ---------- Pulirlos ----------
const pulir = function(z,t,W){const base=n=>(n||'').replace(/\s*\(.*?\)/g,'').trim(),A=z.A,M=t.M,S=t.S,mis=new Set(M.ch.map(c=>S[c.s].w)),idx=new Map();for(const w of W.values())for(const n of w.nodes)(idx.get(n)||idx.set(n,[]).get(n)).push(w);const way=m=>W.get(S[M.ch[Math.max(0,Math.min(M.ch.length-1,Math.round(m/10)))].s].w);
// a) carril bus en contra dirección
const contra=m=>{const c=M.ch[Math.round(m/10)];if(!c)return false;const q=S[c.s],w=W.get(q.w),t=w.tags,f=w.nodes[w.nodes.indexOf(q.na)+1]===q.nb;return t.oneway==='yes'&&!f&&(t['oneway:psv']==='no'||t['oneway:bus']==='no')};
for(const a of A)if((a.solo||a.bus)&&[20,40,60,80].filter(x=>contra(a.m+x)).length>=2)a.t=a.t.replace('por el carril bus','carril bus en contra dirección');
// b) antes del giro se cruza la misma avenida: primero cruzar, luego girar
for(let i=0;i<A.length;i++){const a=A[i];if(!/^(Gira|Ligero)/.test(a.t)||!a.c)continue;let cr=0;for(let m=a.m-40;m<=a.m+10;m+=10){const q=S[M.ch[Math.max(0,Math.round(m/10))]?.s];if(!q||base(W.get(q.w).tags.name)===a.c)continue;for(const n of[q.na,q.nb]){const ws=idx.get(n)||[];if(ws.some(w=>mis.has(w.id)&&base(w.tags.name)===a.c))continue;for(const w of ws)if(!mis.has(w.id)&&base(w.tags.name)===a.c&&!/pedestrian|service/.test(w.tags.highway))cr=1}}
const lado=/izquierda/.test(a.t)?'izquierda':'derecha',lat=/lateral/.test(way(a.m+25).tags.name||''),b=A[i+1],sigue=b&&b.m-a.m<=70&&/^(Gira|Ligero)/.test(b.t)&&/izquierda/.test(b.t)!==/izquierda/.test(a.t)&&!(A[i+2]?.rot&&A[i+2].m-b.m<60);
if(cr&&lat){a.t='Cruza '+a.c+' y '+(lat?'coge el lateral a la '+lado:'gira a la '+lado);a.c='';a.m-=25;a.cruza=1}
if(sigue){a.t+=(a.cruza||a.c===b.c||!a.c?'':', '+a.c)+', y enseguida a la '+(/izquierda/.test(b.t)?'izquierda':'derecha');a.c=b.c;A.splice(i+1,1)}}return z};

module.exports = { BB, procesarSentido, prepararCuadros, callesCerca, marcarGlorietas };
if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });
