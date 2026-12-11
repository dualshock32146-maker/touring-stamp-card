'use strict';
/* ルート設計（旧「都内ツーリング ルート設計」をツーリングスタンプカードに統合）
   候補地：スタンプのスポット（道の駅・ダム・牧場）＋都内の観光スポット（js/sights.js）＋地図で選んだ地点
   ルート：Valhalla（FOSSGIS 公開サーバー、motorcycle）。区間ごとに下道／高速を選べる。首都高区間は出入口を指定
   天気：Open-Meteo（地図タブと同じキャッシュ）で各地点の到着時刻の予報。渋滞：TomTom（任意キー）＋外部サイト
   G は index.html 本体が公開する共有オブジェクト */
(() => {
const G = window.G; if (!G) return;
const $ = id => document.getElementById(id);
const esc = G.esc;
const B = Object.fromEntries(SIGHTS.map(s => [s.id, s]));
const RAMP = Object.fromEntries(RAMPS.map(r => [r[0], { name: r[0], lat: r[1], lng: r[2] }]));
const JCT = Object.fromEntries(JCTS.map(r => [r[0], { name: r[0], lat: r[1], lng: r[2] }]));
const GCAT = { m: ['道の駅', '#b8322a'], d: ['ダム', '#24507a'], f: ['牧場', '#4f7d32'] };
const GSTAY = { m: 20, d: 20, f: 45 };
const GMOOD = { m: ['michi'], d: ['dam', 'mtn'], f: ['farm', 'mtn'] };
const ALLMOODS = { ...MOODS, michi: '道の駅', dam: 'ダム', farm: '牧場' };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const status = t => { $('rStatus').textContent = t || ''; $('rStatus').hidden = !t; };
const sname = s => s.c === 'm' ? s.n.replace(/^道の駅\s*/, '道の駅 ') : s.n;

// 「辰巳JCT」のように番号なしで入力されたら、候補のうち基準点に近いものを選ぶ
function resolve(dict, name, near) {
  name = name.replace(/ジャンクション/g, 'JCT').replace(/(出入口|入口|出口)$/, '').trim();
  if (dict[name]) return name;
  const c = Object.keys(dict).filter(k => k.startsWith(name + '（'));
  if (!c.length) return null;
  return near ? c.sort((a, b) => hav(dict[a], near) - hav(dict[b], near))[0] : c[0];
}

/* ---------- state ---------- */
const KEY = 'goshuin-route', TTKEY = 'goshuin-tomtom';
let st = { start: 'omiya', custom: null, dep: '09:00', day: '0', loop: true, backHw: false, items: [], pace: '1' };
let saved = [], prev = null, ttKey = '';
const fixItem = it => (it && it.t === 'spot' && SIGHT_ALIAS[it.id]) ? { ...it, t: 'g', id: SIGHT_ALIAS[it.id] } : it;
const okItem = it => it && (it.t === 'pt' || (it.t === 'spot' && B[it.id]) || (it.t === 'g' && G.byId[it.id]) || (it.t === 'sh' && RAMP[it.a] && RAMP[it.b]));
try {
  let d = JSON.parse(localStorage.getItem(KEY) || 'null');
  // 旧アプリ（同じドメインの tokyo-touring-route）の保存データがあれば引き継ぐ
  if (!d) { const o = JSON.parse(localStorage.getItem('ttr.v1') || 'null'); if (o) d = o; }
  if (d) { Object.assign(st, d.st || {}); saved = d.saved || []; }
  ttKey = localStorage.getItem(TTKEY) || localStorage.getItem('ttr.tomtom') || '';
} catch (e) { }
st.items = (st.items || []).map(fixItem).filter(okItem);
saved.forEach(r => { r.items = (r.items || []).map(fixItem).filter(okItem); });
const persist = () => { try { localStorage.setItem(KEY, JSON.stringify({ st, saved })); if (ttKey) localStorage.setItem(TTKEY, ttKey); else localStorage.removeItem(TTKEY); } catch (e) { } };
persist();
const snap = () => { prev = JSON.stringify(st.items); };

/* ---------- geometry helpers ---------- */
const hav = (a, b) => { const t = Math.PI / 180, dl = (b.lat - a.lat) * t, dg = (b.lng - a.lng) * t; const h = Math.sin(dl / 2) ** 2 + Math.cos(a.lat * t) * Math.cos(b.lat * t) * Math.sin(dg / 2) ** 2; return 2 * 6371 * Math.asin(Math.sqrt(h)); };
const in23 = p => p.lng > 139.6 && p.lng < 139.95 && p.lat < 35.82 && p.lat > 35.52;
function decode(str, p = 1e6) {
  let i = 0, lat = 0, lng = 0; const out = [];
  while (i < str.length) {
    let b, sh = 0, r = 0;
    do { b = str.charCodeAt(i++) - 63; r |= (b & 31) << sh; sh += 5; } while (b >= 32);
    lat += (r & 1) ? ~(r >> 1) : (r >> 1); sh = 0; r = 0;
    do { b = str.charCodeAt(i++) - 63; r |= (b & 31) << sh; sh += 5; } while (b >= 32);
    lng += (r & 1) ? ~(r >> 1) : (r >> 1);
    out.push([lat / p, lng / p]);
  }
  return out;
}
const fmt = m => { m = Math.max(0, Math.round(m)); return Math.floor(m / 60) + ':' + String(m % 60).padStart(2, '0'); };
const clock = m => { const d = Math.floor(m / 1440); m = ((Math.round(m) % 1440) + 1440) % 1440; return (d > 0 ? '翌' : '') + String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'); };
const depDate = () => { const d = new Date(); d.setDate(d.getDate() + Number(st.day)); const [h, m] = st.dep.split(':').map(Number); d.setHours(h, m, 0, 0); return d; };
function sunsetMin(date, lat, lng) {
  const n = Math.floor((date - new Date(date.getFullYear(), 0, 0)) / 864e5), t = Math.PI / 180;
  const dec = 23.44 * Math.sin(2 * Math.PI * (284 + n) / 365), Bq = 2 * Math.PI * (n - 81) / 364;
  const eq = 9.87 * Math.sin(2 * Bq) - 7.53 * Math.cos(Bq) - 1.5 * Math.sin(Bq);
  const ha = Math.acos((Math.sin(-0.833 * t) - Math.sin(lat * t) * Math.sin(dec * t)) / (Math.cos(lat * t) * Math.cos(dec * t))) / t;
  return 720 - 4 * lng - eq + 540 + 4 * ha;
}

/* ---------- candidates (スタンプのスポット＋都内スポット) ---------- */
// key: 'g:m123' / 'spot:gate'
function cand(key) {
  const [t, id] = key.split(':');
  if (t === 'g') { const s = G.byId[id]; if (!s) return null; return { key, t, id, name: sname(s), lat: s.la, lng: s.lo, cat: s.c, color: GCAT[s.c][1], catName: GCAT[s.c][0], stay: GSTAY[s.c], mood: GMOOD[s.c], note: [s.p + ' ' + s.t, s.x, s.k].filter(Boolean).join(' / '), got: G.visits.has(id), photo: '' }; }
  const s = B[id]; if (!s) return null;
  return { key, t: 'spot', id, name: s.name, lat: s.lat, lng: s.lng, cat: s.cat, color: SIGHT_CATS[s.cat][1], catName: SIGHT_CATS[s.cat][0], stay: s.stay, mood: s.mood, note: s.note, photo: s.photo, got: false };
}
const ALLKEYS = [...G.SPOTS.filter(s => !s.z).map(s => 'g:' + s.id), ...SIGHTS.map(s => 'spot:' + s.id)];
const itemKey = it => it.t === 'g' ? 'g:' + it.id : it.t === 'spot' ? 'spot:' + it.id : null;
const inRoute = () => new Set(st.items.map(itemKey).filter(Boolean));

/* ---------- plan: nodes and legs ---------- */
const STARTS2 = { ...STARTS };
function startNode() {
  if (st.start === 'custom' && st.custom) return { name: st.custom.name, lat: st.custom.lat, lng: st.custom.lng, kind: 'S' };
  const s = STARTS2[st.start] || STARTS2.omiya; return { name: s[0], lat: s[1], lng: s[2], kind: 'S' };
}
function itemPos(it) {
  if (it.t === 'sh') return RAMP[it.a];
  if (it.t === 'pt') return it;
  return cand(itemKey(it));
}
function buildPlan() {
  const nodes = [startNode()], legs = [];
  let hwOnlyPrev = false;
  st.items.forEach((it, i) => {
    const from = nodes.length - 1;
    if (it.t === 'sh') {
      const a = RAMP[it.a], b = RAMP[it.b];
      nodes.push({ name: a.name + ' 入口', lat: a.lat, lng: a.lng, kind: 'in', item: i, stay: 0 });
      legs.push({ from, to: nodes.length - 1, hw: hwOnlyPrev || !!it.hw, via: [], item: i });
      nodes.push({ name: b.name + ' 出口', lat: b.lat, lng: b.lng, kind: 'out', item: i, stay: 0 });
      legs.push({ from: nodes.length - 2, to: nodes.length - 1, hw: true, via: (it.via || []).map(v => JCT[v] || RAMP[v]).filter(Boolean), sh: true });
      hwOnlyPrev = false;
    } else {
      const p = itemPos(it), only = it.t === 'spot' && !!HW_ONLY[it.id];
      nodes.push({ name: p.name, lat: p.lat, lng: p.lng, kind: 'stop', item: i, stay: Number(it.stay) || 0, key: itemKey(it), cat: p.cat });
      legs.push({ from, to: nodes.length - 1, hw: only || hwOnlyPrev || !!it.hw, via: [], item: i });
      hwOnlyPrev = only;
    }
  });
  if (st.loop && st.items.length) { nodes.push({ ...nodes[0], kind: 'G' }); legs.push({ from: nodes.length - 2, to: nodes.length - 1, hw: hwOnlyPrev || !!st.backHw, via: [], item: 'back' }); }
  return { nodes, legs };
}

/* ---------- network ---------- */
const cache = new Map();
async function getJSON(url, opt) {
  const k = url + (opt && opt.body || '');
  if (cache.has(k)) return cache.get(k);
  const r = await fetch(url, opt);
  if (!r.ok) { const t = await r.text().catch(() => ''); throw new Error(r.status + ' ' + t.slice(0, 120)); }
  const j = await r.json(); cache.set(k, j); return j;
}
let lastValhalla = 0;
// 公開サーバーは1回10地点まで。多いときは前の区切りの地点を重ねて分割し、経由（through）の地点で切った区間はつなぎ直す
const VMAX = 10;
async function valhalla(points, hw) {
  if (points.length <= VMAX) return valhallaOne(points, hw);
  const out = []; let i = 0, join = false;
  while (i < points.length - 1) {
    const end = Math.min(i + VMAX - 1, points.length - 1);
    const res = await valhallaOne(points.slice(i, end + 1).map((p, k, a) => (k === 0 || k === a.length - 1) ? { ...p, through: false } : p), hw);
    if (join && out.length && res.length) { const a = out[out.length - 1], b = res.shift(); a.coords = a.coords.concat(b.coords.slice(1)); a.km += b.km; a.sec += b.sec; }
    out.push(...res); join = !!points[end].through; i = end;
  }
  return out;
}
async function valhallaOne(points, hw) {
  const wait = 1100 - (Date.now() - lastValhalla); if (wait > 0) await sleep(wait);
  lastValhalla = Date.now();
  const body = {
    locations: points.map(p => ({ lat: +p.lat.toFixed(6), lon: +p.lng.toFixed(6), type: p.through ? 'through' : 'break' })),
    costing: 'motorcycle',
    costing_options: { motorcycle: hw ? { use_highways: 1, use_tolls: 1, use_trails: 0 } : { use_highways: 0, use_tolls: 0, use_trails: 0 } },
    units: 'kilometers', directions_type: 'none'
  };
  const j = await getJSON('https://valhalla1.openstreetmap.de/route?json=' + encodeURIComponent(JSON.stringify(body)));
  return j.trip.legs.map(l => ({ coords: decode(l.shape), km: l.summary.length, sec: l.summary.time }));
}
const OVERPASS = ['https://overpass.kumi.systems/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter', 'https://overpass.private.coffee/api/interpreter', 'https://overpass-api.de/api/interpreter'];
async function overpass(q) {
  let err;
  for (const u of OVERPASS) {
    try { return await getJSON(u, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'data=' + encodeURIComponent(q) }); }
    catch (e) { err = e; }
  }
  throw err;
}
async function tomtom(points, hw) {
  const d = depDate(), now = new Date();
  const pad = n => String(n).padStart(2, '0');
  const depart = d > now ? `&departAt=${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:00%2B09:00` : '';
  const loc = points.map(p => p.lat.toFixed(6) + ',' + p.lng.toFixed(6)).join(':');
  // 旧API（routing/1）は日本の渋滞データを持たないため、日本も対象の Orbis API を使う（二輪の指定はないので乗用車で計算）
  const url = `https://api.tomtom.com/maps/orbis/routing/calculateRoute/${loc}/json?apiVersion=2&key=${encodeURIComponent(ttKey)}&travelMode=car&traffic=live&routeType=fast&computeTravelTimeFor=all${hw ? '' : '&avoid=motorways&avoid=tollRoads'}${depart}`;
  const j = await getJSON(url);
  return j.routes[0].legs.map(l => l.summary);
}

/* ---------- map ---------- */
// レンダラーは1つに統一する（canvasが2枚重なると下側の点にカーソル・タップが届かない）
const rend = L.canvas({ tolerance: 10, padding: .3 });
const map = L.map('rmap', { zoomControl: true, renderer: rend }).setView([35.9, 139.5], 8);
G.compactAttr(map);
// 背景地図は地図タブと同じ選択肢・同じ選択（右上のレイヤー切替で選ぶ）
const BASE = G.makeBases();
BASE[G.baseGet()].addTo(map);
map.on('baselayerchange', e => G.baseSet(e.name));
let trafficLayer = null;
// 雨雲レーダー（地図タブと同じ気象庁ナウキャスト）
const radar = G.radarLayer($('rRadar'));
const spotLayer = L.layerGroup().addTo(map), routeLayer = L.layerGroup().addTo(map), pinLayer = L.layerGroup().addTo(map), rampLayer = L.layerGroup(), osmLayer = L.layerGroup().addTo(map), sigLayer = L.layerGroup().addTo(map);
L.control.layers(BASE, { '雨雲レーダー': radar, '候補地（道の駅・ダム・牧場など）': spotLayer, '信号': sigLayer }, { position: 'topright' }).addTo(map);
let osmSpots = {};

function popupHtml(c) {
  const inR = inRoute().has(c.key);
  return `<b>${esc(c.name)}</b><br><small style="color:${c.color};font-weight:700">${esc(c.catName)}${c.got ? '・獲得済' : ''}</small>${c.note ? `<br><small>${esc(c.note)}</small>` : ''}${c.photo ? `<br><small>📷 ${esc(c.photo)}</small>` : ''}<div style="display:flex;gap:6px;margin-top:6px"><button class="pp-add" data-k="${esc(c.key)}">${inR ? 'ルートから外す' : 'ルートに追加'}</button>${c.t === 'g' ? `<button class="pp-info" data-id="${esc(c.id)}">詳しく</button>` : ''}</div>`;
}
function drawSpots() {
  spotLayer.clearLayers();
  const inR = inRoute();
  ALLKEYS.forEach(k => {
    if (inR.has(k)) return; const c = cand(k); if (!passF(c)) return;
    const g = c.t === 'g';
    L.circleMarker([c.lat, c.lng], { renderer: rend, radius: g ? 6 : 5, color: g ? (c.got ? '#fff' : c.color) : '#fff', weight: g ? 2.5 : 1.5, fillColor: g && !c.got ? '#fff' : c.color, fillOpacity: 1 })
      .bindPopup(() => popupHtml(cand(k))).bindTooltip(c.name, { direction: 'top', offset: [0, -6] }).addTo(spotLayer);
  });
}
map.getContainer().addEventListener('click', e => {
  const i = e.target.closest('.pp-info'); if (i) { map.closePopup(); G.openSpot(i.dataset.id); return; }
  const b = e.target.closest('.pp-add'); if (!b) return;
  const k = b.dataset.k;
  if (k.startsWith('osm:')) { const o = osmSpots[k.slice(4)]; if (o) { snap(); st.items.push({ t: 'pt', name: o.name, lat: o.lat, lng: o.lng, stay: 15 }); changed(); } }
  else toggle(k);
  map.closePopup();
});
const pin = (p, label, cls) => L.marker([p.lat, p.lng], { icon: L.divIcon({ className: 'rpin ' + (cls || ''), html: `<span>${esc(label)}</span>`, iconSize: [26, 26], iconAnchor: [13, 13] }) }).bindTooltip(p.name, { direction: 'top', offset: [0, -12] });

/* pick mode */
let pickMode = false, pickStart = false;
$('rPick').onclick = () => { pickMode = !pickMode; pickStart = false; $('rPick').setAttribute('aria-pressed', pickMode); map.getContainer().style.cursor = pickMode ? 'crosshair' : ''; if (pickMode) status('地図をタップすると、その地点を行程に追加します'); else status(''); };
map.on('click', e => {
  G.closeSheet();
  if (pickStart) { st.custom = { name: '地図で選んだ出発地', lat: e.latlng.lat, lng: e.latlng.lng }; st.start = 'custom'; pickStart = false; map.getContainer().style.cursor = ''; status(''); fillStart(); changed(); return; }
  if (!pickMode) return;
  snap(); const n = st.items.filter(i => i.t === 'pt').length + 1;
  st.items.push({ t: 'pt', name: '地図で選んだ地点 ' + n, lat: e.latlng.lat, lng: e.latlng.lng, stay: 10 }); changed();
});

/* traffic layer (TomTom) */
$('rTraffic').onclick = () => {
  if (!ttKey) { showTab('conf'); $('ttMsg').textContent = '渋滞レイヤーにはTomTomのAPIキーが必要です（無料）。キーがなくても「渋滞情報を見る」から外部サイトで確認できます。'; return; }
  if (trafficLayer) { map.removeLayer(trafficLayer); trafficLayer = null; $('rTraffic').setAttribute('aria-pressed', false); $('rTrLeg').hidden = true; return; }
  if (trafficLayer) { map.removeLayer(trafficLayer); trafficLayer = null; }
  // 渋滞の色タイル（TomTom Orbis。旧APIのタイルは日本では空になる）
  let warned = false;
  trafficLayer = L.tileLayer(`https://api.tomtom.com/maps/orbis/traffic/tile/flow/{z}/{x}/{y}.png?apiVersion=1&key=${encodeURIComponent(ttKey)}`, { opacity: .9, maxZoom: 19, zIndex: 4, attribution: '渋滞 &copy; TomTom' })
    .on('tileerror', () => { if (!warned) { warned = true; G.toast('渋滞データを取得できませんでした。設定のキーを確認してください'); } }).addTo(map);
  $('rTraffic').setAttribute('aria-pressed', true); $('rTrLeg').hidden = false;
  G.toast('渋滞レイヤーを表示しました');
};

/* OSM viewpoints with motorcycle parking nearby */
$('rScan').onclick = async () => {
  if (map.getZoom() < 11) { status('もう少し拡大してから「展望スポットを探す」を押してください（市区町村くらいの範囲）'); return; }
  const b = map.getBounds(), bb = `${b.getSouth().toFixed(4)},${b.getWest().toFixed(4)},${b.getNorth().toFixed(4)},${b.getEast().toFixed(4)}`;
  status('展望スポットと二輪駐車場を探しています…');
  try {
    const j = await overpass(`[out:json][timeout:25];(node[tourism=viewpoint](${bb});way[tourism=viewpoint](${bb});node[amenity=motorcycle_parking](${bb});way[amenity=motorcycle_parking](${bb});node[amenity=parking][motorcycle=yes](${bb});way[amenity=parking][motorcycle=yes](${bb}););out center tags;`);
    const pts = j.elements.map(e => ({ id: e.type[0] + e.id, lat: e.lat ?? e.center?.lat, lng: e.lon ?? e.center?.lon, t: e.tags || {} })).filter(p => p.lat);
    const vp = pts.filter(p => p.t.tourism === 'viewpoint'), pk = pts.filter(p => p.t.tourism !== 'viewpoint');
    osmLayer.clearLayers(); osmSpots = {};
    let near = 0;
    vp.forEach(v => {
      const d = pk.reduce((m, p) => Math.min(m, hav(v, p) * 1000), Infinity);
      const name = v.t.name || v.t['name:ja'] || '展望スポット（名称なし）';
      const photo = d < 300 ? `約${Math.round(d / 10) * 10}m先に二輪を停められる駐車場あり（OSM）` : '';
      if (photo) near++;
      osmSpots[v.id] = { name, lat: v.lat, lng: v.lng };
      L.circleMarker([v.lat, v.lng], { radius: photo ? 8 : 5, color: '#fff', weight: 2, fillColor: '#0f8a8a', fillOpacity: photo ? 1 : .55 })
        .bindPopup(popupHtml({ key: 'osm:' + v.id, name, catName: '展望スポット（OSM）', color: '#0f8a8a', note: v.t.description || '', photo })).addTo(osmLayer);
    });
    pk.forEach(p => L.circleMarker([p.lat, p.lng], { radius: 3, color: '#0f8a8a', weight: 1, fillOpacity: .4 }).bindTooltip('二輪駐車可（' + esc(p.t.name || 'OSM') + '）').addTo(osmLayer));
    status(`展望スポット ${vp.length}件（うち近くに二輪駐車場あり ${near}件）、二輪駐車場 ${pk.length}件を表示しました`);
  } catch (e) { status('展望スポットを取得できませんでした（' + e.message + '）。少し時間をおいて試してください'); }
};

/* ---------- route computation ---------- */
let routeData = null, calcToken = 0, calcTimer = null, fitOnce = true, visible = false, dirty = true;
function changed() { persist(); renderStatic(); dirty = true; if (!visible) return; clearTimeout(calcTimer); calcTimer = setTimeout(calc, 600); }
async function calc() {
  dirty = false;
  const tok = ++calcToken, plan = buildPlan();
  routeData = { plan, legs: plan.legs.map(() => null), sig: null, tt: null, wx: null };
  renderRoute();
  if (!plan.legs.length) { status(''); return; }
  try {
    // 下道どうし・高速どうしの連続区間は1回の問い合わせにまとめる
    const groups = [];
    plan.legs.forEach((l, i) => {
      const g = groups[groups.length - 1];
      if (g && g.hw === l.hw && !l.via.length && !l.sh && !g.sh && g.legs.length < 15) g.legs.push(i);
      else groups.push({ hw: l.hw, sh: !!l.sh || !!l.via.length, legs: [i] });
    });
    status('ルートを計算しています…');
    for (const g of groups) {
      const first = plan.legs[g.legs[0]];
      const pts = [plan.nodes[first.from]];
      g.legs.forEach(i => { const l = plan.legs[i]; l.via.forEach(v => pts.push({ ...v, through: true })); pts.push(plan.nodes[l.to]); });
      const res = await valhalla(pts, g.hw);
      if (tok !== calcToken) return;
      g.legs.forEach((li, k) => { routeData.legs[li] = res[k]; });
      renderRoute();
    }
    if (fitOnce) { const all = routeData.legs.flatMap(l => l.coords); if (all.length) map.fitBounds(all, { padding: [30, 30] }); fitOnce = false; }
    renderSpotList();
    weather(tok);
    await countSignals(tok);
    if (ttKey) await traffic(tok, groups);
    if (tok === calcToken) status('');
  } catch (e) { if (tok === calcToken) status('ルートを計算できませんでした：' + e.message); }
}
async function countSignals(tok) {
  const plan = routeData.plan, surf = routeData.legs.map((l, i) => plan.legs[i].hw ? null : l);
  const all = surf.filter(Boolean).flatMap(l => l.coords); if (!all.length) { routeData.sig = { legs: surf.map(() => 0), total: 0, hits: [] }; renderRoute(); return; }
  // ルートが通る約2km四方のマスだけを問い合わせる（長距離は先頭から最大420マス）
  const tiles = new Set(); all.forEach(([a, g]) => tiles.add(Math.floor(a / .02) + ',' + Math.floor(g / .025)));
  const list = [...tiles], part = list.length > 420;
  const boxes = list.slice(0, 420).map(k => { const [i, j] = k.split(',').map(Number); return `node[highway=traffic_signals](${(i * .02 - .001).toFixed(4)},${(j * .025 - .001).toFixed(4)},${((i + 1) * .02 + .001).toFixed(4)},${((j + 1) * .025 + .001).toFixed(4)});`; });
  status('ルート上の信号を数えています…');
  const els = [];
  try {
    for (let k = 0; k < boxes.length; k += 60) {
      const j = await overpass(`[out:json][timeout:40];(${boxes.slice(k, k + 60).join('')});out skel qt;`);
      if (tok !== calcToken) return;
      els.push(...j.elements);
    }
  } catch (e) { routeData.sig = null; status('信号の数を取得できませんでした（OpenStreetMapのサーバーが混雑しています）'); return; }
  // 1つの交差点の信号（約35m以内）はまとめる
  const cell = (a, g) => Math.floor(a / .0004) + ',' + Math.floor(g / .0005);
  const merged = [], mg = new Map();
  els.forEach(p => {
    const a = p.lat, g = p.lon, [ci, cj] = cell(a, g).split(',').map(Number);
    for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) for (const q of (mg.get((ci + di) + ',' + (cj + dj)) || [])) if (hav({ lat: a, lng: g }, q) < .035) return;
    const o = { lat: a, lng: g }; merged.push(o); const k = cell(a, g); if (!mg.has(k)) mg.set(k, []); mg.get(k).push(o);
  });
  const grid = new Map();
  surf.forEach((l, li) => {
    if (!l) return;
    for (let i = 1; i < l.coords.length; i++) {
      const [a1, g1] = l.coords[i - 1], [a2, g2] = l.coords[i], d = hav({ lat: a1, lng: g1 }, { lat: a2, lng: g2 }), k = Math.max(1, Math.ceil(d / .02));
      for (let t = 0; t <= k; t++) { const a = a1 + (a2 - a1) * t / k, g = g1 + (g2 - g1) * t / k, key = cell(a, g); if (!grid.has(key)) grid.set(key, []); grid.get(key).push([a, g, li]); }
    }
  });
  const counts = surf.map(() => 0), hits = [];
  merged.forEach(p => {
    const [ci, cj] = cell(p.lat, p.lng).split(',').map(Number);
    let best = null, bd = .025;
    for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) for (const q of (grid.get((ci + di) + ',' + (cj + dj)) || [])) { const d = hav(p, { lat: q[0], lng: q[1] }); if (d < bd) { bd = d; best = q[2]; } }
    if (best !== null) { counts[best]++; hits.push(p); }
  });
  routeData.sig = { legs: counts, total: counts.reduce((a, b) => a + b, 0), hits, part };
  renderRoute();
}
async function traffic(tok, groups) {
  status('渋滞を反映した所要時間を取得しています…');
  const plan = routeData.plan, out = plan.legs.map(() => null);
  try {
    for (const g of groups) {
      const first = plan.legs[g.legs[0]], pts = [plan.nodes[first.from]], owner = [];
      g.legs.forEach(i => { const l = plan.legs[i]; l.via.forEach(v => { pts.push(v); owner.push(i); }); pts.push(plan.nodes[l.to]); owner.push(i); });
      const legs = await tomtom(pts, g.hw);
      if (tok !== calcToken) return;
      legs.forEach((s, k) => { const i = owner[k]; out[i] = out[i] || { sec: 0, delay: 0, free: 0 }; out[i].sec += s.travelTimeInSeconds; out[i].delay += Math.max(s.trafficDelayInSeconds || 0, s.travelTimeInSeconds - (s.noTrafficTravelTimeInSeconds ?? s.travelTimeInSeconds)); out[i].free += s.noTrafficTravelTimeInSeconds || s.travelTimeInSeconds; });
    }
    routeData.tt = out; renderRoute(); weather(tok);
  } catch (e) { status('渋滞データを取得できませんでした（' + e.message + '）。キーを確認してください'); }
}

