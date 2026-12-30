/**
 * ERZURUM 16K DIGITAL TWIN STUDIO V2 — Interactive Native 16K Cutout, Clone,
 * Rotatable Architectural Windows, Tilted Apartment Grids, Live Visible Auto-Windows,
 * 3D Streetlamps, 3D Material Zones, Duplicate/Nudge Shortcuts & 360° Interactive Minimap!
 */

const W16 = 16384;
const STUDIO_H = 1200;
const TILE_W = 4096;
const Y_TOP = 3456;

const WINDOW_COLOR_CSS = {
  tungsten:   { label: '2500K Tungsten',  rgb: [255, 184, 87],  hex: '#ffb857' },
  warm_led:   { label: '3000K Sıcak LED', rgb: [255, 217, 143], hex: '#ffd98f' },
  soft_white: { label: '4000K Beyaz',     rgb: [245, 237, 217], hex: '#f5edd9' },
  tv_cool:    { label: 'TV Mavisi',       rgb: [179, 214, 255], hex: '#b3d6ff' },
};

const LAMP_COLOR_CSS = {
  sodium: { label: '2200K Sodyum', rgb: [255, 158, 56],  hex: '#ff9e38' },
  led:    { label: '4000K LED',    rgb: [245, 242, 224], hex: '#f5f2e0' },
  mosque: { label: 'Cami Altın',   rgb: [255, 189, 82],  hex: '#ffbd52' },
};

const MAT_DEFS = [
  { id: 2, name: 'Bina Duvarı',            color: 'rgba(48, 215, 245, 0.55)',  hex: '#30d7f5' },
  { id: 3, name: 'Çatı',                   color: 'rgba(235, 72, 62, 0.55)',   hex: '#eb483e' },
  { id: 1, name: 'Aydınlatmalı Sokak',     color: 'rgba(250, 200, 40, 0.55)',  hex: '#fac828' },
  { id: 0, name: 'Karanlık Gözlemci Yolu', color: 'rgba(75, 80, 96, 0.65)',    hex: '#4b5060' },
  { id: 4, name: 'Bahçe / Ağaç / Tarla',   color: 'rgba(85, 155, 75, 0.50)',   hex: '#559b4b' },
  { id: 5, name: 'Palandöken Dağı',        color: 'rgba(155, 105, 210, 0.50)', hex: '#9b69d2' },
];

// =============================================================================
// APPLICATION STATE
// =============================================================================
const canvas = document.getElementById('studio-canvas');
const ctx = canvas.getContext('2d');
const wrapEl = document.getElementById('viewport-wrap');
const miniCanvas = document.getElementById('minimap-canvas');
const miniCtx = miniCanvas ? miniCanvas.getContext('2d') : null;
let miniThumbCanvas = null;

let viewW = 1200;
let viewH = 700;
let dpr = Math.min(window.devicePixelRatio || 1, 2);

const cam = { x: 13800, y: 520, zoom: 0.65 };

let viewMode = 'day'; // day | magenta | evening | night | mat3d
let activeTool = 'select';
let showGuides = true;
let matOverlayOpacity = 0.58;
let nightPreviewBright = 0.16;
let isDirty = false;

const baseQuads = [null, null, null, null];
const rawQuads  = [null, null, null, null];
const editQuads = [null, null, null, null];
const editCtxs  = [null, null, null, null];
let matPreviewImg = null;
let assetsLoaded = false;

// Live visible auto-detected windows & auto streetlamps from backend (can be previewed & imported!)
let autoWindows = [];
let autoLamps = [];

let project = {
  version: 1,
  includeAutoWindows: true,
  includeAutoStreets: true,
  includePalandokenAutoLamps: true,
  alphaStrokes: [],
  cloneStrokes: [],
  matPolys: [],
  windows: [],
  streetlamps: [],
};

const undoStack = [];
const redoStack = [];
const MAX_HISTORY = 50;

const params = {
  brushRadius: 18,
  brushSoftness: 2,
  polyMode: 'erase',
  cloneRadius: 24,
  cloneSoftness: 8,
  cloneOpacity: 1.0,
  cloneSrc: null,
  winColor: 'warm_led',
  winIntensity: 0.80,
  winPersistence: 0.85,
  winMullion: true,
  winAngle: 0,
  winSkewX: 0,
  winSkewY: 0,
  gridRows: 5,
  gridCols: 4,
  gridFillRatio: 0.52,
  gridLitPct: 68,
  gridMixColors: true,
  gridAngle: 0,
  gridSkewX: 0,
  gridSkewY: 0,
  lampColor: 'sodium',
  lampIntensity: 340,
  lampRadiusM: 52,
  lampWallSpill: 0.34,
  lampShowHead: true,
  lampBeamOpacity: 0.20,
  lampBeamSpread: 0.32,
  lampBeamLength: 1.0,
  matId: 2,
};

let isSpaceDown = false;
let isPanning = false;
let panStart = null;
let isDraggingMinimap = false;
let pointerWorld = { x: 0, y: 0 };
let pointerScreen = { x: 0, y: 0 };
let pointerInside = false;

let activeStroke = null;
let activePolyPts = [];
let dragRect = null;
let pendingGrid = null;
let dragLamp = null;

let selected = null; // { kind: 'window' | 'lamp', id: string }
let dragMoveObj = null;

let uidCounter = Date.now();
const nextId = (p) => `${p}_${(++uidCounter).toString(36)}`;

// =============================================================================
// COORDINATES, ROTATION & HELPERS
// =============================================================================
function screenToWorld(sx, sy) {
  return {
    x: cam.x + (sx - viewW * 0.5) / cam.zoom,
    y: cam.y + (sy - viewH * 0.5) / cam.zoom,
  };
}

function worldToScreen(wx, wy) {
  return {
    x: (wx - cam.x) * cam.zoom + viewW * 0.5,
    y: (wy - cam.y) * cam.zoom + viewH * 0.5,
  };
}

function clampCam() {
  cam.zoom = Math.max(0.10, Math.min(12.0, cam.zoom));
  cam.x = Math.max(-200, Math.min(W16 + 200, cam.x));
  cam.y = Math.max(-120, Math.min(STUDIO_H + 120, cam.y));
}

function azCompassLabel(az) {
  const dirs = ['K', 'KD', 'D', 'GD', 'G', 'GB', 'B', 'KB'];
  const idx = Math.round((((az % 360) + 360) % 360) / 45) % 8;
  return `${(((az % 360) + 360) % 360).toFixed(2)}° ${dirs[idx]}`;
}

function setDirty(flag) {
  isDirty = flag;
  const btn = document.getElementById('btn-save');
  if (!btn) return;
  btn.classList.toggle('dirty', flag);
  btn.textContent = flag ? '💾 Kaydet *' : '💾 Kaydet';
}

function showToast(msg, ms = 2400) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.add('hidden'), ms);
}

// =============================================================================
// UNDO / REDO & STATS
// =============================================================================
function pushUndo() {
  undoStack.push(JSON.stringify(project));
  if (undoStack.length > MAX_HISTORY) undoStack.shift();
  redoStack.length = 0;
  setDirty(true);
  updateStats();
}

function doUndo() {
  if (!undoStack.length) return showToast('Geri alınacak işlem yok');
  redoStack.push(JSON.stringify(project));
  project = JSON.parse(undoStack.pop());
  selected = null;
  pendingGrid = null;
  hideFloatingAction();
  rebuildAllEditQuads();
  syncTogglesFromProject();
  setDirty(true);
  updateStats();
  renderSelectionPanel();
  showToast('Geri alındı');
}

function doRedo() {
  if (!redoStack.length) return showToast('Yinelenecek işlem yok');
  undoStack.push(JSON.stringify(project));
  project = JSON.parse(redoStack.pop());
  selected = null;
  rebuildAllEditQuads();
  syncTogglesFromProject();
  setDirty(true);
  updateStats();
  renderSelectionPanel();
  showToast('Yinelendi');
}

function getWindowQuad(w) {
  const cx = w.x + w.w * 0.5;
  const cy = w.y + w.h * 0.5;
  const hw = w.w * 0.5;
  const hh = w.h * 0.5;
  const rad = ((w.angle || 0) * Math.PI) / 180;
  const ca = Math.cos(rad);
  const sa = Math.sin(rad);
  const tx = Math.tan((Math.max(-45, Math.min(45, w.skewX || 0)) * Math.PI) / 180);
  const ty = Math.tan((Math.max(-45, Math.min(45, w.skewY || 0)) * Math.PI) / 180);

  const local = [
    [-hw - hh * tx, -hh - hw * ty], // 0: TL
    [ hw - hh * tx, -hh + hw * ty], // 1: TR
    [ hw + hh * tx,  hh + hw * ty], // 2: BR
    [-hw + hh * tx,  hh - hw * ty], // 3: BL
  ];
  const offs = Array.isArray(w.corners) && w.corners.length === 4 ? w.corners : null;
  return local.map(([lx, ly], i) => {
    let wx = cx + lx * ca - ly * sa;
    let wy = cy + lx * sa + ly * ca;
    if (offs && offs[i]) {
      wx += Number(offs[i][0]) || 0;
      wy += Number(offs[i][1]) || 0;
    }
    return { x: wx, y: wy };
  });
}

function pointInQuad(px, py, q, pad = 0) {
  // Signed area check for winding + edge-distance margin
  let area2 = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i];
    const b = q[(i + 1) % 4];
    area2 += a.x * b.y - b.x * a.y;
  }
  const sgn = area2 >= 0 ? 1 : -1;
  for (let i = 0; i < 4; i++) {
    const a = q[i];
    const b = q[(i + 1) % 4];
    const ex = b.x - a.x;
    const ey = b.y - a.y;
    const len = Math.max(1e-5, Math.hypot(ex, ey));
    const nx = (-ey / len) * sgn;
    const ny = (ex / len) * sgn;
    if ((px - a.x) * nx + (py - a.y) * ny < -pad) return false;
  }
  return true;
}

function updateStats() {
  document.getElementById('st-win').textContent = project.windows.length;
  const awEl = document.getElementById('st-autowin');
  if (awEl) awEl.textContent = project.includeAutoWindows ? autoWindows.length : 0;
  document.getElementById('st-lamp').textContent = project.streetlamps.length;
  const alEl = document.getElementById('st-autolamp');
  if (alEl) {
    const visibleAutoLamps = autoLamps.filter((l) =>
      (l.source === 'palandoken' ? project.includePalandokenAutoLamps !== false : project.includeAutoStreets)
    ).length;
    alEl.textContent = visibleAutoLamps;
  }
  document.getElementById('st-alpha').textContent = `${project.alphaStrokes.length}/${project.cloneStrokes.length}`;
}

function syncTogglesFromProject() {
  document.getElementById('chk-auto-windows').checked = Boolean(project.includeAutoWindows);
  document.getElementById('chk-auto-streets').checked = Boolean(project.includeAutoStreets);
  const elPal = document.getElementById('chk-auto-palandoken');
  if (elPal) elPal.checked = project.includePalandokenAutoLamps !== false;
}

// =============================================================================
// NATIVE 16K QUADRANT COMPOSITING
// =============================================================================
function applyAlphaStrokeToQuads(st) {
  const pts = st.pts;
  if (!pts || !pts.length) return;
  const r = Math.max(1, st.radius || 16);
  const soft = Math.max(0, st.softness || 0);
  const isPoly = st.type === 'poly' && pts.length >= 3;
  const mode = st.mode || 'erase';

  let minX = Infinity, maxX = -Infinity;
  for (const [px] of pts) {
    if (px < minX) minX = px;
    if (px > maxX) maxX = px;
  }
  const pad = r + soft * 2 + 4;

  for (let q = 0; q < 4; q++) {
    const qx0 = q * TILE_W;
    const qx1 = qx0 + TILE_W;
    if (maxX + pad < qx0 || minX - pad > qx1) continue;

    const c = editCtxs[q];
    if (!c) continue;
    c.save();
    if (soft > 0.4) c.filter = `blur(${soft}px)`;

    const tracePath = () => {
      c.beginPath();
      if (isPoly) {
        c.moveTo(pts[0][0] - qx0, pts[0][1]);
        for (let i = 1; i < pts.length; i++) c.lineTo(pts[i][0] - qx0, pts[i][1]);
        c.closePath();
      } else if (pts.length === 1) {
        c.arc(pts[0][0] - qx0, pts[0][1], r, 0, Math.PI * 2);
      } else {
        c.moveTo(pts[0][0] - qx0, pts[0][1]);
        for (let i = 1; i < pts.length; i++) c.lineTo(pts[i][0] - qx0, pts[i][1]);
      }
    };

    if (mode === 'erase') {
      c.globalCompositeOperation = 'destination-out';
      if (isPoly || pts.length === 1) {
        tracePath();
        c.fillStyle = '#000';
        c.fill();
      } else {
        tracePath();
        c.strokeStyle = '#000';
        c.lineWidth = r * 2;
        c.lineCap = 'round';
        c.lineJoin = 'round';
        c.stroke();
      }
    } else {
      c.filter = 'none';
      c.globalCompositeOperation = 'source-over';
      if (isPoly) {
        tracePath();
        c.clip();
        c.drawImage(rawQuads[q], 0, 0);
      } else {
        const drawStamp = (cx, cy) => {
          c.save();
          c.beginPath();
          c.arc(cx - qx0, cy, r, 0, Math.PI * 2);
          c.clip();
          c.drawImage(rawQuads[q], 0, 0);
          c.restore();
        };
        if (pts.length === 1) drawStamp(pts[0][0], pts[0][1]);
        else {
          for (let i = 1; i < pts.length; i++) {
            const [ax, ay] = pts[i - 1];
            const [bx, by] = pts[i];
            const dist = Math.hypot(bx - ax, by - ay);
            const steps = Math.max(1, Math.ceil(dist / Math.max(2, r * 0.35)));
            for (let s = 0; s <= steps; s++) {
              const t = s / steps;
              drawStamp(ax + (bx - ax) * t, ay + (by - ay) * t);
            }
          }
        }
      }
    }
    c.restore();
  }
}

