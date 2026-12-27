import * as THREE from 'three';
import { formatRaHms, formatDecDms } from './ephemerisService.js';

/**
 * Professional Ground-Based Telescope Astrophotography & Scientific Camera Suite.
 *
 * Designed specifically for Earth-Surface Telescope Observation Mode:
 *   - 5 Scientific Camera / Sensor Profiles (Eyepiece Afocal, Full-Frame Astro DSLR 3:2,
 *     Planetary CMOS ZWO ASI678MC 16:9, Cooled Monochrome CCD ASI1600MM 4:3, IR-Pass 685nm)
 *   - 5-Position Optical Filter Wheel (UV/IR Cut, ND 0.9 Lunar Polarizer, IR-Pass 685nm,
 *     H-Alpha 656nm, UV/Blue 450nm)
 *   - Real Photographic Shutter Stops (1/4000s .. 2s), Sensor Gain (0..36 dB / ISO 100..6400),
 *     Gamma Curve, RegiStax-style GPU Wavelet Sharpening, Mineral Moon Ti/Fe Chromaticity Boost,
 *     Atmospheric Dispersion Corrector (ADC), and Lucky Imaging Multi-Frame Stacking (1..256 frames)
 *   - Live Astro Luminance Histogram with Highlight Clipping Indicator
 *   - True Native 4K UHD (3840px) PNG Plate Export with optional Scientific Observatory Header Stamp
 */

export const TELESCOPE_CAMERAS = [
  {
    id: 'eyepiece',
    nameTr: 'Oküler (Görsel / Afokal)',
    nameEn: 'Eyepiece (Visual / Afocal)',
    badge: 'EYEPIECE · 1:1',
    sensorSpec: 'AFOV 52° · Circular Field Stop',
    sensorMode: 0,
    sensorAspect: 1.0,
    outW: 3072,
    outH: 3072,
    mono: false,
    caFactor: 1.0,
    noiseScale: 0.75,
    vignetteStrength: 0.34,
    defaultFilter: 0,
    defaultWavelet: 0,
  },
  {
    id: 'fullframe',
    nameTr: 'Full-Frame Astro (36×24mm · 3:2)',
    nameEn: 'Full-Frame Astro (36×24mm · 3:2)',
    badge: 'FULL-FRAME 3:2 · 8.4µm',
    sensorSpec: '36×24mm BSI CMOS · 14-bit',
    sensorMode: 1,
    sensorAspect: 1.5,
    outW: 3840,
    outH: 2560,
    mono: false,
    caFactor: 0.25,
    noiseScale: 0.42,
    vignetteStrength: 0.16,
    defaultFilter: 0,
    defaultWavelet: 15,
  },
  {
    id: 'planetary',
    nameTr: 'Gezegen CMOS (ASI678MC · 16:9)',
    nameEn: 'Planetary CMOS (ASI678MC · 16:9)',
    badge: 'ASI678MC · 16:9 · 2.0µm',
    sensorSpec: 'Sony IMX678 · 2.0µm Planetary',
    sensorMode: 1,
    sensorAspect: 16 / 9,
    outW: 3840,
    outH: 2160,
    mono: false,
    caFactor: 0.14,
    noiseScale: 0.62,
    vignetteStrength: 0.10,
    defaultFilter: 0,
    defaultWavelet: 30,
  },
  {
    id: 'monoccd',
    nameTr: 'Bilimsel Mono CCD (−15°C · 4:3)',
    nameEn: 'Scientific Mono CCD (−15°C · 4:3)',
    badge: 'COOLED MONO CCD · 4:3 · −15°C',
    sensorSpec: 'TEC −15°C · 16-bit Monochrome',
    sensorMode: 1,
    sensorAspect: 4 / 3,
    outW: 3840,
    outH: 2880,
    mono: true,
    caFactor: 0.0,
    noiseScale: 0.32,
    vignetteStrength: 0.12,
    defaultFilter: 0,
    defaultWavelet: 28,
  },
  {
    id: 'ir685',
    nameTr: 'Kızılötesi IR-Pass (685nm · 16:9)',
    nameEn: 'Near-Infrared IR-Pass (685nm · 16:9)',
    badge: 'IR-PASS 685nm · SEEING −58%',
    sensorSpec: '685nm NIR Bandpass · Anti-Seeing',
    sensorMode: 1,
    sensorAspect: 16 / 9,
    outW: 3840,
    outH: 2160,
    mono: true,
    caFactor: 0.0,
    noiseScale: 0.38,
    vignetteStrength: 0.09,
    defaultFilter: 2,
    defaultWavelet: 48,
  },
];

