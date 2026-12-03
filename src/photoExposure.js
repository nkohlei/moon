import * as THREE from 'three';

/**
 * Physical Camera Exposure & Photo Mode Controller (Shutter Speed + ISO Sensitivity + Lens Reflections).
 *
 * Calibrated around nominal orbital lunar daylight exposure:
 *   1/250 s @ ISO 100 -> ΔEV = 0.0 (matches default Normal Mode visual balance!)
 *
 * In Normal Mode (default):
 *   - Preserves exact default exposure (1.18), Sun optics (1.0x), and automatic solar-glare star dimming.
 *
 * In Photo Mode:
 *   - Real photographic Shutter Speed stops (1/4000 s .. 4 s) & ISO stops (ISO 50 .. ISO 12800).
 *   - ΔEV physically drives:
 *       1. Scene tone-mapping exposure (Moon highlights, craters & dark-side Earthshine)
 *       2. Magnitude-tiered starfield visibility & density (fast shutter = pitch-black Apollo sky;
 *          long exposure = blazing 11,800-star deep-space sky!)
 *       3. Solar optical bloom intensity & starburst reach
 *   - Independent toggle for Camera Lens Reflections (lens flare / bokeh ghosts / caustic arcs).
 */

const SHUTTER_STOPS = [
  { label: '1/4000 s', sec: 1 / 4000 },
  { label: '1/2000 s', sec: 1 / 2000 },
  { label: '1/1000 s', sec: 1 / 1000 },
  { label: '1/500 s',  sec: 1 / 500 },
  { label: '1/250 s',  sec: 1 / 250 }, // index 4 = nominal
  { label: '1/125 s',  sec: 1 / 125 },
  { label: '1/60 s',   sec: 1 / 60 },
  { label: '1/30 s',   sec: 1 / 30 },
  { label: '1/15 s',   sec: 1 / 15 },
  { label: '1/4 s',    sec: 1 / 4 },
  { label: '1 s',      sec: 1 },
  { label: '4 s',      sec: 4 },
];

const ISO_STOPS = [50, 100, 200, 400, 800, 1600, 3200, 6400, 12800];

const BASE_EXPOSURE = 1.18;
const NOMINAL_SHUTTER_IDX = 4; // 1/250 s
const NOMINAL_ISO_IDX = 1;     // ISO 100