/* ---------- weather (Open-Meteo, 到着時刻の予報) ---------- */
const hourKey = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}T${String(d.getHours()).padStart(2, '0')}:00`;
async function weather(tok) {
  const t = timeline(); if (!t.ready) return;
  const base = depDate(), out = [];
  for (let i = 0; i < routeData.plan.nodes.length; i++) {
    const n = routeData.plan.nodes[i]; if (n.kind === 'in' || n.kind === 'out') { out.push(null); continue; }
    const at = new Date(base.getTime() + (t.arr[i] - t.t0) * 60e3);
    try {
      const j = await G.getWx(n.lat, n.lng); if (tok !== calcToken) return;
      const H = j.hourly, k = H.time.indexOf(hourKey(at));
      out.push(k < 0 ? null : { code: H.weather_code[k], temp: H.temperature_2m[k], p: H.precipitation_probability[k], w: H.wind_speed_10m[k], g: H.wind_gusts_10m[k] });
    } catch (e) { out.push(null); }
  }
  if (tok !== calcToken) return;
  routeData.wx = out; renderRoute();
}
const wxChip = w => w ? `<span class="rwx${w.p >= 50 ? ' rain' : ''}">${G.WX(w.code)} ${Math.round(w.temp)}℃・降水${w.p ?? '－'}%・風${Math.round(w.w)}m/s</span>` : '';

/* ---------- timing ---------- */
function legMinutes(i) {
  const rd = routeData, l = rd.legs[i]; if (!l) return null;
  if (rd.tt && rd.tt[i]) return rd.tt[i].sec / 60;
  const sig = rd.sig && !rd.plan.legs[i].hw ? rd.sig.legs[i] || 0 : 0;
  return (l.sec / 60 + sig * 0.1) / Number(st.pace);
}
function timeline() {
  const rd = routeData, { nodes, legs } = rd.plan;
  const [h, m] = st.dep.split(':').map(Number); let t = h * 60 + m; const t0 = t, arr = [t], legStart = [];
  let ready = true;
  legs.forEach((l, i) => {
    legStart[i] = t; const mins = legMinutes(i); if (mins === null) { ready = false; arr.push(null); return; }
    t += mins; arr.push(t);
    if (i < legs.length - 1) t += nodes[l.to].stay || 0;
  });
  return { t0, t, arr, legStart, ready: ready && legs.length > 0 };
}
function busyNote(i, startMin) {
  const rd = routeData, l = rd.plan.legs[i];
  if (rd.tt && rd.tt[i]) { const d = rd.tt[i].delay / 60; return d >= 3 ? `<span class="busy">渋滞 +${Math.round(d)}分</span>` : '<span>渋滞ほぼなし</span>'; }
  const a = rd.plan.nodes[l.from], b = rd.plan.nodes[l.to], mid = { lat: (a.lat + b.lat) / 2, lng: (a.lng + b.lng) / 2 };
  const d = depDate(), wd = d.getDay(), h = (startMin ?? (d.getHours() * 60 + d.getMinutes())) / 60 % 24;
  if (l.hw) {
    if ((wd === 0 || wd === 6) && ((h >= 6 && h < 9) || (h >= 15 && h < 20))) return '<span class="busy">週末の行楽渋滞が出やすい時間帯</span>';
    return '';
  }
  if (!in23(mid)) return '';
  if (wd > 0 && wd < 6 && ((h >= 7 && h < 10) || (h >= 16.5 && h < 19.5))) return '<span class="busy">平日の通勤時間帯は混みやすい</span>';
  if ((wd === 0 || wd === 6) && h >= 11 && h < 17) return '<span class="busy">週末の昼の都心は混みやすい</span>';
  return '';
}

/* ---------- render ---------- */
function renderStatic() { drawSpots(); renderSpotList(); }
function renderRoute() {
  const rd = routeData; if (!rd) return;
  const { nodes, legs } = rd.plan;
  routeLayer.clearLayers(); pinLayer.clearLayers(); sigLayer.clearLayers();
  rd.legs.forEach((l, i) => {
    if (!l) { const a = nodes[legs[i].from], b = nodes[legs[i].to]; L.polyline([[a.lat, a.lng], ...legs[i].via.map(v => [v.lat, v.lng]), [b.lat, b.lng]], { color: '#888', weight: 3, dashArray: '6 8' }).addTo(routeLayer); return; }
    L.polyline(l.coords, { color: '#fff', weight: 9, opacity: .9 }).addTo(routeLayer);
    L.polyline(l.coords, { color: legs[i].hw ? '#2b6fd6' : '#d2452f', weight: 5 }).addTo(routeLayer);
  });
  if (rd.sig && rd.sig.hits) rd.sig.hits.forEach(p => L.circleMarker([p.lat, p.lng], { radius: 2.5, color: '#c00', weight: 1, fillColor: '#ff0', fillOpacity: 1 }).addTo(sigLayer));
  let num = 0;
  nodes.forEach(n => {
    if (n.kind === 'S') pin(n, 'S', 's').addTo(pinLayer);
    else if (n.kind === 'G') { }
    else if (n.kind === 'in' || n.kind === 'out') pin(n, n.kind === 'in' ? '入' : '出', 'h').addTo(pinLayer);
    else pin(n, String(++num)).addTo(pinLayer);
  });
  const T = timeline(), { arr, legStart, ready, t, t0 } = T;
  let km = 0, hwkm = 0, delay = 0;
  legs.forEach((l, i) => { if (!rd.legs[i]) return; km += rd.legs[i].km; if (l.hw) hwkm += rd.legs[i].km; if (rd.tt && rd.tt[i]) delay += rd.tt[i].delay; });
  $('sKm').innerHTML = `${km.toFixed(0)}<small>km</small>`;
  $('sHw').innerHTML = `${hwkm.toFixed(0)}<small>km</small>`;
  $('sTime').textContent = ready ? fmt(t - t0) : (legs.length ? '計算中' : '0:00');
  $('sEnd').textContent = ready ? clock(t) : '--:--';
  $('sEndL').textContent = st.loop ? '帰着' : '最終地点 到着';
  const sigKm = legs.reduce((a, l, i) => a + (!l.hw && rd.legs[i] ? rd.legs[i].km : 0), 0);
  $('sSig').innerHTML = rd.sig ? `${rd.sig.total}${rd.sig.part ? '+' : ''}<small>${sigKm ? '・' + (rd.sig.total / sigKm).toFixed(1) + '/km' : ''}</small>` : (legs.length ? '…' : '-');
  $('sDelay').textContent = rd.tt ? '+' + Math.round(delay / 60) + '分' : (ttKey ? (legs.length ? '…' : '-') : 'キー未設定');
  // warnings
  const w = [], s0 = nodes[0], ss = sunsetMin(depDate(), s0.lat, s0.lng);
  if (ready && t > ss) w.push(`日没（${clock(ss)}ごろ）より後まで走ります。`);
  if (st.items.some(x => x.id === 'shuyu' || x.id === 'tomin')) w.push('奥多摩周遊道路は夜間通行止め・冬期の凍結や規制があります。');
  if (st.items.some(x => x.id === 'tatsumi')) w.push('辰巳第一PAは首都高経由で計算しています。');
  const late = ready ? nodes.filter((n, i) => n.kind === 'stop' && (n.cat === 'f' || n.cat === 'd') && arr[i] % 1440 >= 16 * 60 + 30).map(n => n.name) : [];
  if (late.length) w.push(`${late.join('・')}は到着が16:30以降です。見学・営業時間を公式情報で確認してください。`);
  if (rd.wx) {
    const ws = rd.wx.filter(Boolean);
    const maxP = Math.max(0, ...ws.map(x => x.p ?? 0)), maxG = Math.max(0, ...ws.map(x => x.g ?? 0)), minT = Math.min(99, ...ws.map(x => x.temp));
    if (maxP >= 50) w.push(`雨の可能性が高めです（降水確率 最大${maxP}%）。雨具を。`);
    if (maxG >= 12) w.push(`強風に注意（最大瞬間${Math.round(maxG)}m/s）。`);
    if (minT <= 3) w.push(`路面凍結に注意（最低${Math.round(minT)}℃）。`);
    if (ready && !ws.length) w.push('天気予報は7日先までです。');
  }
  $('rWarn').textContent = w.join(' ');
  // list
  const hwBtn = (key, on) => `<button class="hwt" data-h="${key}" aria-pressed="${!!on}" title="この区間で高速道路を使う">${on ? '高速' : '下道'}</button>`;
  let html = '', n2 = 0;
  nodes.forEach((n, i) => {
    const li = i - 1, L0 = li >= 0 ? legs[li] : null, r = li >= 0 ? rd.legs[li] : null;
    let legLine = '';
    if (L0) {
      const mins = legMinutes(li), sg = rd.sig && !L0.hw ? rd.sig.legs[li] : null;
      const sw = L0.sh ? '<span class="hwt on">首都高</span>' : (L0.item === 'back' ? hwBtn('back', st.backHw) : (typeof L0.item === 'number' ? hwBtn(L0.item, st.items[L0.item].hw) : ''));
      legLine = `<div class="leg">${sw}${r ? `<span>${r.km.toFixed(1)}km・${fmt(mins)}</span>` : '<span>計算中…</span>'}${sg !== null && sg !== undefined && r ? `<span>信号 ${sg}</span>` : ''}${r ? busyNote(li, legStart[li]) : ''}</div>`;
    }
    const at = arr[i] !== null && arr[i] !== undefined ? clock(arr[i]) : '--:--';
    const wx = rd.wx ? wxChip(rd.wx[i]) : '';
    const ops = k => `<div class="ops"><button data-u="${k}" aria-label="上へ">↑</button><button data-d="${k}" aria-label="下へ">↓</button><button data-x="${k}" aria-label="削除">✕</button></div>`;
    if (n.kind === 'S') html += `<li><span class="n s">S</span><div><b>${esc(n.name)}</b><small>${st.dep} 出発 ${wx}</small></div></li>`;
    else if (n.kind === 'G') html += `<li>${legLine}<span class="n s">G</span><div><b>${esc(n.name)}に戻る</b><small>${at} 着 ${wx}</small></div></li>`;
    else if (n.kind === 'in') html += `<li>${legLine}<span class="n h">入</span><div><b>首都高 ${esc(n.name)}</b><small>${at} 着</small></div>${ops(n.item)}</li>`;
    else if (n.kind === 'out') { const it = st.items[n.item]; html += `<li>${legLine}<span class="n h">出</span><div><b>${esc(n.name)}</b><small>${it.via && it.via.length ? '経由：' + esc(it.via.join('・')) : ''}</small></div></li>`; }
    else {
      const it = st.items[n.item], c = n.key ? cand(n.key) : null, opts = [0, 10, 15, 20, 30, 45, 60, 90, 120].map(v => `<option value="${v}"${Number(it.stay) === v ? ' selected' : ''}>${v ? v + '分' : '通過'}</option>`).join('');
      const tag = c ? `<i class="dot" style="background:${c.color}"></i>${esc(c.catName)}${c.got ? '・獲得済' : ''}・` : '';
      html += `<li>${legLine}<span class="n"${c ? ` style="background:${c.color}"` : ''}>${++n2}</span><div><b>${esc(n.name)}</b><small>${tag}${at} 着 ${wx}</small></div><div class="ops"><select data-s="${n.item}" aria-label="滞在時間">${opts}</select><button data-u="${n.item}" aria-label="上へ">↑</button><button data-d="${n.item}" aria-label="下へ">↓</button><button data-x="${n.item}" aria-label="削除">✕</button></div></li>`;
    }
  });
  if (!st.items.length) html += '<li class="empty">「候補」タブ・地図の点・「おまかせ」から行き先を追加してください。道の駅・ダム・牧場も候補に入っています。</li>';
  $('stops').innerHTML = html;
  // google maps links (max 9 waypoints per link)
  const pts = []; nodes.forEach((n, i) => { if (i > 0) legs[i - 1].via.forEach(v => pts.push(v)); pts.push(n); });
  const c = p => p.lat.toFixed(6) + ',' + p.lng.toFixed(6), chunks = [];
  if (pts.length >= 2) for (let i = 0; i < pts.length - 1; i += 10) chunks.push(pts.slice(i, Math.min(i + 11, pts.length)));
  $('gmLinks').innerHTML = chunks.length ? chunks.map((ch, k) => { const mid = ch.slice(1, -1).map(c).join('|'); return `<a class="btn pri" target="_blank" rel="noopener" href="https://www.google.com/maps/dir/?api=1&travelmode=driving&origin=${c(ch[0])}&destination=${c(ch[ch.length - 1])}${mid ? '&waypoints=' + encodeURIComponent(mid) : ''}">Googleマップで開く${chunks.length > 1 ? `（${k + 1}/${chunks.length}）` : ''}</a>`; }).join('') : '<span class="note">行き先を追加するとリンクが出ます</span>';
  $('gpx').disabled = !ready; $('rCopy').disabled = !legs.length;
  $('undo').disabled = !prev;
  $('saved').innerHTML = saved.map((r, i) => `<span class="sv"><button data-load="${i}">${esc(r.name)}</button><button data-del="${i}" aria-label="${esc(r.name)}を削除">✕</button></span>`).join('') || '<span class="note">まだありません</span>';
}

/* ---------- 渋滞情報（外部サイト） ---------- */
$('rTrafficInfo').onclick = () => {
  const rd = routeData, all = rd ? rd.legs.filter(Boolean).flatMap(l => l.coords) : [];
  let c = map.getCenter(), z = map.getZoom();
  if (all.length) { const b = L.latLngBounds(all); c = b.getCenter(); z = Math.min(map.getBoundsZoom(b), 14); }
  G.showTraffic(c.lat, c.lng, Math.max(9, z), all.length ? 'ルート周辺' : '地図の中心付近');
};

/* ---------- candidate list ---------- */
let catF = new Set(['m', 'd', 'f', 'sight']), onlyNew = false, q = '', prefF = new Set();  // prefF が空なら全都県
// 候補の絞り込み（地図の点と一覧で共通）。都内の名所はすべて東京都
const passF = c => catF.has(c.t === 'g' ? c.cat : 'sight') && (!onlyNew || (c.t === 'g' && !c.got)) && (!prefF.size || prefF.has(c.t === 'g' ? G.byId[c.id].p : '東京都'));
function routeSamples() {
  const rd = routeData; if (!rd) return null;
  const all = rd.legs.filter(Boolean).flatMap(l => l.coords); if (!all.length) return null;
  const out = []; let last = null;
  all.forEach(([a, g]) => { const p = { lat: a, lng: g }; if (!last || hav(last, p) > 1) { out.push(p); last = p; } });
  return out;
}
function renderSpotList() {
  const inR = inRoute(), qq = G.norm(q.trim()), samp = routeSamples(), s0 = startNode();
  let list = ALLKEYS.map(cand).filter(passF);
  if (qq) list = list.filter(c => { const g = c.t === 'g' ? G.byId[c.id] : null; return G.norm(c.name + c.note + c.photo + (g ? g.y || '' : '')).includes(qq); });
  list.forEach(c => { c.d = samp ? samp.reduce((m, p) => Math.min(m, hav(p, c)), 1e9) : hav(s0, c); });
  list.sort((a, b) => a.d - b.d);
  const n = list.length; list = list.slice(0, 60);
  $('rSortNote').textContent = samp ? 'いまのルートに近い順（寄り道しやすい順）' : '出発地に近い順';
  $('grid').innerHTML = list.length ? list.map(c => `<div class="card${inR.has(c.key) ? ' in' : ''}"><h4>${esc(c.name)}</h4><span class="c"><i style="background:${c.color}"></i>${esc(c.catName)}${c.got ? '・<b>獲得済</b>' : ''} · ${samp ? 'ルートから' : '出発地から'}約${c.d < 10 ? c.d.toFixed(1) : Math.round(c.d)}km · 目安${c.stay}分</span>${c.note ? `<p>${esc(c.note)}</p>` : ''}${c.photo ? `<div class="ph">📷 ${esc(c.photo)}</div>` : ''}<div class="r"><button class="add" data-t="${esc(c.key)}">${inR.has(c.key) ? '✓ 追加済み（外す）' : '＋ ルートに追加'}</button><button data-z="${esc(c.key)}">地図</button>${c.t === 'g' ? `<button data-i="${esc(c.id)}">詳しく</button>` : ''}</div></div>`).join('') + (n > 60 ? `<p class="note">ほか${n - 60}件。名前で絞り込めます</p>` : '') : '<p class="empty">条件に合う候補がありません。地図の「展望スポットを探す」でOpenStreetMapからも探せます。</p>';
}
function toggle(key) {
  const [t, id] = key.split(':'); snap();
  const i = st.items.findIndex(x => itemKey(x) === key);
  if (i >= 0) st.items.splice(i, 1);
  else { const c = cand(key); st.items.push({ t, id, stay: c.stay }); }
  changed();
  return i < 0;
}
$('cats').innerHTML = [['m', '道の駅', '#b8322a'], ['d', 'ダム', '#24507a'], ['f', '牧場', '#4f7d32'], ['sight', '都内の名所・温泉など', '#7a4fd6']].map(([k, n, c]) => `<button class="chip" data-f="${k}" style="--c:${c}" aria-pressed="true"><i></i>${n}</button>`).join('') + '<button class="chip" data-f="new" aria-pressed="false">未獲得のみ</button>';
$('cats').onclick = e => {
  const b = e.target.closest('button'); if (!b) return; const f = b.dataset.f;
  if (f === 'new') { onlyNew = !onlyNew; b.setAttribute('aria-pressed', onlyNew); }
  else { catF.has(f) ? catF.delete(f) : catF.add(f); b.setAttribute('aria-pressed', catF.has(f)); }
  drawSpots(); renderSpotList();
};
// 都県は複数選べる。何も選ばないと全都県
function drawPrefs() { $('rPref').innerHTML = `<button class="chip" data-p="" aria-pressed="${!prefF.size}">全都県</button>` + G.PREFS.map(p => `<button class="chip" data-p="${p}" aria-pressed="${prefF.has(p)}">${p.replace(/[都県]$/, '')}</button>`).join(''); }
drawPrefs();
$('rPref').onclick = e => {
  const b = e.target.closest('button'); if (!b) return; const p = b.dataset.p;
  if (!p) prefF.clear(); else prefF.has(p) ? prefF.delete(p) : prefF.add(p);
  drawPrefs(); drawSpots(); renderSpotList();
  if (prefF.size) { const pts = ALLKEYS.map(cand).filter(passF).map(c => [c.lat, c.lng]); if (pts.length) map.fitBounds(pts, { padding: [30, 30] }); }
};
$('rq').oninput = e => { q = e.target.value; renderSpotList(); };
$('grid').onclick = e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.t) toggle(b.dataset.t);
  if (b.dataset.i) G.openSpot(b.dataset.i);
  if (b.dataset.z) { const c = cand(b.dataset.z); map.setView([c.lat, c.lng], 14); $('rmap').scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }
};

/* ---------- route list controls ---------- */
$('stops').onclick = e => {
  const b = e.target.closest('button'); if (!b) return; const a = st.items;
  if (b.dataset.h !== undefined) { snap(); if (b.dataset.h === 'back') st.backHw = !st.backHw; else { const it = a[+b.dataset.h]; it.hw = !it.hw; } changed(); return; }
  snap();
  if (b.dataset.x !== undefined) a.splice(+b.dataset.x, 1);
  else if (b.dataset.u !== undefined) { const i = +b.dataset.u; if (i > 0) [a[i - 1], a[i]] = [a[i], a[i - 1]]; }
  else if (b.dataset.d !== undefined) { const i = +b.dataset.d; if (i < a.length - 1) [a[i + 1], a[i]] = [a[i], a[i + 1]]; }
  else return;
  changed();
};
$('stops').onchange = e => { const s = e.target.closest('select'); if (s) { st.items[+s.dataset.s].stay = Number(s.value); persist(); renderRoute(); if (routeData) weather(calcToken); } };
$('opt').onclick = () => {
  if (st.items.length < 2) return; snap();
  let cur = startNode(); const left = st.items.slice(), out = [];
  while (left.length) { let bi = 0, bd = 1e9; left.forEach((x, i) => { const d = hav(cur, itemPos(x)); if (d < bd) { bd = d; bi = i; } }); const n = left.splice(bi, 1)[0]; out.push(n); cur = n.t === 'sh' ? RAMP[n.b] : itemPos(n); }
  st.items = out; changed();
};
$('undo').onclick = () => { if (!prev) return; st.items = JSON.parse(prev); prev = null; changed(); };
$('clr').onclick = () => { if (!st.items.length) return; snap(); st.items = []; changed(); };

/* start / settings */
function fillStart() {
  $('start').innerHTML = Object.entries(STARTS2).map(([k, v]) => `<option value="${k}">${v[0]}</option>`).join('') + (st.custom ? `<option value="custom">${esc(st.custom.name)}</option>` : '') + '<option value="__here">現在地（GPS）</option><option value="__pick">地図で指定…</option>';
  $('start').value = st.start;
}
fillStart();
$('start').onchange = async e => {
  const v = e.target.value; e.target.value = st.start;
  if (v === '__pick') { pickStart = true; pickMode = false; $('rPick').setAttribute('aria-pressed', false); map.getContainer().style.cursor = 'crosshair'; status('地図をタップして出発地を指定してください'); $('rmap').scrollIntoView({ behavior: 'smooth', block: 'nearest' }); return; }
  if (v === '__here') {
    status('現在地を取得しています…');
    try { const c = await G.getPos(); st.custom = { name: '現在地', lat: c.latitude, lng: c.longitude }; st.start = 'custom'; status(''); }
    catch (err) { status(err.message); return; }
  } else st.start = v;
  fitOnce = true; fillStart(); changed();
};
$('dep').value = st.dep; $('day').value = st.day; $('loop').checked = st.loop; $('pace').value = st.pace;
$('dep').onchange = e => { st.dep = e.target.value || '09:00'; changed(); };
$('day').onchange = e => { st.day = e.target.value; changed(); };
$('loop').onchange = e => { st.loop = e.target.checked; changed(); };
$('pace').onchange = e => { st.pace = e.target.value; persist(); renderRoute(); };
$('ttKey').value = ttKey;
$('ttSave').onclick = () => { ttKey = $('ttKey').value.trim(); persist(); $('ttMsg').textContent = ttKey ? '保存しました。ルートを再計算します。' : ''; changed(); };
$('ttDel').onclick = () => { ttKey = ''; $('ttKey').value = ''; try { localStorage.removeItem('ttr.tomtom'); } catch (e) { } persist(); if (trafficLayer) { map.removeLayer(trafficLayer); trafficLayer = null; $('rTraffic').setAttribute('aria-pressed', false); $('rTrLeg').hidden = true; } $('ttMsg').textContent = '削除しました。'; changed(); };

/* ---------- shutoko segment ---------- */
$('rampList').innerHTML = RAMPS.map(r => `<option value="${esc(r[0])}">`).join('');
function showRamps(on) {
  rampLayer.clearLayers();
  if (!on) { map.removeLayer(rampLayer); return; }
  RAMPS.forEach(r => L.circleMarker([r[1], r[2]], { radius: 6, color: '#fff', weight: 1.5, fillColor: '#2b6fd6', fillOpacity: .9 }).bindTooltip(r[0] + ' 出入口').on('click', () => {
    if (!$('shIn').value) $('shIn').value = r[0]; else $('shOut').value = r[0];
  }).addTo(rampLayer));
  JCTS.forEach(r => L.circleMarker([r[1], r[2]], { radius: 6, color: '#2b6fd6', weight: 2, fillColor: '#fff', fillOpacity: 1 }).bindTooltip(r[0]).on('click', () => {
    const v = $('shVia').value.trim(); $('shVia').value = v ? v + ', ' + r[0] : r[0];
  }).addTo(rampLayer));
  rampLayer.addTo(map);
}
$('addSh').onclick = () => { const on = !$('shBox').classList.contains('on'); $('shBox').classList.toggle('on', on); showRamps(on); if (on) { $('shMsg').textContent = '地図の青い点（出入口）をタップすると入口→出口の順に入ります。白い点はJCT・PAで、タップすると経由に足されます。'; if (map.getZoom() < 11) map.setView([35.68, 139.76], 12); } };
$('shCancel').onclick = () => { $('shBox').classList.remove('on'); showRamps(false); };
$('shOk').onclick = () => {
  const plan = buildPlan(), last = plan.nodes[plan.nodes.length - (st.loop && st.items.length ? 2 : 1)];
  const ai = $('shIn').value.trim(), bi = $('shOut').value.trim(), a = resolve(RAMP, ai, last);
  if (!a) { $('shMsg').textContent = `入口「${ai}」が見つかりません。候補から選ぶか、地図の青い点をタップしてください。`; return; }
  const via = []; let ref = RAMP[a];
  for (const v of $('shVia').value.split(/[,、，]/).map(s => s.trim()).filter(Boolean)) {
    const k = resolve(JCT, v, ref) || resolve(RAMP, v, ref);
    if (!k) { $('shMsg').textContent = `経由「${v}」が見つかりません。`; return; }
    via.push(k); ref = JCT[k] || RAMP[k];
  }
  const b = resolve(RAMP, bi, ref);
  if (!b) { $('shMsg').textContent = `出口「${bi}」が見つかりません。`; return; }
  snap(); st.items.push({ t: 'sh', a, b, via }); $('shIn').value = ''; $('shOut').value = ''; $('shVia').value = '';
  $('shBox').classList.remove('on'); showRamps(false); changed();
};

/* ---------- export ---------- */
$('gpx').onclick = () => {
  const rd = routeData; if (!rd) return;
  const wpts = rd.plan.nodes.filter(n => n.kind !== 'G').map(n => `<wpt lat="${n.lat.toFixed(6)}" lon="${n.lng.toFixed(6)}"><name>${esc(n.name)}</name></wpt>`).join('\n');
  const trk = rd.legs.filter(Boolean).flatMap(l => l.coords).map(([a, g]) => `<trkpt lat="${a.toFixed(6)}" lon="${g.toFixed(6)}"/>`).join('');
  const name = esc($('sname').value.trim() || 'ツーリング');
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="touring-stamp-card" xmlns="http://www.topografix.com/GPX/1/1">\n<metadata><name>${name}</name></metadata>\n${wpts}\n<trk><name>${name}</name><trkseg>${trk}</trkseg></trk>\n</gpx>`;
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([xml], { type: 'application/gpx+xml' })); a.download = (($('sname').value.trim() || 'touring-route').replace(/[\\/:*?"<>|]/g, '')) + '.gpx'; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
};
$('rCopy').onclick = async () => {
  const lines = [`ツーリング ${$('sKm').textContent} / ${$('sTime').textContent}`];
  document.querySelectorAll('#stops li').forEach(li => { const b = li.querySelector('b'), s = li.querySelector('small'); if (b) { const m = s && s.textContent.match(/翌?\d\d:\d\d/); lines.push(`${m ? m[0] + ' ' : ''}${b.textContent}`); } });
  document.querySelectorAll('#gmLinks a').forEach(a => lines.push(a.href));
  try { await navigator.clipboard.writeText(lines.join('\n')); G.toast('行程をコピーしました'); } catch (e) { G.toast('コピーできませんでした'); }
};
$('rSave').onclick = () => { if (!st.items.length) return; saved.push({ name: $('sname').value.trim() || `ルート${saved.length + 1}`, start: st.start, custom: st.custom, loop: st.loop, backHw: st.backHw, items: JSON.parse(JSON.stringify(st.items)) }); $('sname').value = ''; persist(); renderRoute(); G.toast('ルートを保存しました'); };
$('saved').onclick = e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.load) { const r = saved[+b.dataset.load]; snap(); st.start = r.start; st.custom = r.custom || st.custom; st.loop = r.loop; st.backHw = !!r.backHw; st.items = JSON.parse(JSON.stringify(r.items)); fillStart(); $('loop').checked = st.loop; fitOnce = true; changed(); }
  if (b.dataset.del) { saved.splice(+b.dataset.del, 1); persist(); renderRoute(); }
};