function applyCloneStrokeToQuads(st) {
  const pts = st.pts;
  if (!pts || !pts.length) return;
  const r = Math.max(2, st.radius || 24);
  const dx = st.offsetX || 0;
  const dy = st.offsetY || 0;
  const opac = Math.max(0.05, Math.min(1, st.opacity ?? 1.0));

  const stamp = (cx, cy) => {
    const sx = ((cx + dx) % W16 + W16) % W16;
    const sy = Math.max(0, Math.min(STUDIO_H - 1, cy + dy));
    const sq = Math.floor(sx / TILE_W) % 4;
    const dq = Math.floor((((cx % W16) + W16) % W16) / TILE_W) % 4;
    const c = editCtxs[dq];
    if (!c || !editQuads[sq]) return;
    const lx = cx - dq * TILE_W;
    const lsx = sx - sq * TILE_W;
    c.save();
    c.globalAlpha = opac;
    c.beginPath();
    c.arc(lx, cy, r, 0, Math.PI * 2);
    c.clip();
    c.drawImage(editQuads[sq], lsx - r, sy - r, r * 2, r * 2, lx - r, cy - r, r * 2, r * 2);
    c.restore();
  };

  if (pts.length === 1) stamp(pts[0][0], pts[0][1]);
  else {
    for (let i = 1; i < pts.length; i++) {
      const [ax, ay] = pts[i - 1];
      const [bx, by] = pts[i];
      const dist = Math.hypot(bx - ax, by - ay);
      const steps = Math.max(1, Math.ceil(dist / Math.max(2, r * 0.35)));
      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        stamp(ax + (bx - ax) * t, ay + (by - ay) * t);
      }
    }
  }
}

function buildMinimapThumb() {
  if (!assetsLoaded) return;
  miniThumbCanvas = document.createElement('canvas');
  miniThumbCanvas.width = 480;
  miniThumbCanvas.height = 38;
  const mc = miniThumbCanvas.getContext('2d');
  mc.fillStyle = '#0f172a';
  mc.fillRect(0, 0, 480, 38);
  for (let q = 0; q < 4; q++) {
    mc.drawImage(editQuads[q], q * 120, 0, 120, 38);
  }
}

function rebuildAllEditQuads() {
  if (!assetsLoaded) return;
  for (let q = 0; q < 4; q++) {
    const c = editCtxs[q];
    c.clearRect(0, 0, TILE_W, STUDIO_H);
    c.drawImage(baseQuads[q], 0, 0);
  }
  for (const st of project.alphaStrokes) applyAlphaStrokeToQuads(st);
  for (const st of project.cloneStrokes) applyCloneStrokeToQuads(st);
  buildMinimapThumb();
}

// =============================================================================
// LOAD STUDIO ASSETS, STATE & AUTO-DETECTED WINDOWS
// =============================================================================
function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Yüklenemedi: ${url}`));
    img.src = url;
  });
}

async function initStudio() {
  const overlay = document.getElementById('loading-overlay');
  const titleEl = document.getElementById('loading-title');
  const subEl = document.getElementById('loading-sub');

  try {
    let stateResp = await fetch('/api/studio/state');
    if (stateResp.status === 404) {
      titleEl.textContent = 'İlk Kurulum: 16K Stüdyo Katmanları Hazırlanıyor...';
      subEl.textContent = 'Bu işlem sadece ilk seferde ~10 saniye sürer';
      await fetch('/api/studio/prepare', { method: 'POST' });
      while (true) {
        await new Promise((r) => setTimeout(r, 900));
        const bs = await (await fetch('/api/studio/bake-status')).json();
        if (bs.logs && bs.logs.length) subEl.textContent = bs.logs[bs.logs.length - 1];
        if (bs.status === 'done') break;
        if (bs.status === 'error') throw new Error(bs.error || 'Prepare failed');
      }
      stateResp = await fetch('/api/studio/state');
    }
    const loadedProj = await stateResp.json();
    project = { ...project, ...loadedProj };
    syncTogglesFromProject();

    // Load live auto-detected rectangular windows & auto streetlamps!
    try {
      const awResp = await fetch(`/api/studio/auto-windows?t=${Date.now()}`);
      if (awResp.ok) autoWindows = await awResp.json();
    } catch { autoWindows = []; }
    try {
      const alResp = await fetch(`/api/studio/auto-lamps?t=${Date.now()}`);
      if (alResp.ok) autoLamps = await alResp.json();
    } catch { autoLamps = []; }

    const ts = Date.now();
    titleEl.textContent = 'Native 16K Panoramalar Yükleniyor...';
    subEl.textContent = '4 × 4096×1200 yüksek çözünürlük katmanları';

    const [b0, b1, b2, b3, r0, r1, r2, r3, matImg] = await Promise.all([
      loadImage(`/api/studio/asset/base_q0.webp?t=${ts}`),
      loadImage(`/api/studio/asset/base_q1.webp?t=${ts}`),
      loadImage(`/api/studio/asset/base_q2.webp?t=${ts}`),
      loadImage(`/api/studio/asset/base_q3.webp?t=${ts}`),
      loadImage(`/api/studio/asset/raw_q0.jpg?t=${ts}`),
      loadImage(`/api/studio/asset/raw_q1.jpg?t=${ts}`),
      loadImage(`/api/studio/asset/raw_q2.jpg?t=${ts}`),
      loadImage(`/api/studio/asset/raw_q3.jpg?t=${ts}`),
      loadImage(`/api/studio/asset/mat_preview.png?t=${ts}`),
    ]);

    const bases = [b0, b1, b2, b3];
    const raws  = [r0, r1, r2, r3];
    for (let q = 0; q < 4; q++) {
      baseQuads[q] = bases[q];
      rawQuads[q] = raws[q];
      const ec = document.createElement('canvas');
      ec.width = TILE_W;
      ec.height = STUDIO_H;
      editQuads[q] = ec;
      editCtxs[q] = ec.getContext('2d');
    }
    matPreviewImg = matImg;
    assetsLoaded = true;
    rebuildAllEditQuads();
    updateStats();
    overlay.classList.add('hidden');
    showToast(`Erzurum 16K Stüdyo hazır! (${project.windows.length} pencere, ${project.streetlamps.length}+${autoLamps.length} lamba)`, 3200);
  } catch (err) {
    titleEl.textContent = 'Stüdyo Başlatılamadı';
    subEl.textContent = err.message;
  }
}

// =============================================================================
// PERSPECTIVE / ROTATABLE WINDOW RENDERER & STREETLAMPS (USER + AUTO!)
// =============================================================================
function drawWindowList(list, lateNight, isAutoLayer = false) {
  for (const w of list) {
    if (lateNight && (w.persistence ?? 0.85) < 0.62) continue;
    const cDef = WINDOW_COLOR_CSS[w.color] || WINDOW_COLOR_CSS.warm_led;
    const [r, g, b] = cDef.rgb;
    const inten = Math.min(1.0, (w.intensity ?? 0.8) * 1.15);

    const q = getWindowQuad(w);
    const sp = q.map((pt) => worldToScreen(pt.x, pt.y));
    const minX = Math.min(sp[0].x, sp[1].x, sp[2].x, sp[3].x);
    const maxX = Math.max(sp[0].x, sp[1].x, sp[2].x, sp[3].x);
    const minY = Math.min(sp[0].y, sp[1].y, sp[2].y, sp[3].y);
    const maxY = Math.max(sp[0].y, sp[1].y, sp[2].y, sp[3].y);
    if (maxX < -10 || minX > viewW + 10 || maxY < -10 || minY > viewH + 10) continue;

    const pw = Math.hypot(sp[1].x - sp[0].x, sp[1].y - sp[0].y);
    const ph = Math.hypot(sp[3].x - sp[0].x, sp[3].y - sp[0].y);

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(sp[0].x, sp[0].y);
    ctx.lineTo(sp[1].x, sp[1].y);
    ctx.lineTo(sp[2].x, sp[2].y);
    ctx.lineTo(sp[3].x, sp[3].y);
    ctx.closePath();

    if (viewMode === 'evening' || viewMode === 'night') {
      ctx.shadowColor = `rgba(${r}, ${g}, ${b}, ${0.65 * inten})`;
      ctx.shadowBlur = Math.max(4, Math.min(18, pw * 0.6));
      ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${Math.min(1, 0.94 * inten)})`;
      ctx.fill();
      ctx.shadowBlur = 0;
      if (w.mullion && pw >= 9 && ph >= 10) {
        const tmX = 0.5 * (sp[0].x + sp[1].x), tmY = 0.5 * (sp[0].y + sp[1].y);
        const bmX = 0.5 * (sp[3].x + sp[2].x), bmY = 0.5 * (sp[3].y + sp[2].y);
        ctx.strokeStyle = 'rgba(20, 16, 12, 0.68)';
        ctx.lineWidth = 1.2;
        ctx.beginPath(); ctx.moveTo(tmX, tmY); ctx.lineTo(bmX, bmY); ctx.stroke();
      }
      if (isAutoLayer && showGuides) {
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.45)';
        ctx.lineWidth = 0.8;
        ctx.setLineDash([2, 2]);
        ctx.stroke();
      }
    } else if (showGuides) {
      ctx.fillStyle = isAutoLayer ? `rgba(${r}, ${g}, ${b}, 0.28)` : `rgba(${r}, ${g}, ${b}, 0.46)`;
      ctx.fill();
      ctx.strokeStyle = isAutoLayer ? 'rgba(125, 211, 252, 0.82)' : cDef.hex;
      ctx.lineWidth = isAutoLayer ? 1.0 : 1.3;
      if (isAutoLayer) ctx.setLineDash([3, 2]);
      ctx.stroke();
    }
    ctx.restore();
  }
}

function getDefaultLampBounds(lp) {
  const rx = Math.round(Math.max(45, (lp.radiusM || 52) * 2.6));
  const ry = Math.round(Math.max(35, rx * 0.55));
  return { left: rx, right: rx, top: ry, bottom: ry };
}

