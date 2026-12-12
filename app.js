// app.js — หน้าเว็บสำรวจเมฆฝน 3 มิติ (ข้อมูลจาก tools/plan_b_gpm/web_export.py)
// ทุกกล่องสีในฉาก = ข้อมูล DPR จริง 1 รอยเท้า × 1 ชั้น 250 ม. — ไม่ขยาย ไม่เกลี่ย (ต่างจากภาพ Blender)
// ส่วนที่ประมาณวาดเป็นชั้นโปร่งแยกต่างหาก และใช้กฎความหนาเดียวกับ cloud_volume._modis_only_bottom
let THREE = null, OrbitControls = null;
const ready3d = (async () => {
  try {
    THREE = await import('three');
    ({ OrbitControls } = await import('three/addons/controls/OrbitControls.js'));
  } catch (err) {
    THREE = null;
  }
})();

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ok = (v) => v !== null && v !== undefined && Number.isFinite(Number(v));
const num = (v, nd = 2, sign = false) => {
  if (!ok(v)) return '–';
  const s = Number(v).toLocaleString('en-US', { minimumFractionDigits: nd, maximumFractionDigits: nd });
  return (sign && Number(v) > 0 ? '+' : '') + s.replace('-', '−');
};
const TH_MON = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
const thShort = (s) => { const [d, t] = s.split(' '); const [y, m, dd] = d.split('-').map(Number); return `${dd} ${TH_MON[m - 1]} ${String((y + 543) % 100).padStart(2, '0')} ${(t || '').slice(0, 5)}`; };
const thDate = (s) => { const [d, t] = s.split(' '); const [y, m, dd] = d.split('-').map(Number); return `${dd} ${TH_MON[m - 1]} ${y + 543}` + (t ? ` ${t.slice(0, 5)} น.` : ''); };
const SITE_TH = { north: 'เหนือ', central: 'กลาง', south: 'ใต้' };
const SITE_COL = { north: '#8fd3ff', central: '#ffd166', south: '#7ee0a1' };
const SHARE = [
  ['measured', 'DPR วัดจริง', '#ffd166'],
  ['blind', 'เติม: ช่วงที่ DPR ตัด clutter', '#6c7a88'],
  ['gap', 'เติม: ช่องอ่อนกว่า 12 dBZ', '#9aa7b4'],
  ['inferred', 'ประมาณ: ยอดเอคโค → ยอดเมฆ MODIS', '#ffffff'],
  ['modis_only', 'ประมาณ: MODIS เห็นอย่างเดียว', '#a9c3dc'],
];

let META = null, MAP = null, P = null, D = null;
const filt = { site: 'all', year: 'all' };
const byId = new Map();

// ── โหลดไฟล์ ──────────────────────────────────────────────────────────────
async function getJSON(u) {
  const r = await fetch(u);
  if (!r.ok) throw new Error(`${u} (${r.status})`);
  return r.json();
}
// ไฟล์รายคู่ = JSON ไฟล์เดียว: "bin" คือไบนารีเข้ารหัส base64 + เส้นชายฝั่ง/จังหวัดของคู่
// (ใช้ .json เพราะโฮสต์บางแห่งไม่เสิร์ฟ .bin) อ่านแบบสตรีมเพื่อบอกความคืบหน้าเป็นจำนวนไบต์จริง
async function getPack(u, total, onp) {
  const r = await fetch(u);
  if (!r.ok) throw new Error(`${u} (${r.status})`);
  let txt = '';
  if (r.body && r.body.getReader) {
    const rd = r.body.getReader(), dec = new TextDecoder();
    let got = 0;
    for (;;) {
      const { done, value } = await rd.read();
      if (done) break;
      got += value.length;
      txt += dec.decode(value, { stream: true });
      onp(got, total);
    }
    txt += dec.decode();
  } else {
    txt = await r.text();
  }
  const pk = JSON.parse(txt);
  if (pk.fmt !== 'c3d-1') throw new Error(`${u}: รูปแบบไฟล์ไม่รู้จัก`);
  const bytes = (s64) => { const bs = atob(s64), b = new Uint8Array(bs.length); for (let i = 0; i < bs.length; i++) b[i] = bs.charCodeAt(i); return b; };
  const b = bytes(pk.bin);
  delete pk.bin;
  // own = บิตต่อรอยเท้า 1 = นับเป็นของคู่นี้ (กรอบสองจุดศึกษาซ้อนกัน รอยเท้าที่ซ้อนนับให้คู่ที่จุดศึกษาใกล้กว่า)
  pk.ownBits = pk.own ? bytes(pk.own) : null;
  delete pk.own;
  return { buf: b.buffer, side: pk };
}

// รูปแบบไบนารีตรงกับ web_export.pack_bin ทุกตัวอักษร (อาร์เรย์ 16 บิตมาก่อน 8 บิต ให้ offset ลงตัว)
function parseBin(buf, p) {
  const N = p.ns * p.nr, R = p.n_runs;
  let o = 0;
  const i16 = (n) => { const a = new Int16Array(buf, o, n); o += 2 * n; return a; };
  const u16 = (n) => { const a = new Uint16Array(buf, o, n); o += 2 * n; return a; };
  const u8 = (n) => { const a = new Uint8Array(buf, o, n); o += n; return a; };
  const d = { N, R, x: i16(N), y: i16(N), et12: u16(N), et18: u16(N), cth: u16(N), cfb: u16(N), elev: u16(N), rc: u16(R) };
  Object.assign(d, { vza: u8(N), lza: u8(N), rk: u8(R), rl: u8(R), rcl: u8(R) });
  if (o !== buf.byteLength) throw new Error(`ขนาดข้อมูลของคู่ ${p.pair} ไม่ตรง (${o} ≠ ${buf.byteLength})`);
  const km = (a, off) => Float32Array.from(a, (v) => (v ? (v - off) / 1000 : NaN));
  d.X = Float32Array.from(d.x, (v) => v / 10);
  d.Y = Float32Array.from(d.y, (v) => v / 10);
  d.E12 = km(d.et12, 1); d.E18 = km(d.et18, 1); d.TOP = km(d.cth, 1); d.CFB = km(d.cfb, 1); d.ELV = km(d.elev, 1001);
  return d;
}
// เซลล์ที่นับในตัวเลขของคู่นี้ — ไฟล์รุ่นเก่าไม่มีบิต ถือว่าเป็นของคู่นี้ทุกรอย
const mine = (c) => !D.OWN || D.OWN[c] === 1;
function ownFrom(bits, N) {
  if (!bits) return null;
  const o = new Uint8Array(N);
  for (let c = 0; c < N; c++) o[c] = (bits[c >> 3] >> (c & 7)) & 1;
  return o;
}
const OTHER = '#5d6f84';                                 // สีของเซลล์ที่นับให้คู่อื่น