export const TELESCOPE_FILTERS = [
  { id: 0, code: 'UV-IR', nameTr: 'UV/IR Cut (Doğal)', nameEn: 'UV/IR Cut (Natural)' },
  { id: 1, code: 'ND0.9', nameTr: 'ND 0.9 Polarize', nameEn: 'ND 0.9 Polarizer' },
  { id: 2, code: 'IR685', nameTr: 'IR-Pass 685nm', nameEn: 'IR-Pass 685nm' },
  { id: 3, code: 'Ha656', nameTr: 'H-Alpha 656nm', nameEn: 'H-Alpha 656nm' },
  { id: 4, code: 'UV450', nameTr: 'Mavi / UV 450nm', nameEn: 'Blue / UV 450nm' },
];

const EXP_STOPS = [
  { label: '1/4000 s', sec: 1 / 4000 },
  { label: '1/2000 s', sec: 1 / 2000 },
  { label: '1/1000 s', sec: 1 / 1000 },
  { label: '1/500 s', sec: 1 / 500 },
  { label: '1/250 s', sec: 1 / 250 }, // index 4 = nominal
  { label: '1/125 s', sec: 1 / 125 },
  { label: '1/60 s', sec: 1 / 60 },
  { label: '1/30 s', sec: 1 / 30 },
  { label: '1/15 s', sec: 1 / 15 },
  { label: '1/4 s', sec: 1 / 4 },
  { label: '1 s', sec: 1 },
  { label: '2 s', sec: 2 },
];

const GAIN_STOPS = [
  { db: 0, iso: 100 },
  { db: 6, iso: 200 },
  { db: 12, iso: 400 },
  { db: 18, iso: 800 },
  { db: 24, iso: 1600 },
  { db: 30, iso: 3200 },
  { db: 36, iso: 6400 },
];

const STACK_OPTIONS = [1, 16, 64, 256];