function drawLampSet(lamps, isAutoLayer = false) {
  const isNight = viewMode === 'evening' || viewMode === 'night';
  for (const lp of lamps) {
    const cDef = LAMP_COLOR_CSS[lp.color] || LAMP_COLOR_CSS.sodium;
    const [r, g, b] = cDef.rgb;
    const hp = worldToScreen(lp.headX, lp.headY);
    const gp = worldToScreen(lp.groundX, lp.groundY);
    if (Math.max(hp.x, gp.x) < -420 || Math.min(hp.x, gp.x) > viewW + 420) continue;

    const bnds = lp.bounds || null;
    if (isNight) {
      const intNorm = Math.max(0.15, (lp.intensity || 340) / 340);
      const radPx = Math.max(18, (lp.radiusM || 50) * (isAutoLayer ? 1.15 : 1.65) * (0.80 + 0.24 * Math.sqrt(intNorm)) * cam.zoom);
      const spillAlpha = Math.min(0.96, 0.36 * Math.pow(intNorm, 0.85) * (isAutoLayer ? 0.65 : 1.0));
      ctx.save();
      if (bnds) {
        // Visually clip live light pool & wall spill with a smooth ellipse inside the user's max-reach boundary
        // (matching the silky elliptical 16K bake falloff with ZERO hard square corners!)
        const bl = worldToScreen(lp.groundX - bnds.left, lp.groundY - bnds.top);
        const br = worldToScreen(lp.groundX + bnds.right, lp.groundY + bnds.bottom);
        const cxE = (bl.x + br.x) * 0.5;
        const cyE = (bl.y + br.y) * 0.5;
        const rxE = Math.max(4, (br.x - bl.x) * 0.5);
        const ryE = Math.max(4, (br.y - bl.y) * 0.5);
        ctx.beginPath();
        ctx.ellipse(cxE, cyE, rxE, ryE, 0, 0, Math.PI * 2);
        ctx.clip();
      }
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.translate(gp.x, gp.y);
      ctx.scale(1.6, 0.55);
      const gr = ctx.createRadialGradient(0, 0, 0, 0, 0, radPx);
      gr.addColorStop(0.0, `rgba(${r}, ${g}, ${b}, ${spillAlpha})`);
      gr.addColorStop(0.42, `rgba(${r}, ${g}, ${b}, ${spillAlpha * 0.38})`);
      gr.addColorStop(1.0, 'rgba(0,0,0,0)');
      ctx.fillStyle = gr;
      ctx.beginPath(); ctx.arc(0, 0, radPx, 0, Math.PI * 2); ctx.fill();

      // HDR high-intensity core pass (> 350 intensity) so 4000K White LEDs stay dramatically responsive up to 1600!
      if (!isAutoLayer && intNorm > 1.05) {
        const hdrAlpha = Math.min(0.92, (intNorm - 1.0) * 0.32);
        const hdrR = radPx * Math.min(0.88, 0.34 + (intNorm - 1.0) * 0.16);
        const hgr = ctx.createRadialGradient(0, 0, 0, 0, 0, hdrR);
        hgr.addColorStop(0.0, `rgba(255, 255, 255, ${hdrAlpha})`);
        hgr.addColorStop(0.50, `rgba(${r}, ${g}, ${b}, ${hdrAlpha * 0.55})`);
        hgr.addColorStop(1.0, 'rgba(0,0,0,0)');
        ctx.fillStyle = hgr;
        ctx.beginPath(); ctx.arc(0, 0, hdrR, 0, Math.PI * 2); ctx.fill();
      }
      ctx.restore();

      if (!isAutoLayer && (lp.wallSpill ?? 0.34) > 0.04) {
        const wr = radPx * 0.65;
        const wa = Math.min(0.92, spillAlpha * Math.min(1.4, (lp.wallSpill ?? 0.34) * 1.4) * 0.48);
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const wg = ctx.createRadialGradient(gp.x, gp.y - wr * 0.35, 0, gp.x, gp.y - wr * 0.35, wr);
        wg.addColorStop(0.0, `rgba(${r}, ${g}, ${b}, ${wa})`);
        wg.addColorStop(1.0, 'rgba(0,0,0,0)');
        ctx.fillStyle = wg;
        ctx.beginPath(); ctx.arc(gp.x, gp.y - wr * 0.35, wr, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
      }

      // Live subtle Volumetric Light Beam ("Işık Hüzmesi") scaled cleanly with lamp intensity!
      const beamBaseOp = lp.beamOpacity ?? (isAutoLayer ? 0.14 : 0.20);
      const beamOp = Math.min(0.85, beamBaseOp * Math.min(2.2, Math.max(0.32, Math.pow(intNorm, 0.72))));
      const beamSp = lp.beamSpread ?? 0.32;
      const beamLn = lp.beamLength ?? 1.0;
      if (beamOp > 0.01) {
        const dxS = gp.x - hp.x;
        const dyS = gp.y - hp.y;
        const lenS = Math.max(14 * cam.zoom, Math.hypot(dxS, dyS) * beamLn);
        const angS = Math.atan2(dyS, dxS);
        const wEnd = lenS * beamSp;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.translate(hp.x, hp.y);
        ctx.rotate(angS);
        const bg = ctx.createLinearGradient(0, 0, lenS, 0);
        bg.addColorStop(0.0, `rgba(${r}, ${g}, ${b}, ${Math.min(0.80, beamOp * 0.95)})`);
        bg.addColorStop(0.45, `rgba(${r}, ${g}, ${b}, ${beamOp * 0.38})`);
        bg.addColorStop(1.0, 'rgba(0,0,0,0)');
        ctx.fillStyle = bg;
        ctx.beginPath();
        ctx.moveTo(0, -2);
        ctx.lineTo(lenS, -wEnd);
        ctx.lineTo(lenS, wEnd);
        ctx.lineTo(0, 2);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }
      ctx.restore();

      if (lp.showHead !== false) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const headScale = Math.min(2.4, Math.max(0.42, Math.pow(intNorm, 0.65)));
        const hr = Math.max(2.0, Math.min(20, (isAutoLayer ? 3.5 : 5.5) * headScale * cam.zoom));
        const hg = ctx.createRadialGradient(hp.x, hp.y, 0, hp.x, hp.y, hr * 2.8);
        hg.addColorStop(0.0, '#fff');
        hg.addColorStop(0.32, `rgba(${r}, ${g}, ${b}, ${Math.min(1.0, 0.72 + 0.25 * Math.min(1.2, intNorm))})`);
        hg.addColorStop(1.0, 'rgba(0,0,0,0)');
        ctx.fillStyle = hg;
        ctx.beginPath(); ctx.arc(hp.x, hp.y, hr * 2.8, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
      }
    }

    if (showGuides) {
      const isSel = !isAutoLayer && selected && selected.kind === 'lamp' && selected.id === lp.id;
      ctx.save();
      if (isAutoLayer) {
        const isPal = lp.source === 'palandoken';
        ctx.strokeStyle = isPal ? 'rgba(251, 191, 36, 0.85)' : 'rgba(45, 212, 191, 0.65)';
        ctx.lineWidth = isPal ? 1.5 : 1.0;
        ctx.setLineDash([2, 2]);
        ctx.beginPath(); ctx.moveTo(hp.x, hp.y); ctx.lineTo(gp.x, gp.y); ctx.stroke();
        ctx.setLineDash([]);

        ctx.fillStyle = isPal ? '#f59e0b' : '#2dd4bf';
        ctx.beginPath(); ctx.arc(hp.x, hp.y, isPal ? 4.8 : 3.4, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = '#0b0d12'; ctx.lineWidth = 1.2; ctx.stroke();

        ctx.fillStyle = isPal ? 'rgba(251, 191, 36, 0.9)' : 'rgba(45, 212, 191, 0.82)';
        ctx.beginPath();
        ctx.moveTo(gp.x, gp.y - 3.6); ctx.lineTo(gp.x + 3.6, gp.y);
        ctx.lineTo(gp.x, gp.y + 3.6); ctx.lineTo(gp.x - 3.6, gp.y);
        ctx.closePath(); ctx.fill();
      } else {
        // Draw visual Max-Reach Boundary Box + 4 draggable wall handles on selected lamp (or subtle outline if lamp has custom bounds!)
        if (isSel || bnds) {
          const vb = bnds || getDefaultLampBounds(lp);
          const tl = worldToScreen(lp.groundX - vb.left, lp.groundY - vb.top);
          const br = worldToScreen(lp.groundX + vb.right, lp.groundY + vb.bottom);
          const bw = Math.max(8, br.x - tl.x);
          const bh = Math.max(8, br.y - tl.y);
          ctx.save();
          ctx.strokeStyle = bnds ? (isSel ? '#38bdf8' : 'rgba(56, 189, 248, 0.42)') : 'rgba(251, 191, 36, 0.50)';
          ctx.fillStyle = isSel ? 'rgba(56, 189, 248, 0.06)' : 'rgba(0,0,0,0)';
          ctx.lineWidth = isSel ? 1.6 : 1.0;
          ctx.setLineDash(bnds ? [6, 3] : [3, 4]);
          ctx.fillRect(tl.x, tl.y, bw, bh);
          ctx.strokeRect(tl.x, tl.y, bw, bh);
          ctx.setLineDash([]);
          if (isSel) {
            // 4 draggable Max-Reach Wall Handles (Left, Right, Top, Bottom)
            const handles = [
              [tl.x, (tl.y + br.y) * 0.5],         // Left
              [br.x, (tl.y + br.y) * 0.5],         // Right
              [(tl.x + br.x) * 0.5, tl.y],         // Top
              [(tl.x + br.x) * 0.5, br.y],         // Bottom
            ];
            for (const [hxS, hyS] of handles) {
              ctx.fillStyle = bnds ? '#38bdf8' : '#fbbf24';
              ctx.fillRect(hxS - 4.5, hyS - 4.5, 9, 9);
              ctx.strokeStyle = '#0b0d12';
              ctx.lineWidth = 1.2;
              ctx.strokeRect(hxS - 4.5, hyS - 4.5, 9, 9);
            }
          }
          ctx.restore();
        }
        if (isSel && (lp.beamOpacity ?? 0.20) > 0.01) {
          const dxS = gp.x - hp.x;
          const dyS = gp.y - hp.y;
          const lenS = Math.max(14 * cam.zoom, Math.hypot(dxS, dyS) * (lp.beamLength ?? 1.0));
          const angS = Math.atan2(dyS, dxS);
          const wEnd = lenS * (lp.beamSpread ?? 0.32);
          ctx.save();
          ctx.translate(hp.x, hp.y);
          ctx.rotate(angS);
          ctx.strokeStyle = 'rgba(56, 189, 248, 0.55)';
          ctx.fillStyle = `rgba(${r}, ${g}, ${b}, 0.14)`;
          ctx.lineWidth = 1.1;
          ctx.beginPath();
          ctx.moveTo(0, -2); ctx.lineTo(lenS, -wEnd); ctx.lineTo(lenS, wEnd); ctx.lineTo(0, 2); ctx.closePath();
          ctx.fill(); ctx.stroke();
          ctx.restore();
        }
        ctx.strokeStyle = isSel ? '#38bdf8' : 'rgba(251, 191, 36, 0.72)';
        ctx.lineWidth = isSel ? 2.0 : 1.1;
        ctx.setLineDash([4, 3]);
        ctx.beginPath(); ctx.moveTo(hp.x, hp.y); ctx.lineTo(gp.x, gp.y); ctx.stroke();
        ctx.setLineDash([]);

        ctx.fillStyle = lp.showHead !== false ? cDef.hex : '#64748b';
        ctx.beginPath(); ctx.arc(hp.x, hp.y, isSel ? 6 : 4.2, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = isSel ? '#fff' : '#0b0d12';
        ctx.lineWidth = 1.5; ctx.stroke();

        ctx.fillStyle = isSel ? '#38bdf8' : '#fbbf24';
        ctx.beginPath();
        ctx.moveTo(gp.x, gp.y - 4.5); ctx.lineTo(gp.x + 4.5, gp.y);
        ctx.lineTo(gp.x, gp.y + 4.5); ctx.lineTo(gp.x - 4.5, gp.y);
        ctx.closePath(); ctx.fill();
      }
      ctx.restore();
    }
  }
}

function drawStreetlamps() {
  if (autoLamps.length) {
    const activeAuto = autoLamps.filter((l) =>
      (l.source === 'palandoken' ? project.includePalandokenAutoLamps !== false : project.includeAutoStreets)
    );
    if (activeAuto.length) drawLampSet(activeAuto, true);
  }
  drawLampSet(project.streetlamps, false);
}

function drawMinimap() {
  if (!miniCtx || !miniThumbCanvas) return;
  const mw = miniCanvas.width;
  const mh = miniCanvas.height;
  miniCtx.clearRect(0, 0, mw, mh);
  miniCtx.drawImage(miniThumbCanvas, 0, 0, mw, mh);

  // Subtle amber dots for windows & streetlamps (plus teal dots for visible auto lamps)
  miniCtx.fillStyle = 'rgba(255, 210, 110, 0.85)';
  for (const w of project.windows) {
    miniCtx.fillRect((w.x / W16) * mw, (w.y / STUDIO_H) * mh, 1.5, 1.5);
  }
  if (project.includeAutoStreets && autoLamps.length) {
    miniCtx.fillStyle = 'rgba(45, 212, 191, 0.7)';
    for (const l of autoLamps) {
      miniCtx.fillRect((l.groundX / W16) * mw, (l.groundY / STUDIO_H) * mh, 1.5, 1.5);
    }
  }
  miniCtx.fillStyle = 'rgba(255, 140, 40, 0.9)';
  for (const l of project.streetlamps) {
    miniCtx.fillRect((l.groundX / W16) * mw, (l.groundY / STUDIO_H) * mh, 2, 2);
  }

  // Current viewport box
  const tl = screenToWorld(0, 0);
  const br = screenToWorld(viewW, viewH);
  const rx = (tl.x / W16) * mw;
  const ry = Math.max(0, (tl.y / STUDIO_H) * mh);
  const rw = Math.max(6, ((br.x - tl.x) / W16) * mw);
  const rh = Math.min(mh - ry, Math.max(6, ((br.y - tl.y) / STUDIO_H) * mh));
  miniCtx.strokeStyle = '#38bdf8';
  miniCtx.lineWidth = 1.6;
  miniCtx.strokeRect(rx, ry, rw, rh);
}

function renderFrame() {
  requestAnimationFrame(renderFrame);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  if (viewMode === 'magenta') {
    ctx.fillStyle = '#dc3cb4';
    ctx.fillRect(0, 0, viewW, viewH);
  } else if (viewMode === 'evening') {
    const g = ctx.createLinearGradient(0, 0, 0, viewH);
    g.addColorStop(0, '#070b14'); g.addColorStop(0.55, '#101829'); g.addColorStop(1, '#090c12');
    ctx.fillStyle = g; ctx.fillRect(0, 0, viewW, viewH);
  } else if (viewMode === 'night') {
    const g = ctx.createLinearGradient(0, 0, 0, viewH);
    g.addColorStop(0, '#04070d'); g.addColorStop(0.55, '#090f1d'); g.addColorStop(1, '#05070b');
    ctx.fillStyle = g; ctx.fillRect(0, 0, viewW, viewH);
  } else {
    const g = ctx.createLinearGradient(0, 0, 0, viewH);
    g.addColorStop(0, '#2a62b8'); g.addColorStop(0.52, '#6ca4dc'); g.addColorStop(1, '#11151d');
    ctx.fillStyle = g; ctx.fillRect(0, 0, viewW, viewH);
  }

  if (!assetsLoaded) return;

  ctx.save();
  ctx.imageSmoothingEnabled = cam.zoom < 2.2;
  if (viewMode === 'evening') ctx.filter = `brightness(${nightPreviewBright}) saturate(0.64) contrast(1.06)`;
  else if (viewMode === 'night') ctx.filter = `brightness(${(nightPreviewBright * 0.68).toFixed(2)}) saturate(0.52) contrast(1.08)`;

  for (let q = 0; q < 4; q++) {
    const p0 = worldToScreen(q * TILE_W, 0);
    const dw = TILE_W * cam.zoom;
    const dh = STUDIO_H * cam.zoom;
    if (p0.x + dw < 0 || p0.x > viewW || p0.y + dh < 0 || p0.y > viewH) continue;
    ctx.drawImage(editQuads[q], p0.x, p0.y, dw, dh);
  }
  ctx.restore();

  if ((viewMode === 'mat3d' || activeTool === 'matpoly') && matPreviewImg) {
    const p0 = worldToScreen(0, 0);
    ctx.save();
    ctx.globalAlpha = viewMode === 'mat3d' ? matOverlayOpacity : 0.42;
    ctx.drawImage(matPreviewImg, p0.x, p0.y, W16 * cam.zoom, STUDIO_H * cam.zoom);
    ctx.restore();

    for (const mp of project.matPolys) {
      const def = MAT_DEFS.find((d) => d.id === mp.matId) || MAT_DEFS[0];
      if (!mp.pts || mp.pts.length < 3) continue;
      ctx.save();
      ctx.beginPath();
      const s0 = worldToScreen(mp.pts[0][0], mp.pts[0][1]);
      ctx.moveTo(s0.x, s0.y);
      for (let i = 1; i < mp.pts.length; i++) {
        const si = worldToScreen(mp.pts[i][0], mp.pts[i][1]);
        ctx.lineTo(si.x, si.y);
      }
      ctx.closePath();
      ctx.fillStyle = def.color; ctx.fill();
      ctx.strokeStyle = def.hex; ctx.lineWidth = 1.5; ctx.stroke();
      ctx.restore();
    }
  }

  drawStreetlamps();

  // Live Visible Auto-Detected Windows (when "Oto Pencereler" is ON!)
  if (project.includeAutoWindows && autoWindows.length) {
    drawWindowList(autoWindows, viewMode === 'night', true);
  }

  // User Windows + Pending Grid Preview
  drawWindowList(project.windows, viewMode === 'night', false);
  if (pendingGrid && pendingGrid.items.length) {
    drawWindowList(pendingGrid.items, false, false);
    const pr0 = worldToScreen(pendingGrid.rect.x, pendingGrid.rect.y);
    ctx.save();
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 1.6;
    ctx.setLineDash([6, 4]);
    ctx.strokeRect(pr0.x, pr0.y, pendingGrid.rect.w * cam.zoom, pendingGrid.rect.h * cam.zoom);
    ctx.restore();
  }

  // Selected Window Highlight + 4 Free-Perspective Corner Handles + Rotation Handle!
  if (selected && selected.kind === 'window') {
    const w = project.windows.find((it) => it.id === selected.id);
    if (w) {
      const q = getWindowQuad(w);
      const sp = q.map((pt) => worldToScreen(pt.x, pt.y));

      ctx.save();
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(sp[0].x, sp[0].y);
      ctx.lineTo(sp[1].x, sp[1].y);
      ctx.lineTo(sp[2].x, sp[2].y);
      ctx.lineTo(sp[3].x, sp[3].y);
      ctx.closePath();
      ctx.stroke();

      // 4 Free-Perspective Corner Handles (drag ANY corner to warp into a trapezoid/quad!)
      for (let ci = 0; ci < 4; ci++) {
        ctx.fillStyle = '#38bdf8';
        ctx.fillRect(sp[ci].x - 4.5, sp[ci].y - 4.5, 9, 9);
        ctx.strokeStyle = '#0b0d12';
        ctx.lineWidth = 1.2;
        ctx.strokeRect(sp[ci].x - 4.5, sp[ci].y - 4.5, 9, 9);
      }

      // Rotation handle stem + circle (22px perpendicular above top edge midpoint!)
      const tmX = 0.5 * (sp[0].x + sp[1].x);
      const tmY = 0.5 * (sp[0].y + sp[1].y);
      const tx = sp[1].x - sp[0].x;
      const ty = sp[1].y - sp[0].y;
      const tlen = Math.max(1e-4, Math.hypot(tx, ty));
      // Outward upward normal for top edge TL->TR in screen space (y-down) is (+ty, -tx) / tlen
      const rotX = tmX + (ty / tlen) * 22;
      const rotY = tmY + (-tx / tlen) * 22;

      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(tmX, tmY); ctx.lineTo(rotX, rotY); ctx.stroke();
      ctx.fillStyle = '#fbbf24';
      ctx.beginPath(); ctx.arc(rotX, rotY, 5.5, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#0b0d12'; ctx.lineWidth = 1.4; ctx.stroke();

      if (Math.abs(w.angle || 0) > 0.05 || Math.abs(w.skewY || 0) > 0.05 || Math.abs(w.skewX || 0) > 0.05) {
        const badge = `${(w.angle || 0).toFixed(0)}°${(w.skewY || 0) ? ` · Y${w.skewY}°` : ''}${(w.skewX || 0) ? ` · X${w.skewX}°` : ''}`;
        ctx.fillStyle = 'rgba(11, 13, 18, 0.85)';
        ctx.fillRect(rotX + 10, rotY - 9, badge.length * 6.2 + 8, 16);
        ctx.fillStyle = '#fbbf24';
        ctx.font = '700 10px Segoe UI, sans-serif';
        ctx.fillText(badge, rotX + 13, rotY + 3);
      }
      ctx.restore();
    }
  }

  if (dragRect) {
    const x = Math.min(dragRect.x0, dragRect.x1);
    const y = Math.min(dragRect.y0, dragRect.y1);
    const w = Math.abs(dragRect.x1 - dragRect.x0);
    const h = Math.abs(dragRect.y1 - dragRect.y0);
    const p0 = worldToScreen(x, y);
    ctx.save();
    ctx.strokeStyle = activeTool === 'grid' ? '#38bdf8' : '#fbbf24';
    ctx.fillStyle = activeTool === 'grid' ? 'rgba(56, 189, 248, 0.14)' : 'rgba(251, 191, 36, 0.28)';
    ctx.lineWidth = 1.6;
    ctx.fillRect(p0.x, p0.y, w * cam.zoom, h * cam.zoom);
    ctx.strokeRect(p0.x, p0.y, w * cam.zoom, h * cam.zoom);
    ctx.restore();
  }

  if (dragLamp) {
    const hp = worldToScreen(dragLamp.headX, dragLamp.headY);
    const gp = worldToScreen(dragLamp.groundX, dragLamp.groundY);
    ctx.save();
    ctx.strokeStyle = '#fbbf24'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(hp.x, hp.y); ctx.lineTo(gp.x, gp.y); ctx.stroke();
    ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(hp.x, hp.y, 5, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#fbbf24'; ctx.beginPath(); ctx.arc(gp.x, gp.y, 4, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }

  if (activePolyPts.length) {
    ctx.save();
    ctx.beginPath();
    const s0 = worldToScreen(activePolyPts[0][0], activePolyPts[0][1]);
    ctx.moveTo(s0.x, s0.y);
    for (let i = 1; i < activePolyPts.length; i++) {
      const si = worldToScreen(activePolyPts[i][0], activePolyPts[i][1]);
      ctx.lineTo(si.x, si.y);
    }
    if (pointerInside) ctx.lineTo(pointerScreen.x, pointerScreen.y);
    ctx.strokeStyle = activeTool === 'matpoly' ? '#38bdf8' : (params.polyMode === 'erase' ? '#f43f5e' : '#4ade80');
    ctx.lineWidth = 2; ctx.stroke();
    for (const [px, py] of activePolyPts) {
      const sp = worldToScreen(px, py);
      ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(sp.x, sp.y, 3.8, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
  }

  if (activeTool === 'clone' && params.cloneSrc) {
    const sp = worldToScreen(params.cloneSrc.x, params.cloneSrc.y);
    ctx.save();
    ctx.strokeStyle = '#38bdf8'; ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(sp.x - 9, sp.y); ctx.lineTo(sp.x + 9, sp.y);
    ctx.moveTo(sp.x, sp.y - 9); ctx.lineTo(sp.x, sp.y + 9);
    ctx.stroke();
    ctx.beginPath(); ctx.arc(sp.x, sp.y, 5, 0, Math.PI * 2); ctx.stroke();
    ctx.restore();
  }

  if (pointerInside && !isPanning && (activeTool === 'erase' || activeTool === 'restore' || activeTool === 'clone')) {
    const r = (activeTool === 'clone' ? params.cloneRadius : params.brushRadius) * cam.zoom;
    ctx.save();
    ctx.strokeStyle = activeTool === 'erase' ? '#fb7185' : (activeTool === 'restore' ? '#4ade80' : '#38bdf8');
    ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(pointerScreen.x, pointerScreen.y, Math.max(2, r), 0, Math.PI * 2); ctx.stroke();
    ctx.restore();
  }

  // Top Compass Ruler
  ctx.save();
  ctx.fillStyle = 'rgba(11, 13, 18, 0.72)';
  ctx.fillRect(0, 0, viewW, 20);
  ctx.font = '600 10px Segoe UI, sans-serif';
  const stepDeg = cam.zoom > 1.2 ? 2 : cam.zoom > 0.45 ? 5 : 15;
  const azStart = Math.floor((screenToWorld(0, 0).x / W16) * 360 / stepDeg) * stepDeg;
  const azEnd = Math.ceil((screenToWorld(viewW, 0).x / W16) * 360 / stepDeg) * stepDeg;
  for (let a = azStart; a <= azEnd; a += stepDeg) {
    const sx = worldToScreen((a / 360) * W16, 0).x;
    if (sx < 0 || sx > viewW) continue;
    ctx.fillStyle = '#475569'; ctx.fillRect(sx, 13, 1, 7);
    const wrapA = ((a % 360) + 360) % 360;
    ctx.fillStyle = wrapA % 90 === 0 ? '#38bdf8' : '#94a3b8';
    ctx.fillText(`${wrapA}°`, sx + 3, 12);
  }
  ctx.restore();

  drawMinimap();
}

// =============================================================================
// GRID GENERATOR (WITH TILT ANGLE + PERSPECTIVE SKEW X/Y SUPPORT!)
// =============================================================================
function regeneratePendingGrid() {
  if (!pendingGrid) return;
  const { x, y, w, h } = pendingGrid.rect;
  const rows = Math.max(1, Math.min(20, params.gridRows));
  const cols = Math.max(1, Math.min(25, params.gridCols));
  const ratio = Math.max(0.20, Math.min(0.88, params.gridFillRatio));
  const litProb = params.gridLitPct / 100;
  const cellW = w / cols;
  const cellH = h / rows;
  const winW = Math.max(2, cellW * ratio);
  const winH = Math.max(2, cellH * ratio);
  const gRad = (params.gridAngle * Math.PI) / 180;
  const gTx = Math.tan((params.gridSkewX * Math.PI) / 180);
  const gTy = Math.tan((params.gridSkewY * Math.PI) / 180);
  const cxAll = x + w * 0.5;
  const cyAll = y + h * 0.5;

  const items = [];
  const mixPalette = ['tungsten', 'warm_led', 'warm_led', 'soft_white', 'tungsten', 'tv_cool'];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (Math.random() > litProb) continue;
      const colKey = params.gridMixColors
        ? mixPalette[Math.floor(Math.random() * mixPalette.length)]
        : params.winColor;
      // Apply perspective shear + rotation to every cell center so entire apartment facade aligns cleanly!
      const lx0 = (c + 0.5) * cellW - w * 0.5;
      const ly0 = (r + 0.5) * cellH - h * 0.5;
      const lx = lx0 + ly0 * gTx;
      const ly = ly0 + lx0 * gTy;
      const rx = cxAll + lx * Math.cos(gRad) - ly * Math.sin(gRad);
      const ry = cyAll + lx * Math.sin(gRad) + ly * Math.cos(gRad);
      items.push({
        id: nextId('win'),
        x: Math.round(rx - winW * 0.5),
        y: Math.round(ry - winH * 0.5),
        w: Math.round(winW),
        h: Math.round(winH),
        angle: Number(params.gridAngle.toFixed(1)),
        skewX: Number(params.gridSkewX.toFixed(1)),
        skewY: Number(params.gridSkewY.toFixed(1)),
        color: colKey,
        intensity: Number((params.winIntensity * (0.78 + Math.random() * 0.36)).toFixed(2)),
        persistence: Number((0.35 + Math.random() * 0.65).toFixed(2)),
        mullion: params.winMullion,
      });
    }
  }
  pendingGrid.items = items;
  showFloatingAction(`Izgara Önizleme: ${items.length} pencere (${rows}×${cols}, ${params.gridAngle}°, Y:${params.gridSkewY}°)`);
}

function commitPendingGrid() {
  if (!pendingGrid) return;
  pushUndo();
  project.windows.push(...pendingGrid.items);
  const n = pendingGrid.items.length;
  pendingGrid = null;
  hideFloatingAction();
  updateStats();
  showToast(`${n} dikdörtgen pencere eklendi!`);
}

function commitActivePolygon() {
  if (activePolyPts.length < 3) {
    activePolyPts = [];
    hideFloatingAction();
    return;
  }
  pushUndo();
  if (activeTool === 'matpoly') {
    project.matPolys.push({
      id: nextId('mat'),
      matId: params.matId,
      pts: activePolyPts.map(([px, py]) => [Math.round(px), Math.round(py)]),
    });
    showToast('3B katman alanı eklendi');
  } else {
    const st = {
      type: 'poly',
      mode: params.polyMode,
      pts: activePolyPts.map(([px, py]) => [Math.round(px), Math.round(py)]),
      radius: 1,
      softness: 1.0,
    };
    project.alphaStrokes.push(st);
    applyAlphaStrokeToQuads(st);
    buildMinimapThumb();
    showToast(params.polyMode === 'erase' ? 'Poligon kırpıldı (Gökyüzü)' : 'Poligon RAW1\'den geri getirildi');
  }
  activePolyPts = [];
  hideFloatingAction();
  updateStats();
}

function showFloatingAction(text) {
  document.getElementById('floating-text').textContent = text;
  document.getElementById('floating-action').classList.remove('hidden');
}

function hideFloatingAction() {
  document.getElementById('floating-action').classList.add('hidden');
}

// =============================================================================
// HIT TESTING (WITH 4 FREE-PERSPECTIVE CORNER HANDLES + ROTATION HANDLE + QUAD TEST!)
// =============================================================================
function hitTest(wx, wy, sx, sy) {
  const tol = 10 / cam.zoom;

  // 1. Check selected window's Rotation Handle & 4 Corner Handles in exact screen space!
  if (selected && selected.kind === 'window') {
    const w = project.windows.find((it) => it.id === selected.id);
    if (w) {
      const q = getWindowQuad(w);
      const sp = q.map((pt) => worldToScreen(pt.x, pt.y));

      const tmX = 0.5 * (sp[0].x + sp[1].x);
      const tmY = 0.5 * (sp[0].y + sp[1].y);
      const tx = sp[1].x - sp[0].x;
      const ty = sp[1].y - sp[0].y;
      const tlen = Math.max(1e-4, Math.hypot(tx, ty));
      const rotX = tmX + (ty / tlen) * 22;
      const rotY = tmY + (-tx / tlen) * 22;

      if (Math.hypot(sx - rotX, sy - rotY) <= 11) {
        return { kind: 'window', id: w.id, part: 'rotate' };
      }
      for (let ci = 0; ci < 4; ci++) {
        if (Math.hypot(sx - sp[ci].x, sy - sp[ci].y) <= 10) {
          return { kind: 'window', id: w.id, part: `corner-${ci}`, cornerIdx: ci };
        }
      }
    }
  }

  // 1B. Check selected lamp's 4 Max-Reach Boundary Wall Handles (Left, Right, Top, Bottom)!
  if (selected && selected.kind === 'lamp') {
    const lp = project.streetlamps.find((it) => it.id === selected.id);
    if (lp) {
      const vb = lp.bounds || getDefaultLampBounds(lp);
      const tl = worldToScreen(lp.groundX - vb.left, lp.groundY - vb.top);
      const br = worldToScreen(lp.groundX + vb.right, lp.groundY + vb.bottom);
      const edges = [
        ['bound-left',   tl.x, (tl.y + br.y) * 0.5],
        ['bound-right',  br.x, (tl.y + br.y) * 0.5],
        ['bound-top',    (tl.x + br.x) * 0.5, tl.y],
        ['bound-bottom', (tl.x + br.x) * 0.5, br.y],
      ];
      for (const [part, hxS, hyS] of edges) {
        if (Math.hypot(sx - hxS, sy - hyS) <= 10) {
          return { kind: 'lamp', id: lp.id, part };
        }
      }
    }
  }

  // 2. Streetlamps
  for (let i = project.streetlamps.length - 1; i >= 0; i--) {
    const lp = project.streetlamps[i];
    if (Math.hypot(wx - lp.headX, wy - lp.headY) <= tol) return { kind: 'lamp', id: lp.id, part: 'head' };
    if (Math.hypot(wx - lp.groundX, wy - lp.groundY) <= tol) return { kind: 'lamp', id: lp.id, part: 'ground' };
  }

  // 3. Windows (exact arbitrary convex quad hit test!)
  for (let i = project.windows.length - 1; i >= 0; i--) {
    const w = project.windows[i];
    const q = getWindowQuad(w);
    if (pointInQuad(wx, wy, q, tol * 0.35)) {
      return { kind: 'window', id: w.id, part: 'body' };
    }
  }
  return null;
}

// =============================================================================
// DUPLICATE, DELETE & NUDGE HELPERS
// =============================================================================
function duplicateSelected() {
  if (!selected) return showToast('Önce çoğaltılacak bir pencere veya lamba seçin');
  pushUndo();
  if (selected.kind === 'window') {
    const w = project.windows.find((it) => it.id === selected.id);
    if (!w) return;
    const copy = {
      ...w,
      corners: Array.isArray(w.corners) ? w.corners.map((c) => [...c]) : undefined,
      id: nextId('win'),
      x: w.x + Math.max(8, Math.round(w.w + 6)),
    };
    project.windows.push(copy);
    selected = { kind: 'window', id: copy.id };
  } else if (selected.kind === 'lamp') {
    const lp = project.streetlamps.find((it) => it.id === selected.id);
    if (!lp) return;
    const copy = {
      ...lp,
      bounds: lp.bounds ? { ...lp.bounds } : undefined,
      id: nextId('lamp'),
      name: `${lp.name || 'Lamba'} (Kopya)`,
      headX: lp.headX + 40,
      groundX: lp.groundX + 40,
    };
    project.streetlamps.push(copy);
    selected = { kind: 'lamp', id: copy.id };
  }
  updateStats();
  renderSelectionPanel();
  showToast('Çoğaltıldı! (Ctrl+D)');
}

function deleteSelected() {
  if (!selected) return;
  pushUndo();
  if (selected.kind === 'window') project.windows = project.windows.filter((w) => w.id !== selected.id);
  else if (selected.kind === 'lamp') project.streetlamps = project.streetlamps.filter((l) => l.id !== selected.id);
  selected = null;
  updateStats();
  renderSelectionPanel();
  showToast('Seçili öğe silindi');
}

function nudgeSelected(dx, dy) {
  if (!selected) return;
  pushUndo();
  if (selected.kind === 'window') {
    const w = project.windows.find((it) => it.id === selected.id);
    if (w) { w.x += dx; w.y += dy; }
  } else if (selected.kind === 'lamp') {
    const lp = project.streetlamps.find((it) => it.id === selected.id);
    if (lp) { lp.headX += dx; lp.headY += dy; lp.groundX += dx; lp.groundY += dy; }
  }
}

function rotateSelectedBy(deltaDeg) {
  if (!selected || selected.kind !== 'window') return;
  const w = project.windows.find((it) => it.id === selected.id);
  if (!w) return;
  pushUndo();
  w.angle = Number(Math.max(-45, Math.min(45, (w.angle || 0) + deltaDeg)).toFixed(1));
  renderSelectionPanel();
}

// =============================================================================
// POINTER & KEYBOARD EVENTS
// =============================================================================
function getMousePos(e) {
  const rect = canvas.getBoundingClientRect();
  return { x: e.clientX - rect.left, y: e.clientY - rect.top };
}

canvas.addEventListener('contextmenu', (e) => e.preventDefault());

canvas.addEventListener('mousedown', (e) => {
  const sp = getMousePos(e);
  const wp = screenToWorld(sp.x, sp.y);
  pointerScreen = sp;
  pointerWorld = wp;

  if (e.button === 1 || e.button === 2 || isSpaceDown) {
    isPanning = true;
    panStart = { sx: sp.x, sy: sp.y, cx: cam.x, cy: cam.y };
    canvas.classList.add('cursor-grabbing');
    return;
  }
  if (e.button !== 0) return;

  if (activeTool === 'select') {
    const hit = hitTest(wp.x, wp.y, sp.x, sp.y);
    if (hit) {
      selected = { kind: hit.kind, id: hit.id };
      let obj = hit.kind === 'window'
        ? project.windows.find((w) => w.id === hit.id)
        : project.streetlamps.find((l) => l.id === hit.id);
      // Alt + Drag duplicates the clicked object right under your cursor!
      if (e.altKey && hit.part === 'body' && hit.kind === 'window') {
        pushUndo();
        const copy = {
          ...obj,
          corners: Array.isArray(obj.corners) ? obj.corners.map((c) => [...c]) : undefined,
          id: nextId('win'),
        };
        project.windows.push(copy);
        obj = copy;
        selected = { kind: 'window', id: copy.id };
        hit.id = copy.id;
      }
      const origCopy = {
        ...obj,
        corners: Array.isArray(obj.corners) ? obj.corners.map((c) => [...c]) : [[0, 0], [0, 0], [0, 0], [0, 0]],
        bounds: obj.bounds ? { ...obj.bounds } : (hit.kind === 'lamp' ? getDefaultLampBounds(obj) : undefined),
      };
      dragMoveObj = { kind: hit.kind, id: hit.id, part: hit.part, cornerIdx: hit.cornerIdx, startWX: wp.x, startWY: wp.y, orig: origCopy, pushed: e.altKey };
      renderSelectionPanel();
    } else {
      selected = null;
      renderSelectionPanel();
      isPanning = true;
      panStart = { sx: sp.x, sy: sp.y, cx: cam.x, cy: cam.y };
      canvas.classList.add('cursor-grabbing');
    }
    return;
  }

  if (activeTool === 'erase' || activeTool === 'restore') {
    pushUndo();
    activeStroke = {
      type: 'brush',
      mode: activeTool,
      pts: [[Math.round(wp.x), Math.round(wp.y)]],
      radius: params.brushRadius,
      softness: params.brushSoftness,
    };
    project.alphaStrokes.push(activeStroke);
    applyAlphaStrokeToQuads(activeStroke);
    return;
  }

  if (activeTool === 'clone') {
    if (e.altKey) {
      params.cloneSrc = { x: wp.x, y: wp.y };
      showToast('Klon kaynağı seçildi — şimdi boyayabilirsiniz');
      return;
    }
    if (!params.cloneSrc) {
      showToast('Önce Alt + Tık ile klon kaynağı seçin!');
      return;
    }
    pushUndo();
    activeStroke = {
      offsetX: Math.round(params.cloneSrc.x - wp.x),
      offsetY: Math.round(params.cloneSrc.y - wp.y),
      pts: [[Math.round(wp.x), Math.round(wp.y)]],
      radius: params.cloneRadius,
      softness: params.cloneSoftness,
      opacity: params.cloneOpacity,
    };
    project.cloneStrokes.push(activeStroke);
    applyCloneStrokeToQuads(activeStroke);
    return;
  }

  if (activeTool === 'poly' || activeTool === 'matpoly') {
    if (activePolyPts.length >= 3) {
      const f0 = worldToScreen(activePolyPts[0][0], activePolyPts[0][1]);
      if (Math.hypot(sp.x - f0.x, sp.y - f0.y) < 12) {
        commitActivePolygon();
        return;
      }
    }
    activePolyPts.push([wp.x, wp.y]);
    showFloatingAction(`Poligon: ${activePolyPts.length} köşe (Bitirmek için Çift Tık veya Enter)`);
    return;
  }

  if (activeTool === 'window' || activeTool === 'grid') {
    pendingGrid = null;
    hideFloatingAction();
    dragRect = { x0: wp.x, y0: wp.y, x1: wp.x, y1: wp.y };
    return;
  }

  if (activeTool === 'lamp') {
    dragLamp = { headX: wp.x, headY: wp.y, groundX: wp.x, groundY: Math.min(STUDIO_H - 10, wp.y + 85) };
  }
});

canvas.addEventListener('dblclick', () => {
  if ((activeTool === 'poly' || activeTool === 'matpoly') && activePolyPts.length >= 3) commitActivePolygon();
});

// Interactive 360° Minimap Drag Navigation!
if (miniCanvas) {
  const jumpMinimap = (e) => {
    const r = miniCanvas.getBoundingClientRect();
    const u = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    const v = Math.max(0, Math.min(1, (e.clientY - r.top) / r.height));
    cam.x = u * W16;
    cam.y = v * STUDIO_H;
    clampCam();
  };
  miniCanvas.addEventListener('mousedown', (e) => { e.stopPropagation(); isDraggingMinimap = true; jumpMinimap(e); });
  window.addEventListener('mousemove', (e) => { if (isDraggingMinimap) jumpMinimap(e); });
  window.addEventListener('mouseup', () => { isDraggingMinimap = false; });
}

window.addEventListener('mousemove', (e) => {
  const sp = getMousePos(e);
  const wp = screenToWorld(sp.x, sp.y);
  pointerScreen = sp;
  pointerWorld = wp;
  pointerInside = sp.x >= 0 && sp.x <= viewW && sp.y >= 0 && sp.y <= viewH;

  const az = ((wp.x / W16) * 360 + 360) % 360;
  document.getElementById('sb-az').textContent = azCompassLabel(az);
  document.getElementById('sb-xy').textContent = `${Math.round(wp.x)}, ${Math.round(wp.y + Y_TOP)}`;

  if (isPanning && panStart) {
    cam.x = panStart.cx - (sp.x - panStart.sx) / cam.zoom;
    cam.y = panStart.cy - (sp.y - panStart.sy) / cam.zoom;
    clampCam();
    return;
  }

  if (dragMoveObj) {
    const dx = wp.x - dragMoveObj.startWX;
    const dy = wp.y - dragMoveObj.startWY;
    if (!dragMoveObj.pushed && (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5)) {
      pushUndo();
      dragMoveObj.pushed = true;
    }
    if (dragMoveObj.kind === 'window') {
      const w = project.windows.find((it) => it.id === dragMoveObj.id);
      if (w) {
        if (dragMoveObj.part === 'rotate') {
          const cx = w.x + w.w * 0.5;
          const cy = w.y + w.h * 0.5;
          let ang = (Math.atan2(wp.y - cy, wp.x - cx) * 180) / Math.PI + 90;
          if (ang > 180) ang -= 360;
          if (ang < -180) ang += 360;
          if (e.shiftKey) ang = Math.round(ang / 5) * 5;
          w.angle = Number(Math.max(-45, Math.min(45, ang)).toFixed(1));
          const aSlider = document.getElementById('sin-wa');
          const aLabel = document.getElementById('sv-wa');
          if (aSlider) aSlider.value = w.angle;
          if (aLabel) aLabel.textContent = `${w.angle}°`;
        } else if (dragMoveObj.part && dragMoveObj.part.startsWith('corner-')) {
          const ci = dragMoveObj.cornerIdx;
          if (!e.shiftKey && ci === 2 && !w.corners && !w.skewX && !w.skewY && !w.angle) {
            // Fast rectangular resize when dragging bottom-right corner on a plain rectangle (hold Shift to warp perspective freely!)
            w.w = Math.max(2, Math.round(dragMoveObj.orig.w + dx));
            w.h = Math.max(2, Math.round(dragMoveObj.orig.h + dy));
          } else {
            // Free 4-corner perspective warp (trapezoid / yamuk pencere)!
            const baseC = dragMoveObj.orig.corners.map((c) => [...c]);
            baseC[ci] = [
              Number((baseC[ci][0] + dx).toFixed(1)),
              Number((baseC[ci][1] + dy).toFixed(1)),
            ];
            w.corners = baseC;
          }
        } else {
          w.x = Math.round(dragMoveObj.orig.x + dx);
          w.y = Math.round(dragMoveObj.orig.y + dy);
        }
      }
    } else if (dragMoveObj.kind === 'lamp') {
      const lp = project.streetlamps.find((it) => it.id === dragMoveObj.id);
      if (lp) {
        if (dragMoveObj.part === 'head') {
          lp.headX = Math.round(dragMoveObj.orig.headX + dx);
          lp.headY = Math.round(dragMoveObj.orig.headY + dy);
        } else if (dragMoveObj.part === 'ground') {
          lp.groundX = Math.round(dragMoveObj.orig.groundX + dx);
          lp.groundY = Math.round(dragMoveObj.orig.groundY + dy);
        } else if (dragMoveObj.part && dragMoveObj.part.startsWith('bound-')) {
          if (!lp.bounds) lp.bounds = { ...dragMoveObj.orig.bounds };
          const ob = dragMoveObj.orig.bounds;
          if (dragMoveObj.part === 'bound-left')   lp.bounds.left   = Math.round(Math.max(15, Math.min(1200, ob.left - dx)));
          if (dragMoveObj.part === 'bound-right')  lp.bounds.right  = Math.round(Math.max(15, Math.min(1200, ob.right + dx)));
          if (dragMoveObj.part === 'bound-top')    lp.bounds.top    = Math.round(Math.max(15, Math.min(800, ob.top - dy)));
          if (dragMoveObj.part === 'bound-bottom') lp.bounds.bottom = Math.round(Math.max(15, Math.min(800, ob.bottom + dy)));
        }
      }
    }
    return;
  }

  if (activeStroke) {
    const last = activeStroke.pts[activeStroke.pts.length - 1];
    const nx = Math.round(wp.x), ny = Math.round(wp.y);
    if (Math.hypot(nx - last[0], ny - last[1]) >= Math.max(1.5, (activeStroke.radius || 12) * 0.25)) {
      activeStroke.pts.push([nx, ny]);
      const seg = { ...activeStroke, pts: [last, [nx, ny]] };
      if (activeTool === 'clone') applyCloneStrokeToQuads(seg);
      else applyAlphaStrokeToQuads(seg);
    }
    return;
  }

  if (dragRect) {
    let x1 = wp.x, y1 = wp.y;
    if (e.shiftKey && activeTool === 'window') {
      const side = Math.max(Math.abs(x1 - dragRect.x0), Math.abs(y1 - dragRect.y0));
      x1 = dragRect.x0 + Math.sign(x1 - dragRect.x0 || 1) * side;
      y1 = dragRect.y0 + Math.sign(y1 - dragRect.y0 || 1) * side;
    }
    dragRect.x1 = x1;
    dragRect.y1 = y1;
    return;
  }

  if (dragLamp) {
    // Allow aiming in ANY 360° direction — UPWARD, SIDEWAYS, OR DOWNWARD!
    dragLamp.groundX = wp.x;
    dragLamp.groundY = Math.max(4, Math.min(STUDIO_H - 4, wp.y));
  }
});

window.addEventListener('mouseup', () => {
  if (isPanning) {
    isPanning = false;
    panStart = null;
    canvas.classList.remove('cursor-grabbing');
  }
  if (dragMoveObj) {
    dragMoveObj = null;
    renderSelectionPanel();
  }
  if (activeStroke) {
    activeStroke = null;
    buildMinimapThumb();
    updateStats();
  }
  if (dragRect) {
    const x = Math.round(Math.min(dragRect.x0, dragRect.x1));
    const y = Math.round(Math.min(dragRect.y0, dragRect.y1));
    const w = Math.round(Math.abs(dragRect.x1 - dragRect.x0));
    const h = Math.round(Math.abs(dragRect.y1 - dragRect.y0));
    dragRect = null;
    if (w >= 3 && h >= 3) {
      if (activeTool === 'window') {
        pushUndo();
        const win = {
          id: nextId('win'),
          x, y, w, h,
          angle: Number(params.winAngle.toFixed(1)),
          skewX: Number(params.winSkewX.toFixed(1)),
          skewY: Number(params.winSkewY.toFixed(1)),
          color: params.winColor,
          intensity: params.winIntensity,
          persistence: params.winPersistence,
          mullion: params.winMullion,
        };
        project.windows.push(win);
        selected = { kind: 'window', id: win.id };
        updateStats();
        renderSelectionPanel();
      } else if (activeTool === 'grid') {
        pendingGrid = { rect: { x, y, w, h }, items: [] };
        regeneratePendingGrid();
        renderToolInspector();
      }
    }
  }
  if (dragLamp) {
    pushUndo();
    const lp = {
      id: nextId('lamp'),
      name: `Kullanıcı Lambası #${project.streetlamps.length + 1}`,
      headX: Math.round(dragLamp.headX),
      headY: Math.round(dragLamp.headY),
      groundX: Math.round(dragLamp.groundX),
      groundY: Math.round(dragLamp.groundY),
      lampHeightM: 8.5,
      color: params.lampColor,
      intensity: params.lampIntensity,
      radiusM: params.lampRadiusM,
      conePow: 1.45,
      wallSpill: params.lampWallSpill,
      showHead: params.lampShowHead,
      beamOpacity: params.lampBeamOpacity,
      beamSpread: params.lampBeamSpread,
      beamLength: params.lampBeamLength,
    };
    project.streetlamps.push(lp);
    selected = { kind: 'lamp', id: lp.id };
    dragLamp = null;
    updateStats();
    renderSelectionPanel();
    showToast('3B sokak lambası eklendi!');
  }
});

canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  const sp = getMousePos(e);
  const before = screenToWorld(sp.x, sp.y);
  const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
  cam.zoom *= factor;
  clampCam();
  const after = screenToWorld(sp.x, sp.y);
  cam.x += before.x - after.x;
  cam.y += before.y - after.y;
  clampCam();
  document.getElementById('sb-zoom').textContent = `${Math.round(cam.zoom * 100)}%`;
}, { passive: false });

window.addEventListener('keydown', (e) => {
  if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT')) return;
  if (e.code === 'Space') { isSpaceDown = true; e.preventDefault(); return; }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); doUndo(); return; }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); doRedo(); return; }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); saveProject(); return; }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') { e.preventDefault(); duplicateSelected(); return; }

  if (e.key === 'Enter') {
    if (pendingGrid) commitPendingGrid();
    else if (activePolyPts.length >= 3) commitActivePolygon();
    return;
  }
  if (e.key === 'Escape') {
    activePolyPts = []; pendingGrid = null; dragRect = null; hideFloatingAction(); return;
  }
  if ((e.key === 'Delete' || e.key === 'Backspace') && selected) {
    deleteSelected(); return;
  }

  // 1px / 5px surgical nudging with arrow keys!
  if (selected && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
    e.preventDefault();
    const step = e.shiftKey ? 5 : 1;
    if (e.key === 'ArrowLeft') nudgeSelected(-step, 0);
    if (e.key === 'ArrowRight') nudgeSelected(step, 0);
    if (e.key === 'ArrowUp') nudgeSelected(0, -step);
    if (e.key === 'ArrowDown') nudgeSelected(0, step);
    return;
  }

  // Quick rotate selected window with , and . keys!
  if (selected && selected.kind === 'window' && (e.key === ',' || e.key === '.')) {
    const step = e.shiftKey ? 5 : 1;
    rotateSelectedBy(e.key === ',' ? -step : step);
    return;
  }

  const key = e.key.toLowerCase();
  const viewMap = { '1': 'day', '2': 'magenta', '3': 'evening', '4': 'night', '5': 'mat3d' };
  if (viewMap[key]) { setViewMode(viewMap[key]); return; }
  const toolMap = { v: 'select', e: 'erase', r: 'restore', p: 'poly', c: 'clone', w: 'window', g: 'grid', l: 'lamp', m: 'matpoly' };
  if (toolMap[key]) { setTool(toolMap[key]); return; }
  if (key === '[') { params.brushRadius = Math.max(2, params.brushRadius - 4); renderToolInspector(); }
  if (key === ']') { params.brushRadius = Math.min(120, params.brushRadius + 4); renderToolInspector(); }
});