// ── หัวเรื่องและตัวเลขหลัก ─────────────────────────────────────────────────
function renderFigs() {
  const s = META.summary || {};
  if (ok(s.gap_km)) {
    $('h-gap').textContent = `${num(s.gap_km, 1)} กม.`;
    $('f-gap').textContent = `${num(s.gap_km, 2, true)} กม.`;
  }
  // ช่วงเชื่อมั่นสุ่มทั้งวงโคจร GPM — คู่ที่ใช้วงโคจรเดียวกันเห็นพายุชุดเดียวกัน จึงไม่อิสระต่อกัน
  if (s.gap_ci) $('f-ci').textContent = `ช่วงเชื่อมั่น 95%: ${num(s.gap_ci[0], 2, true)} ถึง ${num(s.gap_ci[1], 2, true)} กม. (สุ่มทั้งวงโคจร GPM)`;
  if (ok(s.n_cells)) $('f-n').textContent = Number(s.n_cells).toLocaleString('en-US');
  if (ok(s.n_pairs_cells)) $('f-np').textContent = `เซลล์ที่จับคู่ได้ นับรอยเท้าละครั้ง จาก ${s.n_pairs_cells} คู่ภาพใน ${s.n_ovp} วงโคจร GPM (ทั้งหมด ${META.pairs.length} คู่)`;
  if (ok(s.r)) $('f-r').textContent = `r = ${num(s.r, 2)}`;
  if (s.r_ci) $('f-rt').textContent = `สหสัมพันธ์ระหว่างยอดเมฆกับยอดเอคโค 18 dBZ · ช่วงเชื่อมั่น 95%: ${num(s.r_ci[0], 2)}–${num(s.r_ci[1], 2)}`;
  if (ok(s.measured_pct)) {
    // 12 dBZ ต่ำกว่าขีดตรวจจับ 15.46 dBZ ของ KuPR จึงรายงานเป็นช่วง (ผลตรวจข้อ Q15)
    const lo = ok(s.measured_pct_18) ? s.measured_pct_18 : s.measured_pct;
    $('f-meas').innerHTML = `<em>${esc(num(lo, 0))}–${esc(num(s.measured_pct, 0))}%</em>`;
    $('ex-share').textContent = `ทั้งชุดข้อมูล มีเพียง ${num(s.echo_share_pct, 1)}% ของรอยเท้าที่ MODIS เห็นเมฆที่มีเอคโคจาก DPR ส่วนที่ DPR วัดได้จริงคิดเป็น ${num(s.measured_pct, 1)}% ของปริมาตรเมฆเมื่อนับที่ 12 dBZ ขึ้นไป`
      + (ok(s.measured_pct_15) ? ` เหลือ ${num(s.measured_pct_15, 1)}% ถ้านับที่ขีดตรวจจับของเรดาร์ 15.46 dBZ และ ${num(s.measured_pct_18, 1)}% ที่ 18 dBZ` : '')
      + (ok(s.measured_pct_thick) ? ` ถ้าเมฆที่ MODIS เห็นอย่างเดียวหนา 4 / 3 กม. แทนที่สมมติไว้ 2 / 1.5 กม. ส่วนที่วัดจริงเหลือ ${num(s.measured_pct_thick, 1)}%` : '')
      + ' แกนฝนจึงเป็นสามมิติจากการวัดจริง ส่วนเปลือกเมฆรอบนอกเป็นการผสานและประมาณ';
  }
  if (ok(s.tha_pct)) {
    $('ex-where').textContent = `เซลล์ที่จับคู่ได้อยู่บนแผ่นดินไทย ${num(s.tha_pct, 1)}% อยู่เหนือทะเล ${num(s.sea_pct, 1)}% และบนแผ่นดินเมียนมา ${num(s.mmr_pct, 1)}% ที่เหลือเป็นกัมพูชา ลาว และประเทศอื่น ห่างจุดศึกษามัธยฐาน ${num(s.dist_med_km, 0)} กม. ไกลสุด ${num(s.dist_max_km, 0)} กม. เพราะจุดศึกษาเป็นแค่ศูนย์กลางของกรอบ ±300 กม. ที่ใช้เลือกวงโคจร และแนวสแกนที่แตะกรอบเก็บไว้ทั้ง 49 ray`
      + (s.tha_gap ? ` ถ้านับเฉพาะเซลล์บนแผ่นดินไทย ช่องว่างเฉลี่ย ${num(s.tha_gap[0], 2, true)} กม. (ช่วงเชื่อมั่น ${num(s.tha_gap[1], 2, true)} ถึง ${num(s.tha_gap[2], 2, true)} กม.)` : '')
      + ' ผลทั้งหมดจึงเรียกว่า "บริเวณประเทศไทย" ไม่ใช่ "เหนือประเทศไทย"';
  }
  $('gen').textContent = `สร้างข้อมูลหน้านี้เมื่อ ${META.generated} จากไฟล์ผลลัพธ์ของโครงงาน · ${META.pairs.length} คู่ภาพ`;
  $('cbar').innerHTML = META.cls_colors.map((c) => `<span style="background:${esc(c)}"></span>`).join('');
}

// ── ตัวกรอง รายการ และแผนที่ ───────────────────────────────────────────────
function shown(p) {
  return (filt.site === 'all' || p.site === filt.site) && (filt.year === 'all' || String(p.year_be) === filt.year);
}
function renderFilters() {
  const sites = [['all', 'ทุกจุด'], ['north', 'เหนือ'], ['central', 'กลาง'], ['south', 'ใต้']];
  const years = [['all', 'ทุกปี'], ...[...new Set(META.pairs.map((p) => String(p.year_be)))].sort().map((y) => [y, y])];
  const el = $('filters');
  el.innerHTML = sites.map(([k, t]) => `<button type="button" data-k="site" data-v="${k}" aria-pressed="${filt.site === k}">${t}</button>`).join('')
    + years.map(([k, t]) => `<button type="button" data-k="year" data-v="${k}" aria-pressed="${filt.year === k}">${t}</button>`).join('');
  el.onclick = (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    filt[b.dataset.k] = b.dataset.v;
    renderFilters(); renderList(); paintSwaths();
  };
}
function renderList() {
  const rows = META.pairs.filter(shown).sort((a, b) => a.t_modis_utc.localeCompare(b.t_modis_utc));
  $('list').innerHTML = `<table><thead><tr><th>วันที่ (เวลาไทย)</th><th>จุด</th><th>ดาวเทียม</th><th class="num">เซลล์</th><th class="num">ช่องว่าง</th><th class="num">r</th></tr></thead><tbody>`
    + rows.map((p) => `<tr class="row${P && P.pair === p.pair ? ' on' : ''}" data-pair="${esc(p.pair)}" tabindex="0">`
      + `<td>${esc(thShort(p.t_modis_local))}</td><td><span class="dot" style="background:${SITE_COL[p.site]}"></span>${esc(SITE_TH[p.site])}</td>`
      + `<td>${esc(p.sat)}</td><td class="num">${esc(Number(p.n_cells).toLocaleString('en-US'))}</td>`
      + `<td class="num">${p.n_cells ? esc(num(p.gap_km, 2, true)) : '–'}</td><td class="num">${esc(num(p.r, 2))}</td></tr>`).join('')
    + '</tbody></table>';
}
$('list').addEventListener('click', (e) => { const tr = e.target.closest('tr[data-pair]'); if (tr) select(tr.dataset.pair, true); });
$('list').addEventListener('keydown', (e) => { if (e.key === 'Enter') { const tr = e.target.closest('tr[data-pair]'); if (tr) select(tr.dataset.pair, true); } });

const toMap = (lon, lat) => {
  const [lo0, la0] = MAP.map_ref, k = MAP.km_deg;
  return [k * Math.cos(la0 * Math.PI / 180) * (lon - lo0), k * (lat - la0)];
};
const path = (pts, close = true) => 'M' + pts.map(([x, y]) => `${x},${-y}`).join('L') + (close ? 'Z' : '');

