import * as THREE from 'three';

/**
 * Monochrome Precision Astronomical Time Controller & Continuous Vertical-Tick Vernier Ruler.
 * Supports:
 *  - Exact date/time selection via datetime-local picker
 *  - Discrete calendar step jumps (±1 day, ±1 week, ±1 month, ±1 year)
 *  - Continuous locked fast-forward / rewind vertical-tick ruler (±1 min/s up to ±1 year/s)
 *  - Instant snap-back to real-time live UTC (1x)
 */
export function createTimeController({ getLang, onTimeJump, onToggle }) {
  const MAX_RATE = 31557600; // 1 Julian year per real second
  const MIN_FAST_RATE = 60;  // 1 minute per real second right outside center snap
  const CENTER_SNAP = 0.045;

  let simTimeMs = Date.now();
  let paused = false;
  let isLive = true;
  let rulerNorm = 0; // [-1, +1], 0 = 1x live
  let rateSecPerSec = 1;
  let tickPhase = 0;
  let lastTickMs = performance.now();
  let lastPickerSyncMs = 0;

  const consoleEl = document.getElementById('time-console');
  const toggleBtn = document.getElementById('time-toggle');
  const pickerEl = document.getElementById('time-picker');
  const liveBtn = document.getElementById('time-live-btn');
  const playBtn = document.getElementById('time-play-btn');
  const rateEl = document.getElementById('time-rate-readout');
  const rulerWrap = document.getElementById('time-ruler');
  const rulerCanvas = document.getElementById('time-ruler-canvas');
  const rctx = rulerCanvas ? rulerCanvas.getContext('2d') : null;

  let rulerW = 240;
  let rulerH = 28;
  let dpr = Math.min(window.devicePixelRatio || 1, 2);

  function normToRate(u) {
    const absU = Math.abs(u);
    if (absU < CENTER_SNAP) return 1;
    const s = (absU - CENTER_SNAP) / (1 - CENTER_SNAP);
    const mag = MIN_FAST_RATE * Math.pow(MAX_RATE / MIN_FAST_RATE, Math.pow(s, 1.15));
    return u >= 0 ? mag : -mag;
  }

  function formatDatetimeLocal(ms) {
    const d = new Date(ms);
    const pad = (n) => String(n).padStart(2, '0');
    const yr = String(d.getFullYear()).padStart(4, '0');
    return `${yr}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function formatRateLabel() {
    const lang = getLang();
    if (paused) return lang === 'tr' ? 'DURAKLATILDI' : 'PAUSED';
    if (Math.abs(rulerNorm) < CENTER_SNAP) {
      return isLive
        ? (lang === 'tr' ? '1x · CANLI' : '1x · LIVE')
        : '1x';
    }
    const sign = rateSecPerSec >= 0 ? '+' : '−';
    const abs = Math.abs(rateSecPerSec);
    if (abs < 3600) {
      const v = abs / 60;
      return `${sign}${v >= 10 ? Math.round(v) : v.toFixed(1)} ${lang === 'tr' ? 'dk/sn' : 'm/s'}`;
    }
    if (abs < 86400) {
      const v = abs / 3600;
      return `${sign}${v >= 10 ? Math.round(v) : v.toFixed(1)} ${lang === 'tr' ? 'sa/sn' : 'h/s'}`;
    }
    if (abs < 604800) {
      const v = abs / 86400;
      return `${sign}${v.toFixed(1)} ${lang === 'tr' ? 'gün/sn' : 'd/s'}`;
    }
    if (abs < 2629800) {
      const v = abs / 604800;
      return `${sign}${v.toFixed(1)} ${lang === 'tr' ? 'haf/sn' : 'w/s'}`;
    }
    if (abs < 31557600) {
      const v = abs / 2629800;
      return `${sign}${v.toFixed(1)} ${lang === 'tr' ? 'ay/sn' : 'mo/s'}`;
    }
    const v = abs / 31557600;
    return `${sign}${v.toFixed(2)} ${lang === 'tr' ? 'yıl/sn' : 'y/s'}`;
  }

  function syncUI(forcePicker = false) {
    if (liveBtn) liveBtn.classList.toggle('active', isLive && !paused && Math.abs(rulerNorm) < CENTER_SNAP);
    if (playBtn) playBtn.textContent = paused ? '▶' : '❚❚';
    if (rateEl) rateEl.textContent = formatRateLabel();
    if (pickerEl && (forcePicker || document.activeElement !== pickerEl)) {
      pickerEl.value = formatDatetimeLocal(simTimeMs);
    }
  }

  function resizeRuler() {
    if (!rulerWrap || !rulerCanvas || !rctx) return;
    const rect = rulerWrap.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return;
    rulerW = rect.width;
    rulerH = rect.height;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    rulerCanvas.width = Math.floor(rulerW * dpr);
    rulerCanvas.height = Math.floor(rulerH * dpr);
    rctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawRuler();
  }

  function drawRuler() {
    if (!rctx) return;
    const w = rulerW;
    const h = rulerH;
    const midX = w * 0.5;
    rctx.clearRect(0, 0, w, h);

    const spacing = 7;
    const lockedX = midX + rulerNorm * (w * 0.47);

    // Subtle monochrome titanium sweep from center to locked speed needle
    if (Math.abs(rulerNorm) >= CENTER_SNAP) {
      const x0 = Math.min(midX, lockedX);
      const sw = Math.abs(lockedX - midX);
      rctx.fillStyle = 'rgba(197, 191, 180, 0.14)';
      rctx.fillRect(x0, 2, sw, h - 4);
    }

    // Fine vertical vernier graduation ticks (gliding continuously when flowing through time!)
    const offsetPx = ((tickPhase % (spacing * 5)) + spacing * 5) % (spacing * 5);
    const startIdx = Math.floor(-midX / spacing) - 5;
    const endIdx = Math.ceil(midX / spacing) + 5;

    for (let i = startIdx; i <= endIdx; i++) {
      const x = midX + i * spacing + (offsetPx - spacing * 2.5);
      if (x < 2 || x > w - 2) continue;

      const edgeFade = Math.min(1, Math.min(x, w - x) / 28);
      const isMajor = ((i % 5) + 5) % 5 === 0;
      const tickH = isMajor ? h * 0.62 : h * 0.34;
      const y0 = (h - tickH) * 0.5;

      rctx.strokeStyle = isMajor
        ? `rgba(220, 224, 232, ${(0.38 * edgeFade).toFixed(3)})`
        : `rgba(170, 176, 188, ${(0.20 * edgeFade).toFixed(3)})`;
      rctx.lineWidth = 1;
      rctx.beginPath();
      rctx.moveTo(Math.round(x) + 0.5, y0);
      rctx.lineTo(Math.round(x) + 0.5, y0 + tickH);
      rctx.stroke();
    }

    // Crisp center live reference notch (0 / 1x)
    rctx.strokeStyle = 'rgba(255, 255, 255, 0.32)';
    rctx.lineWidth = 1;
    rctx.beginPath();
    rctx.moveTo(Math.round(midX) + 0.5, 2);
    rctx.lineTo(Math.round(midX) + 0.5, h - 2);
    rctx.stroke();

    // Locked rate indicator needle (bright titanium when active, crisp white at center)
    const isFast = Math.abs(rulerNorm) >= CENTER_SNAP;
    const nx = Math.round(lockedX) + 0.5;
    rctx.strokeStyle = isFast ? '#e8e2d7' : '#ffffff';
    rctx.lineWidth = 2;
    rctx.beginPath();
    rctx.moveTo(nx, 1);
    rctx.lineTo(nx, h - 1);
    rctx.stroke();

    // Tiny precision top/bottom pointer chevrons on the needle
    rctx.fillStyle = isFast ? '#c5bfb4' : '#e6e8ec';
    rctx.beginPath();
    rctx.moveTo(nx, 5);
    rctx.lineTo(nx - 3.5, 0);
    rctx.lineTo(nx + 3.5, 0);
    rctx.closePath();
    rctx.fill();
  }

  function setRulerNorm(u) {
    const clamped = THREE.MathUtils.clamp(u, -1, 1);
    rulerNorm = Math.abs(clamped) < CENTER_SNAP ? 0 : clamped;
    rateSecPerSec = normToRate(rulerNorm);
    if (rulerNorm !== 0) {
      isLive = false;
      paused = false;
    }
    syncUI();
    drawRuler();
  }

  function resetToLive() {
    simTimeMs = Date.now();
    paused = false;
    isLive = true;
    rulerNorm = 0;
    rateSecPerSec = 1;
    syncUI(true);
    drawRuler();
    if (onTimeJump) onTimeJump(new Date(simTimeMs));
  }

  function jumpStep(stepCode) {
    const d = new Date(simTimeMs);
    const sign = stepCode.startsWith('-') ? -1 : 1;
    const unit = stepCode.slice(-1);
    if (unit === 'd') d.setTime(d.getTime() + sign * 86400000);
    else if (unit === 'w') d.setTime(d.getTime() + sign * 7 * 86400000);
    else if (unit === 'M') d.setMonth(d.getMonth() + sign);
    else if (unit === 'y') d.setFullYear(d.getFullYear() + sign);
    simTimeMs = d.getTime();
    isLive = false;
    syncUI(true);
    if (onTimeJump) onTimeJump(new Date(simTimeMs));
  }

  function setOpen(open) {
    if (!consoleEl || !toggleBtn) return;
    const next = Boolean(open);
    consoleEl.classList.toggle('open', next);
    toggleBtn.classList.toggle('active', next);
    if (next) {
      setTimeout(resizeRuler, 40);
      setTimeout(resizeRuler, 280);
    }
    if (onToggle) onToggle(next);
  }

  // Wire controls
  if (consoleEl && toggleBtn) {
    // Collapsed on mobile by default so screen stays completely clear
    if (window.innerWidth <= 900) {
      consoleEl.classList.remove('open');
      toggleBtn.classList.remove('active');
    }
    toggleBtn.addEventListener('click', () => {
      setOpen(!consoleEl.classList.contains('open'));
    });
    document.getElementById('close-time')?.addEventListener('click', () => {
      setOpen(false);
    });
  }

  liveBtn?.addEventListener('click', resetToLive);
  playBtn?.addEventListener('click', () => {
    paused = !paused;
    if (!paused && isLive) simTimeMs = Date.now();
    syncUI();
  });

  pickerEl?.addEventListener('change', () => {
    if (!pickerEl.value) return;
    const parsed = new Date(pickerEl.value);
    if (!Number.isNaN(parsed.getTime())) {
      simTimeMs = parsed.getTime();
      isLive = false;
      syncUI();
      if (onTimeJump) onTimeJump(new Date(simTimeMs));
    }
  });

  document.getElementById('time-step-buttons')?.addEventListener('click', (e) => {
    const btn = e.target.closest('.tc-step');
    if (!btn) return;
    jumpStep(btn.dataset.step);
  });

  // Pointer & Wheel & Double-Click on vertical-tick vernier ruler
  if (rulerWrap) {
    let dragging = false;
    const pointerToNorm = (clientX) => {
      const rect = rulerWrap.getBoundingClientRect();
      return ((clientX - rect.left) / Math.max(1, rect.width) - 0.5) * 2.12;
    };

    rulerWrap.addEventListener('pointerdown', (e) => {
      dragging = true;
      rulerWrap.setPointerCapture(e.pointerId);
      setRulerNorm(pointerToNorm(e.clientX));
    });
    rulerWrap.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      setRulerNorm(pointerToNorm(e.clientX));
    });
    const endDrag = () => { dragging = false; };
    rulerWrap.addEventListener('pointerup', endDrag);
    rulerWrap.addEventListener('pointercancel', endDrag);

    rulerWrap.addEventListener('dblclick', () => {
      setRulerNorm(0);
    });

    rulerWrap.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const dir = e.deltaY < 0 ? 1 : -1;
        setRulerNorm(rulerNorm + dir * 0.065);
      },
      { passive: false }
    );
  }

  window.addEventListener('resize', resizeRuler);
  setTimeout(resizeRuler, 80);
  syncUI(true);

  // Called every animation frame -> returns { date, needsEphemerisRefresh }
  function tick(nowMs) {
    const dt = THREE.MathUtils.clamp((nowMs - lastTickMs) / 1000, 0, 0.1);
    lastTickMs = nowMs;

    const isFast = !paused && Math.abs(rulerNorm) >= CENTER_SNAP;
    if (!paused) {
      if (isLive && !isFast) {
        simTimeMs = Date.now();
      } else {
        simTimeMs += dt * rateSecPerSec * 1000;
      }
    }

    // Glide vertical graduation ticks smoothly in flow direction when locked past/future!
    if (isFast) {
      const speedPxPerSec = Math.sign(rulerNorm) * (18 + Math.pow(Math.abs(rulerNorm), 1.4) * 165);
      tickPhase += speedPxPerSec * dt;
      drawRuler();
    }

    // Refresh displayed picker text smoothly (~6x/sec when fast-forwarding, ~1x/sec when live)
    if (nowMs - lastPickerSyncMs > (isFast ? 140 : 1000)) {
      lastPickerSyncMs = nowMs;
      syncUI();
    }

    return {
      date: new Date(simTimeMs),
      isFast,
    };
  }

  function setDate(dateObj) {
    if (!(dateObj instanceof Date) || Number.isNaN(dateObj.getTime())) return;
    isLive = false;
    simTimeMs = dateObj.getTime();
    rulerNorm = 0;
    rateSecPerSec = 1;
    syncUI();
    if (onTimeJump) onTimeJump(new Date(simTimeMs));
  }

  function resetRateTo1x() {
    rulerNorm = 0;
    rateSecPerSec = 1;
    paused = false;
    syncUI();
  }

  return {
    tick,
    refreshLang: () => syncUI(),
    resetToLive,
    resetRateTo1x,
    setDate,
    resize: resizeRuler,
    setOpen,
    isOpen: () => Boolean(consoleEl && consoleEl.classList.contains('open')),
    getDate: () => new Date(simTimeMs),
    getRate: () => (paused ? 0 : Math.abs(rulerNorm) < CENTER_SNAP ? 1 : rateSecPerSec),
  };
}