window.addEventListener('keyup', (e) => {
  if (e.code === 'Space') isSpaceDown = false;
});

// =============================================================================
// INSPECTOR PANELS (WITH ROTATION SLIDERS & NIGHT BRIGHTNESS!)
// =============================================================================
function setViewMode(mode) {
  viewMode = mode;
  document.querySelectorAll('.vbtn').forEach((b) => b.classList.toggle('active', b.dataset.view === mode));
  renderToolInspector();
}

function setTool(tool) {
  activeTool = tool;
  activePolyPts = []; pendingGrid = null; dragRect = null;
  hideFloatingAction();
  document.querySelectorAll('.tbtn').forEach((b) => b.classList.toggle('active', b.dataset.tool === tool));
  canvas.classList.toggle('cursor-cross', tool !== 'select');
  renderToolInspector();
}

function renderToolInspector() {
  const titleEl = document.getElementById('insp-tool-title');
  const bodyEl = document.getElementById('insp-tool-body');
  const titles = {
    select:  'Gezin / Öğe Seç',
    erase:   'Kırpma Sil (Gökyüzü Yap)',
    restore: 'Yapıyı Geri Getir (RAW1)',
    poly:    'Poligon Kırp / Geri Getir',
    clone:   '16K Klon Rötuş Fırçası',
    window:  'Tek Pencere (Dikdörtgen)',
    grid:    'Apartman Pencere Izgarası',
    lamp:    '3B Sokak Lambası Ekle',
    matpoly: '3B Alan Katmanı Çiz',
  };
  titleEl.textContent = titles[activeTool] || activeTool;

  const nightBrightCtrl = (viewMode === 'evening' || viewMode === 'night') ? `
    <div class="ctrl-row">
      <div class="ctrl-label"><span>Gece Zemin Önizleme Aydınlığı</span><span id="v-nb">${Math.round(nightPreviewBright * 100)}%</span></div>
      <input type="range" id="in-nb" min="0.08" max="0.55" step="0.02" value="${nightPreviewBright}">
    </div>` : '';

  if (activeTool === 'select') {
    bodyEl.innerHTML = `
      <div class="hint-box">Pencereye tıklayıp <b>taşıyabilir</b>, <b>4 mavi köşeden herhangi birini</b> çekip perspektif/yamuk şekil verebilir, üst sarı daireden <b>döndürebilir</b>, <b>Ctrl+D</b> ile çoğaltabilirsiniz!</div>
      ${nightBrightCtrl}
      ${viewMode === 'mat3d' ? `
        <div class="ctrl-row">
          <div class="ctrl-label"><span>3B Katman Saydamlığı</span><span id="v-matop">${Math.round(matOverlayOpacity * 100)}%</span></div>
          <input type="range" id="in-matop" min="0.1" max="0.9" step="0.05" value="${matOverlayOpacity}">
        </div>` : ''}
    `;
    const elOp = document.getElementById('in-matop');
    if (elOp) elOp.oninput = () => { matOverlayOpacity = Number(elOp.value); document.getElementById('v-matop').textContent = `${Math.round(matOverlayOpacity * 100)}%`; };
  } else if (activeTool === 'erase' || activeTool === 'restore') {
    bodyEl.innerHTML = `
      <div class="hint-box">${activeTool === 'erase'
        ? 'İstenmeyen gökyüzü/bulut parçalarını <b>16K piksel hassasiyetle</b> siler.'
        : 'Kırpılmış çatıları veya dağları <b>orijinal 16K RAW1 fotoğrafından</b> birebir geri getirir!'}</div>
      <div class="ctrl-row">
        <div class="ctrl-label"><span>Fırça Yarıçapı ([ / ])</span><span id="v-br">${params.brushRadius} px</span></div>
        <input type="range" id="in-br" min="2" max="120" value="${params.brushRadius}">
      </div>
      <div class="ctrl-row">
        <div class="ctrl-label"><span>Kenar Yumuşaklığı</span><span id="v-bs">${params.brushSoftness} px</span></div>
        <input type="range" id="in-bs" min="0" max="16" step="0.5" value="${params.brushSoftness}">
      </div>
    `;
    document.getElementById('in-br').oninput = (e) => { params.brushRadius = Number(e.target.value); document.getElementById('v-br').textContent = `${params.brushRadius} px`; };
    document.getElementById('in-bs').oninput = (e) => { params.brushSoftness = Number(e.target.value); document.getElementById('v-bs').textContent = `${params.brushSoftness} px`; };
  } else if (activeTool === 'poly') {
    bodyEl.innerHTML = `
      <div class="hint-box">Düz çatı ve bina kenarlarına köşe tıklayın, bitirmek için <b>Çift Tık</b> veya <b>Enter</b> basın.</div>
      <div class="ctrl-row">
        <div class="seg-row">
          <button class="seg-btn ${params.polyMode === 'erase' ? 'active' : ''}" data-pm="erase">✂️ Gökyüzü Yap</button>
          <button class="seg-btn ${params.polyMode === 'restore' ? 'active' : ''}" data-pm="restore">🖌️ RAW1 Geri Getir</button>
        </div>
      </div>
    `;
    bodyEl.querySelectorAll('.seg-btn').forEach((b) => { b.onclick = () => { params.polyMode = b.dataset.pm; renderToolInspector(); }; });
  } else if (activeTool === 'clone') {
    bodyEl.innerHTML = `
      <div class="hint-box"><b>Alt + Sol Tık</b> ile temiz dokudan kaynak alın, ardından boyayarak rötuşlayın.</div>
      <div class="ctrl-row">
        <div class="ctrl-label"><span>Klon Yarıçapı</span><span id="v-cr">${params.cloneRadius} px</span></div>
        <input type="range" id="in-cr" min="4" max="100" value="${params.cloneRadius}">
      </div>
      <div class="ctrl-row">
        <div class="ctrl-label"><span>Opaklık</span><span id="v-co">${Math.round(params.cloneOpacity * 100)}%</span></div>
        <input type="range" id="in-co" min="0.1" max="1" step="0.05" value="${params.cloneOpacity}">
      </div>
    `;
    document.getElementById('in-cr').oninput = (e) => { params.cloneRadius = Number(e.target.value); document.getElementById('v-cr').textContent = `${params.cloneRadius} px`; };
    document.getElementById('in-co').oninput = (e) => { params.cloneOpacity = Number(e.target.value); document.getElementById('v-co').textContent = `${Math.round(params.cloneOpacity * 100)}%`; };
  } else if (activeTool === 'window' || activeTool === 'grid') {
    const isGrid = activeTool === 'grid';
    bodyEl.innerHTML = `
      <div class="hint-box">${isGrid
        ? 'Tüm apartmana tek dikdörtgen çizip kat, sütun ve <b>Eğim Açısı</b> ayarlayın -> <b>Enter</b>!'
        : 'Pencere üzerine sürükleyin (<b>Shift</b> = kare). Çizdikten sonra üst sarı tutamaçtan döndürebilirsiniz!'}</div>
      ${nightBrightCtrl}
      ${isGrid ? `
        <div class="ctrl-row">
          <div class="ctrl-label"><span>Kat (Satır)</span><span id="v-gr">${params.gridRows}</span></div>
          <input type="range" id="in-gr" min="1" max="14" value="${params.gridRows}">
        </div>
        <div class="ctrl-row">
          <div class="ctrl-label"><span>Sütun</span><span id="v-gc">${params.gridCols}</span></div>
          <input type="range" id="in-gc" min="1" max="18" value="${params.gridCols}">
        </div>
        <div class="ctrl-row">
          <div class="ctrl-label"><span>Izgara Eğim Açısı</span><span id="v-ga">${params.gridAngle}°</span></div>
          <input type="range" id="in-ga" min="-35" max="35" step="0.5" value="${params.gridAngle}">
        </div>
        <div class="ctrl-row">
          <div class="ctrl-label"><span>Dikey Perspektif (Skew Y)</span><span id="v-gsy">${params.gridSkewY}°</span></div>
          <input type="range" id="in-gsy" min="-35" max="35" step="0.5" value="${params.gridSkewY}">
        </div>
        <div class="ctrl-row">
          <div class="ctrl-label"><span>Yatay Perspektif (Skew X)</span><span id="v-gsx">${params.gridSkewX}°</span></div>
          <input type="range" id="in-gsx" min="-35" max="35" step="0.5" value="${params.gridSkewX}">
        </div>
        <div class="ctrl-row">
          <div class="ctrl-label"><span>Pencere Doluluk Oranı</span><span id="v-gf">${Math.round(params.gridFillRatio * 100)}%</span></div>
          <input type="range" id="in-gf" min="0.25" max="0.82" step="0.03" value="${params.gridFillRatio}">
        </div>
        <div class="ctrl-row">
          <div class="ctrl-label"><span>Yanma Oranı</span><span id="v-gl">${params.gridLitPct}%</span></div>
          <input type="range" id="in-gl" min="15" max="100" step="5" value="${params.gridLitPct}">
        </div>
        <div class="ctrl-row">
          <label class="cb-toggle" style="margin:0;"><input type="checkbox" id="in-gmix" ${params.gridMixColors ? 'checked' : ''}> Doğal Karışık Oda Renkleri</label>
        </div>
      ` : `
        <div class="ctrl-row">
          <div class="ctrl-label"><span>Varsayılan Döndürme Açısı</span><span id="v-wa">${params.winAngle}°</span></div>
          <input type="range" id="in-wa" min="-45" max="45" step="0.5" value="${params.winAngle}">
        </div>
        <div class="ctrl-row">
          <div class="ctrl-label"><span>Dikey Perspektif (Skew Y)</span><span id="v-wsy">${params.winSkewY}°</span></div>
          <input type="range" id="in-wsy" min="-35" max="35" step="0.5" value="${params.winSkewY}">
        </div>
        <div class="ctrl-row">
          <div class="ctrl-label"><span>Yatay Perspektif (Skew X)</span><span id="v-wsx">${params.winSkewX}°</span></div>
          <input type="range" id="in-wsx" min="-35" max="35" step="0.5" value="${params.winSkewX}">
        </div>
      `}
      <div class="ctrl-row">
        <div class="ctrl-label"><span>Işık Rengi</span><span></span></div>
        <div class="swatch-row">
          ${Object.entries(WINDOW_COLOR_CSS).map(([k, v]) => `
            <button class="swatch-btn ${params.winColor === k ? 'active' : ''}" data-wc="${k}">
              <span class="swatch-dot" style="background:${v.hex}"></span>${v.label}
            </button>`).join('')}
        </div>
      </div>
      <div class="ctrl-row">
        <div class="ctrl-label"><span>Parlaklık</span><span id="v-wi">${Math.round(params.winIntensity * 100)}%</span></div>
        <input type="range" id="in-wi" min="0.3" max="1.2" step="0.05" value="${params.winIntensity}">
      </div>
      <div class="ctrl-row">
        <div class="ctrl-label"><span>Gece Kalıcılığı (03:00)</span><span id="v-wp">${Math.round(params.winPersistence * 100)}%</span></div>
        <input type="range" id="in-wp" min="0.3" max="1.0" step="0.05" value="${params.winPersistence}">
      </div>
      <div class="ctrl-row">
        <label class="cb-toggle" style="margin:0;"><input type="checkbox" id="in-wm" ${params.winMullion ? 'checked' : ''}> PVC Pencere Kayıt Çizgisi</label>
      </div>
    `;
    bodyEl.querySelectorAll('[data-wc]').forEach((b) => { b.onclick = () => { params.winColor = b.dataset.wc; renderToolInspector(); regeneratePendingGrid(); }; });
    document.getElementById('in-wi').oninput = (e) => { params.winIntensity = Number(e.target.value); document.getElementById('v-wi').textContent = `${Math.round(params.winIntensity * 100)}%`; regeneratePendingGrid(); };
    document.getElementById('in-wp').oninput = (e) => { params.winPersistence = Number(e.target.value); document.getElementById('v-wp').textContent = `${Math.round(params.winPersistence * 100)}%`; };
    document.getElementById('in-wm').onchange = (e) => { params.winMullion = e.target.checked; regeneratePendingGrid(); };
    if (isGrid) {
      document.getElementById('in-gr').oninput = (e) => { params.gridRows = Number(e.target.value); document.getElementById('v-gr').textContent = params.gridRows; regeneratePendingGrid(); };
      document.getElementById('in-gc').oninput = (e) => { params.gridCols = Number(e.target.value); document.getElementById('v-gc').textContent = params.gridCols; regeneratePendingGrid(); };
      document.getElementById('in-ga').oninput = (e) => { params.gridAngle = Number(e.target.value); document.getElementById('v-ga').textContent = `${params.gridAngle}°`; regeneratePendingGrid(); };
      document.getElementById('in-gsy').oninput = (e) => { params.gridSkewY = Number(e.target.value); document.getElementById('v-gsy').textContent = `${params.gridSkewY}°`; regeneratePendingGrid(); };
      document.getElementById('in-gsx').oninput = (e) => { params.gridSkewX = Number(e.target.value); document.getElementById('v-gsx').textContent = `${params.gridSkewX}°`; regeneratePendingGrid(); };
      document.getElementById('in-gf').oninput = (e) => { params.gridFillRatio = Number(e.target.value); document.getElementById('v-gf').textContent = `${Math.round(params.gridFillRatio * 100)}%`; regeneratePendingGrid(); };
      document.getElementById('in-gl').oninput = (e) => { params.gridLitPct = Number(e.target.value); document.getElementById('v-gl').textContent = `${params.gridLitPct}%`; regeneratePendingGrid(); };
      document.getElementById('in-gmix').onchange = (e) => { params.gridMixColors = e.target.checked; regeneratePendingGrid(); };
    } else {
      document.getElementById('in-wa').oninput = (e) => { params.winAngle = Number(e.target.value); document.getElementById('v-wa').textContent = `${params.winAngle}°`; };
      document.getElementById('in-wsy').oninput = (e) => { params.winSkewY = Number(e.target.value); document.getElementById('v-wsy').textContent = `${params.winSkewY}°`; };
      document.getElementById('in-wsx').oninput = (e) => { params.winSkewX = Number(e.target.value); document.getElementById('v-wsx').textContent = `${params.winSkewX}°`; };
    }
  } else if (activeTool === 'lamp') {
    bodyEl.innerHTML = `
      <div class="hint-box">Direk başlığına tıklayıp sokağa sürükleyin. Bake sırasında <b>gerçek 3B bina gölgeleriyle</b> ışın izlenir!</div>
      ${nightBrightCtrl}
      <div class="ctrl-row">
        <div class="ctrl-label"><span>Lamba Rengi</span><span></span></div>
        <div class="swatch-row">
          ${Object.entries(LAMP_COLOR_CSS).map(([k, v]) => `
            <button class="swatch-btn ${params.lampColor === k ? 'active' : ''}" data-lc="${k}">
              <span class="swatch-dot" style="background:${v.hex}"></span>${v.label}
            </button>`).join('')}
        </div>
      </div>
      <div class="ctrl-row">
        <div class="ctrl-label"><span>Şiddet</span><span id="v-li">${params.lampIntensity}</span></div>
        <input type="range" id="in-li" min="80" max="1600" step="20" value="${params.lampIntensity}">
      </div>
      <div class="ctrl-row">
        <div class="ctrl-label"><span>3B Etki Yarıçapı</span><span id="v-lr">${params.lampRadiusM} m</span></div>
        <input type="range" id="in-lr" min="15" max="200" step="2" value="${params.lampRadiusM}">
      </div>
      <div class="ctrl-row">
        <div class="ctrl-label"><span>Yakın Bina Cephe Yansıması</span><span id="v-lw">${Math.round(params.lampWallSpill * 100)}%</span></div>
        <input type="range" id="in-lw" min="0" max="0.65" step="0.02" value="${params.lampWallSpill}">
      </div>
      <div class="ctrl-row">
        <div class="ctrl-label"><span>Işık Hüzmesi Belirginliği</span><span id="v-lbo">${Math.round(params.lampBeamOpacity * 100)}%</span></div>
        <input type="range" id="in-lbo" min="0" max="0.70" step="0.02" value="${params.lampBeamOpacity}">
      </div>
      <div class="ctrl-row">
        <div class="ctrl-label"><span>Hüzme Genişliği (Açı)</span><span id="v-lbs">${Math.round(params.lampBeamSpread * 100)}%</span></div>
        <input type="range" id="in-lbs" min="0.10" max="0.80" step="0.02" value="${params.lampBeamSpread}">
      </div>
      <div class="ctrl-row">
        <div class="ctrl-label"><span>Hüzme Uzunluğu</span><span id="v-lbl">${Math.round(params.lampBeamLength * 100)}%</span></div>
        <input type="range" id="in-lbl" min="0.35" max="1.80" step="0.05" value="${params.lampBeamLength}">
      </div>
      <div class="ctrl-row">
        <label class="cb-toggle" style="margin:0;"><input type="checkbox" id="in-lh" ${params.lampShowHead ? 'checked' : ''}> Direk Başlık Işığı Görünsün</label>
      </div>
    `;
    bodyEl.querySelectorAll('[data-lc]').forEach((b) => { b.onclick = () => { params.lampColor = b.dataset.lc; renderToolInspector(); }; });
    document.getElementById('in-li').oninput = (e) => { params.lampIntensity = Number(e.target.value); document.getElementById('v-li').textContent = params.lampIntensity; };
    document.getElementById('in-lr').oninput = (e) => { params.lampRadiusM = Number(e.target.value); document.getElementById('v-lr').textContent = `${params.lampRadiusM} m`; };
    document.getElementById('in-lw').oninput = (e) => { params.lampWallSpill = Number(e.target.value); document.getElementById('v-lw').textContent = `${Math.round(params.lampWallSpill * 100)}%`; };
    document.getElementById('in-lbo').oninput = (e) => { params.lampBeamOpacity = Number(e.target.value); document.getElementById('v-lbo').textContent = `${Math.round(params.lampBeamOpacity * 100)}%`; };
    document.getElementById('in-lbs').oninput = (e) => { params.lampBeamSpread = Number(e.target.value); document.getElementById('v-lbs').textContent = `${Math.round(params.lampBeamSpread * 100)}%`; };
    document.getElementById('in-lbl').oninput = (e) => { params.lampBeamLength = Number(e.target.value); document.getElementById('v-lbl').textContent = `${Math.round(params.lampBeamLength * 100)}%`; };
    document.getElementById('in-lh').onchange = (e) => { params.lampShowHead = e.target.checked; };
  } else if (activeTool === 'matpoly') {
    bodyEl.innerHTML = `
      <div class="hint-box">3B motorun hangi bölgenin <b>Bina Duvarı</b>, <b>Çatı</b>, <b>Aydınlatmalı Sokak</b> veya <b>Karanlık Gözlemci Yolu</b> olduğunu bilmesi için poligon çizin.</div>
      <div class="ctrl-row">
        <div class="ctrl-label"><span>Alan Tipi</span><span></span></div>
        <select id="in-matid">
          ${MAT_DEFS.map((m) => `<option value="${m.id}" ${params.matId === m.id ? 'selected' : ''}>${m.name}</option>`).join('')}
        </select>
      </div>
    `;
    document.getElementById('in-matid').onchange = (e) => { params.matId = Number(e.target.value); };
  }

  const elNb = document.getElementById('in-nb');
  if (elNb) elNb.oninput = (e) => { nightPreviewBright = Number(e.target.value); document.getElementById('v-nb').textContent = `${Math.round(nightPreviewBright * 100)}%`; };
}

