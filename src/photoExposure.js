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

const BASE_EXPOSURE = 0.62;
const NOMINAL_SHUTTER_IDX = 4; // 1/250 s
const NOMINAL_ISO_IDX = 1;     // ISO 100

export function createPhotoExposureController({
  scene,
  camera,
  renderer,
  lensFlare,
  spaceEnv,
  lunarSurface,
  camController,
  getMoonQuadtree,
  getSunWorldPos,
  getLang,
  onPhotoModeChange,
}) {
  let photoMode = false;
  let shutterIdx = NOMINAL_SHUTTER_IDX;
  let isoIdx = NOMINAL_ISO_IDX;
  let lensReflections = true;
  let starsVisible = true;
  let evDelta = 0;
  let capturing = false;

  // Crop viewfinder state
  let cropActive = false;
  let cropDragging = false;
  let cropStart = { x: 0, y: 0 };
  let cropRect = null; // { rx, ry, rw, rh }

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
  const starsBtn = document.getElementById('stars-vis-toggle');
  const pan2dBtn = document.getElementById('pan-2d-toggle');
  const pan2dResetBtn = document.getElementById('pan-2d-reset');
  const pan2dZoomEl = document.getElementById('pan-2d-zoom');

  const cropBtn = document.getElementById('photo-crop-btn');
  const fullBtn = document.getElementById('photo-full-btn');
  const cropOverlay = document.getElementById('photo-crop-overlay');
  const cropBoxEl = document.getElementById('crop-box');
  const cropDimsEl = document.getElementById('crop-dims');
  const cropActionsEl = document.getElementById('crop-actions');
  const cropShootBtn = document.getElementById('crop-shoot-btn');
  const cropResetBtn = document.getElementById('crop-reset-btn');
  const cropCancelBtn = document.getElementById('crop-cancel-btn');
  const cropAbortBtn = document.getElementById('crop-abort-btn');
  const flashEl = document.getElementById('shutter-flash');
  const toastEl = document.getElementById('capture-toast');
  const _sunPosScratch = new THREE.Vector3();

  function computeEV() {
    const s = SHUTTER_STOPS[shutterIdx].sec;
    const iso = ISO_STOPS[isoIdx];
    return Math.log2(s / (1 / 250)) + Math.log2(iso / 100);
  }

  function applyOptics() {
    evDelta = photoMode ? computeEV() : 0;

    // 1. Renderer physical tone-mapping exposure (true photographic stop math: 2^ΔEV!)
    //    Allows realistic ~13-stop dynamic range between sunlit lunar highlands and deep nightside Earthshine/starlight.
    if (photoMode) {
      const expFactor = evDelta >= 0
        ? Math.pow(2, evDelta)
        : Math.pow(2, evDelta * 0.72);
      renderer.toneMappingExposure = THREE.MathUtils.clamp(
        BASE_EXPOSURE * expFactor,
        0.08,
        200000
      );
    } else {
      renderer.toneMappingExposure = BASE_EXPOSURE;
    }

    // 2. Solar optical bloom & diffraction scale + lens reflections + stars visibility toggles
    const sunBloomScale = photoMode
      ? THREE.MathUtils.clamp(Math.pow(2, evDelta * 0.22), 0.34, 2.35)
      : 1.0;
    lensFlare.setExposureScale(sunBloomScale);
    lensFlare.setEnabled(photoMode ? lensReflections : true);
    spaceEnv.setStarsVisible(photoMode ? starsVisible : true);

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

    if (starsBtn) {
      starsBtn.classList.toggle('active', starsVisible);
      starsBtn.textContent = starsVisible
        ? (lang === 'tr' ? 'AÇIK' : 'ON')
        : (lang === 'tr' ? 'KAPALI' : 'OFF');
    }

    syncPan2DUI();

    // Live physical response meters (matched to calibrated sparser star reference curve!)
    const glare = lensFlare.getSunGlare();
    const starEff = starsVisible
      ? THREE.MathUtils.clamp(((curEV - glare * 1.65) + 1.85) / 6.8, 0, 1)
      : 0;
    const sunEff = THREE.MathUtils.clamp((curEV + 3.5) / 8.5, 0.12, 1);
    const surfEff = THREE.MathUtils.clamp((curEV + 3.2) / 7.5, 0.08, 1);

    if (starMeterEl) starMeterEl.style.width = `${Math.round(starEff * 100)}%`;
    if (sunMeterEl) sunMeterEl.style.width = `${Math.round(sunEff * 100)}%`;
    if (surfMeterEl) surfMeterEl.style.width = `${Math.round(surfEff * 100)}%`;
  }

  function syncPan2DUI() {
    const lang = getLang();
    const panOn = Boolean(camController && camController.is2DPanMode());
    const rect = camController ? camController.get2DViewRect() : { zoom: 1.0, isShifted: false };

    if (pan2dBtn) {
      pan2dBtn.classList.toggle('active', panOn);
      pan2dBtn.textContent = panOn
        ? (lang === 'tr' ? 'AÇIK' : 'ON')
        : (lang === 'tr' ? 'KAPALI' : 'OFF');
    }
    if (pan2dZoomEl) {
      pan2dZoomEl.textContent = `${rect.zoom.toFixed(1)}x`;
      pan2dZoomEl.classList.toggle('visible', panOn || rect.isShifted);
    }
    if (pan2dResetBtn) {
      pan2dResetBtn.disabled = !rect.isShifted;
      pan2dResetBtn.classList.toggle('visible', panOn || rect.isShifted);
    }
  }

  function setPhotoMode(active) {
    photoMode = Boolean(active);
    if (!photoMode) {
      if (cropActive) exitCropMode();
      if (camController) {
        camController.set2DPanMode(false);
        camController.reset2DFrame(true);
      }
    }
    document.body.classList.toggle('photo-mode-open', photoMode);
    if (onPhotoModeChange) onPhotoModeChange(photoMode);
    applyOptics();
  }

  // =========================================================================
  // TRUE NATIVE 4K ULTRA HD (3840px) AREA-SELECTION & FULL-FRAME CAPTURE
  // Uses Three.js camera.setViewOffset so even a small selected crop renders
  // natively at full 3840px 4K resolution with zero upscaling blur!
  // =========================================================================
  function compute4KDims(rw, rh) {
    const maxLong = Math.min(3840, renderer.capabilities.maxTextureSize || 4096);
    if (rw >= rh) {
      return {
        outW: maxLong,
        outH: Math.max(64, Math.round(maxLong * (rh / Math.max(1, rw)))),
      };
    }
    return {
      outW: Math.max(64, Math.round(maxLong * (rw / Math.max(1, rh)))),
      outH: maxLong,
    };
  }

  let toastTimer = null;
  function showToast(msg) {
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.classList.add('visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('visible'), 3200);
  }

  function triggerShutterFlash() {
    if (!flashEl) return;
    flashEl.classList.add('flash');
    requestAnimationFrame(() => {
      requestAnimationFrame(() => flashEl.classList.remove('flash'));
    });
  }

  async function captureRegion4K(rx, ry, rw, rh) {
    if (capturing) return;
    capturing = true;

    const winW = window.innerWidth;
    const winH = window.innerHeight;
    const safeRw = Math.max(10, Math.min(winW, rw));
    const safeRh = Math.max(10, Math.min(winH, rh));
    const safeRx = THREE.MathUtils.clamp(rx, 0, winW - safeRw);
    const safeRy = THREE.MathUtils.clamp(ry, 0, winH - safeRh);

    const { outW, outH } = compute4KDims(safeRw, safeRh);
    const lang = getLang();

    const prevDpr = renderer.getPixelRatio();
    const prevSize = new THREE.Vector2();
    renderer.getSize(prevSize);

    let cleanupCaptureTiles = null;
    try {
      showToast(
        lang === 'tr'
          ? `4K LROC uydu verileri hazırlanıyor (${outW} × ${outH})...`
          : `Preparing 4K LROC orbital data (${outW} × ${outH})...`
      );

      // Compose the active 2D optical sensor-shift & zoom with the selected crop/full-frame rectangle!
      const liveView = camController
        ? camController.get2DViewRect(winW, winH)
        : { x: 0, y: 0, w: winW, h: winH };
      const sensorRx = liveView.x + (safeRx / winW) * liveView.w;
      const sensorRy = liveView.y + (safeRy / winH) * liveView.h;
      const sensorRw = (safeRw / winW) * liveView.w;
      const sensorRh = (safeRh / winH) * liveView.h;

      // 1. Pre-stream dedicated zero-shadow 512px LROC albedo leaves + enable 128-step ray-marched solar shadows!
      if (lunarSurface && lunarSurface.setCaptureQuality) {
        lunarSurface.setCaptureQuality(true);
      }
      camera.setViewOffset(winW, winH, sensorRx, sensorRy, sensorRw, sensorRh);
      camera.updateProjectionMatrix();
      const qt = getMoonQuadtree ? getMoonQuadtree() : null;
      if (qt && qt.preloadForCapture) {
        const effectiveFullH = outH * (winH / Math.max(1, sensorRh));
        cleanupCaptureTiles = await qt.preloadForCapture(camera, effectiveFullH, {
          timeoutMs: 16000,
          onProgress: (done, total) => {
            showToast(
              lang === 'tr'
                ? `4K fiziksel yüzey & gölge hesaplanıyor (${done}/${total})...`
                : `Streaming 4K physical albedo & shadows (${done}/${total})...`
            );
          },
        });
      }

      // 2. Switch WebGL backbuffer to native 4K (1:1 DPR) BEFORE computing star/planet pixel densities
      renderer.setPixelRatio(1);
      renderer.setSize(outW, outH, false);
      camera.setViewOffset(winW, winH, sensorRx, sensorRy, sensorRw, sensorRh);
      camera.updateProjectionMatrix();

      // Match live viewport star visual weight 1:1 on the native 4K output canvas:
      // account for BOTH output-to-viewport scale AND live DPR (since capture runs at DPR=1)
      // so stars remain crisp, bright, and unmistakably visible in 4K PNGs even when viewed fit-to-screen!
      const resRatio = Math.hypot(outW, outH) / Math.max(1, Math.hypot(winW, winH));
      const starScale4k = THREE.MathUtils.clamp(resRatio * Math.max(1.0, prevDpr * 0.92) * 1.15, 1.5, 4.8);
      if (spaceEnv.setTelescopeSkyOptics) spaceEnv.setTelescopeSkyOptics(null);
      spaceEnv.setStarsVisible(photoMode ? starsVisible : true);
      spaceEnv.setStarExposure(photoMode ? evDelta : 0, lensFlare.getSunGlare(), photoMode, true);
      spaceEnv.setCapturePointScale(starScale4k);

      // 2b. Resolve any real Solar System planets inside the cropped 4K frustum at their EXACT real
      //     physical angular diameter & await their authentic 2K NASA surface/ring maps before rendering!
      if (spaceEnv.prepareForCapture) {
        await spaceEnv.prepareForCapture(camera, outW, outH);
      } else if (spaceEnv.syncCameraPosition) {
        spaceEnv.syncCameraPosition(camera, outH, true);
      }

      // Re-apply star visibility, exposure & 4K scale synchronously right before rendering
      // (prevents any async texture-load tick or resize from clobbering star uniforms!)
      renderer.setPixelRatio(1);
      renderer.setSize(outW, outH, false);
      spaceEnv.setStarsVisible(photoMode ? starsVisible : true);
      spaceEnv.setStarExposure(photoMode ? evDelta : 0, lensFlare.getSunGlare(), photoMode, true);
      spaceEnv.setCapturePointScale(starScale4k);

      // 3. Render selected frustum natively at true 4K Ultra HD resolution (hardware 4x MSAA backbuffer)
      renderer.render(scene, camera);

      // 4. Composite 4K WebGL frame + vector-sharp 4K Sun / lens optics
      const outCanvas = document.createElement('canvas');
      outCanvas.width = outW;
      outCanvas.height = outH;
      const outCtx = outCanvas.getContext('2d');
      outCtx.fillStyle = '#000000';
      outCtx.fillRect(0, 0, outW, outH);
      outCtx.drawImage(renderer.domElement, 0, 0, outW, outH);

      if (getSunWorldPos) {
        getSunWorldPos(_sunPosScratch);
        lensFlare.renderToContext(outCtx, outW, outH, camera, _sunPosScratch, {
          fullW: winW,
          fullH: winH,
          rx: sensorRx,
          ry: sensorRy,
          rw: sensorRw,
          rh: sensorRh,
        });
      }

      // 5. Dispose temporary capture leaves & restore live star scale, 2D framing, camera & WebGL viewport
      if (lunarSurface && lunarSurface.setCaptureQuality) {
        lunarSurface.setCaptureQuality(false);
      }
      if (spaceEnv && spaceEnv.finishCapture) {
        spaceEnv.finishCapture();
      }
      if (cleanupCaptureTiles) {
        cleanupCaptureTiles();
        cleanupCaptureTiles = null;
      }
      spaceEnv.setCapturePointScale(1.0);
      if (camController) {
        camController.reapply2DFrame();
      } else {
        camera.clearViewOffset();
      }
      camera.updateProjectionMatrix();
      renderer.setPixelRatio(prevDpr);
      renderer.setSize(prevSize.x, prevSize.y, false);
      if (spaceEnv && spaceEnv.syncCameraPosition) {
        spaceEnv.syncCameraPosition(camera);
      }
      renderer.render(scene, camera);

      // 6. Download lossless 4K PNG
      triggerShutterFlash();
      const now = new Date();
      const pad = (n) => String(n).padStart(2, '0');
      const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
      const filename = `SELENO_4K_${stamp}.png`;

      outCanvas.toBlob((blob) => {
        if (!blob) return;
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 4000);
      }, 'image/png');

      showToast(
        lang === 'tr'
          ? `4K Ultra HD kaydedildi · ${outW} × ${outH} px`
          : `4K Ultra HD saved · ${outW} × ${outH} px`
      );
    } catch (err) {
      console.error('4K capture error:', err);
      if (lunarSurface && lunarSurface.setCaptureQuality) {
        lunarSurface.setCaptureQuality(false);
      }
      if (spaceEnv && spaceEnv.finishCapture) {
        spaceEnv.finishCapture();
      }
      if (cleanupCaptureTiles) {
        cleanupCaptureTiles();
        cleanupCaptureTiles = null;
      }
      spaceEnv.setCapturePointScale(1.0);
      if (camController) {
        camController.reapply2DFrame();
      } else {
        camera.clearViewOffset();
      }
      camera.updateProjectionMatrix();
      renderer.setPixelRatio(prevDpr);
      renderer.setSize(prevSize.x, prevSize.y, false);
    } finally {
      capturing = false;
    }
  }

  function updateCropBoxVisual() {
    if (!cropBoxEl || !cropRect) return;
    const { rx, ry, rw, rh } = cropRect;
    cropBoxEl.style.left = `${rx}px`;
    cropBoxEl.style.top = `${ry}px`;
    cropBoxEl.style.width = `${rw}px`;
    cropBoxEl.style.height = `${rh}px`;
    cropBoxEl.classList.add('visible');
    cropOverlay?.classList.add('has-box');

    const { outW, outH } = compute4KDims(rw, rh);
    if (cropDimsEl) {
      cropDimsEl.textContent = `4K UHD · ${outW} × ${outH} px`;
      cropDimsEl.style.top = ry < 32 ? '6px' : '-24px';
    }
  }

  function positionCropActions() {
    if (!cropActionsEl || !cropRect) return;
    cropActionsEl.classList.add('visible');
    // On mobile, CSS anchors #crop-actions cleanly to the centered bottom safe-area dock
    if (window.innerWidth <= 900) {
      cropActionsEl.style.left = '';
      cropActionsEl.style.top = '';
      return;
    }
    const { rx, ry, rw, rh } = cropRect;
    const actW = cropActionsEl.offsetWidth || 280;
    const left = THREE.MathUtils.clamp(rx + (rw - actW) * 0.5, 10, window.innerWidth - actW - 10);
    const below = ry + rh + 10;
    const top = below + 46 < window.innerHeight ? below : Math.max(58, ry - 48);
    cropActionsEl.style.left = `${left}px`;
    cropActionsEl.style.top = `${top}px`;
  }

  function resetCropBox() {
    cropRect = null;
    cropDragging = false;
    cropBoxEl?.classList.remove('visible');
    cropActionsEl?.classList.remove('visible');
    cropOverlay?.classList.remove('has-box');
  }

  function enterCropMode() {
    cropActive = true;
    resetCropBox();
    document.body.classList.add('crop-mode-active');
    cropOverlay?.classList.add('active');
    cropOverlay?.setAttribute('aria-hidden', 'false');
  }

  function exitCropMode() {
    cropActive = false;
    resetCropBox();
    document.body.classList.remove('crop-mode-active');
    cropOverlay?.classList.remove('active');
    cropOverlay?.setAttribute('aria-hidden', 'true');
  }

  cropBtn?.addEventListener('click', enterCropMode);
  fullBtn?.addEventListener('click', () => {
    captureRegion4K(0, 0, window.innerWidth, window.innerHeight);
  });

  cropShootBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!cropRect) return;
    const r = { ...cropRect };
    exitCropMode();
    captureRegion4K(r.rx, r.ry, r.rw, r.rh);
  });

  cropResetBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    resetCropBox();
  });

  cropCancelBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    exitCropMode();
  });

  cropAbortBtn?.addEventListener('pointerdown', (e) => e.stopPropagation());
  cropAbortBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    exitCropMode();
  });

  if (cropOverlay) {
    cropOverlay.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.crop-actions') || e.target.closest('.crop-abort-btn')) return;
      cropDragging = true;
      cropActionsEl?.classList.remove('visible');
      cropStart = { x: e.clientX, y: e.clientY };
      cropRect = { rx: e.clientX, ry: e.clientY, rw: 2, rh: 2 };
      cropOverlay.setPointerCapture(e.pointerId);
      updateCropBoxVisual();
    });

    cropOverlay.addEventListener('pointermove', (e) => {
      if (!cropDragging) return;
      const x0 = Math.min(cropStart.x, e.clientX);
      const y0 = Math.min(cropStart.y, e.clientY);
      const x1 = Math.max(cropStart.x, e.clientX);
      const y1 = Math.max(cropStart.y, e.clientY);
      cropRect = {
        rx: THREE.MathUtils.clamp(x0, 0, window.innerWidth),
        ry: THREE.MathUtils.clamp(y0, 0, window.innerHeight),
        rw: Math.max(4, Math.min(window.innerWidth, x1) - Math.max(0, x0)),
        rh: Math.max(4, Math.min(window.innerHeight, y1) - Math.max(0, y0)),
      };
      updateCropBoxVisual();
    });

    const finishDrag = () => {
      if (!cropDragging) return;
      cropDragging = false;
      if (!cropRect || cropRect.rw < 10 || cropRect.rh < 10) {
        resetCropBox();
        return;
      }
      positionCropActions();
    };

    cropOverlay.addEventListener('pointerup', finishDrag);
    cropOverlay.addEventListener('pointercancel', finishDrag);
  }

  window.addEventListener('keydown', (e) => {
    if (cropActive && e.key === 'Escape') {
      exitCropMode();
    }
  });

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

  starsBtn?.addEventListener('click', () => {
    starsVisible = !starsVisible;
    applyOptics();
  });

  pan2dBtn?.addEventListener('click', () => {
    if (!camController) return;
    camController.set2DPanMode(!camController.is2DPanMode());
    syncPan2DUI();
  });

  pan2dResetBtn?.addEventListener('click', () => {
    if (!camController) return;
    camController.reset2DFrame(false);
    syncPan2DUI();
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
      const starEff = starsVisible
        ? THREE.MathUtils.clamp(((evDelta - sunGlareLevel * 1.65) + 1.85) / 6.8, 0, 1)
        : 0;
      starMeterEl.style.width = `${Math.round(starEff * 100)}%`;
    }
  }

  applyOptics();

  return {
    update,
    setPhotoMode,
    isPhotoMode: () => photoMode,
    isCropActive: () => cropActive,
    isCapturing: () => capturing,
    refreshLang: syncUI,
    syncPan2DUI,
  };
}