function drawMap() {
  const svg = $('map');
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const s of MAP.swaths) for (const [x, y] of s.pts) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  const pad = 40;
  x0 -= pad; x1 += pad; y0 -= pad; y1 += pad;
  svg.setAttribute('viewBox', `${x0} ${-y1} ${x1 - x0} ${y1 - y0}`);
  svg.style.aspectRatio = `${x1 - x0} / ${y1 - y0}`;
  const land = MAP.countries.map((c) => `<path d="${path(c.pts)}" fill="${c.a3 === 'THA' ? '#16426e' : '#0f3156'}" stroke="rgba(143,211,255,.45)" stroke-width="1.1"/>`).join('');
  const prov = MAP.provinces.map((c) => `<path d="${path(c.pts)}" fill="none" stroke="rgba(143,211,255,.16)" stroke-width=".7"/>`).join('');
  const sw = MAP.swaths.map((s) => {
    const p = byId.get(s.pair);
    return `<path class="sw" data-pair="${esc(s.pair)}" d="${path(s.pts)}" stroke="${SITE_COL[p.site]}"><title>${esc(s.pair)}</title></path>`;
  }).join('');
  const sites = MAP.sites.map((s) => {
    const [x, y] = s.xy;
    return `<path d="M${x},${-y - 15}L${x + 12},${-y + 8}L${x - 12},${-y + 8}Z" fill="#fff" stroke="#0a2540" stroke-width="2.5"/>`
      + `<text x="${x + 16}" y="${-y + 6}" font-size="26" fill="#fff" stroke="#0a2540" stroke-width="5" paint-order="stroke">จุด${esc(SITE_TH[s.site])}</text>`;
  }).join('');
  const sx = x0 + 30, sy = -y0 - 40;
  const scale = `<g font-size="22" fill="#a9c3dc"><path d="M${sx},${sy}h200" stroke="#fff" stroke-width="5"/><path d="M${sx},${sy - 10}v20M${sx + 100},${sy - 8}v16M${sx + 200},${sy - 10}v20" stroke="#fff" stroke-width="3"/>`
    + `<text x="${sx}" y="${sy - 18}">0</text><text x="${sx + 88}" y="${sy - 18}">100</text><text x="${sx + 172}" y="${sy - 18}">200 กม.</text></g>`;
  const nx = x1 - 50, ny = -y1 + 70;
  const north = `<g><path d="M${nx},${ny - 40}L${nx + 14},${ny}L${nx},${ny - 10}L${nx - 14},${ny}Z" fill="#fff"/><text x="${nx}" y="${ny + 28}" font-size="24" fill="#fff" text-anchor="middle">N</text></g>`;
  svg.innerHTML = `<g>${land}${prov}</g><g id="swaths">${sw}</g><g id="cells"></g><g>${sites}</g>${scale}${north}`;
  svg.addEventListener('click', (e) => { const t = e.target.closest('.sw'); if (t) select(t.dataset.pair, false); });
  const gp = META.gap_colors, ge = META.gap_edges;
  const labs = [`< ${ge[0]}`, ...ge.slice(0, -1).map((v, i) => `${v}–${ge[i + 1]}`), `> ${ge[ge.length - 1]}`];
  $('maplegend').innerHTML = Object.entries(SITE_COL).map(([k, c]) => `<span><i style="background:${c}"></i>แนวสแกนของคู่ภาพจุด${SITE_TH[k]}</span>`).join('')
    + `<span style="flex-basis:100%">จุดสีในแนวที่เลือก = ช่องว่างยอดเมฆ − ยอดเอคโค (กม.): `
    + gp.map((c, i) => `<i style="background:${c}"></i>${labs[i]}`).join(' ')
    + ` · <i style="background:${OTHER}"></i>นับให้คู่อื่นที่จุดศึกษาใกล้กว่า</span>`
    + `<span style="flex-basis:100%">มาตราส่วนถูกต้องที่ละติจูด 13.5° เหนือ (คลาด ±3% ที่ขอบบน-ล่างของประเทศ)</span>`;
}
function paintSwaths() {
  for (const el of document.querySelectorAll('#swaths .sw')) {
    const p = byId.get(el.dataset.pair);
    el.style.display = shown(p) ? '' : 'none';
    el.classList.toggle('on', P && p.pair === P.pair);
  }
  const on = document.querySelector('#swaths .sw.on');
  if (on) on.parentNode.appendChild(on);           // ให้แนวที่เลือกอยู่บนสุด
}
function gapColor(g) {
  const e = META.gap_edges;
  let i = 0;
  while (i < e.length && g >= e[i]) i++;
  return META.gap_colors[i];
}
function drawCells() {
  const g = $('cells');
  if (!D || !P) { g.innerHTML = ''; return; }
  const [lon0, lat0] = P.origin, k = MAP.km_deg, cl = Math.cos(lat0 * Math.PI / 180);
  let s = '';
  for (let c = 0; c < D.N; c++) {
    const e = D.E18[c], t = D.TOP[c];
    if (!(e > 1 && t > 1)) continue;
    const [mx, my] = toMap(lon0 + D.X[c] / (k * cl), lat0 + D.Y[c] / k);
    s += mine(c) ? `<circle cx="${mx.toFixed(1)}" cy="${(-my).toFixed(1)}" r="3" fill="${gapColor(t - e)}"/>`
      : `<circle cx="${mx.toFixed(1)}" cy="${(-my).toFixed(1)}" r="2.2" fill="${OTHER}"/>`;
  }
  g.innerHTML = s;
}

// ── ฉาก 3 มิติ ─────────────────────────────────────────────────────────────
const stage = $('stage'), canvas = $('c3d');
let renderer = null, scene = null, camera = null, controls = null, world = null, vert = null, clip = null, ray = null;
let why3d = 'โหลดไลบรารีสามมิติ (three.js) ไม่สำเร็จ จึงแสดงฉาก 3 มิติไม่ได้ — แผนที่ ข้อมูล และภาพตัวอย่างด้านล่างยังใช้ได้';
let done3d = false;                                      // พยายามสร้างฉากแล้ว (สำเร็จหรือไม่ก็ตาม)
const clips = [];                                        // วัสดุที่ถูกผ่าเมื่อเปิด "ผ่าครึ่ง"
let dirty = true, layers = {}, echoOrder = null, topIdx = null, frame = null;