function renderSelectionPanel() {
  const sec = document.getElementById('insp-selection-panel');
  const body = document.getElementById('insp-selection-body');
  if (!selected) { sec.style.display = 'none'; return; }

  if (selected.kind === 'window') {
    const w = project.windows.find((it) => it.id === selected.id);
    if (!w) { sec.style.display = 'none'; return; }
    sec.style.display = 'block';
    const ang = w.angle || 0;
    const skX = w.skewX || 0;
    const skY = w.skewY || 0;
    body.innerHTML = `
      <div class="ctrl-row"><div class="ctrl-label"><span>Boyut</span><span>${w.w} × ${w.h} px</span></div></div>
      <div class="hint-box" style="margin-bottom:8px;">4 mavi köşeyi ayrı ayrı sürükleyip <b>yamuk/perspektif</b> yapabilirsiniz (sağ-alt köşede yamultmak için <b>Shift + Sürükle</b>).</div>
      <div class="ctrl-row">
        <div class="ctrl-label"><span>Döndürme Açısı (, / .)</span><span id="sv-wa">${ang}°</span></div>
        <input type="range" id="sin-wa" min="-45" max="45" step="0.5" value="${ang}">
      </div>
      <div class="ctrl-row">
        <div class="ctrl-label"><span>Dikey Perspektif (Skew Y)</span><span id="sv-wsy">${skY}°</span></div>
        <input type="range" id="sin-wsy" min="-35" max="35" step="0.5" value="${skY}">
      </div>
      <div class="ctrl-row">
        <div class="ctrl-label"><span>Yatay Perspektif (Skew X)</span><span id="sv-wsx">${skX}°</span></div>
        <input type="range" id="sin-wsx" min="-35" max="35" step="0.5" value="${skX}">
      </div>
      <div class="ctrl-row">
        <div class="seg-row">
          <button class="seg-btn" id="btn-rot-m5">-5°</button>
          <button class="seg-btn" id="btn-rot-0">◻️ Düzelt</button>
          <button class="seg-btn" id="btn-rot-p5">+5°</button>
        </div>
      </div>
      <div class="ctrl-row">
        <div class="swatch-row">
          ${Object.entries(WINDOW_COLOR_CSS).map(([k, v]) => `
            <button class="swatch-btn ${w.color === k ? 'active' : ''}" data-swc="${k}">
              <span class="swatch-dot" style="background:${v.hex}"></span>${v.label}
            </button>`).join('')}
        </div>
      </div>
      <div class="ctrl-row">
        <div class="ctrl-label"><span>Parlaklık</span><span id="sv-wi">${Math.round((w.intensity ?? 0.8) * 100)}%</span></div>
        <input type="range" id="sin-wi" min="0.25" max="1.3" step="0.05" value="${w.intensity ?? 0.8}">
      </div>
      <div class="ctrl-row">
        <div class="ctrl-label"><span>Gece Kalıcılığı</span><span id="sv-wp">${Math.round((w.persistence ?? 0.85) * 100)}%</span></div>
        <input type="range" id="sin-wp" min="0.25" max="1.0" step="0.05" value="${w.persistence ?? 0.85}">
      </div>
      <div class="clear-row">
        <button id="btn-dup-sel" class="mini-accent" style="flex:1;margin:0;">📋 Çoğalt (Ctrl+D)</button>
        <button id="btn-del-sel" class="mini-danger" style="flex:1;">🗑️ Sil (Del)</button>
      </div>
    `;
    document.getElementById('sin-wa').oninput = (e) => { w.angle = Number(e.target.value); setDirty(true); document.getElementById('sv-wa').textContent = `${w.angle}°`; };
    document.getElementById('sin-wsy').oninput = (e) => { w.skewY = Number(e.target.value); setDirty(true); document.getElementById('sv-wsy').textContent = `${w.skewY}°`; };
    document.getElementById('sin-wsx').oninput = (e) => { w.skewX = Number(e.target.value); setDirty(true); document.getElementById('sv-wsx').textContent = `${w.skewX}°`; };
    document.getElementById('btn-rot-m5').onclick = () => rotateSelectedBy(-5);
    document.getElementById('btn-rot-0').onclick = () => { pushUndo(); w.angle = 0; w.skewX = 0; w.skewY = 0; delete w.corners; renderSelectionPanel(); showToast('Pencere düz dikdörtgene sıfırlandı'); };
    document.getElementById('btn-rot-p5').onclick = () => rotateSelectedBy(5);
    body.querySelectorAll('[data-swc]').forEach((b) => { b.onclick = () => { pushUndo(); w.color = b.dataset.swc; renderSelectionPanel(); }; });
    document.getElementById('sin-wi').oninput = (e) => { w.intensity = Number(e.target.value); setDirty(true); document.getElementById('sv-wi').textContent = `${Math.round(w.intensity * 100)}%`; };
    document.getElementById('sin-wp').oninput = (e) => { w.persistence = Number(e.target.value); setDirty(true); document.getElementById('sv-wp').textContent = `${Math.round(w.persistence * 100)}%`; };
    document.getElementById('btn-dup-sel').onclick = duplicateSelected;
    document.getElementById('btn-del-sel').onclick = deleteSelected;
    return;
  }

  if (selected.kind === 'lamp') {
    const lp = project.streetlamps.find((it) => it.id === selected.id);
    if (!lp) { sec.style.display = 'none'; return; }
    sec.style.display = 'block';
    body.innerHTML = `
      <div class="ctrl-row"><div class="ctrl-label"><span>Lamba</span><span>${lp.name || lp.id}</span></div></div>
      <div class="ctrl-row">
        <div class="swatch-row">
          ${Object.entries(LAMP_COLOR_CSS).map(([k, v]) => `
            <button class="swatch-btn ${lp.color === k ? 'active' : ''}" data-slc="${k}">
              <span class="swatch-dot" style="background:${v.hex}"></span>${v.label}
            </button>`).join('')}
        </div>
      </div>
      <div class="ctrl-row">
        <div class="ctrl-label"><span>Şiddet</span><span id="sv-li">${Math.round(lp.intensity)}</span></div>
        <input type="range" id="sin-li" min="60" max="1600" step="20" value="${lp.intensity}">
      </div>
      <div class="ctrl-row">
        <div class="ctrl-label"><span>Etki Yarıçapı</span><span id="sv-lr">${Math.round(lp.radiusM)} m</span></div>
        <input type="range" id="sin-lr" min="14" max="200" step="2" value="${lp.radiusM}">
      </div>
      <div class="ctrl-row">
        <div class="ctrl-label"><span>Bina Cephe Yansıması</span><span id="sv-lw">${Math.round((lp.wallSpill ?? 0.34) * 100)}%</span></div>
        <input type="range" id="sin-lw" min="0" max="0.7" step="0.02" value="${lp.wallSpill ?? 0.34}">
      </div>
      <div class="ctrl-row">
        <div class="ctrl-label"><span>Işık Hüzmesi Belirginliği</span><span id="sv-lbo">${Math.round((lp.beamOpacity ?? 0.20) * 100)}%</span></div>
        <input type="range" id="sin-lbo" min="0" max="0.70" step="0.02" value="${lp.beamOpacity ?? 0.20}">
      </div>
      <div class="ctrl-row">
        <div class="ctrl-label"><span>Hüzme Genişliği (Açı)</span><span id="sv-lbs">${Math.round((lp.beamSpread ?? 0.32) * 100)}%</span></div>
        <input type="range" id="sin-lbs" min="0.10" max="0.80" step="0.02" value="${lp.beamSpread ?? 0.32}">
      </div>
      <div class="ctrl-row">
        <div class="ctrl-label"><span>Hüzme Uzunluğu</span><span id="sv-lbl">${Math.round((lp.beamLength ?? 1.0) * 100)}%</span></div>
        <input type="range" id="sin-lbl" min="0.35" max="1.80" step="0.05" value="${lp.beamLength ?? 1.0}">
      </div>
      <div class="ctrl-row" style="border-top:1px solid rgba(148,163,184,0.18);padding-top:8px;margin-top:6px;">
        <div class="ctrl-label"><span>🧱 Maks Alan Sınırı (Kenarlardan Sürükle)</span><span>${lp.bounds ? 'Aktif' : 'Serbest'}</span></div>
        <div class="seg-row" style="margin-bottom:6px;">
          <button class="seg-btn ${lp.bounds ? 'active' : ''}" id="btn-bnd-on">Sınır Aç</button>
          <button class="seg-btn ${!lp.bounds ? 'active' : ''}" id="btn-bnd-off">Sınırı Kaldır</button>
        </div>
        ${lp.bounds ? `
          <div class="ctrl-label"><span>Sol / Sağ</span><span id="sv-blr">${lp.bounds.left} / ${lp.bounds.right} px</span></div>
          <div style="display:flex;gap:6px;">
            <input type="range" id="sin-bl" min="15" max="900" step="5" value="${lp.bounds.left}" style="flex:1;">
            <input type="range" id="sin-br" min="15" max="900" step="5" value="${lp.bounds.right}" style="flex:1;">
          </div>
          <div class="ctrl-label" style="margin-top:4px;"><span>Üst / Alt</span><span id="sv-btb">${lp.bounds.top} / ${lp.bounds.bottom} px</span></div>
          <div style="display:flex;gap:6px;">
            <input type="range" id="sin-bt" min="15" max="600" step="5" value="${lp.bounds.top}" style="flex:1;">
            <input type="range" id="sin-bb" min="15" max="600" step="5" value="${lp.bounds.bottom}" style="flex:1;">
          </div>
        ` : ''}
      </div>
      <div class="ctrl-row">
        <label class="cb-toggle" style="margin:0;"><input type="checkbox" id="sin-lh" ${lp.showHead !== false ? 'checked' : ''}> Başlık Işığı Görünsün</label>
      </div>
      <div class="clear-row">
        <button id="btn-dup-sel" class="mini-accent" style="flex:1;margin:0;">📋 Çoğalt</button>
        <button id="btn-del-sel" class="mini-danger" style="flex:1;">🗑️ Sil</button>
      </div>
    `;
    body.querySelectorAll('[data-slc]').forEach((b) => { b.onclick = () => { pushUndo(); lp.color = b.dataset.slc; renderSelectionPanel(); }; });
    document.getElementById('sin-li').oninput = (e) => { lp.intensity = Number(e.target.value); setDirty(true); document.getElementById('sv-li').textContent = lp.intensity; };
    document.getElementById('sin-lr').oninput = (e) => { lp.radiusM = Number(e.target.value); setDirty(true); document.getElementById('sv-lr').textContent = `${lp.radiusM} m`; };
    document.getElementById('sin-lw').oninput = (e) => { lp.wallSpill = Number(e.target.value); setDirty(true); document.getElementById('sv-lw').textContent = `${Math.round(lp.wallSpill * 100)}%`; };
    document.getElementById('sin-lbo').oninput = (e) => { lp.beamOpacity = Number(e.target.value); setDirty(true); document.getElementById('sv-lbo').textContent = `${Math.round(lp.beamOpacity * 100)}%`; };
    document.getElementById('sin-lbs').oninput = (e) => { lp.beamSpread = Number(e.target.value); setDirty(true); document.getElementById('sv-lbs').textContent = `${Math.round(lp.beamSpread * 100)}%`; };
    document.getElementById('sin-lbl').oninput = (e) => { lp.beamLength = Number(e.target.value); setDirty(true); document.getElementById('sv-lbl').textContent = `${Math.round(lp.beamLength * 100)}%`; };
    document.getElementById('btn-bnd-on').onclick = () => { if (!lp.bounds) { pushUndo(); lp.bounds = getDefaultLampBounds(lp); renderSelectionPanel(); } };
    document.getElementById('btn-bnd-off').onclick = () => { if (lp.bounds) { pushUndo(); delete lp.bounds; renderSelectionPanel(); } };
    if (lp.bounds) {
      document.getElementById('sin-bl').oninput = (e) => { lp.bounds.left = Number(e.target.value); setDirty(true); document.getElementById('sv-blr').textContent = `${lp.bounds.left} / ${lp.bounds.right} px`; };
      document.getElementById('sin-br').oninput = (e) => { lp.bounds.right = Number(e.target.value); setDirty(true); document.getElementById('sv-blr').textContent = `${lp.bounds.left} / ${lp.bounds.right} px`; };
      document.getElementById('sin-bt').oninput = (e) => { lp.bounds.top = Number(e.target.value); setDirty(true); document.getElementById('sv-btb').textContent = `${lp.bounds.top} / ${lp.bounds.bottom} px`; };
      document.getElementById('sin-bb').oninput = (e) => { lp.bounds.bottom = Number(e.target.value); setDirty(true); document.getElementById('sv-btb').textContent = `${lp.bounds.top} / ${lp.bounds.bottom} px`; };
    }
    document.getElementById('sin-lh').onchange = (e) => { lp.showHead = e.target.checked; setDirty(true); };
    document.getElementById('btn-dup-sel').onclick = duplicateSelected;
    document.getElementById('btn-del-sel').onclick = deleteSelected;
  }
}