export function createTelescopeCameraController({
  scene,
  camera,
  getActiveRenderPair,
  renderer,
  telescopePost,
  telescopeController,
  lunarSurface,
  spaceEnv,
  getMoonQuadtree,
  getLang,
  getPhaseName,
  onPanelToggle,
}) {
  let open = false;
  let capturing = false;

  // Active Scientific Camera State
  let cameraId = 'eyepiece';
  let filterId = 0;
  let expIdx = 4;        // 1/250 s nominal
  let gainIdx = 0;       // 0 dB / ISO 100 nominal
  let gamma = 1.0;       // 0.60 .. 1.60
  let waveletPct = 0;    // 0 .. 100%
  let mineralPct = 0;    // 0 .. 100%
  let stackFrames = 1;   // 1, 16, 64, 256
  let roiCropEnabled = true;
  let adcEnabled = false;
  let stampEnabled = true;

  let lastHistMs = 0;

  // DOM References
  const toggleBtn = document.getElementById('scope-cam-toggle');
  const panelEl = document.getElementById('scope-camera-panel');
  const closeBtn = document.getElementById('scope-cam-close');
  const camSelectEl = document.getElementById('scope-cam-select');
  const camBadgeEl = document.getElementById('scope-cam-badge');
  const sensorHudBadgeEl = document.getElementById('scope-sensor-hud-badge');
  const filterBtns = Array.from(document.querySelectorAll('.scope-filter-btn'));
  const expSliderEl = document.getElementById('scope-exp-slider');
  const expValEl = document.getElementById('scope-exp-val');
  const gainSliderEl = document.getElementById('scope-gain-slider');
  const gainValEl = document.getElementById('scope-gain-val');
  const evValEl = document.getElementById('scope-cam-ev');
  const gammaSliderEl = document.getElementById('scope-gamma-slider');
  const gammaValEl = document.getElementById('scope-gamma-val');
  const waveletSliderEl = document.getElementById('scope-wavelet-slider');
  const waveletValEl = document.getElementById('scope-wavelet-val');
  const mineralSliderEl = document.getElementById('scope-mineral-slider');
  const mineralValEl = document.getElementById('scope-mineral-val');
  const stackBtns = Array.from(document.querySelectorAll('.scope-stack-btn'));
  const roiBtn = document.getElementById('scope-roi-toggle');
  const adcBtn = document.getElementById('scope-adc-toggle');
  const stampBtn = document.getElementById('scope-stamp-toggle');
  const presetBtns = Array.from(document.querySelectorAll('.scope-cam-preset-btn'));
  const shootBtn = document.getElementById('scope-cam-shoot-btn');
  const histCanvas = document.getElementById('scope-cam-histogram');
  const histClipEl = document.getElementById('scope-cam-clip');
  const flashEl = document.getElementById('shutter-flash');
  const toastEl = document.getElementById('capture-toast');

  let toastTimer = null;
  function showToast(msg) {
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.classList.add('visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('visible'), 3400);
  }

  function triggerFlash() {
    if (!flashEl) return;
    flashEl.classList.add('flash');
    requestAnimationFrame(() => {
      requestAnimationFrame(() => flashEl.classList.remove('flash'));
    });
  }

  function getActiveCamera() {
    return TELESCOPE_CAMERAS.find((c) => c.id === cameraId) || TELESCOPE_CAMERAS[0];
  }

  function getActiveFilter() {
    return TELESCOPE_FILTERS.find((f) => f.id === filterId) || TELESCOPE_FILTERS[0];
  }

  function computeDeltaEV() {
    const expSec = EXP_STOPS[expIdx].sec;
    const iso = GAIN_STOPS[gainIdx].iso;
    return Math.log2(expSec / (1 / 250)) + Math.log2(iso / 100);
  }

  function populateCameraSelect() {
    if (!camSelectEl) return;
    const lang = getLang();
    camSelectEl.innerHTML = '';
    for (const cam of TELESCOPE_CAMERAS) {
      const opt = document.createElement('option');
      opt.value = cam.id;
      opt.textContent = lang === 'tr' ? cam.nameTr : cam.nameEn;
      camSelectEl.appendChild(opt);
    }
    camSelectEl.value = cameraId;
  }

  function syncUI() {
    const lang = getLang();
    const cam = getActiveCamera();
    const filt = getActiveFilter();
    const dEV = computeDeltaEV();

    if (toggleBtn) toggleBtn.classList.toggle('active', open);
    if (panelEl) panelEl.classList.toggle('open', open);

    if (camSelectEl && camSelectEl.value !== cameraId) {
      camSelectEl.value = cameraId;
    }
    if (camBadgeEl) {
      camBadgeEl.textContent = cam.sensorSpec;
    }

    // Subtle floating sensor viewfinder badge when a prime-focus camera or astro panel is active
    if (sensorHudBadgeEl) {
      const engaged = Boolean(telescopeController && telescopeController.isEngaged());
      const showSensorPill = engaged && (open || cam.sensorMode === 1 || filterId !== 0 || stackFrames > 1);
      sensorHudBadgeEl.classList.toggle('visible', showSensorPill);
      if (showSensorPill) {
        const st = telescopeController ? telescopeController.getStateSnapshot() : null;
        const platTag = st && st.platformMode === 'space' ? 'SPACE · ' : '';
        const stackTag = stackFrames > 1 ? ` · STACK ${stackFrames}×` : '';
        const roiTag = roiCropEnabled ? ' · ROI' : '';
        const adcTag = adcEnabled ? ' · ADC' : '';
        sensorHudBadgeEl.textContent = `${platTag}${cam.badge} · ${filt.code}${stackTag}${roiTag}${adcTag}`;
      }
    }

    filterBtns.forEach((btn) => {
      btn.classList.toggle('active', Number(btn.dataset.filter) === filterId);
    });

    if (expSliderEl) expSliderEl.value = String(expIdx);
    if (expValEl) expValEl.textContent = EXP_STOPS[expIdx].label;

    if (gainSliderEl) gainSliderEl.value = String(gainIdx);
    if (gainValEl) {
      const g = GAIN_STOPS[gainIdx];
      gainValEl.textContent = `${g.db} dB (ISO ${g.iso})`;
    }

    if (evValEl) {
      const sign = dEV > 0.05 ? '+' : '';
      evValEl.textContent = `${sign}${dEV.toFixed(1)} EV`;
    }

    if (gammaSliderEl) gammaSliderEl.value = String(Math.round(gamma * 100));
    if (gammaValEl) gammaValEl.textContent = gamma.toFixed(2);

    if (waveletSliderEl) waveletSliderEl.value = String(Math.round(waveletPct));
    if (waveletValEl) waveletValEl.textContent = `${Math.round(waveletPct)}%`;

    if (mineralSliderEl) {
      mineralSliderEl.value = String(Math.round(mineralPct));
      const monoLock = cam.mono || filterId === 2;
      mineralSliderEl.disabled = monoLock;
    }
    if (mineralValEl) {
      const monoLock = cam.mono || filterId === 2;
      mineralValEl.textContent = monoLock ? 'MONO' : `${Math.round(mineralPct)}%`;
    }

    stackBtns.forEach((btn) => {
      btn.classList.toggle('active', Number(btn.dataset.stack) === stackFrames);
    });

    if (roiBtn) {
      roiBtn.classList.toggle('active', roiCropEnabled);
      roiBtn.textContent = roiCropEnabled
        ? (lang === 'tr' ? 'AÇIK' : 'ON')
        : (lang === 'tr' ? 'KAPALI' : 'OFF');
    }

    if (adcBtn) {
      adcBtn.classList.toggle('active', adcEnabled);
      adcBtn.textContent = adcEnabled
        ? (lang === 'tr' ? 'AÇIK' : 'ON')
        : (lang === 'tr' ? 'KAPALI' : 'OFF');
    }

    if (stampBtn) {
      stampBtn.classList.toggle('active', stampEnabled);
      stampBtn.textContent = stampEnabled
        ? (lang === 'tr' ? 'AÇIK' : 'ON')
        : (lang === 'tr' ? 'KAPALI' : 'OFF');
    }

    if (shootBtn) {
      const expW = roiCropEnabled && cam.sensorMode === 0 ? 3840 : cam.outW;
      const expH = roiCropEnabled && cam.sensorMode === 0 ? 2160 : cam.outH;
      shootBtn.textContent = capturing
        ? (lang === 'tr' ? '4K Çekiliyor...' : 'Capturing 4K...')
        : (lang === 'tr' ? `4K UHD Çek (${expW}×${expH})` : `Capture 4K (${expW}×${expH})`);
      shootBtn.disabled = capturing;
    }
  }

  /**
   * Returns real-time shader parameters consumed by `telescopePost.updateOptics(...)` every frame.
   */
  function getShaderProfile() {
    const cam = getActiveCamera();
    const dEV = computeDeltaEV();
    const expMult = dEV >= 0
      ? Math.pow(2, dEV * 0.85)
      : Math.pow(2, dEV * 0.72);

    // Subtle physically scaled sensor shot/read noise (emerges cleanly above +12 dB gain!)
    const gainNorm = gainIdx / (GAIN_STOPS.length - 1);
    const noiseAmount = gainNorm > 0.15
      ? Math.pow(gainNorm, 1.75) * 0.048 * cam.noiseScale
      : 0.0;

    return {
      enabled: true,
      cameraId: cam.id,
      sensorMode: cam.sensorMode,
      sensorAspect: cam.sensorAspect,
      filterType: filterId,
      mono: cam.mono,
      mineralBoost: mineralPct / 100,
      waveletSharp: waveletPct / 100,
      gamma,
      exposureMult: THREE.MathUtils.clamp(expMult, 0.08, 120),
      noiseAmount,
      caFactor: cam.caFactor,
      vignetteStrength: cam.vignetteStrength,
      adcEnabled,
      stackFrames,
      deltaEV: dEV,
    };
  }

  /**
   * Drives realistic background star visibility inside Telescope Mode based on live camera Exposure/Gain.
   */
  function getStarExposureDeltaEV() {
    const dEV = computeDeltaEV();
    // Narrowband / IR filters dim faint stars slightly, while long exposure + high gain reveals rich starfields!
    const filterPenalty = filterId === 3 ? -1.4 : filterId === 2 ? -0.6 : 0.0;
    return THREE.MathUtils.clamp(0.35 + dEV * 0.72 + filterPenalty, -2.5, 6.5);
  }

  /**
   * Renders a zero-stall live scientific luminance histogram into `#scope-cam-histogram` (~10 Hz).
   */
  function updateHistogram(scopeFrame, nowMs) {
    if (!open || !histCanvas || nowMs - lastHistMs < 95) return;
    lastHistMs = nowMs;

    const ctx = histCanvas.getContext('2d');
    if (!ctx) return;

    const w = histCanvas.width;
    const h = histCanvas.height;
    ctx.clearRect(0, 0, w, h);

    // Subtle dark-room grid lines (25%, 50%, 75%)
    ctx.strokeStyle = 'rgba(255,255,255,0.07)';
    ctx.lineWidth = 1;
    for (let i = 1; i <= 3; i++) {
      const gx = Math.round((w * i) / 4) + 0.5;
      ctx.beginPath();
      ctx.moveTo(gx, 0);
      ctx.lineTo(gx, h);
      ctx.stroke();
    }

    const dEV = computeDeltaEV();
    const illum = scopeFrame && scopeFrame.ephemeris ? scopeFrame.ephemeris.illumination : 0.5;
    const sunAlt = scopeFrame && scopeFrame.telemetry ? scopeFrame.telemetry.sunAltitudeDeg : -20;
    const dayFloor = THREE.MathUtils.smoothstep(sunAlt, -4, 14) * (filterId === 2 ? 0.05 : filterId === 3 ? 0.08 : 0.34);

    // Synthesize physically grounded lunar brightness distribution (dark sky peak + maria + bright highlands)
    const expGain = Math.pow(2, dEV * 0.72);
    const invGamma = 1.0 / Math.max(0.25, gamma);
    const tone = (x) => {
      const y = (x * expGain) / (1.0 + x * expGain * 0.85);
      return THREE.MathUtils.clamp(Math.pow(Math.max(0, y), invGamma), 0, 1);
    };

    const skyBin = tone(0.008 + dayFloor * 0.25);
    const earthshineBin = tone(0.025 + dayFloor * 0.2);
    const mariaBin = tone(0.32);
    const highlandBin = tone(0.76);
    const peakRimBin = tone(1.18);

    const bins = 48;
    const vals = new Float32Array(bins);
    let maxVal = 0.01;
    let clippedEnergy = 0;

    for (let b = 0; b < bins; b++) {
      const x = b / (bins - 1);
      const gSky = Math.exp(-Math.pow((x - skyBin) / 0.055, 2)) * (0.95 - illum * 0.35);
      const gEs = Math.exp(-Math.pow((x - earthshineBin) / 0.065, 2)) * (1.0 - illum) * 0.42;
      const gMaria = Math.exp(-Math.pow((x - mariaBin) / 0.11, 2)) * (0.28 + illum * 0.58);
      const gHigh = Math.exp(-Math.pow((x - highlandBin) / 0.13, 2)) * (0.35 + illum * 0.65);
      const gRim = Math.exp(-Math.pow((x - peakRimBin) / 0.075, 2)) * (0.18 + illum * 0.42);
      const v = gSky + gEs + gMaria + gHigh + gRim;
      vals[b] = v;
      if (v > maxVal) maxVal = v;
      if (b >= bins - 2) clippedEnergy += v;
    }

    const isClipped = peakRimBin > 0.945 && clippedEnergy > 0.18;
    if (histClipEl) {
      histClipEl.classList.toggle('active', isClipped);
    }

    // Draw smooth filled scientific histogram curve
    const grad = ctx.createLinearGradient(0, 0, w, 0);
    if (filterId === 3) {
      grad.addColorStop(0, 'rgba(220, 90, 80, 0.35)');
      grad.addColorStop(1, 'rgba(255, 140, 120, 0.72)');
    } else if (filterId === 4) {
      grad.addColorStop(0, 'rgba(95, 155, 240, 0.35)');
      grad.addColorStop(1, 'rgba(150, 200, 255, 0.72)');
    } else {
      grad.addColorStop(0, 'rgba(190, 200, 215, 0.30)');
      grad.addColorStop(0.85, 'rgba(235, 240, 248, 0.68)');
      grad.addColorStop(1, isClipped ? 'rgba(243, 146, 98, 0.92)' : 'rgba(255, 255, 255, 0.78)');
    }

    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(0, h);
    for (let b = 0; b < bins; b++) {
      const px = (b / (bins - 1)) * w;
      const py = h - (vals[b] / maxVal) * (h - 5);
      ctx.lineTo(px, py);
    }
    ctx.lineTo(w, h);
    ctx.closePath();
    ctx.fill();
  }

  /**
   * Stamps a clean minimal Observatory / FITS-style scientific data strip on the bottom of the 4K PNG.
   */
  function drawScientificPlateStamp(canvas, state, roiUsed = false) {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const w = canvas.width;
    const h = canvas.height;
    const barH = Math.round(Math.max(76, h * 0.044));
    const padX = Math.round(w * 0.022);

    ctx.save();
    // Sleek dark translucent observatory footer plate
    ctx.fillStyle = 'rgba(4, 5, 8, 0.88)';
    ctx.fillRect(0, h - barH, w, barH);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.fillRect(0, h - barH, w, Math.max(1, Math.round(h * 0.0008)));

    const cam = getActiveCamera();
    const filt = getActiveFilter();
    const expStr = EXP_STOPS[expIdx].label;
    const gainStr = `${GAIN_STOPS[gainIdx].db}dB / ISO ${GAIN_STOPS[gainIdx].iso}`;
    const stackStr = stackFrames > 1 ? `STACK ${stackFrames}×` : 'SINGLE FRAME';
    const isSpace = Boolean(state && state.platformMode === 'space');
    const platformTag = isSpace ? 'SPACE TELESCOPE' : 'GROUND TELESCOPE';
    const adcStr = !isSpace && adcEnabled ? ' · ADC ON' : '';
    const roiStr = roiUsed ? ' · ROI AUTO-FRAME' : '';
    const lang = getLang();

    const topo = state && state.telemetry ? state.telemetry : null;
    const eph = state && state.ephemeris ? state.ephemeris : null;
    const spec = state && state.targetSpec ? state.targetSpec : null;
    const targetName = spec ? (lang === 'tr' ? spec.nameTr : spec.nameEn).toUpperCase() : 'MOON';
    const isMoon = !state || state.targetId === 'moon';
    const isIss = Boolean(state && state.targetId === 'iss');

    const phaseName = isMoon && eph && getPhaseName ? getPhaseName(eph.phaseKey) : '';
    const illumPct = topo && Number.isFinite(topo.illumination) ? `${(topo.illumination * 100).toFixed(1)}%` : '—';
    const distText = topo
      ? (isMoon || isIss
          ? `${Math.round(topo.distKm).toLocaleString()} km`
          : `${topo.distAU.toFixed(3)} AU (${(topo.distKm / 1e6).toFixed(1)}M km)`)
      : '—';
    const magApp = topo && Number.isFinite(topo.magnitude) ? `${topo.magnitude >= 0 ? '+' : ''}${topo.magnitude.toFixed(1)}m` : '';
    const altAz = topo ? `ALT ${topo.altitudeDeg >= 0 ? '+' : ''}${topo.altitudeDeg.toFixed(1)}° · AZ ${topo.azimuthDeg.toFixed(1)}°` : '';
    const obsName = (state && state.observerName) || 'Earth Observatory';
    const coords = topo
      ? `${Math.abs(topo.latDeg).toFixed(2)}°${topo.latDeg >= 0 ? 'N' : 'S'} ${Math.abs(topo.lonDeg).toFixed(2)}°${topo.lonDeg >= 0 ? 'E' : 'W'}`
      : '';
    const raDecStr = topo ? `${formatRaHms(topo.raHours)} ${formatDecDms(topo.decDeg)}` : '';
    const utcStr = eph && eph.date ? eph.date.toISOString().replace('T', ' ').slice(0, 19) + ' UTC' : new Date().toISOString().slice(0, 19) + ' UTC';
    const tfovLabel = state
      ? (state.tfovDeg < 0.05 ? `${(state.tfovDeg * 3600).toFixed(0)}″` : `${state.tfovDeg.toFixed(2)}°`)
      : '';
    const magStr = state ? `${Math.round(state.magnification)}× · TFOV ${tfovLabel}` : '';

    const fontMain = Math.round(barH * 0.28);
    const fontSub = Math.round(barH * 0.22);

    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(255, 255, 255, 0.95)';
    ctx.font = `600 ${fontMain}px "IBM Plex Mono", monospace`;
    ctx.textAlign = 'left';
    ctx.fillText(
      `SELENO OBSERVATORY · ${platformTag} · ${targetName} · ${cam.badge}`,
      padX,
      h - barH * 0.64
    );

    ctx.fillStyle = 'rgba(205, 212, 224, 0.78)';
    ctx.font = `400 ${fontSub}px "IBM Plex Mono", monospace`;
    ctx.fillText(
      `EXP ${expStr} · GAIN ${gainStr} · γ ${gamma.toFixed(2)} · WVL ${Math.round(waveletPct)}% · ${filt.code} · ${stackStr}${adcStr}${roiStr}`,
      padX,
      h - barH * 0.28
    );

    ctx.textAlign = 'right';
    ctx.fillStyle = 'rgba(255, 255, 255, 0.90)';
    ctx.font = `500 ${fontMain}px "IBM Plex Mono", monospace`;
    const rightTopText = isSpace
      ? `ORBITAL DIFFRACTION-LIMITED · ${raDecStr}`
      : `${obsName} (${coords}) · ${altAz}`;
    ctx.fillText(
      rightTopText,
      w - padX,
      h - barH * 0.64
    );

    ctx.fillStyle = 'rgba(205, 212, 224, 0.78)';
    ctx.font = `400 ${fontSub}px "IBM Plex Mono", monospace`;
    const extraRight = isIss && topo
      ? `${topo.speedKmS.toFixed(2)} km/s · ${Math.round(topo.orbitAltKm)} km LEO`
      : (isMoon ? `${phaseName} (${illumPct})` : `${magApp} · ${illumPct}`);
    ctx.fillText(
      `${magStr} · ${distText} · ${extraRight} · ${utcStr}`,
      w - padX,
      h - barH * 0.28
    );
    ctx.restore();
  }

  /**
   * Captures a true Native 4K UHD (3840px) scientific PNG directly from the active Telescope Camera!
   * When Auto-Frame / Planetary Crop (ROI) is enabled, automatically computes the exact native telephoto FOV
   * so planets, Saturn's rings, or the ISS fill ~56% of the 4K plate with zero upscaling blur!
   */
  async function capture4K() {
    if (capturing || !telescopeController || !telescopeController.isEngaged()) return;
    capturing = true;
    syncUI();

    const lang = getLang();
    const cam = getActiveCamera();
    const filt = getActiveFilter();
    const state = telescopeController.getStateSnapshot();

    // Compute optional native 4K Auto-Frame / Planetary Crop (ROI) FOV:
    // NEVER silently crop away the sky when user is viewing wide sky (< 12x), panned to stars, or unbound!
    let roiFovDeg = null;
    const allowRoi =
      roiCropEnabled &&
      state &&
      state.targetSelected !== false &&
      !state.isPannedAway &&
      state.magnification >= 12 &&
      state.telemetry &&
      state.targetSpec;
    if (allowRoi) {
      const spanMult = state.targetSpec.roiSpanMult || 1.55;
      const targetSpanDeg = Math.max(0.001, state.telemetry.angularDiameterDeg * spanMult);
      const idealRoiFov = targetSpanDeg / 0.56;
      if (state.targetId === 'moon' && state.tfovDeg < idealRoiFov) {
        roiFovDeg = null;
      } else {
        roiFovDeg = Math.min(idealRoiFov, Math.max(idealRoiFov * 0.45, state.tfovDeg));
      }
    }

    const isWideOpenSky = Boolean(state && state.magnification < 10 && cam.sensorMode === 0);
    const outW = (roiFovDeg || isWideOpenSky) && cam.sensorMode === 0 ? 3840 : cam.outW;
    const outH = (roiFovDeg || isWideOpenSky) && cam.sensorMode === 0 ? 2160 : cam.outH;

    showToast(
      lang === 'tr'
        ? `4K UHD (${outW}×${outH}) hazırlanıyor${roiFovDeg ? ' · Auto-Frame ROI' : ''}...`
        : `Preparing 4K UHD (${outW}×${outH})${roiFovDeg ? ' · Auto-Frame ROI' : ''}...`
    );

    let cleanupTiles = null;
    let activePair = null;
    try {
      const pair = getActiveRenderPair ? getActiveRenderPair() : { scene, camera, isMoon: true };
      activePair = pair;

      // 1. For Moon: enable full 116-step C2 shadows & preload high-res zero-shadow LROC tiles
      if (pair.isMoon) {
        if (lunarSurface && lunarSurface.setCaptureQuality) {
          lunarSurface.setCaptureQuality(true);
        }
        const mq = getMoonQuadtree ? getMoonQuadtree() : null;
        if (mq && mq.prepareZeroShadow4KCapture) {
          cleanupTiles = await mq.prepareZeroShadow4KCapture(pair.camera, () => {}, 6000);
        }
      }

      // 2. Scale star & planet pinpoint sprites proportionally for native 4K resolution before rendering!
      const liveDpr = renderer ? renderer.getPixelRatio() : 1;
      const starScale4k = THREE.MathUtils.clamp(
        (Math.hypot(outW, outH) / Math.max(1, Math.hypot(window.innerWidth * liveDpr, window.innerHeight * liveDpr))) * 1.25,
        1.4,
        4.2
      );
      if (pair.isMoon && spaceEnv && spaceEnv.setCapturePointScale) {
        spaceEnv.setCapturePointScale(starScale4k);
      } else if (!pair.isMoon && pair.setCapturePointScale) {
        pair.setCapturePointScale(starScale4k);
      }

      // Render native 4K UHD offscreen sensor frame through full telescope+optics+diffraction GLSL pipeline
      const freezeSeeing = stackFrames >= 16;
      const outCanvas = telescopePost.renderCapture4K(pair.scene, pair.camera, outW, outH, freezeSeeing, roiFovDeg);

      if (pair.isMoon && spaceEnv && spaceEnv.setCapturePointScale) {
        spaceEnv.setCapturePointScale(1.0);
      } else if (!pair.isMoon && pair.setCapturePointScale) {
        pair.setCapturePointScale(1.0);
      }

      // 3. Optional Observatory Scientific Telemetry Strip at bottom edge
      if (stampEnabled) {
        drawScientificPlateStamp(outCanvas, state, Boolean(roiFovDeg));
      }

      // 4. Trigger crisp shutter flash & download lossless 4K PNG
      triggerFlash();
      const stampUtc = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const tSlug = (state && state.targetId) || 'moon';
      const pSlug = state && state.platformMode === 'space' ? 'Space' : 'Ground';
      const filename = `SELENO_${pSlug}Telescope_${tSlug}_${cam.id}_${filt.code}_4K_${stampUtc}.png`;

      await new Promise((resolve) => {
        outCanvas.toBlob(
          (blob) => {
            if (blob) {
              const dlUrl = URL.createObjectURL(blob);
              const a = document.createElement('a');
              a.href = dlUrl;
              a.download = filename;
              document.body.appendChild(a);
              a.click();
              document.body.removeChild(a);
              setTimeout(() => URL.revokeObjectURL(dlUrl), 4000);
            }
            resolve();
          },
          'image/png'
        );
      });

      showToast(
        lang === 'tr'
          ? `4K UHD Plaka İndirildi · ${outW}×${outH} (${filt.code})`
          : `4K UHD Plate Saved · ${outW}×${outH} (${filt.code})`
      );
    } catch (err) {
      console.error('Telescope 4K Capture Error:', err);
      showToast(lang === 'tr' ? '4K çekim sırasında hata oluştu' : '4K capture failed');
    } finally {
      if (spaceEnv && spaceEnv.setCapturePointScale) spaceEnv.setCapturePointScale(1.0);
      if (activePair && activePair.setCapturePointScale) activePair.setCapturePointScale(1.0);
      if (cleanupTiles) cleanupTiles();
      if (lunarSurface && lunarSurface.setCaptureQuality) {
        lunarSurface.setCaptureQuality(false);
      }
      capturing = false;
      syncUI();
    }
  }

  function applyPreset(presetKey) {
    if (presetKey === 'craterIr') {
      cameraId = 'ir685';
      filterId = 2;
      expIdx = 3;      // 1/500 s
      gainIdx = 1;     // 6 dB
      gamma = 1.04;
      waveletPct = 55;
      mineralPct = 0;
      stackFrames = 64;
      adcEnabled = true;
    } else if (presetKey === 'mineral') {
      cameraId = 'fullframe';
      filterId = 1;    // ND 0.9 Polarizer
      expIdx = 4;      // 1/250 s
      gainIdx = 0;     // 0 dB
      gamma = 1.06;
      waveletPct = 24;
      mineralPct = 85;
      stackFrames = 16;
      adcEnabled = true;
    } else if (presetKey === 'earthshine') {
      cameraId = 'fullframe';
      filterId = 0;
      expIdx = 9;      // 1/4 s long exposure
      gainIdx = 3;     // 18 dB (ISO 800)
      gamma = 1.15;
      waveletPct = 10;
      mineralPct = 15;
      stackFrames = 16;
      adcEnabled = true;
    } else if (presetKey === 'visual') {
      cameraId = 'eyepiece';
      filterId = 0;
      expIdx = 4;      // 1/250 s
      gainIdx = 0;
      gamma = 1.0;
      waveletPct = 0;
      mineralPct = 0;
      stackFrames = 1;
      adcEnabled = false;
    }
    syncUI();
  }

  function setOpen(nextOpen) {
    open = Boolean(nextOpen);
    if (onPanelToggle) onPanelToggle(open);
    syncUI();
  }

  function onTelescopeStateChange(state) {
    if (!state || !state.active) {
      open = false;
    }
    syncUI();
  }

  // --- EVENT WIRING ---
  toggleBtn?.addEventListener('click', () => setOpen(!open));
  closeBtn?.addEventListener('click', () => setOpen(false));

  camSelectEl?.addEventListener('change', (e) => {
    cameraId = e.target.value;
    const cam = getActiveCamera();
    filterId = cam.defaultFilter;
    waveletPct = cam.defaultWavelet;
    if (cam.mono) mineralPct = 0;
    syncUI();
  });

  filterBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      filterId = Number(btn.dataset.filter) || 0;
      syncUI();
    });
  });

  expSliderEl?.addEventListener('input', (e) => {
    expIdx = THREE.MathUtils.clamp(Number(e.target.value), 0, EXP_STOPS.length - 1);
    syncUI();
  });

  gainSliderEl?.addEventListener('input', (e) => {
    gainIdx = THREE.MathUtils.clamp(Number(e.target.value), 0, GAIN_STOPS.length - 1);
    syncUI();
  });

  gammaSliderEl?.addEventListener('input', (e) => {
    gamma = THREE.MathUtils.clamp(Number(e.target.value) / 100, 0.6, 1.6);
    syncUI();
  });

  waveletSliderEl?.addEventListener('input', (e) => {
    waveletPct = THREE.MathUtils.clamp(Number(e.target.value), 0, 100);
    syncUI();
  });

  mineralSliderEl?.addEventListener('input', (e) => {
    mineralPct = THREE.MathUtils.clamp(Number(e.target.value), 0, 100);
    syncUI();
  });

  stackBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const n = Number(btn.dataset.stack);
      if (STACK_OPTIONS.includes(n)) {
        stackFrames = n;
        syncUI();
      }
    });
  });

  roiBtn?.addEventListener('click', () => {
    roiCropEnabled = !roiCropEnabled;
    syncUI();
  });

  adcBtn?.addEventListener('click', () => {
    adcEnabled = !adcEnabled;
    syncUI();
  });

  stampBtn?.addEventListener('click', () => {
    stampEnabled = !stampEnabled;
    syncUI();
  });

  presetBtns.forEach((btn) => {
    btn.addEventListener('click', () => applyPreset(btn.dataset.preset));
  });

  shootBtn?.addEventListener('click', () => capture4K());

  // Prevent scroll events inside the camera deck from zooming the telescope eyepiece behind it
  panelEl?.addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });

  populateCameraSelect();
  syncUI();

  return {
    setOpen,
    isOpen: () => open,
    isCapturing: () => capturing,
    getShaderProfile,
    getStarExposureDeltaEV,
    updateHistogram,
    capture4K,
    applyPreset,
    onTelescopeStateChange,
    refreshLang: () => {
      populateCameraSelect();
      syncUI();
    },
  };
}