function init3D() {
  done3d = true;
  if (!THREE) return;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  } catch (err) {
    renderer = null;
    why3d = 'เบราว์เซอร์นี้เปิด WebGL ไม่ได้ จึงแสดงฉาก 3 มิติไม่ได้ — แผนที่ ข้อมูล และภาพตัวอย่างด้านล่างยังใช้ได้';
    return;
  }
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(38, 1, 0.5, 30000);
  controls = new OrbitControls(camera, canvas);
  world = new THREE.Group();
  vert = new THREE.Group();                             // ทุกอย่างที่มีความสูง — ขยายแกนตั้งด้วย scale.y
  scene.add(world); world.add(vert);
  scene.add(new THREE.HemisphereLight(0xe4f3ff, 0x1c2e40, 1.6));
  const sun = new THREE.DirectionalLight(0xffffff, 1.9);
  sun.position.set(-400, 700, 500);
  scene.add(sun);
  clip = new THREE.Plane(new THREE.Vector3(1, 0, 0), 0);
  ray = new THREE.Raycaster();
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.localClippingEnabled = true;
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.maxPolarAngle = Math.PI * 0.49;
  controls.minDistance = 10;
  controls.maxDistance = 5000;
  controls.zoomToCursor = true;
  controls.addEventListener('change', () => { dirty = true; });
  const ro = new ResizeObserver(() => {
    const w = stage.clientWidth, h = stage.clientHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / Math.max(1, h);
    camera.updateProjectionMatrix();
    dirty = true;
  });
  ro.observe(stage);
  const loop = () => {
    requestAnimationFrame(loop);
    const moved = controls.update();
    if (moved || dirty) {
      renderer.render(scene, camera);
      dirty = false;
      const az = controls.getAzimuthalAngle() * 180 / Math.PI;
      $('needle').setAttribute('transform', `rotate(${az.toFixed(1)})`);
      $('nlab').setAttribute('transform', `rotate(${az.toFixed(1)}) translate(0,-13) rotate(${(-az).toFixed(1)})`);
    }
  };
  loop();
}
// เรียกหลังโหลดข้อมูลคู่หรือหลังสร้างฉากเสร็จ — อันไหนเสร็จทีหลังเป็นคนวาด
function show3D() {
  const ld = $('loading');
  if (!D || !P) return;
  if (renderer) { build(); ld.hidden = true; }
  else if (done3d) ld.textContent = why3d;
  else ld.textContent = 'กำลังโหลดตัววาดสามมิติ…';
}

function disposeAll(g) {
  for (const o of [...g.children]) {
    g.remove(o);
    o.traverse((c) => { if (c.geometry) c.geometry.dispose(); if (c.material) c.material.dispose(); });
  }
}
const median = (arr) => { const a = arr.filter(Number.isFinite).sort((p, q) => p - q); return a.length ? a[a.length >> 1] : NaN; };
const lin = (hex) => new THREE.Color(hex);           // เรียกได้เฉพาะเมื่อโหลด three.js สำเร็จ (build ถูกเรียกเมื่อมี renderer เท่านั้น)