// =============================================================================
// SERVER SAVE & NATIVE 16K BAKE
// =============================================================================
async function saveProject(silent = false) {
  const resp = await fetch('/api/studio/save', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(project),
  });
  const data = await resp.json();
  if (data.ok) setDirty(false);
  if (!silent) showToast(data.ok ? 'Proje kaydedildi (studio/project.json)' : `Kayıt hatası: ${data.error}`);
  return data.ok;
}

let bakePollTimer = null;
async function triggerBake(mode) {
  const btnFast = document.getElementById('btn-bake-fast');
  const btnFull = document.getElementById('btn-bake-full');
  const pill = document.getElementById('bake-status-pill');
  const logEl = document.getElementById('bake-log');

  btnFast.disabled = true;
  btnFull.disabled = true;
  pill.className = 'bake-pill running';
  pill.textContent = mode === 'full3d' ? 'Tam 3B Bake Çalışıyor...' : '16K Bake Çalışıyor...';

  try {
    const resp = await fetch('/api/studio/bake', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode, project }),
    });
    const res = await resp.json();
    if (!res.ok) throw new Error(res.error || 'Başlatılamadı');
    setDirty(false);

    clearInterval(bakePollTimer);
    bakePollTimer = setInterval(async () => {
      const st = await (await fetch('/api/studio/bake-status')).json();
      if (st.logs && st.logs.length) {
        logEl.textContent = st.logs.slice(-24).join('\n');
        logEl.scrollTop = logEl.scrollHeight;
      }
      if (st.status === 'done') {
        clearInterval(bakePollTimer);
        btnFast.disabled = false;
        btnFull.disabled = false;
        pill.className = 'bake-pill done';
        pill.textContent = '✓ Projeye Uygulandı!';
        try {
          const awResp = await fetch(`/api/studio/auto-windows?t=${Date.now()}`);
          if (awResp.ok) autoWindows = await awResp.json();
          const alResp = await fetch(`/api/studio/auto-lamps?t=${Date.now()}`);
          if (alResp.ok) autoLamps = await alResp.json();
          updateStats();
        } catch {}
        showToast('16K Bake tamamlandı! "Teleskopta Gör" ile sonucu görebilirsiniz.', 4500);
      } else if (st.status === 'error') {
        clearInterval(bakePollTimer);
        btnFast.disabled = false;
        btnFull.disabled = false;
        pill.className = 'bake-pill error';
        pill.textContent = '✕ Hata Oluştu';
        showToast(`Bake hatası: ${st.error}`, 4500);
      }
    }, 800);
  } catch (err) {
    btnFast.disabled = false;
    btnFull.disabled = false;
    pill.className = 'bake-pill error';
    pill.textContent = '✕ Hata';
    logEl.textContent = err.message;
  }
}