/* ---------- auto suggest ---------- */
$('aHours').innerHTML = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(h => `<option value="${h}"${h === 6 ? ' selected' : ''}>${h}時間</option>`).join('');
$('aMoods').innerHTML = Object.entries(ALLMOODS).map(([k, v]) => `<button class="chip" data-m="${k}" aria-pressed="false">${v}</button>`).join('');
$('aMoods').onclick = e => { const b = e.target.closest('button'); if (b) b.setAttribute('aria-pressed', b.getAttribute('aria-pressed') !== 'true'); };
let useHw = false;
// 直線距離から所要時間を推定。高速を使う設定なら30km超の区間は高速（平均65km/h＋乗り降り10分）
const estLeg = (a, b) => {
  const d = hav(a, b) * 1.25, mid = { lat: (a.lat + b.lat) / 2, lng: (a.lng + b.lng) / 2 };
  const surf = d / (in23(mid) ? 24 : 34) * 60;
  if (useHw && d > 30) { const h = d / 65 * 60 + 10; if (h < surf) return { m: h, hw: true, km: d }; }
  return { m: surf, hw: false, km: d };
};
function tourTime(s, cs) { let t = 0, cur = s; cs.forEach(c => { t += estLeg(cur, c).m + c.stay; cur = c; }); return t + estLeg(cur, s).m; }
let cands = [];
$('aGo').onclick = () => {
  const moods = [...$('aMoods').querySelectorAll('[aria-pressed=true]')].map(b => b.dataset.m), budget = Number($('aHours').value) * 60, s = startNode(), photo = $('aPhoto').checked, pri = $('aNew').checked;
  useHw = $('aHw').checked;
  const all = ALLKEYS.map(cand).filter(c => !(c.t === 'spot' && HW_ONLY[c.id]) && (!moods.length || c.mood.some(m => moods.includes(m))));
  // 往復で予算に収まる範囲だけを候補にする
  const pool = all.filter(c => 2 * estLeg(s, c).m + c.stay <= budget);
  const val = x => 1 + (moods.length ? x.mood.filter(m => moods.includes(m)).length * .5 : 0) + (photo && x.photo ? 1.2 : 0) + (x.photo ? .2 : 0) + (x.t === 'g' ? (x.got ? .2 : (pri ? 1.6 : .5)) : 0);
  // 起点（アンカー）は方角8分割×各方角で価値の高い順に最大6件
  const dir = c => Math.floor(((Math.atan2(c.lat - s.lat, c.lng - s.lng) + Math.PI) / (2 * Math.PI)) * 8) % 8;
  const anchors = []; for (let k = 0; k < 8; k++) anchors.push(...pool.filter(c => dir(c) === k).sort((a, b) => val(b) - val(a)).slice(0, 6));
  const res = [];
  anchors.forEach(anchor => {
    let route = [anchor]; if (tourTime(s, route) > budget) return;
    const near = pool.filter(p => p !== anchor).map(p => [p, Math.min(hav(p, anchor), hav(p, s)) + hav(p, anchor) * .5]).sort((a, b) => a[1] - b[1]).slice(0, 70).map(x => x[0]);
    for (;;) {
      let best = null; const base = tourTime(s, route);
      near.forEach(p => {
        if (route.includes(p) || route.length >= 8) return;
        for (let k = 0; k <= route.length; k++) {
          const r2 = [...route.slice(0, k), p, ...route.slice(k)], tt = tourTime(s, r2);
          if (tt > budget) continue;
          const sc = val(p) / Math.max(5, tt - base);
          if (!best || sc > best.sc) best = { sc, r2 };
        }
      });
      if (!best) break; route = best.r2;
    }
    const tt = tourTime(s, route), v = route.reduce((a, c) => a + val(c), 0);
    res.push({ route, tt, v: v + (tt / budget) * 1.5 });
  });
  res.sort((a, b) => b.v - a.v);
  cands = [];
  for (const r of res) {
    const set = new Set(r.route.map(c => c.key));
    if (cands.some(c => { const inter = c.route.filter(x => set.has(x.key)).length; return inter / Math.min(c.route.length, r.route.length) >= .5; })) continue;
    cands.push(r); if (cands.length >= 3) break;
  }
  clearPreview();
  if (!cands.length) { $('aOut').innerHTML = `<p class="empty">${esc(s.name)}発で${budget / 60}時間に収まる組み合わせが見つかりませんでした。時間を延ばすか、出発地や雰囲気を変えてみてください。</p>`; return; }
  $('aOut').innerHTML = cands.map((c, i) => {
    const far = c.route.reduce((m, x) => hav(s, x) > hav(s, m) ? x : m, c.route[0]);
    const tags = [...new Set(c.route.flatMap(x => x.mood))].filter(m => !moods.length || moods.includes(m)).map(m => ALLMOODS[m]).join('／');
    let km = 0, hw = false, cur = s; [...c.route, s].forEach(x => { const e = estLeg(cur, x); km += e.km; hw = hw || e.hw; cur = x; });
    const ng = c.route.filter(x => x.t === 'g' && !x.got).length;
    return `<div class="cand" data-i="${i}"><h4>案${i + 1}：${esc(far.name.replace(/（.*）/, ''))}まで</h4><div class="m"><span data-km="${i}">約${Math.round(km)}km</span>・約${fmt(c.tt)}（推定）${hw ? '・一部高速' : ''}${ng ? `・未獲得${ng}か所` : ''}${tags ? '・' + esc(tags) : ''}</div><ol>${c.route.map(x => `<li><i class="dot" style="background:${x.color}"></i>${esc(x.name)}${x.photo ? ' 📷' : ''}${x.got ? ' <small>獲得済</small>' : ''}</li>`).join('')}</ol><div class="row" style="margin-top:0"><button class="btn ghost" data-p="${i}">地図で見る</button><button class="btn pri" data-c="${i}">このルートにする</button></div></div>`;
  }).join('') + '<p class="note">直線距離からの推定です。案にカーソルを合わせる（スマホでは「地図で見る」）と地図にルートが出ます。「このルートにする」を押すと実際の道路で計算し直します。</p>';
};
/* 案のプレビュー：まず直線で結び、続けて実際の道路の形に置き換える */
const previewLayer = L.layerGroup();
let pvIdx = -1, pvTok = 0;
function candLegs(c) { const s = startNode(), pts = [s, ...c.route, s], legs = []; for (let k = 1; k < pts.length; k++) legs.push({ a: pts[k - 1], b: pts[k], hw: estLeg(pts[k - 1], pts[k]).hw }); return legs; }
function drawPreview(c, i) {
  previewLayer.clearLayers();
  const s = startNode(), lines = c.geo || [{ coords: [s, ...c.route, s].map(p => [p.lat, p.lng]), hw: false, rough: true }];
  lines.forEach(l => { L.polyline(l.coords, { color: '#fff', weight: 9, opacity: .9, interactive: false }).addTo(previewLayer); L.polyline(l.coords, { color: l.hw ? '#2b6fd6' : '#d2452f', weight: 5, dashArray: l.rough ? '8 8' : null, interactive: false }).addTo(previewLayer); });
  pin(s, 'S', 's').addTo(previewLayer);
  c.route.forEach((p, k) => pin(p, String(k + 1)).addTo(previewLayer));
  document.querySelectorAll('#aOut .cand').forEach(el => el.classList.toggle('pv', +el.dataset.i === i));
}
async function preview(i, scroll) {
  const c = cands[i]; if (!c) return;
  if (pvIdx !== i) {
    pvIdx = i; const tok = ++pvTok;
    map.removeLayer(routeLayer); map.removeLayer(pinLayer); previewLayer.addTo(map);
    drawPreview(c, i);
    map.fitBounds([startNode(), ...c.route].map(p => [p.lat, p.lng]), { padding: [40, 40], maxZoom: 13 });
    if (!c.geo) {
      try {
        const legs = candLegs(c), groups = [];
        legs.forEach(l => { const g = groups[groups.length - 1]; if (g && g.hw === l.hw) g.legs.push(l); else groups.push({ hw: l.hw, legs: [l] }); });
        const geo = []; let km = 0;
        for (const g of groups) { const res = await valhalla([g.legs[0].a, ...g.legs.map(l => l.b)], g.hw); res.forEach(r => { geo.push({ coords: r.coords, hw: g.hw }); km += r.km; }); }
        c.geo = geo; c.km = km;
      } catch (e) { }
      if (tok === pvTok && pvIdx === i) drawPreview(c, i);
    }
    const el = document.querySelector(`#aOut [data-km="${i}"]`); if (el && c.km) el.textContent = `実際の道路で約${Math.round(c.km)}km`;
  }
  if (scroll) $('rmap').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}