function build() {
  disposeAll(vert);
  disposeAll(world);
  world.add(vert);
  clips.length = 0;
  layers = {};
  const { ns, nr } = P, N = D.N;
  const idx = (i, j) => i * nr + j;
  // ทิศของแนว ray (ขวางวงโคจร) และแนว scan (ตามวงโคจร) — วางกล่องให้ตรงแนวรอยเท้าจริง
  const angR = [], angS = [];
  for (let i = 0; i < ns; i += 4) {
    const a = idx(i, 0), b = idx(i, nr - 1);
    angR.push(Math.atan2(D.Y[b] - D.Y[a], D.X[b] - D.X[a]));
  }
  for (let j = 0; j < nr; j += 4) {
    const a = idx(0, j), b = idx(ns - 1, j);
    angS.push(Math.atan2(D.Y[b] - D.Y[a], D.X[b] - D.X[a]));
  }
  const th = median(angR), ts = median(angS);
  const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), th);
  const fr = P.fp_km[0] || 5, fs = P.fp_km[1] || 5;
  const base = ok(P.base_msl_km) ? P.base_msl_km : (P.lcl_agl_km || 0) + (median([...D.ELV]) || 0);
  const box = new THREE.BoxGeometry(1, 1, 1);
  const m4 = new THREE.Matrix4(), pos = new THREE.Vector3(), scl = new THREE.Vector3(), col = new THREE.Color();
  const inst = (n, mat) => { const m = new THREE.InstancedMesh(box, mat, Math.max(1, n)); m.count = n; m.frustumCulled = false; return m; };
  const put = (m, k, c, z0, z1, w = 0.97) => {
    pos.set(D.X[c], (z0 + z1) / 2, -D.Y[c]);
    scl.set(fr * w, Math.max(0.02, z1 - z0), fs * w);
    m.setMatrixAt(k, m4.compose(pos, q, scl));
  };
  const clipMat = (mat) => { clips.push(mat); return mat; };

  // 1) ค่าสะท้อน DPR — เรียงชั้นสีจากแรงไปอ่อน เพื่อตัดตามเกณฑ์ด้วย mesh.count ได้ทันที
  const R = D.R;
  echoOrder = Uint32Array.from({ length: R }, (_, i) => i).sort((a, b) => D.rcl[b] - D.rcl[a]);
  const echo = inst(R, clipMat(new THREE.MeshLambertMaterial({ color: 0xffffff })));
  const cls = META.cls_colors.map(lin);
  for (let k = 0; k < R; k++) {
    const i = echoOrder[k], c = D.rc[i];
    const z0 = D.rk[i] * 0.25 - 0.125, z1 = z0 + D.rl[i] * 0.25;
    put(echo, k, c, z0, z1);
    echo.setColorAt(k, cls[D.rcl[i]]);
  }
  echo.instanceMatrix.needsUpdate = true;
  if (echo.instanceColor) echo.instanceColor.needsUpdate = true;
  layers.echo = echo;

  // 2) ยอดเมฆ MODIS (แผ่นบาง) 3) ชั้นที่ประมาณ 4) MODIS อย่างเดียว 5) ช่วงที่ DPR มองไม่เห็น
  const tops = [], infs = [], onlys = [], blinds = [];
  for (let c = 0; c < N; c++) {
    const t = D.TOP[c], e = D.E12[c];
    if (t > 0.3) tops.push(c);
    if (Number.isFinite(e) && t > e) infs.push(c);
    if (!Number.isFinite(e) && t > base + 0.5) onlys.push(c);
    if (Number.isFinite(e) && D.CFB[c] > base) blinds.push(c);
  }
  topIdx = Uint32Array.from(tops);
  const top = inst(tops.length, clipMat(new THREE.MeshLambertMaterial({ color: 0xffffff, transparent: true, opacity: 0.42, depthWrite: false })));
  const tLow = lin('#6f8aa6'), tHigh = lin('#ffffff');
  tops.forEach((c, k) => {
    put(top, k, c, D.TOP[c] - 0.06, D.TOP[c] + 0.06, 1.0);
    top.setColorAt(k, col.copy(tLow).lerp(tHigh, Math.min(1, Math.max(0, (D.TOP[c] - 1) / 13))));
  });
  if (top.instanceColor) top.instanceColor.needsUpdate = true;
  const inf = inst(infs.length, clipMat(new THREE.MeshLambertMaterial({ color: 0xffffff, transparent: true, opacity: 0.11, depthWrite: false })));
  infs.forEach((c, k) => put(inf, k, c, D.E12[c], D.TOP[c], 0.99));
  const only = inst(onlys.length, clipMat(new THREE.MeshLambertMaterial({ color: 0xc9d6e8, transparent: true, opacity: 0.13, depthWrite: false })));
  onlys.forEach((c, k) => { const t = D.TOP[c]; put(only, k, c, t > 8 ? t - 2 : Math.max(base, t - 1.5), t, 0.99); });
  const blind = inst(blinds.length, clipMat(new THREE.MeshBasicMaterial({ color: 0x6c7a88, transparent: true, opacity: 0.22, depthWrite: false })));
  blinds.forEach((c, k) => put(blind, k, c, Math.max(base, Number.isFinite(D.ELV[c]) ? D.ELV[c] : 0), D.CFB[c], 0.99));
  for (const m of [top, inf, only, blind]) m.instanceMatrix.needsUpdate = true;
  top.renderOrder = 3; inf.renderOrder = 2; only.renderOrder = 2; blind.renderOrder = 1;
  Object.assign(layers, { top, inf, only, blind });

  // 6) ฐานเมฆ: ระนาบตามขอบแนวสแกน ที่ความสูงฐานเมฆของคู่
  const rim = [];
  for (let j = 0; j < nr; j++) rim.push(idx(0, j));
  for (let i = 0; i < ns; i++) rim.push(idx(i, nr - 1));
  for (let j = nr - 1; j >= 0; j--) rim.push(idx(ns - 1, j));
  for (let i = ns - 1; i >= 0; i--) rim.push(idx(i, 0));
  const shp = new THREE.Shape(rim.map((c) => new THREE.Vector2(D.X[c], D.Y[c])));
  const bg = new THREE.ShapeGeometry(shp);
  bg.rotateX(-Math.PI / 2);
  bg.translate(0, base, 0);
  const basePlane = new THREE.Mesh(bg, new THREE.MeshBasicMaterial({ color: 0xaab6c3, transparent: true, opacity: 0.2, side: THREE.DoubleSide, depthWrite: false }));
  layers.base = basePlane;

  // 7) เส้นช่องว่างของเซลล์ที่จับคู่ (ยอดเอคโค 18 dBZ → ยอดเมฆ MODIS) สีตามชั้นเดียวกับแผนที่
  const gp = [], gc = [];
  for (let c = 0; c < N; c++) {
    const e = D.E18[c], t = D.TOP[c];
    if (!(e > 1 && t > 1)) continue;
    gp.push(D.X[c], e, -D.Y[c], D.X[c], t, -D.Y[c]);
    const cc = lin(mine(c) ? gapColor(t - e) : OTHER);
    gc.push(cc.r, cc.g, cc.b, cc.r, cc.g, cc.b);
  }
  const lg = new THREE.BufferGeometry();
  lg.setAttribute('position', new THREE.Float32BufferAttribute(gp, 3));
  lg.setAttribute('color', new THREE.Float32BufferAttribute(gc, 3));
  layers.gap = new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ vertexColors: true }));

  // 8) พื้น: ภูมิประเทศจากความสูงพื้นของ DPR เอง + ทะเล/พื้นนอกแนวสแกน + เส้นพรมแดน
  const ground = new THREE.Group();
  const tp = new Float32Array(N * 3), tc = new Float32Array(N * 3);
  const cLow = lin('#2f5d46'), cMid = lin('#6f7f45'), cHigh = lin('#b9a77c'), cSea = lin('#123d63');
  for (let c = 0; c < N; c++) {
    const h = Number.isFinite(D.ELV[c]) ? D.ELV[c] : 0;
    tp.set([D.X[c], Math.max(0, h), -D.Y[c]], c * 3);
    const cc = h < 0.005 ? cSea : (h < 0.6 ? cLow.clone().lerp(cMid, h / 0.6) : cMid.clone().lerp(cHigh, Math.min(1, (h - 0.6) / 1.4)));
    tc.set([cc.r, cc.g, cc.b], c * 3);
  }
  const ti = [];
  for (let i = 0; i < ns - 1; i++) for (let j = 0; j < nr - 1; j++) {
    const a = idx(i, j), b = idx(i + 1, j), c2 = idx(i, j + 1), d2 = idx(i + 1, j + 1);
    ti.push(a, b, c2, b, d2, c2);
  }
  const tg = new THREE.BufferGeometry();
  tg.setAttribute('position', new THREE.BufferAttribute(tp, 3));
  tg.setAttribute('color', new THREE.BufferAttribute(tc, 3));
  tg.setIndex(ti);
  tg.computeVertexNormals();
  const terrain = new THREE.Mesh(tg, new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }));
  ground.add(terrain);
  let xa = Infinity, xb = -Infinity, ya = Infinity, yb = -Infinity;
  for (let c = 0; c < N; c++) { xa = Math.min(xa, D.X[c]); xb = Math.max(xb, D.X[c]); ya = Math.min(ya, D.Y[c]); yb = Math.max(yb, D.Y[c]); }
  const span = Math.max(xb - xa, yb - ya);
  const sea = new THREE.Mesh(new THREE.PlaneGeometry(span * 2.2, span * 2.2), new THREE.MeshLambertMaterial({ color: 0x0d3050 }));
  sea.rotation.x = -Math.PI / 2;
  sea.position.set((xa + xb) / 2, -0.03, -(ya + yb) / 2);
  ground.add(sea);
  // เส้นพรมแดน — ยกขึ้นวางบนภูมิประเทศเมื่ออยู่ในแนวสแกน (หาเฉพาะรอยเท้าใกล้สุดในตาราง 10 กม.)
  const hash = new Map();
  for (let c = 0; c < N; c++) {
    const key = `${Math.floor(D.X[c] / 10)},${Math.floor(D.Y[c] / 10)}`;
    if (!hash.has(key)) hash.set(key, []);
    hash.get(key).push(c);
  }
  const hAt = (x, y) => {
    let best = 6 * 6, h = 0;
    const gx = Math.floor(x / 10), gy = Math.floor(y / 10);
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
      for (const c of hash.get(`${gx + a},${gy + b}`) || []) {
        const d = (D.X[c] - x) ** 2 + (D.Y[c] - y) ** 2;
        if (d < best) { best = d; h = Number.isFinite(D.ELV[c]) ? Math.max(0, D.ELV[c]) : 0; }
      }
    }
    return h;
  };
  const lines = (arr, color, opacity) => {
    const v = [];
    for (const ln of arr) for (let k = 1; k < ln.length; k++) {
      const [x0, y0] = ln[k - 1], [x1, y1] = ln[k];
      v.push(x0, hAt(x0, y0) + 0.03, -y0, x1, hAt(x1, y1) + 0.03, -y1);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
    return new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color, transparent: true, opacity }));
  };
  if (frame) {
    ground.add(lines(frame.prov, 0x8fd3ff, 0.28));
    ground.add(lines(frame.coast, 0xd7efff, 0.85));
    const [sx, sy] = frame.site;
    const pin = new THREE.Mesh(new THREE.ConeGeometry(4, 10, 3), new THREE.MeshBasicMaterial({ color: 0xffffff }));
    pin.position.set(sx, hAt(sx, sy) + 5, -sy);
    pin.rotation.x = Math.PI;
    ground.add(pin);
  }
  layers.ground = ground;

  for (const [k, o] of Object.entries(layers)) { vert.add(o); o.visible = $(`L-${k}`).checked; }
  frame.center = new THREE.Vector3((xa + xb) / 2, 0, -(ya + yb) / 2);
  frame.span = span;
  const fx = [], fy = [];
  for (const kmin of [2, 0]) {
    for (let i = 0; i < R; i++) if (D.rcl[i] >= kmin) { fx.push(D.X[D.rc[i]]); fy.push(D.Y[D.rc[i]]); }
    if (fx.length) break;
  }
  if (fx.length) {
    const pc = (a, q2) => { const b = Float32Array.from(a).sort(); return b[Math.min(b.length - 1, Math.floor(q2 * b.length))]; };
    const x5 = pc(fx, 0.05), x95 = pc(fx, 0.95), y5 = pc(fy, 0.05), y95 = pc(fy, 0.95);
    frame.focus = new THREE.Vector3((x5 + x95) / 2, 0, -(y5 + y95) / 2);
    frame.fspan = Math.min(span, Math.max(140, 1.3 * Math.max(x95 - x5, y95 - y5)));
  } else {
    frame.focus = frame.center.clone();
    frame.fspan = span;
  }
  frame.base = base;
  frame.th = th; frame.ts = ts;
  // แกนตามวงโคจรในพิกัดฉาก — ใช้ทั้งระนาบผ่าครึ่งและมุม "มองด้านข้าง"
  frame.along = new THREE.Vector3(Math.cos(ts), 0, -Math.sin(ts));
  let tmin = Infinity, tmax = -Infinity;
  for (let c = 0; c < N; c++) { const t = D.X[c] * frame.along.x - D.Y[c] * frame.along.z; tmin = Math.min(tmin, t); tmax = Math.max(tmax, t); }
  frame.tmin = tmin; frame.tmax = tmax;
  applyThr(); applyVE(); applyCut(); view('tilt');
  hud();
}