// =============================================================================
// WIRE UI CONTROLS
// =============================================================================
document.querySelectorAll('.vbtn').forEach((b) => { b.onclick = () => setViewMode(b.dataset.view); });
document.querySelectorAll('.tbtn').forEach((b) => { b.onclick = () => setTool(b.dataset.tool); });
document.querySelectorAll('.jump-btn').forEach((b) => {
  b.onclick = () => {
    cam.x = (Number(b.dataset.az) / 360) * W16;
    cam.y = 480;
    cam.zoom = Math.max(0.75, cam.zoom);
    clampCam();
    document.getElementById('sb-zoom').textContent = `${Math.round(cam.zoom * 100)}%`;
  };
});

document.getElementById('chk-show-guides').onchange = (e) => { showGuides = e.target.checked; };
document.getElementById('chk-auto-windows').onchange = (e) => { pushUndo(); project.includeAutoWindows = e.target.checked; updateStats(); };
document.getElementById('chk-auto-streets').onchange = (e) => { pushUndo(); project.includeAutoStreets = e.target.checked; updateStats(); };
const chkPal = document.getElementById('chk-auto-palandoken');
if (chkPal) chkPal.onchange = (e) => { pushUndo(); project.includePalandokenAutoLamps = e.target.checked; updateStats(); };