function clearPreview() {
  if (pvIdx < 0) return; pvIdx = -1; pvTok++;
  map.removeLayer(previewLayer); previewLayer.clearLayers(); routeLayer.addTo(map); pinLayer.addTo(map);
  document.querySelectorAll('#aOut .cand.pv').forEach(el => el.classList.remove('pv'));
}
const canHover = matchMedia('(hover: hover)').matches;
$('aOut').addEventListener('mouseover', e => { if (!canHover) return; const c = e.target.closest('.cand'); if (c) preview(+c.dataset.i); });
$('aOut').addEventListener('mouseleave', () => { if (canHover) clearPreview(); });
$('aOut').onclick = e => {
  const p = e.target.closest('button[data-p]'); if (p) { preview(+p.dataset.p, true); return; }
  const b = e.target.closest('button[data-c]'); if (!b) return; clearPreview(); snap();
  const r = cands[+b.dataset.c].route, s = startNode(); let cur = s;
  st.items = r.map(c => { const it = { t: c.t, id: c.id, stay: c.stay, hw: estLeg(cur, c).hw }; cur = c; return it; });
  st.backHw = estLeg(cur, s).hw;
  st.loop = true; $('loop').checked = true; fitOnce = true; changed(); showTab('route');
};

/* ---------- sub tabs ---------- */
function showTab(t) { if (t !== 'auto') clearPreview(); document.querySelectorAll('#rtabs button').forEach(b => b.setAttribute('aria-current', b.dataset.tab === t)); document.querySelectorAll('.rpane').forEach(p => p.classList.toggle('on', p.id === 'p-' + t)); }
$('rtabs').onclick = e => { const b = e.target.closest('button'); if (b) showTab(b.dataset.tab); };

/* ---------- 本体との連携 ---------- */
window.ROUTE = {
  has: id => inRoute().has('g:' + id),
  toggle: id => toggle('g:' + id),
  show() { visible = true; G.baseSync(map, BASE); setTimeout(() => { map.invalidateSize(); if (dirty) calc(); }, 0); },
  hide() { visible = false; },
  refresh() { renderStatic(); if (routeData) renderRoute(); },
  map
};
renderStatic();
if (!ttKey) status('');
})();