export function createPhotoExposureController({ renderer, lensFlare, spaceEnv, getLang }) {
  let photoMode = false;
  let shutterIdx = NOMINAL_SHUTTER_IDX;
  let isoIdx = NOMINAL_ISO_IDX;
  let lensReflections = true;
  let evDelta = 0;

  const panelEl = document.getElementById('photo-panel');
  const toggleBtn = document.getElementById('photo-toggle');
  const closeBtn = document.getElementById('close-photo');
  const shutterSlider = document.getElementById('shutter-slider');
  const isoSlider = document.getElementById('iso-slider');
  const shutterValEl = document.getElementById('shutter-val');
  const isoValEl = document.getElementById('iso-val');
  const evValEl = document.getElementById('ev-val');
  const starMeterEl = document.getElementById('meter-stars');
  const sunMeterEl = document.getElementById('meter-sun');
  const surfMeterEl = document.getElementById('meter-surface');
  const reflBtn = document.getElementById('lens-refl-toggle');

  function computeEV() {
    const s = SHUTTER_STOPS[shutterIdx].sec;
    const iso = ISO_STOPS[isoIdx];
    return Math.log2(s / (1 / 250)) + Math.log2(iso / 100);
  }

  function applyOptics() {
    evDelta = photoMode ? computeEV() : 0;

    // 1. Renderer physical tone-mapping exposure
    if (photoMode) {
      renderer.toneMappingExposure = THREE.MathUtils.clamp(
        BASE_EXPOSURE * Math.pow(2, evDelta * 0.56),
        0.18,
        7.8
      );
    } else {
      renderer.toneMappingExposure = BASE_EXPOSURE;
    }

    // 2. Solar optical bloom & diffraction scale + lens reflections toggle
    const sunBloomScale = photoMode
      ? THREE.MathUtils.clamp(Math.pow(2, evDelta * 0.22), 0.34, 2.35)
      : 1.0;
    lensFlare.setExposureScale(sunBloomScale);
    lensFlare.setEnabled(photoMode ? lensReflections : true);

    syncUI();
  }

  function syncUI() {
    const lang = getLang();
    if (toggleBtn) toggleBtn.classList.toggle('active', photoMode);
    if (panelEl) panelEl.classList.toggle('open', photoMode);

    if (shutterSlider) shutterSlider.value = String(shutterIdx);
    if (isoSlider) isoSlider.value = String(isoIdx);
    if (shutterValEl) shutterValEl.textContent = SHUTTER_STOPS[shutterIdx].label;
    if (isoValEl) isoValEl.textContent = `ISO ${ISO_STOPS[isoIdx]}`;

    const curEV = computeEV();
    if (evValEl) {
      const sign = curEV > 0.05 ? '+' : '';
      evValEl.textContent = `${sign}${curEV.toFixed(1)} EV`;
    }

    if (reflBtn) {
      reflBtn.classList.toggle('active', lensReflections);
      reflBtn.textContent = lensReflections
        ? (lang === 'tr' ? 'AÇIK' : 'ON')
        : (lang === 'tr' ? 'KAPALI' : 'OFF');
    }

    // Live physical response meters
    const glare = lensFlare.getSunGlare();
    const starEff = THREE.MathUtils.clamp(((curEV - glare * 1.5) + 2.8) / 7.2, 0, 1);
    const sunEff = THREE.MathUtils.clamp((curEV + 3.5) / 8.5, 0.12, 1);
    const surfEff = THREE.MathUtils.clamp((curEV + 3.2) / 7.5, 0.08, 1);

    if (starMeterEl) starMeterEl.style.width = `${Math.round(starEff * 100)}%`;
    if (sunMeterEl) sunMeterEl.style.width = `${Math.round(sunEff * 100)}%`;
    if (surfMeterEl) surfMeterEl.style.width = `${Math.round(surfEff * 100)}%`;
  }

  function setPhotoMode(active) {
    photoMode = Boolean(active);
    document.body.classList.toggle('photo-mode-open', photoMode);
    applyOptics();
  }

  function applyPreset(name) {
    if (name === 'nominal') {
      shutterIdx = NOMINAL_SHUTTER_IDX; // 1/250 s
      isoIdx = NOMINAL_ISO_IDX;         // ISO 100
      lensReflections = true;
    } else if (name === 'apollo') {
      shutterIdx = 2; // 1/1000 s
      isoIdx = 1;     // ISO 100 (pitch-black starless Apollo lunar daylight!)
      lensReflections = true;
    } else if (name === 'astro') {
      shutterIdx = 10; // 1 s
      isoIdx = 5;      // ISO 1600 (deep-space stars & lunar Earthshine!)
      lensReflections = true;
    }
    applyOptics();
  }

  toggleBtn?.addEventListener('click', () => setPhotoMode(!photoMode));
  closeBtn?.addEventListener('click', () => setPhotoMode(false));

  shutterSlider?.addEventListener('input', (e) => {
    shutterIdx = THREE.MathUtils.clamp(parseInt(e.target.value, 10) || 0, 0, SHUTTER_STOPS.length - 1);
    applyOptics();
  });

  isoSlider?.addEventListener('input', (e) => {
    isoIdx = THREE.MathUtils.clamp(parseInt(e.target.value, 10) || 0, 0, ISO_STOPS.length - 1);
    applyOptics();
  });

  reflBtn?.addEventListener('click', () => {
    lensReflections = !lensReflections;
    applyOptics();
  });

  document.getElementById('photo-presets')?.addEventListener('click', (e) => {
    const btn = e.target.closest('.photo-preset-btn');
    if (!btn) return;
    applyPreset(btn.dataset.preset);
  });

  // Per-frame update: feeds current EV + live solar glare into the 3-tier starfield!
  function update(sunGlareLevel) {
    spaceEnv.setStarExposure(photoMode ? evDelta : 0, sunGlareLevel, photoMode);
    if (photoMode && starMeterEl) {
      const starEff = THREE.MathUtils.clamp(((evDelta - sunGlareLevel * 1.5) + 2.8) / 7.2, 0, 1);
      starMeterEl.style.width = `${Math.round(starEff * 100)}%`;
    }
  }

  applyOptics();

  return {
    update,
    setPhotoMode,
    isPhotoMode: () => photoMode,
    refreshLang: syncUI,
  };
}