document.getElementById('btn-import-autowin').onclick = () => {
  if (!autoWindows.length) return showToast('İçe aktarılacak otomatik pencere bulunamadı');
  if (!confirm(`${autoWindows.length} otomatik pencere düzenlenebilir/perspektif/silinebilir pencerelere dönüştürülsün mü? (Otomatik katman kapatılır)`)) return;
  pushUndo();
  const imported = autoWindows.map((w) => ({ ...w, id: nextId('win'), angle: w.angle || 0, skewX: 0, skewY: 0 }));
  project.windows.push(...imported);
  project.includeAutoWindows = false;
  syncTogglesFromProject();
  updateStats();
  showToast(`${imported.length} pencere düzenlenebilir olarak aktarıldı!`);
};

document.getElementById('btn-import-autolamp').onclick = () => {
  const activeAuto = autoLamps.filter((l) =>
    (l.source === 'palandoken' ? project.includePalandokenAutoLamps !== false : project.includeAutoStreets)
  );
  if (!activeAuto.length) return showToast('İçe aktarılacak otomatik sokak lambası bulunamadı');
  if (!confirm(`${activeAuto.length} otomatik OSM/Palandöken sokak lambası düzenlenebilir/silinebilir lambalara dönüştürülsün mü? (Otomatik OSM/Palandöken katmanı kapatılır)`)) return;
  pushUndo();
  const imported = activeAuto.map((l) => ({ ...l, id: nextId('lamp') }));
  project.streetlamps.push(...imported);
  project.includeAutoStreets = false;
  project.includePalandokenAutoLamps = false;
  syncTogglesFromProject();
  updateStats();
  showToast(`${imported.length} otomatik sokak lambası düzenlenebilir olarak aktarıldı!`);
};

document.getElementById('btn-undo').onclick = doUndo;
document.getElementById('btn-redo').onclick = doRedo;
document.getElementById('btn-save').onclick = () => saveProject(false);
document.getElementById('btn-bake-fast').onclick = () => triggerBake('fast');
document.getElementById('btn-bake-full').onclick = () => triggerBake('full3d');

document.getElementById('btn-float-commit').onclick = () => { if (pendingGrid) commitPendingGrid(); else commitActivePolygon(); };
document.getElementById('btn-float-cancel').onclick = () => { pendingGrid = null; activePolyPts = []; hideFloatingAction(); };

document.getElementById('btn-clear-windows').onclick = () => {
  if (!confirm('Kendi eklediğiniz tüm pencereler silinsin mi?')) return;
  pushUndo(); project.windows = []; selected = null; updateStats(); renderSelectionPanel();
};
document.getElementById('btn-clear-lamps').onclick = () => {
  if (!confirm('Tüm sokak lambaları silinsin mi?')) return;
  pushUndo(); project.streetlamps = []; selected = null; updateStats(); renderSelectionPanel();
};
document.getElementById('btn-clear-alpha').onclick = () => {
  if (!confirm('Tüm kırpma ve klon düzenlemeleri sıfırlansın mı?')) return;
  pushUndo(); project.alphaStrokes = []; project.cloneStrokes = []; rebuildAllEditQuads(); updateStats();
};

function handleResize() {
  viewW = wrapEl.clientWidth;
  viewH = wrapEl.clientHeight;
  dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.floor(viewW * dpr);
  canvas.height = Math.floor(viewH * dpr);
}
window.addEventListener('resize', handleResize);
handleResize();
renderToolInspector();
requestAnimationFrame(renderFrame);
initStudio();