function applyThr() {
  if (!layers.echo) return;
  const k0 = Math.max(0, Math.floor((Number($('thr').value) - META.dbz0) / META.dbz_step));
  let n = 0;
  while (n < echoOrder.length && D.rcl[echoOrder[n]] >= k0) n++;
  layers.echo.count = n;
  layers.echo.boundingSphere = null;   // ให้คำนวณใหม่ตามจำนวนกล่องที่แสดง ไม่งั้นคลิกกล่องที่เพิ่งโผล่ไม่ติด
  dirty = true;
}
function applyVE() {
  const v = Number($('ve').value);
  $('veo').textContent = String(v);
  if (!vert) return;
  vert.scale.y = v;
  if (frame && controls) { controls.target.y = 3 * v; }
  hud();
  dirty = true;
}
function applyCut() {
  if (!frame || !clip || !frame.along) return;
  const on = $('cut').checked;
  const u = Number($('cutp').value) / 100;
  clip.normal.copy(frame.along);
  clip.constant = -(frame.tmin + (frame.tmax - frame.tmin) * u);
  for (const m of clips) { m.clippingPlanes = on ? [clip] : []; m.needsUpdate = true; }
  dirty = true;
}
function view(kind) {
  if (!frame || !controls || !frame.focus) return;
  const v = Number($('ve').value);
  // มุมเฉียง/ด้านข้าง เล็งที่บริเวณฝน · มองจากบน เห็นทั้งแนวสแกน
  const tgt = (kind === 'top' ? frame.center : frame.focus).clone().setY(3 * v);
  let az = -0.5, el = 0.55, dist = frame.fspan * 1.15;
  if (kind === 'top') { az = 0; el = 1.52; dist = frame.span * 1.25; }
  if (kind === 'side') { az = Math.atan2(Math.cos(frame.th), -Math.sin(frame.th)); el = 0.06; dist = frame.fspan * 1.1; }
  controls.target.copy(tgt);
  camera.position.set(tgt.x + dist * Math.cos(el) * Math.sin(az), tgt.y + dist * Math.sin(el), tgt.z + dist * Math.cos(el) * Math.cos(az));
  camera.near = Math.max(0.5, dist / 2000);
  camera.far = dist * 20;
  camera.updateProjectionMatrix();
  controls.update();
  dirty = true;
}
function hud() {
  if (!P) return;
  $('hud').textContent = `แกนตั้งขยาย ×${$('ve').value} · 1 กล่อง = รอยเท้า ${num(P.fp_km[0], 1)} × ${num(P.fp_km[1], 1)} กม. × ชั้น 250 ม. · ฐานเมฆ ${num(frame ? frame.base : P.base_msl_km, 2)} กม. จากระดับทะเล`;
}

// คลิก/แตะที่กล่อง → บอกค่าจริงของรอยเท้านั้น
let down = null;
canvas.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; });
canvas.addEventListener('pointerup', (e) => {
  if (!down || !renderer || !D) return;
  if (Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 6) return;
  const r = canvas.getBoundingClientRect();
  ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
  const objs = [layers.echo, layers.top].filter((o) => o && o.visible);
  const hit = ray.intersectObjects(objs, false)[0];
  const box = $('pick');
  if (!hit || hit.instanceId === undefined) { box.hidden = true; return; }
  let c, extra = '';
  if (hit.object === layers.echo) {
    const i = echoOrder[hit.instanceId];
    c = D.rc[i];
    const lo = META.dbz0 + META.dbz_step * D.rcl[i];
    const z0 = D.rk[i] * 0.25 - 0.125;
    extra = `<b>กล่องนี้:</b> ${num(lo, 0)}–${num(lo + META.dbz_step, 0)} dBZ ที่ความสูง ${num(z0, 2)}–${num(z0 + D.rl[i] * 0.25, 2)} กม.<br>`;
  } else {
    c = topIdx[hit.instanceId];
    extra = '<b>แผ่นยอดเมฆ MODIS</b><br>';
  }
  const i = Math.floor(c / P.nr), j = c % P.nr;
  const e18 = D.E18[c], t = D.TOP[c];
  box.innerHTML = extra
    + `รอยเท้า scan ${i} · ray ${j}<br>`
    + `ยอดเอคโค 12 / 18 dBZ: ${num(D.E12[c], 2)} / ${num(e18, 2)} กม.<br>`
    + `ยอดเมฆ MODIS: ${num(t, 2)} กม.${e18 > 1 && t > 1 ? ` · ช่องว่าง ${num(t - e18, 2, true)} กม.` : ''}<br>`
    + `DPR พ้น clutter ที่ ${num(D.CFB[c], 2)} กม. · พื้น ${num(D.ELV[c], 2)} กม.<br>`
    + `มุมมอง MODIS ${D.vza[c] < 255 ? D.vza[c] + '°' : '–'} · ray DPR เฉียง ${D.lza[c] < 255 ? num(D.lza[c] / 10, 1) + '°' : '–'}`
    + (mine(c) ? '' : '<br>รอยเท้านี้นับในตัวเลขของคู่อื่นในวงโคจรเดียวกัน (จุดศึกษาของคู่นั้นใกล้กว่า)');
  box.hidden = false;
});

