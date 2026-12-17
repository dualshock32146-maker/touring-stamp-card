/* ライド記録（「ライド」タブ）
   一日のライドを、立ち寄った場所の順番＋出発地から、道路上の経路（Valhalla の公開サーバー、バイク向け）で
   推定の走行距離・時間を出して残す。実際の走行ログ（GPSの軌跡）は取らない。
   記録は本体の IndexedDB rides ストア（G.putRide／G.delRide）。同期・書き出しは本体が rides も扱う。
   1件：{key:'r:作成時刻', date:'YYYY-MM-DD', title, memo, start:{name,lat,lng}|null, back, hw,
         stops:[{name,lat,lng,id?,t?}], km, sec, geo:[[lat,lng]...], photos:[Blob], u, ph} */
(() => {
'use strict';
const $ = id => document.getElementById(id), esc = G.esc;
const ov = $('rideOv'), box = $('rideIn'), pane = $('ridePane');
let urls = [];
const url = b => { const u = URL.createObjectURL(b); urls.push(u); return u; };
const freeURLs = () => { urls.forEach(u => URL.revokeObjectURL(u)); urls = []; };
const pad = n => String(n).padStart(2, '0');
const dkey = ts => { const d = new Date(ts); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const hm = ts => new Date(ts).toTimeString().slice(0, 5);
const fmtT = sec => { const m = Math.round(sec / 60); return m < 60 ? m + '分' : Math.floor(m / 60) + '時間' + pad(m % 60) + '分'; };
const fmtDay = d => { const [y, m, dd] = d.split('-').map(Number); const w = '日月火水木金土'[new Date(y, m - 1, dd).getDay()]; return `${y}年${m}月${dd}日（${w}）`; };
const dayStamps = date => [...G.stamps.values()].flat().filter(v => G.byId[v.id] && dkey(v.ts) === date).sort((a, b) => a.ts - b.ts);
const sname = s => s.n;
// この日のスタンプ → 立ち寄り地（同じ場所が続いたら1つに）
const stopsFromStamps = date => { const out = []; for (const v of dayStamps(date)) { const s = G.byId[v.id]; if (out.length && out[out.length - 1].id === s.id) continue; out.push({ name: sname(s), lat: s.la, lng: s.lo, id: s.id, t: v.ts }); } return out; };
// 出発地の候補：前回ライド記録で使った出発地 → 旧「旅程」タブの出発地設定（goshuin-route、あれば）→ STARTS（js/sights.js）
const SKEY = 'goshuin-ride-start';
const lastStart = () => { try { const v = JSON.parse(localStorage.getItem(SKEY) || 'null'); if (v && v.name) return v; } catch (e) { }
  try { const st = (JSON.parse(localStorage.getItem('goshuin-route') || 'null') || {}).st || {}; if (st.start === 'custom' && st.custom) return st.custom; const s = (window.STARTS || {})[st.start]; if (s) return { name: s[0], lat: s[1], lng: s[2] }; } catch (e) { }
  return null; };
const startList = () => { const o = Object.entries(window.STARTS || {}).map(([k, v]) => ({ k, name: v[0], lat: v[1], lng: v[2] })); const r = lastStart(); if (r && !o.some(x => x.name === r.name && Math.abs(x.lat - r.lat) < 1e-4)) o.unshift({ k: 'last', name: r.name, lat: r.lat, lng: r.lng }); else if (r) { const i = o.findIndex(x => x.name === r.name); o.unshift(...o.splice(i, 1)); } return o; };

/* ---------- 道路上の経路（Valhalla。公開サーバーは1回10地点まで・1秒1回まで） ---------- */
const sleep = ms => new Promise(r => setTimeout(r, ms));
function decode(str, p = 1e6) { let i = 0, lat = 0, lng = 0; const out = [];
  while (i < str.length) { let b, sh = 0, r = 0;
    do { b = str.charCodeAt(i++) - 63; r |= (b & 31) << sh; sh += 5; } while (b >= 32); lat += (r & 1) ? ~(r >> 1) : (r >> 1); sh = 0; r = 0;
    do { b = str.charCodeAt(i++) - 63; r |= (b & 31) << sh; sh += 5; } while (b >= 32); lng += (r & 1) ? ~(r >> 1) : (r >> 1);
    out.push([lat / p, lng / p]); }
  return out; }
let lastV = 0;
async function vOne(pts, hw) {
  const w = 1100 - (Date.now() - lastV); if (w > 0) await sleep(w); lastV = Date.now();
  const body = { locations: pts.map(p => ({ lat: +p.lat.toFixed(6), lon: +p.lng.toFixed(6), type: 'break' })), costing: 'motorcycle',
    costing_options: { motorcycle: hw ? { use_highways: 1, use_tolls: 1, use_trails: 0 } : { use_highways: 0, use_tolls: 0, use_trails: 0 } }, units: 'kilometers', directions_type: 'none' };
  const r = await fetch('https://valhalla1.openstreetmap.de/route?json=' + encodeURIComponent(JSON.stringify(body)));
  if (!r.ok) throw new Error(r.status === 400 ? '道路が見つからない地点があります' : '経路サーバーの応答 ' + r.status);
  return (await r.json()).trip.legs.map(l => ({ coords: decode(l.shape), km: l.summary.length, sec: l.summary.time })); }
async function roadPath(pts, hw) { const legs = [];
  for (let i = 0; i < pts.length - 1; i += 9) legs.push(...await vOne(pts.slice(i, Math.min(i + 10, pts.length)), hw));
  return { coords: legs.flatMap((l, i) => i ? l.coords.slice(1) : l.coords), km: legs.reduce((a, l) => a + l.km, 0), sec: legs.reduce((a, l) => a + l.sec, 0) }; }
const rides = () => [...G.rides.values()].sort((a, b) => b.date.localeCompare(a.date) || b.key.localeCompare(a.key));
const points = r => { const p = [...(r.start ? [r.start] : []), ...r.stops]; if (r.back && r.start && r.stops.length) p.push(r.start); return p; };

/* ---------- 一覧 ---------- */
function renderList() {
  const all = rides(), y = String(new Date().getFullYear()), ym = dkey(Date.now()).slice(0, 7);
  const sum = f => all.filter(f).reduce((a, r) => a + (r.km || 0), 0);
  pane.innerHTML = `<h3>ライド記録</h3><p class="lead">立ち寄った場所から道路上の距離を計算して、一日のライドを残します（実際の走行の軌跡ではなく推定です）。</p>
  <div class="row"><button class="btn pri" id="rNew">今日のライドを記録</button><button class="btn ghost" id="rNewDay">日付を選んで記録</button></div>
  <div class="rsum"><div><b>${Math.round(sum(r => r.date.startsWith(ym)))}</b>今月のkm</div><div><b>${Math.round(sum(r => r.date.startsWith(y)))}</b>${y}年のkm</div><div><b>${all.length}</b>ライド</div></div>
  ${all.length ? all.map(r => `<button class="rcard" data-k="${esc(r.key)}"><b>${esc(r.title || 'ライド')}</b><div class="m">${fmtDay(r.date)}${r.km ? ` · 約${Math.round(r.km)}km · ${fmtT(r.sec)}` : ''} · 立ち寄り${r.stops.length}か所${r.photos.length ? ` · 写真${r.photos.length}` : ''}</div><div class="st">${esc(r.stops.map(s => s.name.replace(/^道の駅\s*/, '')).join(' → ') || '—')}</div></button>`).join('')
    : '<div class="empty">まだライド記録がありません。<br>走った日に「今日のライドを記録」を押すと、その日のスタンプから立ち寄り地を入れます。</div>'}`;
  $('rNew').onclick = () => edit(null, dkey(Date.now()));
  $('rNewDay').onclick = () => edit(null, '');
  pane.querySelectorAll('.rcard').forEach(b => b.onclick = () => view(G.rides.get(b.dataset.k)));
}

/* ---------- 地図（オーバーレイ内で毎回作り直す） ---------- */
let rmap = null, rlay = null;
function mapIn(el, r, clickAdd) {
  if (rmap) { rmap.remove(); rmap = null; }
  rmap = L.map(el, { zoomControl: true, attributionControl: true });
  const bases = G.makeBases(); bases[G.baseGet()].addTo(rmap); G.compactAttr(rmap);
  rlay = L.layerGroup().addTo(rmap);
  drawRide(r, true);
  if (clickAdd) rmap.on('click', e => clickAdd(e.latlng));
  setTimeout(() => rmap && rmap.invalidateSize(), 50);
}
function drawRide(r, fit) {
  if (!rmap) return; rlay.clearLayers();
  const pts = points(r), ll = [];
  if (r.geo && r.geo.length) { L.polyline(r.geo, { color: '#b8322a', weight: 5, opacity: .85 }).addTo(rlay); ll.push(...r.geo); }
  else if (pts.length > 1) L.polyline(pts.map(p => [p.lat, p.lng]), { color: '#b8322a', weight: 3, dashArray: '6 6', opacity: .7 }).addTo(rlay);
  if (r.start) { L.circleMarker([r.start.lat, r.start.lng], { radius: 8, color: '#fff', weight: 2, fillColor: '#2a2520', fillOpacity: 1 }).bindTooltip('出発：' + r.start.name).addTo(rlay); ll.push([r.start.lat, r.start.lng]); }
  r.stops.forEach((s, i) => { L.marker([s.lat, s.lng], { icon: L.divIcon({ className: '', html: `<div style="width:24px;height:24px;border-radius:50%;background:#b8322a;color:#fff;border:2px solid #fff;display:grid;place-items:center;font:700 12px sans-serif;box-shadow:0 1px 4px #0005">${i + 1}</div>`, iconSize: [24, 24], iconAnchor: [12, 12] }) }).bindTooltip(s.name).addTo(rlay); ll.push([s.lat, s.lng]); });
  if (fit) { if (ll.length) rmap.fitBounds(ll, { padding: [24, 24], maxZoom: 13 }); else rmap.setView([35.9, 139.5], 8); }
}
function openOv() { ov.hidden = false; document.body.style.overflow = 'hidden'; ov.scrollTop = 0; }
function closeOv() { if (rmap) { rmap.remove(); rmap = null; } ov.hidden = true; document.body.style.overflow = ''; freeURLs(); box.innerHTML = ''; }
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !ov.hidden) closeOv(); });

