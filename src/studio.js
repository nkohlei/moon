/**
 * ERZURUM 16K DIGITAL TWIN STUDIO — Interactive Native 16K Cutout, Clone,
 * Rectangular Window, Apartment Grid, 3D Streetlamp & 3D Material Editor!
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
  { id: 2, name: 'Bina Duvarı',         color: 'rgba(48, 215, 245, 0.55)',  hex: '#30d7f5' },
  { id: 3, name: 'Çatı',                color: 'rgba(235, 72, 62, 0.55)',   hex: '#eb483e' },
  { id: 1, name: 'Aydınlatmalı Sokak',  color: 'rgba(250, 200, 40, 0.55)',  hex: '#fac828' },
  { id: 0, name: 'Karanlık Gözlemci Yolu', color: 'rgba(75, 80, 96, 0.65)', hex: '#4b5060' },
  { id: 4, name: 'Bahçe / Ağaç / Tarla', color: 'rgba(85, 155, 75, 0.50)',  hex: '#559b4b' },
  { id: 5, name: 'Palandöken Dağı',     color: 'rgba(155, 105, 210, 0.50)', hex: '#9b69d2' },
];

// =============================================================================
// APPLICATION STATE
// =============================================================================
const canvas = document.getElementById('studio-canvas');
const ctx = canvas.getContext('2d');
const wrapEl = document.getElementById('viewport-wrap');

let viewW = 1200;
let viewH = 700;
let dpr = Math.min(window.devicePixelRatio || 1, 2);

// Camera in native 16K pixel space (x in [0..16384], y in [0..1200])
const cam = {
  x: 13800, // Start right around NW Apartments & Dispatch Hut (~303°)
  y: 520,
  zoom: 0.65,
};

let viewMode = 'day'; // day | magenta | evening | night | mat3d
let activeTool = 'select'; // select | erase | restore | poly | clone | window | grid | lamp | matpoly
let showGuides = true;
let matOverlayOpacity = 0.58;

// Native 16K offscreen canvases (4 quadrants of 4096x1200!)
const baseQuads = [null, null, null, null]; // pristine bus-removed base Image
const rawQuads  = [null, null, null, null]; // pristine uncropped RAW1 Image
const editQuads = [null, null, null, null]; // live composited 16K canvas with user alpha/clone strokes
const editCtxs  = [null, null, null, null];
let matPreviewImg = null;
let assetsLoaded = false;

// Editable Project JSON (persisted to studio/project.json)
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

// Undo / Redo Stacks (snapshot JSON strings — instant & bulletproof!)
const undoStack = [];
const redoStack = [];
const MAX_HISTORY = 45;

// Tool Parameters
const params = {
  brushRadius: 18,
  brushSoftness: 2,
  polyMode: 'erase', // erase | restore
  cloneRadius: 24,
  cloneSoftness: 8,
  cloneOpacity: 1.0,
  cloneSrc: null, // { x, y }
  winColor: 'warm_led',
  winIntensity: 0.80,
  winPersistence: 0.85,
  winMullion: true,
  gridRows: 5,
  gridCols: 4,
  gridFillRatio: 0.52,
  gridLitPct: 68,
  gridMixColors: true,
  lampColor: 'sodium',
  lampIntensity: 340,
  lampRadiusM: 52,
  lampWallSpill: 0.34,
  lampShowHead: true,
  matId: 2,
};

// Interactive transient gesture state
let isSpaceDown = false;
let isPanning = false;
let panStart = null;
let pointerWorld = { x: 0, y: 0 };
let pointerScreen = { x: 0, y: 0 };
let pointerInside = false;

let activeStroke = null;
let activePolyPts = [];
let dragRect = null; // { x0, y0, x1, y1 } for window / grid
let pendingGrid = null; // { rect, items: [...] }
let dragLamp = null; // { headX, headY, groundX, groundY }

// Selection state
let selected = null; // { kind: 'window' | 'lamp', id: string }
let dragMoveObj = null; // { kind, id, part, startWX, startWY, orig }

let uidCounter = Date.now();
const nextId = (p) => `${p}_${(++uidCounter).toString(36)}`;

// =============================================================================
// HELPERS: COORDINATES & COMPASS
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
  updateStats();
  renderSelectionPanel();
  showToast('Yinelendi');
}

function updateStats() {
  document.getElementById('st-win').textContent = project.windows.length;
  document.getElementById('st-lamp').textContent = project.streetlamps.length;
  document.getElementById('st-alpha').textContent = project.alphaStrokes.length;
  document.getElementById('st-clone').textContent = project.cloneStrokes.length;
}

function syncTogglesFromProject() {
  document.getElementById('chk-auto-windows').checked = Boolean(project.includeAutoWindows);
  document.getElementById('chk-auto-streets').checked = Boolean(project.includeAutoStreets);
}

// =============================================================================
// NATIVE 16K QUADRANT COMPOSITING (Live Alpha Erase, RAW1 Restore & Clone Stamp!)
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
      // RESTORE directly from uncropped 16K RAW1!
      // Clip to brush/polygon path and draw pristine rawQuads[q] directly onto editQuads[q]!
      c.filter = 'none';
      c.globalCompositeOperation = 'source-over';
      if (isPoly) {
        tracePath();
        c.clip();
        c.drawImage(rawQuads[q], 0, 0);
      } else {
        // Draw circular/stroked raw1 stamps along path
        const drawStamp = (cx, cy) => {
          c.save();
          c.beginPath();
          c.arc(cx - qx0, cy, r, 0, Math.PI * 2);
          c.clip();
          c.drawImage(rawQuads[q], 0, 0);
          c.restore();
        };
        if (pts.length === 1) {
          drawStamp(pts[0][0], pts[0][1]);
        } else {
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

  // Snapshot affected source strip from current editQuads for crisp cloning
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

  if (pts.length === 1) {
    stamp(pts[0][0], pts[0][1]);
  } else {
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

function rebuildAllEditQuads() {
  if (!assetsLoaded) return;
  for (let q = 0; q < 4; q++) {
    const c = editCtxs[q];
    c.clearRect(0, 0, TILE_W, STUDIO_H);
    c.drawImage(baseQuads[q], 0, 0);
  }
  for (const st of project.alphaStrokes) applyAlphaStrokeToQuads(st);
  for (const st of project.cloneStrokes) applyCloneStrokeToQuads(st);
}

// =============================================================================
// LOAD STUDIO ASSETS & PROJECT STATE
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
    // 1. Fetch studio/project.json — if not prepared yet, trigger --prepare automatically!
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

    // 2. Load 4 native 16K base quads + 4 uncropped RAW1 quads + 3D MatID overlay!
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
    showToast('Erzurum 16K Stüdyo hazır! 🚀', 2600);
  } catch (err) {
    titleEl.textContent = 'Stüdyo Başlatılamadı';
    subEl.textContent = err.message;
  }
}

// =============================================================================
// REAL-TIME 60 FPS VIEWPORT RENDERER
// =============================================================================
function drawGridWindows(list, lateNight) {
  for (const w of list) {
    if (lateNight && (w.persistence ?? 0.85) < 0.62) continue;
    const cDef = WINDOW_COLOR_CSS[w.color] || WINDOW_COLOR_CSS.warm_led;
    const [r, g, b] = cDef.rgb;
    const inten = Math.min(1.0, (w.intensity ?? 0.8) * 1.15);
    const p0 = worldToScreen(w.x, w.y);
    const pw = w.w * cam.zoom;
    const ph = w.h * cam.zoom;
    if (p0.x + pw < -10 || p0.x > viewW + 10 || p0.y + ph < -10 || p0.y > viewH + 10) continue;

    // Warm subtle outer glow in evening/night views
    if (viewMode === 'evening' || viewMode === 'night') {
      ctx.save();
      ctx.shadowColor = `rgba(${r}, ${g}, ${b}, ${0.65 * inten})`;
      ctx.shadowBlur = Math.max(4, Math.min(18, pw * 0.6));
      ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${Math.min(1, 0.94 * inten)})`;
      ctx.fillRect(p0.x, p0.y, Math.max(1.5, pw), Math.max(1.5, ph));
      ctx.restore();
      if (w.mullion && pw >= 9 && ph >= 10) {
        ctx.fillStyle = 'rgba(20, 16, 12, 0.65)';
        ctx.fillRect(p0.x + pw * 0.5 - 0.6, p0.y, 1.2, ph);
      }
    } else if (showGuides) {
      ctx.fillStyle = `rgba(${r}, ${g}, ${b}, 0.42)`;
      ctx.fillRect(p0.x, p0.y, Math.max(2, pw), Math.max(2, ph));
      ctx.strokeStyle = cDef.hex;
      ctx.lineWidth = 1.2;
      ctx.strokeRect(p0.x, p0.y, Math.max(2, pw), Math.max(2, ph));
    }
  }
}

function drawStreetlamps() {
  const isNight = viewMode === 'evening' || viewMode === 'night';
  for (const lp of project.streetlamps) {
    const cDef = LAMP_COLOR_CSS[lp.color] || LAMP_COLOR_CSS.sodium;
    const [r, g, b] = cDef.rgb;
    const hp = worldToScreen(lp.headX, lp.headY);
    const gp = worldToScreen(lp.groundX, lp.groundY);
    if (Math.max(hp.x, gp.x) < -240 || Math.min(hp.x, gp.x) > viewW + 240) continue;

    if (isNight) {
      // Live preview of warm street pool + lower-wall glow!
      const radPx = Math.max(24, (lp.radiusM || 50) * 1.65 * cam.zoom);
      const spillAlpha = Math.min(0.75, ((lp.intensity || 300) / 520) * 0.52);
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.translate(gp.x, gp.y);
      ctx.scale(1.6, 0.55);
      const gr = ctx.createRadialGradient(0, 0, 0, 0, 0, radPx);
      gr.addColorStop(0.0, `rgba(${r}, ${g}, ${b}, ${spillAlpha})`);
      gr.addColorStop(0.42, `rgba(${r}, ${g}, ${b}, ${spillAlpha * 0.36})`);
      gr.addColorStop(1.0, 'rgba(0,0,0,0)');
      ctx.fillStyle = gr;
      ctx.beginPath();
      ctx.arc(0, 0, radPx, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // Subtle upward wall bounce preview
      if ((lp.wallSpill ?? 0.34) > 0.04) {
        const wr = radPx * 0.65;
        const wa = spillAlpha * Math.min(1, (lp.wallSpill ?? 0.34) * 1.3) * 0.45;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const wg = ctx.createRadialGradient(gp.x, gp.y - wr * 0.35, 0, gp.x, gp.y - wr * 0.35, wr);
        wg.addColorStop(0.0, `rgba(${r}, ${g}, ${b}, ${wa})`);
        wg.addColorStop(1.0, 'rgba(0,0,0,0)');
        ctx.fillStyle = wg;
        ctx.beginPath();
        ctx.arc(gp.x, gp.y - wr * 0.35, wr, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // Crisp lamp head
      if (lp.showHead !== false) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const hr = Math.max(2.5, Math.min(14, 5.5 * cam.zoom));
        const hg = ctx.createRadialGradient(hp.x, hp.y, 0, hp.x, hp.y, hr * 2.8);
        hg.addColorStop(0.0, '#fff');
        hg.addColorStop(0.32, `rgba(${r}, ${g}, ${b}, 0.92)`);
        hg.addColorStop(1.0, 'rgba(0,0,0,0)');
        ctx.fillStyle = hg;
        ctx.beginPath();
        ctx.arc(hp.x, hp.y, hr * 2.8, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }

    if (showGuides) {
      const isSel = selected && selected.kind === 'lamp' && selected.id === lp.id;
      ctx.save();
      ctx.strokeStyle = isSel ? '#38bdf8' : 'rgba(251, 191, 36, 0.72)';
      ctx.lineWidth = isSel ? 2.0 : 1.1;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(hp.x, hp.y);
      ctx.lineTo(gp.x, gp.y);
      ctx.stroke();
      ctx.setLineDash([]);

      // Head marker
      ctx.fillStyle = lp.showHead !== false ? cDef.hex : '#64748b';
      ctx.beginPath();
      ctx.arc(hp.x, hp.y, isSel ? 6 : 4.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = isSel ? '#fff' : '#0b0d12';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      // Ground target diamond
      ctx.fillStyle = isSel ? '#38bdf8' : '#fbbf24';
      ctx.beginPath();
      ctx.moveTo(gp.x, gp.y - 4.5);
      ctx.lineTo(gp.x + 4.5, gp.y);
      ctx.lineTo(gp.x, gp.y + 4.5);
      ctx.lineTo(gp.x - 4.5, gp.y);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
  }
}

function renderFrame() {
  requestAnimationFrame(renderFrame);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  // 1. Sky / Backdrop by View Mode
  if (viewMode === 'magenta') {
    ctx.fillStyle = '#dc3cb4';
    ctx.fillRect(0, 0, viewW, viewH);
  } else if (viewMode === 'evening') {
    const g = ctx.createLinearGradient(0, 0, 0, viewH);
    g.addColorStop(0, '#070b14');
    g.addColorStop(0.55, '#101829');
    g.addColorStop(1, '#090c12');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, viewW, viewH);
  } else if (viewMode === 'night') {
    const g = ctx.createLinearGradient(0, 0, 0, viewH);
    g.addColorStop(0, '#04070d');
    g.addColorStop(0.55, '#090f1d');
    g.addColorStop(1, '#05070b');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, viewW, viewH);
  } else {
    const g = ctx.createLinearGradient(0, 0, 0, viewH);
    g.addColorStop(0, '#2a62b8');
    g.addColorStop(0.52, '#6ca4dc');
    g.addColorStop(1, '#11151d');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, viewW, viewH);
  }

  if (!assetsLoaded) return;

  // 2. Draw visible 16K edited quadrants cleanly (native 1:1 sharpness!)
  ctx.save();
  ctx.imageSmoothingEnabled = cam.zoom < 2.2;
  if (viewMode === 'evening') ctx.filter = 'brightness(0.16) saturate(0.62) contrast(1.06)';
  else if (viewMode === 'night') ctx.filter = 'brightness(0.11) saturate(0.52) contrast(1.08)';

  for (let q = 0; q < 4; q++) {
    const p0 = worldToScreen(q * TILE_W, 0);
    const dw = TILE_W * cam.zoom;
    const dh = STUDIO_H * cam.zoom;
    if (p0.x + dw < 0 || p0.x > viewW || p0.y + dh < 0 || p0.y > viewH) continue;
    ctx.drawImage(editQuads[q], p0.x, p0.y, dw, dh);
  }
  ctx.restore();

  // 3. 3B Material ID Overlay (in mat3d view OR when matpoly tool is active!)
  if ((viewMode === 'mat3d' || activeTool === 'matpoly') && matPreviewImg) {
    const p0 = worldToScreen(0, 0);
    ctx.save();
    ctx.globalAlpha = viewMode === 'mat3d' ? matOverlayOpacity : 0.42;
    ctx.drawImage(matPreviewImg, p0.x, p0.y, W16 * cam.zoom, STUDIO_H * cam.zoom);
    ctx.restore();

    // User-drawn MatID polygons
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
      ctx.fillStyle = def.color;
      ctx.fill();
      ctx.strokeStyle = def.hex;
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.restore();
    }
  }

  // 4. Streetlamps (pools + lamp heads + guides)
  drawStreetlamps();

  // 5. User Rectangular Windows (+ Pending Grid Preview!)
  drawGridWindows(project.windows, viewMode === 'night');
  if (pendingGrid && pendingGrid.items.length) {
    drawGridWindows(pendingGrid.items, false);
    const pr0 = worldToScreen(pendingGrid.rect.x, pendingGrid.rect.y);
    ctx.save();
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 1.6;
    ctx.setLineDash([6, 4]);
    ctx.strokeRect(pr0.x, pr0.y, pendingGrid.rect.w * cam.zoom, pendingGrid.rect.h * cam.zoom);
    ctx.restore();
  }

  // 6. Selected Window Highlight + Resize Handle
  if (selected && selected.kind === 'window') {
    const w = project.windows.find((it) => it.id === selected.id);
    if (w) {
      const p0 = worldToScreen(w.x, w.y);
      const pw = w.w * cam.zoom;
      const ph = w.h * cam.zoom;
      ctx.save();
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 2;
      ctx.strokeRect(p0.x - 1, p0.y - 1, pw + 2, ph + 2);
      ctx.fillStyle = '#38bdf8';
      ctx.fillRect(p0.x + pw - 4, p0.y + ph - 4, 8, 8);
      ctx.restore();
    }
  }

  // 7. Live Drag Rect (Window / Grid creation)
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

  // 8. Live Drag Lamp
  if (dragLamp) {
    const hp = worldToScreen(dragLamp.headX, dragLamp.headY);
    const gp = worldToScreen(dragLamp.groundX, dragLamp.groundY);
    ctx.save();
    ctx.strokeStyle = '#fbbf24';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(hp.x, hp.y);
    ctx.lineTo(gp.x, gp.y);
    ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.beginPath(); ctx.arc(hp.x, hp.y, 5, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#fbbf24';
    ctx.beginPath(); ctx.arc(gp.x, gp.y, 4, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }

  // 9. Active Polygon Path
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
    ctx.lineWidth = 2;
    ctx.stroke();
    for (const [px, py] of activePolyPts) {
      const sp = worldToScreen(px, py);
      ctx.fillStyle = '#fff';
      ctx.beginPath(); ctx.arc(sp.x, sp.y, 3.8, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
  }

  // 10. Clone Source Crosshair & Brush Ring Cursor
  if (activeTool === 'clone' && params.cloneSrc) {
    const sp = worldToScreen(params.cloneSrc.x, params.cloneSrc.y);
    ctx.save();
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 1.6;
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
    ctx.beginPath();
    ctx.arc(pointerScreen.x, pointerScreen.y, Math.max(2, r), 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // 11. Subtle Top Compass Ruler
  ctx.save();
  ctx.fillStyle = 'rgba(11, 13, 18, 0.72)';
  ctx.fillRect(0, 0, viewW, 20);
  ctx.font = '600 10px Segoe UI, sans-serif';
  ctx.fillStyle = '#94a3b8';
  const stepDeg = cam.zoom > 1.2 ? 2 : cam.zoom > 0.45 ? 5 : 15;
  const azStart = Math.floor((screenToWorld(0, 0).x / W16) * 360 / stepDeg) * stepDeg;
  const azEnd = Math.ceil((screenToWorld(viewW, 0).x / W16) * 360 / stepDeg) * stepDeg;
  for (let a = azStart; a <= azEnd; a += stepDeg) {
    const sx = worldToScreen((a / 360) * W16, 0).x;
    if (sx < 0 || sx > viewW) continue;
    ctx.fillStyle = '#475569';
    ctx.fillRect(sx, 13, 1, 7);
    const wrapA = ((a % 360) + 360) % 360;
    ctx.fillStyle = wrapA % 90 === 0 ? '#38bdf8' : '#94a3b8';
    ctx.fillText(`${wrapA}°`, sx + 3, 12);
  }
  ctx.restore();
}

// =============================================================================
// GRID GENERATOR (Apartment Multi-Floor Window Grid!)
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
  const padX = (cellW - winW) * 0.5;
  const padY = (cellH - winH) * 0.5;

  const items = [];
  const mixPalette = ['tungsten', 'warm_led', 'warm_led', 'soft_white', 'tungsten', 'tv_cool'];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (Math.random() > litProb) continue;
      const colKey = params.gridMixColors
        ? mixPalette[Math.floor(Math.random() * mixPalette.length)]
        : params.winColor;
      items.push({
        id: nextId('win'),
        x: Math.round(x + c * cellW + padX),
        y: Math.round(y + r * cellH + padY),
        w: Math.round(winW),
        h: Math.round(winH),
        color: colKey,
        intensity: Number((params.winIntensity * (0.78 + Math.random() * 0.36)).toFixed(2)),
        persistence: Number((0.35 + Math.random() * 0.65).toFixed(2)),
        mullion: params.winMullion,
      });
    }
  }
  pendingGrid.items = items;
  showFloatingAction(`Izgara Önizleme: ${items.length} pencere (${rows}×${cols})`);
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
// HIT TESTING FOR SELECT / MOVE / RESIZE
// =============================================================================
function hitTest(wx, wy) {
  const tol = 10 / cam.zoom;
  // 1. Check selected window resize handle first
  if (selected && selected.kind === 'window') {
    const w = project.windows.find((it) => it.id === selected.id);
    if (w && Math.abs(wx - (w.x + w.w)) <= tol && Math.abs(wy - (w.y + w.h)) <= tol) {
      return { kind: 'window', id: w.id, part: 'resize' };
    }
  }
  // 2. Check streetlamps (head or ground target)
  for (let i = project.streetlamps.length - 1; i >= 0; i--) {
    const lp = project.streetlamps[i];
    if (Math.hypot(wx - lp.headX, wy - lp.headY) <= tol) {
      return { kind: 'lamp', id: lp.id, part: 'head' };
    }
    if (Math.hypot(wx - lp.groundX, wy - lp.groundY) <= tol) {
      return { kind: 'lamp', id: lp.id, part: 'ground' };
    }
  }
  // 3. Check windows
  for (let i = project.windows.length - 1; i >= 0; i--) {
    const w = project.windows[i];
    if (wx >= w.x - tol * 0.4 && wx <= w.x + w.w + tol * 0.4 && wy >= w.y - tol * 0.4 && wy <= w.y + w.h + tol * 0.4) {
      return { kind: 'window', id: w.id, part: 'body' };
    }
  }
  return null;
}

// =============================================================================
// POINTER & KEYBOARD HANDLERS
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

  // Pan on Middle/Right click OR Space+Left OR Select-empty-space
  if (e.button === 1 || e.button === 2 || isSpaceDown) {
    isPanning = true;
    panStart = { sx: sp.x, sy: sp.y, cx: cam.x, cy: cam.y };
    canvas.classList.add('cursor-grabbing');
    return;
  }
  if (e.button !== 0) return;

  if (activeTool === 'select') {
    const hit = hitTest(wp.x, wp.y);
    if (hit) {
      selected = { kind: hit.kind, id: hit.id };
      const obj = hit.kind === 'window'
        ? project.windows.find((w) => w.id === hit.id)
        : project.streetlamps.find((l) => l.id === hit.id);
      dragMoveObj = { kind: hit.kind, id: hit.id, part: hit.part, startWX: wp.x, startWY: wp.y, orig: { ...obj }, pushed: false };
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
    const ox = params.cloneSrc.x - wp.x;
    const oy = params.cloneSrc.y - wp.y;
    activeStroke = {
      offsetX: Math.round(ox),
      offsetY: Math.round(oy),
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
    // Close if clicking close to first vertex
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
    return;
  }
});

canvas.addEventListener('dblclick', () => {
  if ((activeTool === 'poly' || activeTool === 'matpoly') && activePolyPts.length >= 3) {
    commitActivePolygon();
  }
});

window.addEventListener('mousemove', (e) => {
  const sp = getMousePos(e);
  const wp = screenToWorld(sp.x, sp.y);
  pointerScreen = sp;
  pointerWorld = wp;
  pointerInside = sp.x >= 0 && sp.x <= viewW && sp.y >= 0 && sp.y <= viewH;

  // Update status bar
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
        if (dragMoveObj.part === 'resize') {
          w.w = Math.max(2, Math.round(dragMoveObj.orig.w + dx));
          w.h = Math.max(2, Math.round(dragMoveObj.orig.h + dy));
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
        } else {
          lp.groundX = Math.round(dragMoveObj.orig.groundX + dx);
          lp.groundY = Math.round(dragMoveObj.orig.groundY + dy);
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
    dragLamp.groundX = wp.x;
    dragLamp.groundY = Math.max(dragLamp.headY + 8, Math.min(STUDIO_H - 4, wp.y));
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

  if (e.key === 'Enter') {
    if (pendingGrid) commitPendingGrid();
    else if (activePolyPts.length >= 3) commitActivePolygon();
    return;
  }
  if (e.key === 'Escape') {
    activePolyPts = [];
    pendingGrid = null;
    dragRect = null;
    hideFloatingAction();
    return;
  }
  if ((e.key === 'Delete' || e.key === 'Backspace') && selected) {
    deleteSelected();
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

function deleteSelected() {
  if (!selected) return;
  pushUndo();
  if (selected.kind === 'window') {
    project.windows = project.windows.filter((w) => w.id !== selected.id);
  } else if (selected.kind === 'lamp') {
    project.streetlamps = project.streetlamps.filter((l) => l.id !== selected.id);
  }
  selected = null;
  updateStats();
  renderSelectionPanel();
  showToast('Seçili öğe silindi');
}

// =============================================================================
// INSPECTOR UI BUILDERS
// =============================================================================
function setViewMode(mode) {
  viewMode = mode;
  document.querySelectorAll('.vbtn').forEach((b) => b.classList.toggle('active', b.dataset.view === mode));
}

function setTool(tool) {
  activeTool = tool;
  activePolyPts = [];
  pendingGrid = null;
  dragRect = null;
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

  if (activeTool === 'select') {
    bodyEl.innerHTML = `
      <div class="hint-box">Boş alana sürükleyerek 360° gezinin. Herhangi bir <b>pencereye</b> veya <b>sokak lambasına</b> tıklayıp taşıyabilir, köşeden boyutlandırabilir veya <b>Delete</b> ile silebilirsiniz.</div>
      ${viewMode === 'mat3d' ? `
        <div class="ctrl-row">
          <div class="ctrl-label"><span>3B Katman Saydamlığı</span><span id="v-matop">${Math.round(matOverlayOpacity * 100)}%</span></div>
          <input type="range" id="in-matop" min="0.1" max="0.9" step="0.05" value="${matOverlayOpacity}">
        </div>` : ''}
    `;
    const elOp = document.getElementById('in-matop');
    if (elOp) elOp.oninput = () => { matOverlayOpacity = Number(elOp.value); document.getElementById('v-matop').textContent = `${Math.round(matOverlayOpacity * 100)}%`; };
    return;
  }

  if (activeTool === 'erase' || activeTool === 'restore') {
    bodyEl.innerHTML = `
      <div class="hint-box">${activeTool === 'erase'
        ? 'İstenmeyen gökyüzü/bulut/kenar parçalarını <b>16K piksel hassasiyetle</b> siler. <b>2 · Kırpma (Pembe)</b> modunda en net görülür!'
        : 'Kırpılmış çatıları, bacaları veya dağları <b>orijinal 16K RAW1 fotoğrafından</b> birebir geri getirir!'}</div>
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
    return;
  }

  if (activeTool === 'poly') {
    bodyEl.innerHTML = `
      <div class="hint-box">Düz çatı ve bina kenarlarına köşe noktaları tıklayın, bitirmek için <b>Çift Tık</b> veya <b>Enter</b> basın.</div>
      <div class="ctrl-row">
        <div class="ctrl-label"><span>Poligon İşlemi</span><span></span></div>
        <div class="seg-row">
          <button class="seg-btn ${params.polyMode === 'erase' ? 'active' : ''}" data-pm="erase">✂️ Gökyüzü Yap (Sil)</button>
          <button class="seg-btn ${params.polyMode === 'restore' ? 'active' : ''}" data-pm="restore">🖌️ RAW1 Geri Getir</button>
        </div>
      </div>
    `;
    bodyEl.querySelectorAll('.seg-btn').forEach((b) => {
      b.onclick = () => { params.polyMode = b.dataset.pm; renderToolInspector(); };
    });
    return;
  }

  if (activeTool === 'clone') {
    bodyEl.innerHTML = `
      <div class="hint-box"><b>Alt + Sol Tık</b> ile temiz asfalt/çimen/duvar dokusundan kaynak alın, ardından rötuşlamak istediğiniz yere boyayın.</div>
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
    return;
  }

  if (activeTool === 'window' || activeTool === 'grid') {
    const isGrid = activeTool === 'grid';
    bodyEl.innerHTML = `
      <div class="hint-box">${isGrid
        ? 'Tüm apartman cephesine <b>tek bir dikdörtgen</b> sürükleyin; kat ve sütun ayarını yapıp <b>Uygula (Enter)</b> deyin!'
        : 'Pencere üzerine sol tıkla sürükleyip net dikdörtgen çizin (<b>Shift</b> = tam kare).'}</div>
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
          <div class="ctrl-label"><span>Pencere Doluluk Oranı</span><span id="v-gf">${Math.round(params.gridFillRatio * 100)}%</span></div>
          <input type="range" id="in-gf" min="0.25" max="0.82" step="0.03" value="${params.gridFillRatio}">
        </div>
        <div class="ctrl-row">
          <div class="ctrl-label"><span>Yanma Oranı (Rastgele)</span><span id="v-gl">${params.gridLitPct}%</span></div>
          <input type="range" id="in-gl" min="15" max="100" step="5" value="${params.gridLitPct}">
        </div>
        <div class="ctrl-row">
          <label class="cb-toggle" style="margin:0;"><input type="checkbox" id="in-gmix" ${params.gridMixColors ? 'checked' : ''}> Doğal Karışık Oda Renkleri</label>
        </div>
      ` : ''}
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
        <div class="ctrl-label"><span>Gece Kalıcılığı (03:00'te açık)</span><span id="v-wp">${Math.round(params.winPersistence * 100)}%</span></div>
        <input type="range" id="in-wp" min="0.3" max="1.0" step="0.05" value="${params.winPersistence}">
      </div>
      <div class="ctrl-row">
        <label class="cb-toggle" style="margin:0;"><input type="checkbox" id="in-wm" ${params.winMullion ? 'checked' : ''}> PVC Pencere Kayıt Çizgisi</label>
      </div>
    `;
    bodyEl.querySelectorAll('[data-wc]').forEach((b) => {
      b.onclick = () => { params.winColor = b.dataset.wc; renderToolInspector(); regeneratePendingGrid(); };
    });
    document.getElementById('in-wi').oninput = (e) => { params.winIntensity = Number(e.target.value); document.getElementById('v-wi').textContent = `${Math.round(params.winIntensity * 100)}%`; regeneratePendingGrid(); };
    document.getElementById('in-wp').oninput = (e) => { params.winPersistence = Number(e.target.value); document.getElementById('v-wp').textContent = `${Math.round(params.winPersistence * 100)}%`; };
    document.getElementById('in-wm').onchange = (e) => { params.winMullion = e.target.checked; regeneratePendingGrid(); };
    if (isGrid) {
      document.getElementById('in-gr').oninput = (e) => { params.gridRows = Number(e.target.value); document.getElementById('v-gr').textContent = params.gridRows; regeneratePendingGrid(); };
      document.getElementById('in-gc').oninput = (e) => { params.gridCols = Number(e.target.value); document.getElementById('v-gc').textContent = params.gridCols; regeneratePendingGrid(); };
      document.getElementById('in-gf').oninput = (e) => { params.gridFillRatio = Number(e.target.value); document.getElementById('v-gf').textContent = `${Math.round(params.gridFillRatio * 100)}%`; regeneratePendingGrid(); };
      document.getElementById('in-gl').oninput = (e) => { params.gridLitPct = Number(e.target.value); document.getElementById('v-gl').textContent = `${params.gridLitPct}%`; regeneratePendingGrid(); };
      document.getElementById('in-gmix').onchange = (e) => { params.gridMixColors = e.target.checked; regeneratePendingGrid(); };
    }
    return;
  }

  if (activeTool === 'lamp') {
    bodyEl.innerHTML = `
      <div class="hint-box">Direk başlığına tıklayıp sokağa/yola doğru sürükleyin. Bake sırasında <b>gerçek 3B arazi & bina gölgesiyle</b> ışın izlenir!</div>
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
        <input type="range" id="in-li" min="80" max="750" step="10" value="${params.lampIntensity}">
      </div>
      <div class="ctrl-row">
        <div class="ctrl-label"><span>3B Etki Yarıçapı</span><span id="v-lr">${params.lampRadiusM} m</span></div>
        <input type="range" id="in-lr" min="20" max="120" step="2" value="${params.lampRadiusM}">
      </div>
      <div class="ctrl-row">
        <div class="ctrl-label"><span>Yakın Bina Cephe Yansıması</span><span id="v-lw">${Math.round(params.lampWallSpill * 100)}%</span></div>
        <input type="range" id="in-lw" min="0" max="0.65" step="0.02" value="${params.lampWallSpill}">
      </div>
      <div class="ctrl-row">
        <label class="cb-toggle" style="margin:0;"><input type="checkbox" id="in-lh" ${params.lampShowHead ? 'checked' : ''}> Direk Başlık Işığı Görünsün</label>
      </div>
    `;
    bodyEl.querySelectorAll('[data-lc]').forEach((b) => { b.onclick = () => { params.lampColor = b.dataset.lc; renderToolInspector(); }; });
    document.getElementById('in-li').oninput = (e) => { params.lampIntensity = Number(e.target.value); document.getElementById('v-li').textContent = params.lampIntensity; };
    document.getElementById('in-lr').oninput = (e) => { params.lampRadiusM = Number(e.target.value); document.getElementById('v-lr').textContent = `${params.lampRadiusM} m`; };
    document.getElementById('in-lw').oninput = (e) => { params.lampWallSpill = Number(e.target.value); document.getElementById('v-lw').textContent = `${Math.round(params.lampWallSpill * 100)}%`; };
    document.getElementById('in-lh').onchange = (e) => { params.lampShowHead = e.target.checked; };
    return;
  }

  if (activeTool === 'matpoly') {
    bodyEl.innerHTML = `
      <div class="hint-box">3B motorun hangi bölgenin <b>Bina Duvarı</b>, <b>Çatı</b>, <b>Aydınlatmalı Sokak</b> veya <b>Karanlık Gözlemci Yolu</b> olduğunu bilmesi için poligon çizin (Bitir: Çift Tık / Enter).</div>
      <div class="ctrl-row">
        <div class="ctrl-label"><span>Alan Tipi</span><span></span></div>
        <select id="in-matid">
          ${MAT_DEFS.map((m) => `<option value="${m.id}" ${params.matId === m.id ? 'selected' : ''}>${m.name}</option>`).join('')}
        </select>
      </div>
    `;
    document.getElementById('in-matid').onchange = (e) => { params.matId = Number(e.target.value); };
  }
}

function renderSelectionPanel() {
  const sec = document.getElementById('insp-selection-panel');
  const body = document.getElementById('insp-selection-body');
  if (!selected) { sec.style.display = 'none'; return; }

  if (selected.kind === 'window') {
    const w = project.windows.find((it) => it.id === selected.id);
    if (!w) { sec.style.display = 'none'; return; }
    sec.style.display = 'block';
    body.innerHTML = `
      <div class="ctrl-row">
        <div class="ctrl-label"><span>Pencere Boyutu</span><span>${w.w} × ${w.h} px</span></div>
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
      <button id="btn-del-sel" class="mini-danger" style="width:100%;">🗑️ Bu Pencereyi Sil (Del)</button>
    `;
    body.querySelectorAll('[data-swc]').forEach((b) => { b.onclick = () => { pushUndo(); w.color = b.dataset.swc; renderSelectionPanel(); }; });
    document.getElementById('sin-wi').oninput = (e) => { w.intensity = Number(e.target.value); document.getElementById('sv-wi').textContent = `${Math.round(w.intensity * 100)}%`; };
    document.getElementById('sin-wp').oninput = (e) => { w.persistence = Number(e.target.value); document.getElementById('sv-wp').textContent = `${Math.round(w.persistence * 100)}%`; };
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
        <input type="range" id="sin-li" min="60" max="750" step="10" value="${lp.intensity}">
      </div>
      <div class="ctrl-row">
        <div class="ctrl-label"><span>Etki Yarıçapı</span><span id="sv-lr">${Math.round(lp.radiusM)} m</span></div>
        <input type="range" id="sin-lr" min="18" max="130" step="2" value="${lp.radiusM}">
      </div>
      <div class="ctrl-row">
        <div class="ctrl-label"><span>Bina Cephe Yansıması</span><span id="sv-lw">${Math.round((lp.wallSpill ?? 0.34) * 100)}%</span></div>
        <input type="range" id="sin-lw" min="0" max="0.7" step="0.02" value="${lp.wallSpill ?? 0.34}">
      </div>
      <div class="ctrl-row">
        <label class="cb-toggle" style="margin:0;"><input type="checkbox" id="sin-lh" ${lp.showHead !== false ? 'checked' : ''}> Başlık Işığı Görünsün</label>
      </div>
      <button id="btn-del-sel" class="mini-danger" style="width:100%;">🗑️ Bu Lambayı Sil (Del)</button>
    `;
    body.querySelectorAll('[data-slc]').forEach((b) => { b.onclick = () => { pushUndo(); lp.color = b.dataset.slc; renderSelectionPanel(); }; });
    document.getElementById('sin-li').oninput = (e) => { lp.intensity = Number(e.target.value); document.getElementById('sv-li').textContent = lp.intensity; };
    document.getElementById('sin-lr').oninput = (e) => { lp.radiusM = Number(e.target.value); document.getElementById('sv-lr').textContent = `${lp.radiusM} m`; };
    document.getElementById('sin-lw').oninput = (e) => { lp.wallSpill = Number(e.target.value); document.getElementById('sv-lw').textContent = `${Math.round(lp.wallSpill * 100)}%`; };
    document.getElementById('sin-lh').onchange = (e) => { lp.showHead = e.target.checked; };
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
        showToast('16K Bake tamamlandı! "Teleskopta Gör" butonuna tıklayıp kontrol edebilirsiniz.', 4500);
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
// WIRE UI CONTROLS & START
// =============================================================================
document.querySelectorAll('.vbtn').forEach((b) => { b.onclick = () => setViewMode(b.dataset.view); });
document.querySelectorAll('.tbtn').forEach((b) => { b.onclick = () => setTool(b.dataset.tool); });
document.querySelectorAll('.jump-btn').forEach((b) => {
  b.onclick = () => {
    const az = Number(b.dataset.az);
    cam.x = (az / 360) * W16;
    cam.y = 480;
    cam.zoom = Math.max(0.75, cam.zoom);
    clampCam();
    document.getElementById('sb-zoom').textContent = `${Math.round(cam.zoom * 100)}%`;
  };
});

document.getElementById('chk-show-guides').onchange = (e) => { showGuides = e.target.checked; };
document.getElementById('chk-auto-windows').onchange = (e) => { pushUndo(); project.includeAutoWindows = e.target.checked; };
document.getElementById('chk-auto-streets').onchange = (e) => { pushUndo(); project.includeAutoStreets = e.target.checked; };

document.getElementById('btn-undo').onclick = doUndo;
document.getElementById('btn-redo').onclick = doRedo;
document.getElementById('btn-save').onclick = () => saveProject(false);
document.getElementById('btn-bake-fast').onclick = () => triggerBake('fast');
document.getElementById('btn-bake-full').onclick = () => triggerBake('full3d');

document.getElementById('btn-float-commit').onclick = () => {
  if (pendingGrid) commitPendingGrid();
  else commitActivePolygon();
};
document.getElementById('btn-float-cancel').onclick = () => {
  pendingGrid = null;
  activePolyPts = [];
  hideFloatingAction();
};

document.getElementById('btn-clear-windows').onclick = () => {
  if (!confirm('Kendi eklediğiniz tüm pencereler silinsin mi? (Otomatik pencereleri üstteki kutucuktan kapatabilirsiniz)')) return;
  pushUndo();
  project.windows = [];
  selected = null;
  updateStats();
  renderSelectionPanel();
};
document.getElementById('btn-clear-lamps').onclick = () => {
  if (!confirm('Listedeki tüm sokak lambaları temizlensin mi?')) return;
  pushUndo();
  project.streetlamps = [];
  selected = null;
  updateStats();
  renderSelectionPanel();
};
document.getElementById('btn-clear-alpha').onclick = () => {
  if (!confirm('Tüm kırpma ve klon düzenlemeleri sıfırlansın mı?')) return;
  pushUndo();
  project.alphaStrokes = [];
  project.cloneStrokes = [];
  rebuildAllEditQuads();
  updateStats();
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
