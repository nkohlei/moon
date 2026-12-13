import { OBSERVER_SITES, EYEPIECE_PRESETS } from './telescopeController.js';

/**
 * Minimalist Monochrome Frosted-Glass Telescope HUD & Precision Reticle Controller.
 * Renders real-time topocentric astronomical telemetry, observer location selector,
 * eyepiece magnification controls, tracking/seeing/reticle toggles, and a clean
 * HUD hide/show mode for pure astrophotography eyepiece framing.
 */

function formatCardinalAz(azDeg, lang) {
  const dirsTr = ['K', 'KD', 'D', 'GD', 'G', 'GB', 'B', 'KB'];
  const dirsEn = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  const idx = Math.round(((azDeg % 360) + 360) % 360 / 45) % 8;
  return (lang === 'tr' ? dirsTr : dirsEn)[idx];
}

function formatSkyCondition(sunAltDeg, lang) {
  if (sunAltDeg < -12) return lang === 'tr' ? 'Gece Gökyüzü' : 'Night Sky';
  if (sunAltDeg < -2) return lang === 'tr' ? 'Alacakaranlık' : 'Twilight';
  return lang === 'tr' ? 'Gündüz Gökyüzü' : 'Daylight Sky';
}

export function createTelescopeHUD({
  telescopeController,
  getLang,
  getPhaseName,
  onOpenTimeConsole,
}) {
  const rootEl = document.getElementById('telescope-hud');
  const reticleEl = document.getElementById('scope-reticle');
  const reticleInnerRing = document.getElementById('scope-reticle-ring-inner');
  const reticleOuterRing = document.getElementById('scope-reticle-ring-outer');

  // Corner telemetry elements
  const phaseValEl = document.getElementById('scope-phase-val');
  const illumValEl = document.getElementById('scope-illum-val');
  const distValEl = document.getElementById('scope-dist-val');
  const angDiamEl = document.getElementById('scope-angdiam-val');
  const azValEl = document.getElementById('scope-az-val');
  const altValEl = document.getElementById('scope-alt-val');
  const airmassEl = document.getElementById('scope-airmass-val');
  const skyCondEl = document.getElementById('scope-sky-val');
  const magReadoutEl = document.getElementById('scope-mag-readout');
  const fovReadoutEl = document.getElementById('scope-fov-readout');
  const locReadoutEl = document.getElementById('scope-loc-readout');
  const driftBadgeEl = document.getElementById('scope-drift-badge');

  // Below-horizon overlay banner
  const horizonBannerEl = document.getElementById('scope-below-horizon');
  const horizonAltTextEl = document.getElementById('scope-horizon-alt-text');
  const horizonAutoBtn = document.getElementById('scope-horizon-auto-btn');
  const horizonRiseBtn = document.getElementById('scope-horizon-rise-btn');

  // Top-right action buttons & HUD restore pill
  const exitBtn = document.getElementById('scope-exit-btn');
  const hudToggleBtn = document.getElementById('scope-hud-toggle');
  const hudRestoreBtn = document.getElementById('scope-hud-restore');
  const timeJumpBtn = document.getElementById('scope-time-btn');
  const mobileControlsToggleBtn = document.getElementById('scope-controls-toggle');
  const controlsPanelEl = document.getElementById('scope-controls');

  // Controls deck inputs
  const siteSelectEl = document.getElementById('scope-site-select');
  const latInputEl = document.getElementById('scope-lat-input');
  const lonInputEl = document.getElementById('scope-lon-input');
  const coordApplyBtn = document.getElementById('scope-coord-apply');
  const magSliderEl = document.getElementById('scope-mag-slider');
  const magValEl = document.getElementById('scope-mag-val');
  const fovValEl = document.getElementById('scope-fov-val');
  const presetBtns = Array.from(document.querySelectorAll('.scope-eyepiece-btn'));
  const trackingBtn = document.getElementById('scope-tracking-toggle');
  const recenterBtn = document.getElementById('scope-recenter-btn');
  const seeingBtn = document.getElementById('scope-seeing-toggle');
  const seeingSliderEl = document.getElementById('scope-seeing-slider');
  const seeingValEl = document.getElementById('scope-seeing-val');
  const reticleBtn = document.getElementById('scope-reticle-toggle');

  let lastUiUpdateMs = 0;

  function populateSiteSelect() {
    if (!siteSelectEl) return;
    const lang = getLang();
    const curVal = siteSelectEl.value || 'auto';
    siteSelectEl.innerHTML = '';
    for (const site of OBSERVER_SITES) {
      const opt = document.createElement('option');
      opt.value = site.id;
      opt.textContent = lang === 'tr' ? site.nameTr : site.nameEn;
      siteSelectEl.appendChild(opt);
    }
    const customOpt = document.createElement('option');
    customOpt.value = 'custom';
    customOpt.textContent = lang === 'tr' ? 'Özel Enlem / Boylam' : 'Custom Lat / Lon';
    siteSelectEl.appendChild(customOpt);
    siteSelectEl.value = curVal;
  }

  function resizeReticle() {
    if (!reticleEl) return;
    const minDim = Math.min(window.innerWidth, window.innerHeight);
    const dia = Math.round(minDim * 0.915);
    reticleEl.style.width = `${dia}px`;
    reticleEl.style.height = `${dia}px`;
  }

  function syncControlsFromState(state) {
    if (!state) return;
    const lang = getLang();
    const isActive = state.active;

    if (rootEl) {
      rootEl.classList.toggle('active', isActive);
      rootEl.setAttribute('aria-hidden', String(!isActive));
    }

    if ((!isActive || !state.hudVisible) && controlsPanelEl) {
      controlsPanelEl.classList.remove('mobile-open');
      mobileControlsToggleBtn?.classList.remove('active');
    }

    if (reticleEl) {
      reticleEl.classList.toggle('visible', isActive && state.reticleVisible);
    }

    if (siteSelectEl && siteSelectEl.value !== state.siteId) {
      siteSelectEl.value = state.siteId;
    }

    if (latInputEl && document.activeElement !== latInputEl) {
      latInputEl.value = state.observerLat.toFixed(2);
    }
    if (lonInputEl && document.activeElement !== lonInputEl) {
      lonInputEl.value = state.observerLon.toFixed(2);
    }

    if (magSliderEl && document.activeElement !== magSliderEl) {
      magSliderEl.value = String(Math.round(state.targetMagnification));
    }
    if (magValEl) {
      magValEl.textContent = `${Math.round(state.magnification)}×`;
    }
    if (fovValEl) {
      fovValEl.textContent = `${state.tfovDeg.toFixed(2)}°`;
    }

    presetBtns.forEach((btn) => {
      const m = Number(btn.dataset.mag);
      btn.classList.toggle('active', Math.abs(state.targetMagnification - m) < 3.5);
    });

    if (trackingBtn) {
      trackingBtn.classList.toggle('active', state.trackingLocked);
      trackingBtn.textContent = state.trackingLocked
        ? (lang === 'tr' ? 'KİLİTLİ' : 'LOCKED')
        : (lang === 'tr' ? 'SERBEST' : 'DRIFT');
    }

    if (driftBadgeEl) {
      driftBadgeEl.classList.toggle('visible', isActive && !state.trackingLocked);
      driftBadgeEl.textContent = lang === 'tr'
        ? 'TAKİP KAPALI · DÜNYA DÖNÜŞÜ KAYMASI (15°/sa)'
        : 'TRACKING OFF · EARTH ROTATION DRIFT (15°/hr)';
    }

    if (seeingBtn) {
      seeingBtn.classList.toggle('active', state.seeingEnabled);
      seeingBtn.textContent = state.seeingEnabled
        ? (lang === 'tr' ? 'AÇIK' : 'ON')
        : (lang === 'tr' ? 'KAPALI' : 'OFF');
    }

    if (seeingSliderEl) {
      seeingSliderEl.disabled = !state.seeingEnabled;
      if (document.activeElement !== seeingSliderEl) {
        seeingSliderEl.value = String(Math.round(state.seeingScale * 100));
      }
    }
    if (seeingValEl) {
      seeingValEl.textContent = state.seeingEnabled
        ? `${state.seeingScale.toFixed(1)}×`
        : (lang === 'tr' ? 'Kapalı' : 'Off');
    }

    if (reticleBtn) {
      reticleBtn.classList.toggle('active', state.reticleVisible);
      reticleBtn.textContent = state.reticleVisible
        ? (lang === 'tr' ? 'AÇIK' : 'ON')
        : (lang === 'tr' ? 'KAPALI' : 'OFF');
    }

    if (hudToggleBtn) {
      hudToggleBtn.textContent = state.hudVisible
        ? (lang === 'tr' ? 'HUD Gizle' : 'Hide HUD')
        : (lang === 'tr' ? 'HUD Göster' : 'Show HUD');
    }
  }

  /**
   * Throttled (~12 Hz) live astronomical telemetry DOM update for zero GC/layout overhead at 60 FPS.
   */
  function updateTelemetry(frameState, nowMs) {
    if (!frameState || !frameState.telemetry || !frameState.ephemeris) return;
    if (nowMs - lastUiUpdateMs < 85) return;
    lastUiUpdateMs = nowMs;

    const lang = getLang();
    const topo = frameState.telemetry;
    const eph = frameState.ephemeris;

    const pct = (eph.illumination * 100).toFixed(1);
    const phaseName = getPhaseName ? getPhaseName(eph.phaseKey) : '';

    if (phaseValEl) phaseValEl.textContent = phaseName;
    if (illumValEl) illumValEl.textContent = lang === 'tr' ? `%${pct}` : `${pct}%`;
    if (distValEl) distValEl.textContent = `${Math.round(topo.topocentricDistKm).toLocaleString()} km`;
    if (angDiamEl) angDiamEl.textContent = `${topo.angularDiameterArcmin.toFixed(1)}′ (${topo.angularDiameterDeg.toFixed(2)}°)`;

    const card = formatCardinalAz(topo.azimuthDeg, lang);
    if (azValEl) azValEl.textContent = `${topo.azimuthDeg.toFixed(1)}° ${card}`;
    if (altValEl) {
      const sign = topo.altitudeDeg >= 0 ? '+' : '';
      altValEl.textContent = `${sign}${topo.altitudeDeg.toFixed(1)}°`;
      altValEl.classList.toggle('warn', !topo.isAboveHorizon);
    }
    if (airmassEl) {
      airmassEl.textContent = topo.isAboveHorizon ? `${topo.airmass.toFixed(2)}×` : '—';
    }
    if (skyCondEl) {
      skyCondEl.textContent = formatSkyCondition(topo.sunAltitudeDeg, lang);
    }

    if (magReadoutEl) magReadoutEl.textContent = `${Math.round(frameState.magnification)}×`;
    if (fovReadoutEl) fovReadoutEl.textContent = `${frameState.tfovDeg.toFixed(2)}°`;
    if (magValEl) magValEl.textContent = `${Math.round(frameState.magnification)}×`;
    if (fovValEl) fovValEl.textContent = `${frameState.tfovDeg.toFixed(2)}°`;

    if (locReadoutEl) {
      const ns = lang === 'tr' ? (topo.latDeg >= 0 ? 'K' : 'G') : (topo.latDeg >= 0 ? 'N' : 'S');
      const ew = lang === 'tr' ? (topo.lonDeg >= 0 ? 'D' : 'B') : (topo.lonDeg >= 0 ? 'E' : 'W');
      locReadoutEl.textContent = `${Math.abs(topo.latDeg).toFixed(2)}°${ns} · ${Math.abs(topo.lonDeg).toFixed(2)}°${ew}`;
    }

    // Subtle below-horizon notice with 1-click jump to visible site or next moonrise!
    if (horizonBannerEl) {
      const showBelow = frameState.mode === 'active' && !topo.isAboveHorizon;
      horizonBannerEl.classList.toggle('visible', showBelow);
      if (showBelow && horizonAltTextEl) {
        horizonAltTextEl.textContent =
          lang === 'tr'
            ? `AY UFUK ALTINDA (${topo.altitudeDeg.toFixed(1)}°)`
            : `MOON BELOW HORIZON (${topo.altitudeDeg.toFixed(1)}°)`;
      }
    }

    // Scale inner reticle ring dynamically to represent the Moon's real angular diameter (0.5°) inside TFOV!
    if (reticleInnerRing && reticleOuterRing) {
      const moonFrac = Math.min(0.95, topo.angularDiameterDeg / Math.max(0.05, frameState.tfovDeg));
      const rInner = Math.max(8, Math.min(44, moonFrac * 50));
      reticleInnerRing.setAttribute('r', rInner.toFixed(2));
      reticleOuterRing.setAttribute('r', '48.8');
    }
  }

  // --- EVENT WIRING ---
  exitBtn?.addEventListener('click', () => telescopeController.exit());
  hudToggleBtn?.addEventListener('click', () => {
    const s = telescopeController.getStateSnapshot();
    telescopeController.setHudVisible(!s.hudVisible);
  });
  hudRestoreBtn?.addEventListener('click', () => telescopeController.setHudVisible(true));
  timeJumpBtn?.addEventListener('click', () => {
    if (onOpenTimeConsole) onOpenTimeConsole();
  });

  mobileControlsToggleBtn?.addEventListener('click', () => {
    if (!controlsPanelEl) return;
    const isOpen = controlsPanelEl.classList.toggle('mobile-open');
    mobileControlsToggleBtn.classList.toggle('active', isOpen);
  });

  siteSelectEl?.addEventListener('change', (e) => {
    const val = e.target.value;
    if (val === 'custom') return;
    telescopeController.selectSite(val);
  });

  const applyCustomCoords = () => {
    if (!latInputEl || !lonInputEl) return;
    telescopeController.setCustomCoordinates(latInputEl.value, lonInputEl.value);
  };
  coordApplyBtn?.addEventListener('click', applyCustomCoords);
  latInputEl?.addEventListener('keydown', (e) => { if (e.key === 'Enter') applyCustomCoords(); });
  lonInputEl?.addEventListener('keydown', (e) => { if (e.key === 'Enter') applyCustomCoords(); });

  magSliderEl?.addEventListener('input', (e) => {
    telescopeController.setMagnification(Number(e.target.value), false);
  });

  presetBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      telescopeController.setMagnification(Number(btn.dataset.mag), false);
    });
  });

  trackingBtn?.addEventListener('click', () => {
    const s = telescopeController.getStateSnapshot();
    telescopeController.setTrackingLocked(!s.trackingLocked);
  });

  recenterBtn?.addEventListener('click', () => {
    telescopeController.recenterOnMoon();
  });

  seeingBtn?.addEventListener('click', () => {
    const s = telescopeController.getStateSnapshot();
    telescopeController.setSeeingEnabled(!s.seeingEnabled);
  });

  seeingSliderEl?.addEventListener('input', (e) => {
    telescopeController.setSeeingScale(Number(e.target.value) / 100);
  });

  reticleBtn?.addEventListener('click', () => {
    const s = telescopeController.getStateSnapshot();
    telescopeController.setReticleVisible(!s.reticleVisible);
  });

  horizonAutoBtn?.addEventListener('click', () => {
    telescopeController.selectSite('auto');
  });

  horizonRiseBtn?.addEventListener('click', () => {
    telescopeController.jumpToNextMoonrise();
  });

  populateSiteSelect();
  resizeReticle();

  return {
    syncControlsFromState,
    updateTelemetry,
    resizeReticle,
    refreshLang: () => {
      populateSiteSelect();
      syncControlsFromState(telescopeController.getStateSnapshot());
    },
  };
}