/* ---------- 詳細 ---------- */
function view(r) {
  if (!r) return; freeURLs();
  const ds = dayStamps(r.date), sp = ds.flatMap(v => v.photos.map(p => ({ p, s: G.byId[v.id] })));
  box.innerHTML = `<div class="rhead"><button class="btn ghost" id="rvBack" style="flex:none">← 一覧</button><h3>${esc(r.title || 'ライド')}</h3><button class="btn" id="rvEdit" style="flex:none">編集</button></div>
  <div class="meta">${fmtDay(r.date)}</div>
  <div class="rstats">${r.km ? `<span><b>${Math.round(r.km)}</b> km</span><span><b>${fmtT(r.sec)}</b> 走行（推定）</span>` : '<span>距離は未計算です（編集で計算できます）</span>'}<span><b>${r.stops.length}</b> か所</span></div>
  <div class="rmapbox" id="rvMap"></div>
  <ul class="rstops">${r.start ? `<li><span class="n s">S</span>${esc(r.start.name)}<span class="t">出発</span></li>` : ''}${r.stops.map((s, i) => `<li><span class="n">${i + 1}</span>${esc(s.name)}${s.t ? `<span class="t">${hm(s.t)}</span>` : ''}</li>`).join('')}${r.back && r.start && r.stops.length ? `<li><span class="n s">G</span>${esc(r.start.name)}<span class="t">帰着</span></li>` : ''}</ul>
  ${r.memo ? `<p style="white-space:pre-wrap">${esc(r.memo)}</p>` : ''}
  ${r.photos.length ? `<label class="f">ライドの写真</label><div class="pics" id="rvPics">${r.photos.map(p => `<img src="${url(p)}" alt="ライドの写真">`).join('')}</div>` : ''}
  ${sp.length ? `<label class="f">この日のスタンプの写真</label><div class="pics" id="rvSPics">${sp.map(x => `<img src="${url(x.p)}" alt="${esc(x.s.n)}の写真" title="${esc(x.s.n)}">`).join('')}</div>` : ''}
  <p class="meta" style="margin-top:14px">距離・時間は、立ち寄り地を順に道路でつないだ推定です（${r.hw ? '高速道路も使う' : '下道のみ'}で計算）。</p>`;
  openOv();
  $('rvBack').onclick = closeOv; $('rvEdit').onclick = () => edit(r);
  box.querySelectorAll('.pics').forEach(p => p.onclick = e => { const im = e.target.closest('img'); if (im) G.lightbox(im.src); });
  mapIn($('rvMap'), r);
}