// ── รายละเอียดคู่ ──────────────────────────────────────────────────────────
function renderDetail() {
  const p = P, s = p.share_pct || {};
  const site = MAP.sites.find((x) => x.site === p.site);
  const link = `#p-${p.pair.replace(/_/g, '-')}`;
  const fact = (t, v) => `<div><dt>${t}</dt><dd>${v}</dd></div>`;
  const shareBar = SHARE.map(([k, , c]) => (ok(s[k]) && s[k] > 0 ? `<span style="width:${s[k]}%;background:${c}" title="${esc(k)}"></span>` : '')).join('');
  const shareKey = SHARE.map(([k, t, c]) => `<span><i style="background:${c}"></i>${t} ${esc(num(s[k], 1))}%</span>`).join('');
  const arch = (u) => String(u || '').replace('/opendap/RemoteResources/laads/allData/', '/archive/allData/');
  const modis = p.modis_granules.map((g, i) => `<a href="${esc(arch(p.modis_urls[i]))}">${esc(g)}</a> · <a href="${esc(p.modis_urls[i] || '#')}">OPeNDAP</a>`).join('<br>')
    + `<br>ความสูงยอดเมฆ cloud_top_height_1km ความละเอียด 1 กม.${p.modis_granules.length > 1 ? ' · แนวสแกนคร่อมสองไฟล์ 5 นาทีที่ต่อกัน' : ''}`;
  const vz = p.n_cells ? `MODIS มองเฉียง ${num(p.vza_min, 0)}–${num(p.vza_max, 0)}° (มัธยฐาน ${num(p.vza_med, 0)}°) ยอดเมฆจึงเลื่อนตำแหน่งราว ${num(p.parallax_med_km, 1)} กม. ก่อนแก้ parallax` : 'ไม่มีเซลล์ที่จับคู่';
  const far = ok(p.metar_dist_km) && p.metar_dist_km > 100 ? ' สถานีอยู่ไกลเกิน 100 กม. อากาศอาจต่างกันมาก' : '';
  // METAR ยืนยันได้แค่ว่า T/Td ผิวพื้นของ ERA5 ใช้ได้ที่สนามบิน ไม่ได้วัดฐานเมฆของพายุ (ผลตรวจข้อ Q13)
  const metar = p.metar ? `เทียบ: METAR สนามบิน ${esc(p.metar)} (ห่าง ${esc(num(p.metar_dist_km, 0))} กม.) ให้ LCL ${esc(num(p.metar_lcl_km, 2))} กม. — ใช้ตรวจว่า T/Td ของ ERA5 สมเหตุสมผล ไม่ใช่การวัดฐานเมฆของพายุ${far}` : 'ไม่มีรายงาน METAR ใกล้เวลานั้น';
  const oth = p.n_cells_all > p.n_cells ? `<br>อีก ${esc(Number(p.n_cells_all - p.n_cells).toLocaleString('en-US'))} เซลล์ในแนวสแกนนี้นับให้คู่อื่นในวงโคจรเดียวกัน (สีเทาบนแผนที่) เพราะจุดศึกษาของคู่นั้นใกล้กว่า` : '';
  let html = `<div class="head"><h2>คู่ ${esc(p.pair)}</h2><p><a href="${link}">ลิงก์ตรงของคู่นี้</a></p></div>`
    + `<dl class="facts">`
    + fact('เวลา (เวลาไทย = UTC + 7)', `MODIS บน ${esc(p.sat)}: ${esc(thDate(p.t_modis_local))} (${esc(p.t_modis_utc.slice(11, 16))} UTC)<br>GPM DPR ผ่าน: ${esc(thDate(p.t_dpr_local))} (${esc(p.t_dpr_utc.slice(11, 16))} UTC) · ห่างกัน ${esc(num(p.dt_min, 1, true))} นาที (MODIS − DPR)`)
    + fact('จุดศึกษาและพื้นที่', `จุด${esc(SITE_TH[p.site])} (${esc(num(site.lat, 2))}° N, ${esc(num(site.lon, 2))}° E · ศูนย์กลางอยู่ที่ ${esc(p.prov || '–')})<br>กรอบแนวสแกน ${esc(num(p.bbox[1], 2))}–${esc(num(p.bbox[3], 2))}° N, ${esc(num(p.bbox[0], 2))}–${esc(num(p.bbox[2], 2))}° E · ${esc(p.ns)} scan × ${esc(p.nr)} ray`
      + (p.cells ? `<br>เซลล์ที่จับคู่อยู่รอบ ${esc(num(p.cells.ll[1], 2))}° N ${esc(num(p.cells.ll[0], 2))}° E ห่างจุดศึกษาราว ${esc(num(p.cells.dist_med_km, 0))} กม. (ไกลสุด ${esc(num(p.cells.dist_max_km, 0))} กม.) · บนแผ่นดินไทย ${esc(num(p.cells.tha_pct, 0))}% · ทะเล ${esc(num(p.cells.sea_pct, 0))}% · ประเทศเพื่อนบ้าน ${esc(num(p.cells.nbr_pct, 0))}%` : '')
      + (p.same_gpm_granule && p.same_gpm_granule.length ? `<br>วงโคจร GPM นี้ผ่านกรอบของคู่ ${p.same_gpm_granule.map((q) => `<a href="#p-${esc(q.replace(/_/g, '-'))}">${esc(q)}</a>`).join(', ')} ด้วย — รอยเท้าที่กรอบซ้อนกันนับให้คู่ที่จุดศึกษาใกล้กว่าเพียงคู่เดียว และช่วงเชื่อมั่นในเล่มสุ่มทั้งวงโคจร` : ''))
    + fact('ไฟล์เรดาร์ (GPM 2A-DPR) · ดาวน์โหลดต้องมีบัญชี NASA Earthdata', `<a href="${esc(p.gpm_url)}">${esc(p.gpm_granule)}</a><br>วงโคจรที่ ${esc(String(Number(p.gpm_orbit)))} · รุ่น ${esc(p.gpm_version)} · ตัวแปร zFactorFinal ช่อง Ku`)
    + fact('ไฟล์ยอดเมฆ (MODIS L2)', modis)
    + fact('มุมมองของดาวเทียม', `${vz}<br>ray ของ DPR เฉียงจากแนวดิ่งสูงสุด ${esc(num(p.lza_max, 1))}° · รอยเท้า ${esc(num(p.fp_km[0], 2))} × ${esc(num(p.fp_km[1], 2))} กม. (${p.boost === 'after' ? 'หลัง' : 'ก่อน'}ยกวงโคจร GPM)`)
    + fact('ผลของคู่นี้ (นับรอยเท้าละครั้ง)', p.n_cells ? `${esc(Number(p.n_cells).toLocaleString('en-US'))} เซลล์ · ช่องว่างเฉลี่ย ${esc(num(p.gap_km, 2, true))} กม. · r = ${esc(num(p.r, 2))}<br>ยอดเมฆเฉลี่ย ${esc(num(p.cth_km, 2))} กม. · ยอดเอคโค 18 dBZ เฉลี่ย ${esc(num(p.et_km, 2))} กม. · ค่าสะท้อนสูงสุด ${esc(num(p.dbz_max, 1))} dBZ${oth}` : `ไม่มีเซลล์ที่มีทั้งยอดเมฆและยอดเอคโค 18 dBZ สูงกว่า 1 กม.${oth}`)
    + fact('ฐานเมฆ (ค่าประมาณ)', `LCL ${esc(num(p.lcl_agl_km, 2))} กม. เหนือพื้น จาก ERA5 ณ ${esc(num(p.era5_ll[1], 2))}° N ${esc(num(p.era5_ll[0], 2))}° E (T ${esc(num(p.t2m_c, 1))} °C, Td ${esc(num(p.td2m_c, 1))} °C) ค่าเดียวทั้งฉาก ใต้ฝนหนักอากาศใกล้อิ่มตัว ค่านี้อาจต่ำกว่าฐานจริงของพายุ → ฐาน ${esc(num(p.base_msl_km, 2))} กม. จากระดับทะเล (LCL + ความสูงพื้นมัธยฐานของแนวสแกน)<br>${metar}`)
    + `</dl>`
    + `<h3>ปริมาตรเมฆของคู่นี้มาจากไหน (ทั้งแนวสแกน)</h3><div class="share">${shareBar}</div><div class="sharekey">${shareKey}</div>`
    + `<p class="note">MODIS เห็นเมฆ ${esc(Number(p.modis_cloud_cols).toLocaleString('en-US'))} รอยเท้า มีเอคโค DPR ${esc(Number(p.modis_cloud_echo_cols).toLocaleString('en-US'))} รอยเท้า · นับที่ความละเอียดเดิม (รอยเท้า × ชั้น 250 ม.) ฐานเมฆตามแถวบน · "DPR วัดจริง" นับที่ 12 dBZ ขึ้นไป ซึ่งต่ำกว่าขีดตรวจจับของเรดาร์ (15.46 dBZ) จึงเป็นค่าสูงสุดของส่วนที่วัดได้</p>`
    + `<figure><img src="img/q/${esc(p.pair)}.webp" alt="ภาพตัวอย่างสามแผงของคู่ ${esc(p.pair)}" loading="lazy" width="1134" height="441"><figcaption>ภาพตัวอย่าง: ยอดเอคโค 18 dBZ · ยอดเมฆ MODIS · ช่องว่าง (เฉพาะเซลล์ที่จับคู่ สีเทา = นับให้คู่อื่น) ทุกคู่ใช้กรอบ 900 × 900 กม. มาตราส่วนเดียวกัน สามเหลี่ยม = จุดศึกษา</figcaption></figure>`;
  if (p.case3d) {
    html += `<h3>ภาพสามมิติในเล่มโครงงาน (คู่นี้)</h3><div class="pics">`
      + `<figure><img src="img/case3d_blob.webp" alt="ก้อนเมฆสามมิติจากโปรแกรม Blender" loading="lazy" width="1600" height="900"><figcaption>ก้อนเมฆจาก Blender ตัดกรอบเฉพาะส่วนที่ฝนหนาแน่นที่สุดของคู่ (scan 27–56 × ray 20–49) กรอบนี้อยู่ที่ 12.9–14.6° N 97.7–99.3° E รอยเท้าอยู่ในเมียนมา 62% ทะเลอันดามัน 29% และไทย 10% ห่างจุดศึกษาภาคกลางราว 290 กม. · DPR วัดได้ 53% ของปริมาตรในกรอบนี้ (37% ทั้งแนวสแกนของคู่ และ 18–26% ทั้งชุดข้อมูล) · ส่วนที่ไม่ใช่ข้อมูล: แกนตั้งขยาย ×4 ไม่มีแกนหรือมาตราส่วน · แนวนอนขยาย 4 เท่าด้วยการประมาณค่าแล้วเบลอ และขอบจางกว้าง 15 กม. · ในคอลัมน์ที่มีเอคโค ช่วงจากฐานถึงยอด 12 dBZ ใส่ความหนาแน่นขั้นต่ำให้ทั้งช่วง แม้ส่วนนั้นอ่อนกว่า 12 dBZ หรือ DPR ตัดทิ้ง · ส่วนที่วัดจริงกับส่วนที่ประมาณใช้สีขาวเดียวกัน · ลายปุยใส่เพื่อความสวยงาม · ฐาน 0.33 กม. = LCL 0.19 + พื้นมัธยฐานของกรอบ 0.14 กม. (ฉากเว็บใช้พื้นของทั้งแนวสแกน จึงได้ 0.26 กม.)</figcaption></figure>`
      + `<figure><img src="img/case3d_cutaway.webp" alt="ภาพผ่าครึ่งก้อนเมฆ แสดงค่าสะท้อนจริงของ DPR บนระนาบตัด" loading="lazy" width="1600" height="900"><figcaption>ผ่าครึ่ง: ระนาบตัดคือค่าสะท้อนจริงของ DPR ที่ scan 41 กลางกรอบ ลายเฉียง = ส่วนที่ประมาณจากยอดเมฆ MODIS · แถบจุดสีเทาใกล้พื้น = ช่วงที่ DPR ตัด clutter ทิ้ง (ไม่มีข้อมูล)</figcaption></figure></div>`;
  }
  $('detail').innerHTML = html;
}

