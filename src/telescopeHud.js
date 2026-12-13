import { searchLocalLocations, searchWorldwideLocations } from './worldLocations.js';
import { computeTopocentricObservation } from './ephemeris.js';

/**
 * Minimalist Monochrome Frosted-Glass Telescope HUD & Precision Reticle Controller.
 * Renders real-time topocentric astronomical telemetry, worldwide observer location search
 * (instant offline database + live global geocoding with live Moon altitude badges),
 * eyepiece magnification controls, real-time drift rate / transit telemetry, and a clean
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

function formatTransitDuration(sec, lang) {
  if (!Number.isFinite(sec) || sec <= 0) return '—';
  const rounded = Math.round(sec);
  if (rounded < 60) {
    return lang === 'tr' ? `${rounded} sn` : `${rounded}s`;
  }
  const mins = Math.floor(rounded / 60);
  const rem = rounded % 60;
  if (mins < 60) {
    return lang === 'tr'
      ? (rem > 0 ? `${mins} dk ${rem} sn` : `${mins} dk`)
      : (rem > 0 ? `${mins}m ${rem}s` : `${mins}m`);
  }
  const hrs = Math.floor(mins / 60);
  const remMin = mins % 60;
  return lang === 'tr' ? `${hrs} sa ${remMin} dk` : `${hrs}h ${remMin}m`;
}

function formatTimeRateShort(rate) {
  const absR = Math.abs(rate);
  if (absR >= 86400) return `${Math.round(absR / 86400)}d/s`;
  if (absR >= 3600) return `${Math.round(absR / 3600)}h/s`;
  if (absR >= 60) return `${Math.round(absR / 60)}m/s`;
  return `${Math.round(absR)}×`;
}

export function createTelescopeHUD({
  telescopeController,
  getLang,
  getPhaseName,
  getSimulationDate,
  getTimeRate,
  getCurrentEphemeris,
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

  // Global location search & controls deck inputs
  const activeLocNameEl = document.getElementById('scope-active-loc-name');
  const locSearchEl = document.getElementById('scope-loc-search');
  const locResultsEl = document.getElementById('scope-loc-results');
  const autoLocBtn = document.getElementById('scope-auto-loc-btn');
  const gpsBtn = document.getElementById('scope-gps-btn');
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
  let searchDebounceTimer = null;
  let activeSearchAbort = null;
  let currentSearchItems = [];
  let highlightedIdx = -1;
  let isSearchingRemote = false;

  function updateSearchPlaceholder() {
    if (!locSearchEl) return;
    const lang = getLang();
    locSearchEl.placeholder =
      lang === 'tr'
        ? 'Şehir, ilçe veya gözlemevi ara...'
        : 'Search any city, town or observatory...';
  }

  function cancelPendingSearch() {
    if (searchDebounceTimer) {
      clearTimeout(searchDebounceTimer);
      searchDebounceTimer = null;
    }
    if (activeSearchAbort) {
      activeSearchAbort.abort();
      activeSearchAbort = null;
    }
    isSearchingRemote = false;
  }

  function closeSearchDropdown() {
    cancelPendingSearch();
    if (!locResultsEl) return;
    locResultsEl.classList.remove('open');
    highlightedIdx = -1;
  }

  function mergeAndDedupeLocations(localList, remoteList) {
    const merged = [];
    const seenCoords = [];
    const pushIfNew = (loc) => {
      for (let i = 0; i < seenCoords.length; i++) {
        if (
          Math.abs(seenCoords[i].lat - loc.lat) < 0.12 &&
          Math.abs(seenCoords[i].lon - loc.lon) < 0.12
        ) {
          return;
        }
      }
      seenCoords.push({ lat: loc.lat, lon: loc.lon });
      merged.push(loc);
    };
    for (const l of localList) pushIfNew(l);
    for (const r of remoteList) pushIfNew(r);
    return merged.slice(0, 14);
  }

  function selectLocationResult(loc) {
    if (!loc) return;
    cancelPendingSearch();
    telescopeController.setLocation(loc);
    if (locSearchEl) {
      locSearchEl.value = '';
      locSearchEl.blur();
    }
    closeSearchDropdown();
  }

  function renderLocationResults(items, showSearching = false) {
    if (!locResultsEl) return;
    const lang = getLang();
    currentSearchItems = items;
    highlightedIdx = items.length > 0 ? 0 : -1;

    locResultsEl.innerHTML = '';

    const simDate = getSimulationDate ? getSimulationDate() : new Date();
    const curEph = getCurrentEphemeris ? getCurrentEphemeris() : null;

    if (items.length === 0) {
      const emptyEl = document.createElement('div');
      emptyEl.className = 'scope-loc-status mono';
      emptyEl.textContent = showSearching
        ? (lang === 'tr' ? 'Dünya genelinde aranıyor...' : 'Searching worldwide...')
        : (lang === 'tr' ? 'Konum bulunamadı' : 'No locations found');
      locResultsEl.appendChild(emptyEl);
      locResultsEl.classList.add('open');
      return;
    }

    items.forEach((loc, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `scope-loc-item${idx === highlightedIdx ? ' highlighted' : ''}`;
      btn.setAttribute('role', 'option');

      let altDeg = null;
      if (curEph) {
        try {
          const topo = computeTopocentricObservation(simDate, loc.lat, loc.lon, loc.elevM || 0, curEph);
          altDeg = topo.altitudeDeg;
        } catch {
          altDeg = null;
        }
      }

      const mainCol = document.createElement('div');
      mainCol.className = 'scope-loc-main';

      const nameEl = document.createElement('span');
      nameEl.className = 'scope-loc-title';
      nameEl.textContent = loc.name;

      const subParts = [];
      if (loc.region && loc.region !== loc.name) subParts.push(loc.region);
      if (loc.country) subParts.push(loc.country);
      const subEl = document.createElement('span');
      subEl.className = 'scope-loc-sub';
      subEl.textContent = subParts.join(', ');

      mainCol.appendChild(nameEl);
      if (subParts.length) mainCol.appendChild(subEl);

      btn.appendChild(mainCol);

      if (altDeg !== null) {
        const altBadge = document.createElement('span');
        const isUp = altDeg >= 0;
        altBadge.className = `scope-loc-alt mono ${isUp ? 'up' : 'down'}`;
        altBadge.textContent = `${isUp ? '↑' : '↓'} ${isUp ? '+' : ''}${Math.round(altDeg)}°`;
        altBadge.title = isUp
          ? (lang === 'tr' ? 'Ay şu an ufuk üzerinde' : 'Moon currently above horizon')
          : (lang === 'tr' ? 'Ay şu an ufuk altında' : 'Moon currently below horizon');
        btn.appendChild(altBadge);
      }

      btn.addEventListener('pointerdown', (e) => {
        // Prevent search input blur before click fires!
        e.preventDefault();
        e.stopPropagation();
      });
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        selectLocationResult(loc);
      });

      locResultsEl.appendChild(btn);
    });

    if (showSearching) {
      const statusEl = document.createElement('div');
      statusEl.className = 'scope-loc-status mono';
      statusEl.textContent = lang === 'tr' ? 'Dünya genelinde ek sonuçlar aranıyor...' : 'Searching worldwide...';
      locResultsEl.appendChild(statusEl);
    }

    locResultsEl.classList.add('open');
  }

  function triggerLocationSearch(rawQuery) {
    const q = (rawQuery || '').trim();
    if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
    if (activeSearchAbort) {
      activeSearchAbort.abort();
      activeSearchAbort = null;
    }

    const localHits = searchLocalLocations(q, 10);
    if (q.length < 2) {
      isSearchingRemote = false;
      renderLocationResults(localHits, false);
      return;
    }

    isSearchingRemote = true;
    renderLocationResults(localHits, true);

    searchDebounceTimer = setTimeout(async () => {
      const ctrl = new AbortController();
      activeSearchAbort = ctrl;
      try {
        const remoteHits = await searchWorldwideLocations(q, getLang(), ctrl.signal);
        if (ctrl.signal.aborted || document.activeElement !== locSearchEl) return;
        isSearchingRemote = false;
        const merged = mergeAndDedupeLocations(localHits, remoteHits);
        renderLocationResults(merged, false);
      } catch {
        if (ctrl.signal.aborted || document.activeElement !== locSearchEl) return;
        isSearchingRemote = false;
        renderLocationResults(localHits, false);
      }
    }, 280);
  }

  function updateHighlightedRow() {
    if (!locResultsEl) return;
    const rows = locResultsEl.querySelectorAll('.scope-loc-item');
    rows.forEach((row, idx) => {
      row.classList.toggle('highlighted', idx === highlightedIdx);
      if (idx === highlightedIdx) {
        row.scrollIntoView({ block: 'nearest' });
      }
    });
  }

  function formatDriftBadgeText(driftArcsecPerSec, transitSec, timeRate, lang) {
    const rate = Number.isFinite(timeRate) ? timeRate : 1;
    const absRate = Math.abs(rate);
    const driftStr = `${(driftArcsecPerSec || 14.0).toFixed(1)}″/${lang === 'tr' ? 'sn' : 's'}`;

    if (absRate === 0) {
      return lang === 'tr'
        ? `TAKİP KAPALI · ZAMAN DURAKLATILDI (${driftStr})`
        : `TRACKING OFF · TIME PAUSED (${driftStr})`;
    }

    const effectiveTransit = transitSec / Math.max(0.01, absRate);
    const transitStr = formatTransitDuration(effectiveTransit, lang);
    const isRealTime = Math.abs(absRate - 1) < 0.05;

    if (isRealTime) {
      return lang === 'tr'
        ? `TAKİP KAPALI · ${driftStr} (1× GERÇEK ZAMAN) · GEÇİŞ: ${transitStr}`
        : `TRACKING OFF · ${driftStr} (1× REAL TIME) · TRANSIT: ${transitStr}`;
    }

    const rateLabel = formatTimeRateShort(absRate);
    return lang === 'tr'
      ? `TAKİP KAPALI · ${driftStr} × ${rateLabel} HIZ · GEÇİŞ: ${transitStr}`
      : `TRACKING OFF · ${driftStr} × ${rateLabel} RATE · TRANSIT: ${transitStr}`;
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

    if (!isActive) {
      closeSearchDropdown();
    }

    if ((!isActive || !state.hudVisible) && controlsPanelEl) {
      controlsPanelEl.classList.remove('mobile-open');
      mobileControlsToggleBtn?.classList.remove('active');
    }

    if (reticleEl) {
      reticleEl.classList.toggle('visible', isActive && state.reticleVisible);
    }

    if (activeLocNameEl) {
      const label = state.observerName || (lang === 'tr' ? 'Özel Konum' : 'Custom Location');
      activeLocNameEl.textContent = label;
      activeLocNameEl.title = label;
    }

    if (locReadoutEl) {
      const ns = lang === 'tr' ? (state.observerLat >= 0 ? 'K' : 'G') : (state.observerLat >= 0 ? 'N' : 'S');
      const ew = lang === 'tr' ? (state.observerLon >= 0 ? 'D' : 'B') : (state.observerLon >= 0 ? 'E' : 'W');
      const coords = `${Math.abs(state.observerLat).toFixed(2)}°${ns} · ${Math.abs(state.observerLon).toFixed(2)}°${ew}`;
      locReadoutEl.textContent = state.observerName ? `${state.observerName} (${coords})` : coords;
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
      const timeRate = getTimeRate ? getTimeRate() : 1;
      driftBadgeEl.textContent = formatDriftBadgeText(
        state.driftArcsecPerSec,
        state.transitSec,
        timeRate,
        lang
      );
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
      const coords = `${Math.abs(topo.latDeg).toFixed(2)}°${ns} · ${Math.abs(topo.lonDeg).toFixed(2)}°${ew}`;
      locReadoutEl.textContent = frameState.observerName ? `${frameState.observerName} (${coords})` : coords;
    }

    if (driftBadgeEl && !frameState.trackingLocked) {
      const timeRate = getTimeRate ? getTimeRate() : 1;
      driftBadgeEl.textContent = formatDriftBadgeText(
        frameState.driftArcsecPerSec,
        frameState.transitSec,
        timeRate,
        lang
      );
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

    // Scale inner reticle ring dynamically to represent the Moon's real angular diameter (~0.5°) inside TFOV!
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

  // Global Observer Location Search Box
  locSearchEl?.addEventListener('focus', () => {
    triggerLocationSearch(locSearchEl.value);
  });
  locSearchEl?.addEventListener('input', () => {
    triggerLocationSearch(locSearchEl.value);
  });
  locSearchEl?.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (currentSearchItems.length > 0) {
        highlightedIdx = (highlightedIdx + 1) % currentSearchItems.length;
        updateHighlightedRow();
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (currentSearchItems.length > 0) {
        highlightedIdx = (highlightedIdx - 1 + currentSearchItems.length) % currentSearchItems.length;
        updateHighlightedRow();
      }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (highlightedIdx >= 0 && currentSearchItems[highlightedIdx]) {
        selectLocationResult(currentSearchItems[highlightedIdx]);
      } else if (currentSearchItems.length > 0) {
        selectLocationResult(currentSearchItems[0]);
      }
    } else if (e.key === 'Escape') {
      closeSearchDropdown();
      locSearchEl.blur();
    }
  });
  locSearchEl?.addEventListener('blur', () => {
    setTimeout(() => {
      if (document.activeElement !== locSearchEl) {
        closeSearchDropdown();
      }
    }, 140);
  });

  // Keep scrolling inside results dropdown from zooming the telescope eyepiece behind it
  locResultsEl?.addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });
  controlsPanelEl?.addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });

  autoLocBtn?.addEventListener('click', () => {
    telescopeController.selectSite('auto');
    closeSearchDropdown();
  });

  gpsBtn?.addEventListener('click', () => {
    const lang = getLang();
    if (!navigator.geolocation) {
      if (gpsBtn) {
        const orig = gpsBtn.textContent;
        gpsBtn.textContent = lang === 'tr' ? 'GPS Desteklenmiyor' : 'GPS Unavailable';
        setTimeout(() => { gpsBtn.textContent = orig; }, 2200);
      }
      return;
    }
    const origText = gpsBtn.textContent;
    gpsBtn.textContent = lang === 'tr' ? 'Konum Alınıyor...' : 'Locating...';
    gpsBtn.disabled = true;

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        gpsBtn.disabled = false;
        gpsBtn.textContent = origText;
        const lat = pos.coords.latitude;
        const lon = pos.coords.longitude;
        const elevM = Number.isFinite(pos.coords.altitude) ? pos.coords.altitude : 0;
        telescopeController.setLocation({
          id: 'gps',
          name: lang === 'tr' ? 'GPS Konumum' : 'My GPS Location',
          region: '',
          country: '',
          lat,
          lon,
          elevM,
        });
      },
      () => {
        gpsBtn.disabled = false;
        gpsBtn.textContent = lang === 'tr' ? 'GPS İzni Yok' : 'GPS Denied';
        setTimeout(() => { gpsBtn.textContent = origText; }, 2200);
      },
      { enableHighAccuracy: false, timeout: 8000, maximumAge: 60000 }
    );
  });

  const applyCustomCoords = () => {
    if (!latInputEl || !lonInputEl) return;
    const lang = getLang();
    const lat = Number(latInputEl.value);
    const lon = Number(lonInputEl.value);
    const label = lang === 'tr'
      ? `Özel Konum (${lat.toFixed(2)}°, ${lon.toFixed(2)}°)`
      : `Custom (${lat.toFixed(2)}°, ${lon.toFixed(2)}°)`;
    telescopeController.setCustomCoordinates(lat, lon, 0, label);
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

  updateSearchPlaceholder();
  resizeReticle();

  return {
    syncControlsFromState,
    updateTelemetry,
    resizeReticle,
    refreshLang: () => {
      updateSearchPlaceholder();
      syncControlsFromState(telescopeController.getStateSnapshot());
    },
  };
}