/* ---------- 作成・編集 ---------- */
function edit(orig, date) {
  freeURLs();
  const st0 = startList();
  const r = orig ? JSON.parse(JSON.stringify({ ...orig, photos: [] })) : { date: date || dkey(Date.now()), title: '', memo: '', start: st0[0] ? { name: st0[0].name, lat: st0[0].lat, lng: st0[0].lng } : null, back: true, hw: false, stops: [], km: 0, sec: 0, geo: null };
  let photos = orig ? orig.photos.slice() : [];
  if (!orig && r.date) r.stops = stopsFromStamps(r.date);
  let calcTok = 0, calcT = null, dirty = !orig || !orig.km;
  box.innerHTML = `<div class="rhead"><button class="btn ghost" id="reCancel" style="flex:none">やめる</button><h3>${orig ? 'ライドを編集' : 'ライドを記録'}</h3><button class="btn pri" id="reSave" style="flex:none">保存</button></div>
  <label class="rf2">日付<input type="date" id="reDate" value="${esc(r.date)}"></label>
  <label class="rf2">タイトル<input type="text" id="reTitle" maxlength="40" placeholder="例：奥多摩ぐるっと" value="${esc(r.title)}"></label>
  <label class="rf2">出発地<select id="reStart"></select></label>
  <label class="rchk2"><input type="checkbox" id="reBack"${r.back ? ' checked' : ''}>出発地に戻る</label>
  <label class="rchk2"><input type="checkbox" id="reHw"${r.hw ? ' checked' : ''}>高速道路も使ったとして計算</label>
  <label class="f">立ち寄った場所（順番どおり）</label>
  <ul class="rstops" id="reStops"></ul>
  <div class="row"><button class="btn ghost" id="reFromStamps">この日のスタンプから入れ直す</button><button class="btn ghost" id="reHere">現在地を足す</button></div>
  <label class="rf2">場所を検索して足す<input type="search" id="reQ" placeholder="道の駅・お店・温泉などの名前や住所" autocomplete="off" enterkeyhint="search"></label>
  <div class="rres" id="reRes"></div>
  <details class="radd" id="reAdd"><summary>見つからないときは、名前と住所で足す</summary>
    <label class="rf2">名前<input type="text" id="reNm" maxlength="40" placeholder="例：さやの湯処"></label>
    <label class="rf2">住所<input type="text" id="reAd" placeholder="例：東京都板橋区前野町3-41-1" autocomplete="off" enterkeyhint="search"></label>
    <div class="row"><button class="btn ghost" id="reAdGo">この住所で足す</button></div>
    <div class="rres" id="reAdRes"></div>
    <p class="meta">住所はGoogleマップなどからコピーして貼り付けられます（〒や「日本、」は付いたままで大丈夫）。</p>
  </details>
  <p class="meta">地図をタップしても場所を足せます。立ち寄り地の名前はタップで書き換えられます。</p>
  <div class="rmapbox" id="reMap"></div>
  <div class="msg" id="reMsg"></div>
  <label class="f">写真（何枚でも）</label><div class="pics" id="rePics"></div>
  <div class="row" style="margin-top:6px"><label class="btn ghost">写真を選ぶ<input type="file" id="rePh" accept="image/*" multiple hidden></label></div>
  <label class="f" for="reMemo">メモ</label><textarea id="reMemo" maxlength="2000" placeholder="天気、道の様子、食べたものなど">${esc(r.memo)}</textarea>
  ${orig ? '<div class="row"><button class="btn ghost" id="reDel">このライド記録を消す</button></div>' : ''}`;
  openOv();
  // 出発地
  const sel = $('reStart');
  const opts = () => { const o = startList(); if (r.start && !o.some(x => x.name === r.start.name && Math.abs(x.lat - r.start.lat) < 1e-4)) o.unshift({ k: 'cur', name: r.start.name, lat: r.start.lat, lng: r.start.lng }); return o; };
  let ol = [];
  const fillStart = () => { ol = opts(); sel.innerHTML = ol.map((o, i) => `<option value="${i}">${esc(o.name)}</option>`).join('') + '<option value="none">なし（最初の立ち寄り地から）</option><option value="here">現在地（GPS）</option>';
    const i = r.start ? ol.findIndex(x => x.name === r.start.name && Math.abs(x.lat - r.start.lat) < 1e-4) : -1; sel.value = r.start ? String(Math.max(0, i)) : 'none'; };
  fillStart();
  sel.onchange = async () => {
    if (sel.value === 'none') r.start = null;
    else if (sel.value === 'here') { try { const c = await G.getPos(); r.start = { name: '現在地', lat: c.latitude, lng: c.longitude }; } catch (e) { G.toast(e.message); } fillStart(); }
    else { const o = ol[+sel.value]; r.start = { name: o.name, lat: o.lat, lng: o.lng }; }
    changed();
  };
  $('reBack').onchange = e => { r.back = e.target.checked; changed(); };
  $('reHw').onchange = e => { r.hw = e.target.checked; changed(); };
  $('reDate').onchange = e => { r.date = e.target.value || r.date; if (!orig && !r.stops.length) { r.stops = stopsFromStamps(r.date); changed(true); } };
  // 立ち寄り地
  const drawStops = () => {
    $('reStops').innerHTML = r.stops.length ? r.stops.map((s, i) => `<li><span class="n">${i + 1}</span><span style="flex:1;min-width:0"><span class="rn" data-ed="${i}" role="button" title="タップで名前を書き換え">${esc(s.name)}</span>${s.t ? ` <span class="t">${hm(s.t)}</span>` : ''}</span><button data-up="${i}" aria-label="上へ"${i ? '' : ' disabled'}>↑</button><button data-dn="${i}" aria-label="下へ"${i < r.stops.length - 1 ? '' : ' disabled'}>↓</button><button data-rm="${i}" aria-label="外す">×</button></li>`).join('')
      : '<li style="color:var(--sub)">まだありません。この日のスタンプから入れるか、検索・地図のタップで足してください。</li>';
  };
  $('reStops').onclick = e => { const b = e.target.closest('button'); if (!b) return; const a = r.stops;
    if (b.dataset.up) { const i = +b.dataset.up; [a[i - 1], a[i]] = [a[i], a[i - 1]]; }
    else if (b.dataset.dn) { const i = +b.dataset.dn; [a[i + 1], a[i]] = [a[i], a[i + 1]]; }
    else if (b.dataset.rm) a.splice(+b.dataset.rm, 1);
    changed(); };
  $('reFromStamps').onclick = () => { const s = stopsFromStamps(r.date); if (!s.length) { G.toast('この日のスタンプがありません'); return; } r.stops = s; changed(true); };
  $('reHere').onclick = async () => { try { const c = await G.getPos(); r.stops.push({ name: '現在地 ' + hm(Date.now()), lat: c.latitude, lng: c.longitude, t: Date.now() }); changed(); } catch (e) { G.toast(e.message); } };
  // 検索：入力中はアプリ内（道の駅・ダム・牧場と地図の「スポット」「温泉」）から、
  // 「ネットで探す」（または改行）で OpenStreetMap の Nominatim からお店・温泉などの施設名や住所を探す
  const q = $('reQ'), res = $('reRes');
  let found = [], netTok = 0;
  const pick = it => { r.stops.push(it); q.value = ''; res.innerHTML = ''; found = []; changed(true); };
  const resHTML = (list, tail) => list.map((x, i) => `<button data-i="${i}">${esc(x.name)}<span class="meta"> · ${esc(x.sub)}</span></button>`).join('') + (tail || '');
  const netBtn = v => `<button class="rnet" data-net="1">🔍「${esc(v)}」をお店・施設・住所から探す</button>`;
  const local = () => { const v = q.value.trim(), k = G.norm(v); if (!k) { found = []; res.innerHTML = ''; return; }
    const a = G.SPOTS.filter(s => G.live(s) && (G.norm(s.n + s.t + s.p).includes(k) || (s.y && G.norm(s.y).includes(k)))).slice(0, 6)
      .map(s => ({ name: s.n, sub: s.p + ' ' + s.t, it: { name: s.n, lat: s.la, lng: s.lo, id: s.id } }));
    const b = (window.SIGHTS || []).filter(x => G.norm(x.name).includes(k)).slice(0, 4)
      .map(x => ({ name: x.name, sub: (x.pref || '') + '（地図のスポット）', it: { name: x.name, lat: x.lat, lng: x.lng } }));
    found = a.concat(b); res.innerHTML = resHTML(found, netBtn(v)); };
  const shortAddr = a => { a = a || {}; return [a.province || a.state, a.city || a.town || a.village || a.county, a.suburb || a.quarter || a.neighbourhood].filter(Boolean).join(' '); };
  async function netSearch() {
    const v = q.value.trim(); if (!v) return; const tok = ++netTok;
    res.innerHTML = '<span class="meta">探しています…</span>';
    // 今のライドの地点のまわりを優先（範囲外も出す）。なければ関東周辺
    const pts = points(r); let vb = '137.5,37.3,141.2,34.4';
    if (pts.length) { const la = pts.map(p => p[0]), lo = pts.map(p => p[1]); vb = [Math.min(...lo) - .4, Math.max(...la) + .4, Math.max(...lo) + .4, Math.min(...la) - .4].map(n => n.toFixed(3)).join(','); }
    try {
      const u = 'https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&limit=8&countrycodes=jp&accept-language=ja&viewbox=' + vb + '&q=' + encodeURIComponent(v);
      const j = await (await fetch(u)).json(); if (tok !== netTok) return;
      found = j.map(x => { const nm = x.name || String(x.display_name).split(',')[0]; return { name: nm, sub: shortAddr(x.address) || '', it: { name: nm, lat: +x.lat, lng: +x.lon } }; });
      res.innerHTML = found.length ? resHTML(found) + '<span class="meta">目当てのお店が出てこないときは、下の「名前と住所で足す」を使ってください。</span>'
        : '<span class="meta">見つかりませんでした。下に名前を入れたので、住所を入れて足してください。</span>';
      if (!found.length) { $('reNm').value = v; $('reAdd').open = true; $('reAd').focus(); }
    } catch (e) { if (tok === netTok) res.innerHTML = '<span class="meta">検索できませんでした（通信を確認してください）。地図のタップでも足せます。</span>'; }
  }
  q.oninput = () => { netTok++; local(); };
  q.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); netSearch(); } };
  res.onclick = e => { const b = e.target.closest('button'); if (!b) return; if (b.dataset.net) { netSearch(); return; } const x = found[+b.dataset.i]; if (x) pick({ ...x.it }); };
  // 名前＋住所で足す（住所は国土地理院の住所検索で座標にする）
  let adFound = [];
  const cleanAd = v => v.normalize('NFKC').replace(/^\s*日本[、,]?\s*/, '').replace(/〒?\s*\d{3}-?\d{4}\s*/, '').trim();
  const addAt = x => { const nm = $('reNm').value.trim() || x.title; r.stops.push({ name: nm, lat: x.lat, lng: x.lng }); $('reNm').value = ''; $('reAd').value = ''; $('reAdRes').innerHTML = ''; adFound = []; $('reAdd').open = false; q.value = ''; res.innerHTML = ''; found = []; changed(true); G.toast(`「${nm}」を足しました`); };
  async function adSearch() {
    const v = cleanAd($('reAd').value), out = $('reAdRes'); if (!v) { G.toast('住所を入れてください'); return; }
    out.innerHTML = '<span class="meta">探しています…</span>';
    try {
      const j = await (await fetch('https://msearch.gsi.go.jp/address-search/AddressSearch?q=' + encodeURIComponent(v))).json();
      adFound = j.slice(0, 6).map(f => ({ title: f.properties.title, lng: f.geometry.coordinates[0], lat: f.geometry.coordinates[1] }));
      if (adFound.length === 1) { addAt(adFound[0]); return; }
      out.innerHTML = adFound.length ? '<span class="meta">どれですか？</span>' + adFound.map((x, i) => `<button data-a="${i}">${esc(x.title)}</button>`).join('')
        : '<span class="meta">住所が見つかりませんでした。都道府県や市町村から書くか、地図をタップして足してから名前を書き換えてください。</span>';
    } catch (e) { out.innerHTML = '<span class="meta">検索できませんでした（通信を確認してください）。</span>'; }
  }
  $('reAdGo').onclick = adSearch;
  $('reAd').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); adSearch(); } };
  $('reAdRes').onclick = e => { const b = e.target.closest('button'); if (b && adFound[+b.dataset.a]) addAt(adFound[+b.dataset.a]); };
  // 地図のタップで足した地点・現在地は、近くの施設名か住所を名前に入れる（あとから名前をタップして書き換えられる）
  async function nameAt(st) {
    try { const u = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&accept-language=ja&lat=${st.lat}&lon=${st.lng}`;
      const j = await (await fetch(u)).json(); const a = j.address || {};
      const nm = j.name || [a.city || a.town || a.village, a.suburb || a.quarter || a.neighbourhood || a.hamlet].filter(Boolean).join(' ');
      if (nm && r.stops.includes(st) && st.auto) { st.name = nm; delete st.auto; drawStops(); }
    } catch (e) { }
  }
  // 立ち寄り地の名前を書き換える
  $('reStops').addEventListener('click', e => { const sp = e.target.closest('[data-ed]'); if (!sp) return; const i = +sp.dataset.ed, st = r.stops[i];
    const inp = document.createElement('input'); inp.type = 'text'; inp.value = st.name; inp.maxLength = 40; inp.className = 'rname';
    sp.replaceWith(inp); inp.focus(); inp.select();
    const done = () => { const v = inp.value.trim(); if (v) { st.name = v; delete st.auto; } drawStops(); };
    inp.onblur = done; inp.onkeydown = k => { if (k.key === 'Enter') { k.preventDefault(); inp.blur(); } }; });
  // 写真
  const drawPics = () => { $('rePics').innerHTML = photos.map((p, k) => `<span class="pic"><img src="${url(p)}" alt="写真${k + 1}"><button data-k="${k}" aria-label="この写真を外す">×</button></span>`).join(''); };
  $('rePics').onclick = e => { const b = e.target.closest('button'); if (b) { photos.splice(+b.dataset.k, 1); drawPics(); return; } const im = e.target.closest('img'); if (im) G.lightbox(im.src); };
  $('rePh').onchange = async e => { const fs = [...e.target.files]; e.target.value = ''; if (!fs.length) return; $('reSave').disabled = true; photos.push(...(await Promise.all(fs.map(G.resize))).filter(Boolean)); $('reSave').disabled = false; drawPics(); };
  // 距離の計算（変更から少し待って自動で）
  const msg = t => { $('reMsg').textContent = t; };
  function changed(fit) { drawStops(); r.geo = null; r.km = 0; r.sec = 0; dirty = true; drawRide(r, fit); clearTimeout(calcT); calcT = setTimeout(calc, 700); msg(points(r).length > 1 ? '距離を計算しています…' : ''); }
  async function calc() {
    const pts = points(r), tok = ++calcTok;
    if (pts.length < 2) { dirty = false; msg(pts.length ? '立ち寄り地をもう1か所以上足すと距離を計算します' : ''); return; }
    msg('距離を計算しています…');
    try { const p = await roadPath(pts, r.hw); if (tok !== calcTok) return;
      r.geo = simplify(p.coords); r.km = p.km; r.sec = p.sec; dirty = false; drawRide(r);
      msg(`約${Math.round(r.km * 10) / 10}km · 走行 約${fmtT(r.sec)}（${r.hw ? '高速も使う' : '下道のみ'}・バイクの推定）`);
    } catch (e) { if (tok === calcTok) msg('距離を計算できませんでした（' + e.message + '）。保存はできます'); }
  }
  // 保存する経路の点は1500点までに間引く
  const simplify = c => { const k = Math.max(1, Math.ceil(c.length / 1500)); const o = c.filter((_, i) => i % k === 0); if (o[o.length - 1] !== c[c.length - 1]) o.push(c[c.length - 1]); return o.map(([a, b]) => [Math.round(a * 1e5) / 1e5, Math.round(b * 1e5) / 1e5]); };
  $('reCancel').onclick = () => { closeOv(); if (orig) view(G.rides.get(orig.key)); };
  $('reSave').onclick = async () => {
    if (dirty && points(r).length > 1) { clearTimeout(calcT); await calc(); }
    r.stops = r.stops.map(({ auto, ...x }) => x); r.title = $('reTitle').value.trim() || defTitle(r); r.memo = $('reMemo').value.trim();
    if (r.start) try { localStorage.setItem(SKEY, JSON.stringify(r.start)); } catch (e) { }
    try { const v = await G.putRide({ ...r, photos, ph: undefined }); G.syncSoon(); G.achRefresh(true); G.renderStat(); renderList(); closeOv(); view(v); G.toast('ライドを保存しました'); }
    catch (e) { G.toast('保存できませんでした（写真が多すぎると保存できないことがあります）'); }
  };
  if (orig) $('reDel').onclick = () => { $('dlgMsg').textContent = `「${orig.title || 'ライド'}」（${fmtDay(orig.date)}）の記録を、写真ごと消しますか？（スタンプは消えません）`; $('dlg').classList.add('on');
    $('dlgNo').onclick = () => $('dlg').classList.remove('on');
    $('dlgYes').onclick = async () => { $('dlg').classList.remove('on'); await G.delRide(orig); G.syncSoon(); G.renderStat(); renderList(); closeOv(); G.toast('ライド記録を消しました'); }; };
  drawStops(); drawPics();
  mapIn($('reMap'), r, ll => { const st = { name: '地図で選んだ地点', lat: ll.lat, lng: ll.lng, auto: 1 }; r.stops.push(st); changed(); nameAt(st); });
  if (dirty) { clearTimeout(calcT); calcT = setTimeout(calc, 300); }
  else msg(`約${Math.round(r.km * 10) / 10}km · 走行 約${fmtT(r.sec)}`);
}
const defTitle = r => { const [, m, d] = r.date.split('-').map(Number); const p = [...new Set(r.stops.map(s => G.byId[s.id]?.p).filter(Boolean))]; return `${m}/${d} ${p.length ? p.map(x => x.replace(/[都県]$/, '')).join('・') + 'ライド' : 'ライド'}`; };

window.RIDE = { refresh: renderList, list: rides };
renderList();
})();