// ── เลือกคู่ ───────────────────────────────────────────────────────────────
let token = 0;
async function select(pid, scroll) {
  const p = byId.get(pid);
  if (!p) return;
  const my = ++token;
  P = p;
  D = null;
  const want = `#p-${pid.replace(/_/g, '-')}`;
  if (location.hash !== want) history.replaceState(null, '', want);
  $('v-title').textContent = `ฉาก 3 มิติ · ${thDate(p.t_modis_local)} · จุด${SITE_TH[p.site]}`;
  renderList(); paintSwaths(); renderDetail();
  $('pick').hidden = true;
  const ld = $('loading');
  ld.hidden = false;
  ld.textContent = 'กำลังโหลดข้อมูลคู่นี้…';
  try {
    const { buf, side } = await getPack(`data/p/${pid}.json`, p.data_bytes,
      (g, n) => { if (my === token) ld.textContent = `กำลังโหลด ${Math.round(g / 1024)} / ${Math.round(n / 1024)} KB`; });
    if (my !== token) return;
    D = parseBin(buf, p);
    D.OWN = ownFrom(side.ownBits, D.N);
    delete side.ownBits;
    frame = side;
    drawCells();
    show3D();
  } catch (err) {
    ld.textContent = `โหลดข้อมูลคู่นี้ไม่สำเร็จ: ${err.message}`;
  }
  if (scroll && window.innerWidth < 900) stage.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
const fromHash = () => {
  const h = location.hash;
  return h.startsWith('#p-') ? h.slice(3).replace(/-/g, '_') : null;
};

// ── ปุ่มควบคุม ─────────────────────────────────────────────────────────────
for (const k of ['echo', 'top', 'inf', 'only', 'base', 'blind', 'gap', 'ground']) {
  $(`L-${k}`).addEventListener('change', (e) => { if (layers[k]) { layers[k].visible = e.target.checked; dirty = true; } });
}
$('thr').addEventListener('change', applyThr);
$('ve').addEventListener('input', applyVE);
$('cut').addEventListener('change', applyCut);
$('cutp').addEventListener('input', applyCut);
$('b-tilt').addEventListener('click', () => view('tilt'));
$('b-top').addEventListener('click', () => view('top'));
$('b-side').addEventListener('click', () => view('side'));
$('b-rot').addEventListener('click', (e) => {
  if (!controls) return;
  controls.autoRotate = !controls.autoRotate;
  controls.autoRotateSpeed = 1.2;
  e.currentTarget.setAttribute('aria-pressed', String(controls.autoRotate));
});
$('b-full').addEventListener('click', async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await stage.requestFullscreen();
  } catch (err) {
    $('hud').textContent = 'เบราว์เซอร์นี้ไม่อนุญาตโหมดเต็มจอ';
  }
});
window.addEventListener('hashchange', () => { const id = fromHash(); if (id && (!P || id !== P.pair)) select(id, false); });

// ── เริ่ม ──────────────────────────────────────────────────────────────────
(async () => {
  [META, MAP] = await Promise.all([getJSON('data/pairs.json'), getJSON('data/map.json')]);
  for (const p of META.pairs) byId.set(p.pair, p);
  renderFigs();
  renderFilters();
  drawMap();
  renderList();
  const id = fromHash();
  select(id && byId.has(id) ? id : META.case3d, false);
  await ready3d;
  init3D();
  show3D();
})();
