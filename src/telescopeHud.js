import { searchLocalLocations, searchWorldwideLocations } from './worldLocations.js';
import { EYEPIECE_PRESETS, SPACE_OPTICS_PRESETS } from './telescopeController.js';
import {
  TELESCOPE_TARGETS,
  computeTargetObservation,
  getAllTargetsVisibility,
  formatRaHms,
  formatDecDms,
} from './ephemerisService.js';

/**
 * Minimalist Monochrome Frosted-Glass Multi-Target Telescope HUD & Precision Reticle Controller.
 *
 * Displays real-time topocentric telemetry for Moon, Solar System Planets (Mercury..Neptune),
 * and the International Space Station (ISS):
 *   - 9-Target Go-To Selector Grid with live horizon visibility indicators (green = above, amber = below)
 *   - Target Name/Type, Apparent Magnitude, Illumination %, Smart Distance (km or AU), Angular Diameter (′ or ″)
 *   - Live ISS Orbital Speed (km/s), Altitude (km), Solar Status (Sunlit / Penumbra / Earth Shadow), & TLE badge
 *   - RA/Dec, Alt/Az, Airmass, Sky Condition, Eyepiece Magnification (20×–400×), True FOV, and Exact Drift Rate
 *   - Worldwide Observer Location Search (115+ offline + live geocoding) with live target altitude badges!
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
  if (sec < 10) return lang === 'tr' ? `${sec.toFixed(1)} sn` : `${sec.toFixed(1)}s`;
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

function formatMagLabel(mag) {
  if (!Number.isFinite(mag)) return '50×';
  if (mag < 9.95) return `${mag.toFixed(1)}×`;
  return `${Math.round(mag)}×`;
}

function magToLogSlider(mag, maxMag) {
  const m = Math.max(1, Math.min(maxMag, mag || 1));
  return Math.round((Math.log(m) / Math.log(Math.max(2, maxMag))) * 1000);
}

function logSliderToMag(sliderVal, maxMag) {
  const t = Math.max(0, Math.min(1, Number(sliderVal) / 1000));
  const raw = Math.pow(Math.max(2, maxMag), t);
  return raw < 10 ? Math.round(raw * 10) / 10 : Math.round(raw);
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
  issTracker,
  getLang,
  getPhaseName,
  getSimulationDate,
  getTimeRate,
  getCurrentEphemeris,
  onOpenTimeConsole,
  onOpenSkyDome,
}) {
  const rootEl = document.getElementById('telescope-hud');
  const reticleEl = document.getElementById('scope-reticle');
  const reticleInnerRing = document.getElementById('scope-reticle-ring-inner');
  const reticleOuterRing = document.getElementById('scope-reticle-ring-outer');

  // Target & Top-Left Telemetry Elements
  const targetNameEl = document.getElementById('scope-target-name');
  const targetTypeEl = document.getElementById('scope-target-type');
  const magAppValEl = document.getElementById('scope-mag-app-val');
  const phaseFootEl = document.getElementById('scope-phase-foot');
  const phaseValEl = document.getElementById('scope-phase-val');
  const illumValEl = document.getElementById('scope-illum-val');
  const distValEl = document.getElementById('scope-dist-val');
  const angDiamEl = document.getElementById('scope-angdiam-val');

  // ISS Dedicated Live Strip
  const issStripEl = document.getElementById('scope-iss-strip');
  const issSpeedValEl = document.getElementById('scope-iss-speed-val');
  const issAltValEl = document.getElementById('scope-iss-alt-val');
  const issSunValEl = document.getElementById('scope-iss-sun-val');

  // Bottom-Left Horizon & Optics Telemetry Elements
  const horizonCardEl = document.getElementById('scope-tele-bl');
  const azValEl = document.getElementById('scope-az-val');
  const altValEl = document.getElementById('scope-alt-val');
  const airmassEl = document.getElementById('scope-airmass-val');
  const skyCondEl = document.getElementById('scope-sky-val');
  const magReadoutEl = document.getElementById('scope-mag-readout');
  const fovReadoutEl = document.getElementById('scope-fov-readout');
  const raDecValEl = document.getElementById('scope-radec-val');
  const locReadoutEl = document.getElementById('scope-loc-readout');
  const driftBadgeEl = document.getElementById('scope-drift-badge');

  // Mid-Left Physical Compass Elements
  const compassDialEl = document.getElementById('scope-compass-dial');
  const compassTicksEl = document.getElementById('scope-compass-ticks');
  const compassTargetPipEl = document.getElementById('scope-compass-target-pip');
  const compassDegEl = document.getElementById('scope-compass-deg');
  const compassCardEl = document.getElementById('scope-compass-cardinal');
  const compassAltEl = document.getElementById('scope-compass-alt');
  const compassModeEl = document.getElementById('scope-compass-mode');

  // Below-Horizon Overlay Banner
  const horizonBannerEl = document.getElementById('scope-below-horizon');
  const horizonAltTextEl = document.getElementById('scope-horizon-alt-text');
  const horizonAutoBtn = document.getElementById('scope-horizon-auto-btn');
  const horizonRiseBtn = document.getElementById('scope-horizon-rise-btn');

  // Top-Right Action Strip & Controls Deck
  const platformQuickBtn = document.getElementById('scope-platform-quick');
  const platformGroundBtn = document.getElementById('scope-platform-ground');
  const platformSpaceBtn = document.getElementById('scope-platform-space');
  const exitBtn = document.getElementById('scope-exit-btn');
  const hudToggleBtn = document.getElementById('scope-hud-toggle');
  const hudRestoreBtn = document.getElementById('scope-hud-restore');
  const timeJumpBtn = document.getElementById('scope-time-btn');
  const mobileControlsToggleBtn = document.getElementById('scope-controls-toggle');
  const controlsPanelEl = document.getElementById('scope-controls');
  const targetGridEl = document.getElementById('scope-target-grid');

  // Observer Location Search & Optics Controls
  const activeLocNameEl = document.getElementById('scope-active-loc-name');
  const locSearchEl = document.getElementById('scope-loc-search');
  const locResultsEl = document.getElementById('scope-loc-results');
  const autoLocBtn = document.getElementById('scope-auto-loc-btn');
  const gpsBtn = document.getElementById('scope-gps-btn');
  const latInputEl = document.getElementById('scope-lat-input');
  const lonInputEl = document.getElementById('scope-lon-input');
  const coordApplyBtn = document.getElementById('scope-coord-apply');
  const magSliderEl = document.getElementById('scope-mag-slider');
  const magScaleEl = document.getElementById('scope-mag-scale');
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
  let lastTargetVisMs = 0;
  let searchDebounceTimer = null;
  let activeSearchAbort = null;
  let currentSearchItems = [];
  let highlightedIdx = -1;
  const targetBtns = new Map();

  function buildCompassTicks() {
    if (!compassTicksEl) return;
    const lang = getLang();
    const SVG_NS = 'http://www.w3.org/2000/svg';
    compassTicksEl.innerHTML = '';

    const cardLabels = lang === 'tr'
      ? { 0: 'K', 45: 'KD', 90: 'D', 135: 'GD', 180: 'G', 225: 'GB', 270: 'B', 315: 'KB' }
      : { 0: 'N', 45: 'NE', 90: 'E', 135: 'SE', 180: 'S', 225: 'SW', 270: 'W', 315: 'NW' };

    for (let deg = 0; deg < 360; deg += 5) {
      const rad = ((deg - 90) * Math.PI) / 180;
      const cosA = Math.cos(rad);
      const sinA = Math.sin(rad);
      const isCardinal = deg % 90 === 0;
      const isInter = deg % 45 === 0 && !isCardinal;
      const isMajor = deg % 15 === 0;

      const rOut = 78.5;
      const rIn = isCardinal ? 68.5 : isInter ? 70.5 : isMajor ? 72.5 : 75.0;

      const line = document.createElementNS(SVG_NS, 'line');
      line.setAttribute('x1', (90 + cosA * rIn).toFixed(2));
      line.setAttribute('y1', (90 + sinA * rIn).toFixed(2));
      line.setAttribute('x2', (90 + cosA * rOut).toFixed(2));
      line.setAttribute('y2', (90 + sinA * rOut).toFixed(2));
      line.setAttribute(
        'stroke',
        deg === 0
          ? '#e55245'
          : isCardinal
            ? 'rgba(255,255,255,0.88)'
            : isMajor
              ? 'rgba(255,255,255,0.46)'
              : 'rgba(255,255,255,0.20)'
      );
      line.setAttribute('stroke-width', isCardinal ? '1.6' : isMajor ? '1.0' : '0.65');
      compassTicksEl.appendChild(line);

      if (cardLabels[deg]) {
        const rTxt = isCardinal ? 57.5 : 61.5;
        const tx = 90 + cosA * rTxt;
        const ty = 90 + sinA * rTxt;
        const txt = document.createElementNS(SVG_NS, 'text');
        txt.setAttribute('x', tx.toFixed(2));
        txt.setAttribute('y', ty.toFixed(2));
        txt.setAttribute('text-anchor', 'middle');
        txt.setAttribute('dominant-baseline', 'central');
        txt.setAttribute('transform', `rotate(${deg} ${tx.toFixed(2)} ${ty.toFixed(2)})`);
        txt.setAttribute('font-family', 'JetBrains Mono, ui-monospace, monospace');
        txt.setAttribute('font-size', isCardinal ? '11.2' : '7.4');
        txt.setAttribute('font-weight', isCardinal ? '700' : '500');
        txt.setAttribute(
          'fill',
          deg === 0 ? '#e55245' : isCardinal ? 'rgba(255,255,255,0.95)' : 'rgba(255,255,255,0.52)'
        );
        txt.textContent = cardLabels[deg];
        compassTicksEl.appendChild(txt);
      } else if (deg % 30 === 0) {
        const rNum = 63.0;
        const nx = 90 + cosA * rNum;
        const ny = 90 + sinA * rNum;
        const num = document.createElementNS(SVG_NS, 'text');
        num.setAttribute('x', nx.toFixed(2));
        num.setAttribute('y', ny.toFixed(2));
        num.setAttribute('text-anchor', 'middle');
        num.setAttribute('dominant-baseline', 'central');
        num.setAttribute('transform', `rotate(${deg} ${nx.toFixed(2)} ${ny.toFixed(2)})`);
        num.setAttribute('font-family', 'JetBrains Mono, ui-monospace, monospace');
        num.setAttribute('font-size', '6.6');
        num.setAttribute('fill', 'rgba(255,255,255,0.34)');
        num.textContent = String(deg);
        compassTicksEl.appendChild(num);
      }
    }
  }

  function buildTargetGrid() {
    if (!targetGridEl) return;
    const lang = getLang();
    const curTarget = telescopeController.getStateSnapshot().targetId || 'moon';
    targetGridEl.innerHTML = '';
    targetBtns.clear();

    for (const spec of TELESCOPE_TARGETS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `scope-target-btn${spec.id === curTarget ? ' active' : ''}`;
      btn.dataset.targetId = spec.id;

      const dot = document.createElement('span');
      dot.className = 'scope-target-dot';
      const lbl = document.createElement('span');
      lbl.className = 'scope-target-lbl';
      lbl.textContent = spec.id === 'iss' ? 'ISS' : (lang === 'tr' ? spec.nameTr : spec.nameEn);

      btn.appendChild(dot);
      btn.appendChild(lbl);
      btn.addEventListener('click', () => {
        telescopeController.selectTarget(spec.id);
      });

      targetGridEl.appendChild(btn);
      targetBtns.set(spec.id, { btn, dot });
    }
  }

  function refreshTargetVisibilityDots(simDate, latDeg, lonDeg, elevM) {
    if (!targetBtns.size) return;
    const vis = getAllTargetsVisibility(simDate, latDeg, lonDeg, elevM, issTracker);
    for (const [id, refs] of targetBtns.entries()) {
      const info = vis[id];
      if (!info) continue;
      refs.dot.classList.toggle('up', info.isAboveHorizon);
      refs.dot.classList.toggle('down', !info.isAboveHorizon);
      refs.btn.title = `${info.altitudeDeg >= 0 ? '+' : ''}${Math.round(info.altitudeDeg)}°`;
    }
  }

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
    locationSelectionVersion++;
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
    const activeTargetId = telescopeController.getStateSnapshot().targetId || 'moon';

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
      try {
        const obs = computeTargetObservation(
          activeTargetId,
          simDate,
          loc.lat,
          loc.lon,
          loc.elevM || 0,
          curEph,
          issTracker
        );
        if (obs) altDeg = obs.altitudeDeg;
      } catch {
        altDeg = null;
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
        btn.appendChild(altBadge);
      }

      btn.addEventListener('pointerdown', (e) => {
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
    cancelPendingSearch();

    const localHits = searchLocalLocations(q, 10);
    if (q.length < 2) {
      renderLocationResults(localHits, false);
      return;
    }

    renderLocationResults(localHits, true);

    searchDebounceTimer = setTimeout(async () => {
      const ctrl = new AbortController();
      activeSearchAbort = ctrl;
      try {
        const remoteHits = await searchWorldwideLocations(q, getLang(), ctrl.signal);
        if (ctrl.signal.aborted || document.activeElement !== locSearchEl) return;
        const merged = mergeAndDedupeLocations(localHits, remoteHits);
        renderLocationResults(merged, false);
      } catch {
        if (ctrl.signal.aborted || document.activeElement !== locSearchEl) return;
        renderLocationResults(localHits, false);
      }
    }, 280);
  }

  function updateHighlightedRow() {
    if (!locResultsEl) return;
    const rows = locResultsEl.querySelectorAll('.scope-loc-item');
    rows.forEach((row, idx) => {
      row.classList.toggle('highlighted', idx === highlightedIdx);
      if (idx === highlightedIdx) row.scrollIntoView({ block: 'nearest' });
    });
  }

  function formatDriftBadgeText(driftArcsecPerSec, transitSec, timeRate, lang) {
    const rate = Number.isFinite(timeRate) ? timeRate : 1;
    const absRate = Math.abs(rate);
    const dVal = driftArcsecPerSec || 14.0;
    const driftStr = dVal >= 120
      ? `${(dVal / 3600).toFixed(2)}°/${lang === 'tr' ? 'sn' : 's'}`
      : `${dVal.toFixed(1)}″/${lang === 'tr' ? 'sn' : 's'}`;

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

  let wasTelescopeActive = false;
  let gpsRequestInFlight = false;
  let autoGpsDenied = false;
  let locationSelectionVersion = 0;

  function getGpsBtnDefaultLabel(lang) {
    return lang === 'tr' ? 'GPS Konumum' : 'My GPS Location';
  }

  function requestGpsLocation({ isAuto = false } = {}) {
    if (gpsRequestInFlight) return;
    const lang = getLang();

    if (!navigator.geolocation) {
      if (isAuto) {
        const snap = telescopeController.getStateSnapshot();
        if (!snap.hasGpsFix && snap.siteId === 'gps') {
          telescopeController.jumpToVisibleLocation();
        }
      } else if (gpsBtn) {
        gpsBtn.textContent = lang === 'tr' ? 'GPS Desteklenmiyor' : 'GPS Unavailable';
        setTimeout(() => {
          gpsBtn.textContent = getGpsBtnDefaultLabel(getLang());
        }, 2200);
      }
      return;
    }

    if (!isAuto) {
      autoGpsDenied = false;
      locationSelectionVersion++;
    }
    const reqVersion = locationSelectionVersion;
    gpsRequestInFlight = true;

    if (gpsBtn) {
      gpsBtn.textContent = lang === 'tr' ? 'Konum Alınıyor...' : 'Locating...';
      gpsBtn.disabled = true;
    }

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        gpsRequestInFlight = false;
        autoGpsDenied = false;
        const curLang = getLang();
        if (gpsBtn) {
          gpsBtn.disabled = false;
          gpsBtn.textContent = getGpsBtnDefaultLabel(curLang);
        }
        // Respect manual location change made while auto-GPS was resolving
        if (isAuto && reqVersion !== locationSelectionVersion) return;
        telescopeController.setLocation({
          id: 'gps',
          name: getGpsBtnDefaultLabel(curLang),
          lat: pos.coords.latitude,
          lon: pos.coords.longitude,
          elevM: Number.isFinite(pos.coords.altitude) ? pos.coords.altitude : 0,
        });
      },
      () => {
        gpsRequestInFlight = false;
        const curLang = getLang();
        if (gpsBtn) {
          gpsBtn.disabled = false;
        }
        if (isAuto) {
          autoGpsDenied = true;
          if (gpsBtn) gpsBtn.textContent = getGpsBtnDefaultLabel(curLang);
          if (reqVersion === locationSelectionVersion) {
            const snap = telescopeController.getStateSnapshot();
            if (!snap.hasGpsFix && snap.siteId === 'gps') {
              telescopeController.jumpToVisibleLocation();
            }
          }
        } else if (gpsBtn) {
          gpsBtn.textContent = curLang === 'tr' ? 'GPS İzni Yok' : 'GPS Denied';
          setTimeout(() => {
            gpsBtn.textContent = getGpsBtnDefaultLabel(getLang());
          }, 2200);
        }
      },
      { enableHighAccuracy: false, timeout: 8000, maximumAge: 60000 }
    );
  }

  function syncControlsFromState(state) {
    if (!state) return;
    const lang = getLang();
    const isActive = state.active;
    const justEntered = isActive && !wasTelescopeActive;
    wasTelescopeActive = isActive;

    if (justEntered && state.siteId === 'gps' && !autoGpsDenied) {
      requestGpsLocation({ isAuto: true });
    }

    if (rootEl) {
      rootEl.classList.toggle('active', isActive);
      rootEl.setAttribute('aria-hidden', String(!isActive));
    }

    if (!isActive) closeSearchDropdown();

    if ((!isActive || !state.hudVisible) && controlsPanelEl) {
      controlsPanelEl.classList.remove('mobile-open');
      mobileControlsToggleBtn?.classList.remove('active');
    }

    if (reticleEl) {
      reticleEl.classList.toggle('visible', isActive && state.reticleVisible);
    }

    // Highlight active target button strictly by `targetSelected` (stays active even if user pans,
    // and turns off completely when user clicks the selected target button again to unbind!)
    const isTargetSelected = state.targetSelected !== false;
    for (const [id, refs] of targetBtns.entries()) {
      refs.btn.classList.toggle('active', isTargetSelected && id === state.targetId);
    }

    if (!isTargetSelected) {
      if (targetNameEl) targetNameEl.textContent = lang === 'tr' ? 'Serbest Gökyüzü' : 'Free Sky';
      if (targetTypeEl) targetTypeEl.textContent = lang === 'tr' ? 'BAĞIMSIZ GÖZLEM' : 'UNBOUND VIEW';
      if (magAppValEl) magAppValEl.textContent = '—';
      if (illumValEl) illumValEl.textContent = '—';
      if (distValEl) distValEl.textContent = '—';
      if (angDiamEl) angDiamEl.textContent = '—';
    } else if (state.targetSpec) {
      if (targetNameEl) {
        targetNameEl.textContent = lang === 'tr' ? state.targetSpec.nameTr : state.targetSpec.nameEn;
      }
      if (targetTypeEl) {
        targetTypeEl.textContent = lang === 'tr' ? state.targetSpec.typeTr : state.targetSpec.typeEn;
      }
    }

    if (issStripEl) {
      issStripEl.classList.toggle('visible', isTargetSelected && state.targetId === 'iss');
    }
    if (phaseFootEl) {
      phaseFootEl.classList.toggle('visible', isTargetSelected && state.targetId === 'moon');
    }

    const displayLocName = state.siteId === 'gps' && state.hasGpsFix
      ? getGpsBtnDefaultLabel(lang)
      : state.siteId === 'erzurum'
        ? (lang === 'tr' ? 'Erzurum · 2040 m' : 'Erzurum · 2040 m')
        : (state.observerName || (lang === 'tr' ? 'Özel Konum' : 'Custom Location'));

    if (activeLocNameEl) {
      activeLocNameEl.textContent = displayLocName;
      activeLocNameEl.title = displayLocName;
    }

    if (gpsBtn) {
      gpsBtn.classList.toggle('active', state.siteId === 'gps');
      if (!gpsRequestInFlight) {
        gpsBtn.textContent = getGpsBtnDefaultLabel(lang);
      }
    }
    if (autoLocBtn) {
      autoLocBtn.classList.toggle('active', state.siteId === 'auto');
    }

    if (locReadoutEl) {
      const ns = lang === 'tr' ? (state.observerLat >= 0 ? 'K' : 'G') : (state.observerLat >= 0 ? 'N' : 'S');
      const ew = lang === 'tr' ? (state.observerLon >= 0 ? 'D' : 'B') : (state.observerLon >= 0 ? 'E' : 'W');
      const coords = `${Math.abs(state.observerLat).toFixed(2)}°${ns} · ${Math.abs(state.observerLon).toFixed(2)}°${ew}`;
      locReadoutEl.textContent = displayLocName ? `${displayLocName} (${coords})` : coords;
    }

    if (latInputEl && document.activeElement !== latInputEl) {
      latInputEl.value = state.observerLat.toFixed(2);
    }
    if (lonInputEl && document.activeElement !== lonInputEl) {
      lonInputEl.value = state.observerLon.toFixed(2);
    }

    const isSpace = state.platformMode === 'space';

    if (platformGroundBtn) platformGroundBtn.classList.toggle('active', !isSpace);
    if (platformSpaceBtn) platformSpaceBtn.classList.toggle('active', isSpace);
    if (platformQuickBtn) {
      platformQuickBtn.classList.toggle('active', isSpace);
      platformQuickBtn.textContent = isSpace
        ? (lang === 'tr' ? 'Uzay · 4000×' : 'Space · 4000×')
        : (lang === 'tr' ? 'Yer · 400×' : 'Ground · 400×');
    }

    if (magSliderEl) {
      const maxMag = state.maxMag || (isSpace ? 4000 : 400);
      if (magSliderEl.min !== '0') magSliderEl.min = '0';
      if (magSliderEl.max !== '1000') magSliderEl.max = '1000';
      if (document.activeElement !== magSliderEl) {
        magSliderEl.value = String(magToLogSlider(state.targetMagnification, maxMag));
      }
    }
    if (magScaleEl) {
      magScaleEl.innerHTML = isSpace
        ? '<span>1×</span><span>25×</span><span>400×</span><span>4000×</span>'
        : '<span>1×</span><span>7×</span><span>50×</span><span>400×</span>';
    }
    if (magValEl) magValEl.textContent = formatMagLabel(state.magnification);
    if (fovValEl) {
      fovValEl.textContent = state.tfovDeg < 0.05
        ? `${(state.tfovDeg * 3600).toFixed(0)}″`
        : state.tfovDeg >= 10
          ? `${state.tfovDeg.toFixed(1)}°`
          : `${state.tfovDeg.toFixed(2)}°`;
    }

    const activePresets = isSpace ? SPACE_OPTICS_PRESETS : EYEPIECE_PRESETS;
    presetBtns.forEach((btn, idx) => {
      const p = activePresets[idx];
      if (p) {
        btn.dataset.mag = String(p.mag);
        btn.textContent = lang === 'tr' ? p.labelTr : p.labelEn;
        const tol = Math.max(0.35, p.mag * 0.12);
        btn.classList.toggle('active', Math.abs(state.targetMagnification - p.mag) <= tol);
      }
    });

    if (trackingBtn) {
      trackingBtn.disabled = !isTargetSelected;
      trackingBtn.classList.toggle('active', isTargetSelected && state.trackingLocked);
      trackingBtn.textContent = isTargetSelected && state.trackingLocked
        ? (lang === 'tr' ? 'KİLİTLİ' : 'LOCKED')
        : (lang === 'tr' ? 'SERBEST' : 'FREE');
    }
    if (recenterBtn) {
      recenterBtn.disabled = !isTargetSelected;
    }

    if (driftBadgeEl) {
      driftBadgeEl.classList.toggle('visible', isActive && isTargetSelected && !state.trackingLocked);
      const timeRate = getTimeRate ? getTimeRate() : 1;
      driftBadgeEl.textContent = formatDriftBadgeText(
        state.driftArcsecPerSec,
        state.transitSec,
        timeRate,
        lang
      );
    }

    if (seeingBtn) {
      seeingBtn.disabled = isSpace;
      seeingBtn.classList.toggle('active', !isSpace && state.seeingEnabled);
      seeingBtn.textContent = isSpace
        ? (lang === 'tr' ? 'VAKUM' : 'VACUUM')
        : (state.seeingEnabled
            ? (lang === 'tr' ? 'AÇIK' : 'ON')
            : (lang === 'tr' ? 'KAPALI' : 'OFF'));
    }

    if (seeingSliderEl) {
      seeingSliderEl.disabled = isSpace || !state.seeingEnabled;
      if (document.activeElement !== seeingSliderEl) {
        seeingSliderEl.value = String(Math.round(state.seeingScale * 100));
      }
    }
    if (seeingValEl) {
      seeingValEl.textContent = isSpace
        ? (lang === 'tr' ? '0.0×' : '0.0×')
        : (state.seeingEnabled
            ? `${state.seeingScale.toFixed(1)}×`
            : (lang === 'tr' ? 'Kapalı' : 'Off'));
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

    if (isActive) {
      lastTargetVisMs = 0;
    }
  }

  /**
   * Live 60 FPS physical compass dial update + throttled (~12 Hz) DOM telemetry update.
   */
  function updateTelemetry(frameState, nowMs) {
    if (!frameState || !frameState.telemetry) return;

    const lang = getLang();
    const topo = frameState.telemetry;
    const liveAzDeg = Number.isFinite(frameState.viewAzDeg) ? frameState.viewAzDeg : topo.azimuthDeg;
    const liveAltDeg = Number.isFinite(frameState.viewAltDeg) ? frameState.viewAltDeg : topo.altitudeDeg;
    const isTargetSelected = frameState.targetSelected !== false;
    const isFreeLook = !isTargetSelected || Boolean(frameState.isPannedAway);

    // 60 FPS buttery smooth physical compass needle / dial rotation
    if (compassDialEl) {
      compassDialEl.setAttribute('transform', `rotate(${(-liveAzDeg).toFixed(2)} 90 90)`);
    }
    if (compassTargetPipEl) {
      const pipRad = ((topo.azimuthDeg - 90) * Math.PI) / 180;
      compassTargetPipEl.setAttribute('cx', (90 + Math.cos(pipRad) * 79.5).toFixed(2));
      compassTargetPipEl.setAttribute('cy', (90 + Math.sin(pipRad) * 79.5).toFixed(2));
      // Show target bearing pip ONLY when a target is actually selected and panned off-center!
      compassTargetPipEl.setAttribute('opacity', isTargetSelected && frameState.isPannedAway ? '0.92' : '0');
    }

    if (nowMs - lastUiUpdateMs < 85) return;
    lastUiUpdateMs = nowMs;

    const eph = frameState.ephemeris;
    const spec = frameState.targetSpec;
    const tId = frameState.targetId;
    const isMoon = isTargetSelected && tId === 'moon';
    const isIss = isTargetSelected && tId === 'iss';

    // Target selection highlight reflects explicit `targetSelected` state (remains bound while panning;
    // click the active target button again to deselect and unbind completely!)
    for (const [id, refs] of targetBtns.entries()) {
      refs.btn.classList.toggle('active', isTargetSelected && id === tId);
    }

    // Update live compass numeric heading & mode badge
    const liveCard = formatCardinalAz(liveAzDeg, lang);
    if (compassDegEl) {
      compassDegEl.textContent = `${liveAzDeg.toFixed(1).padStart(5, '0')}°`;
    }
    if (compassCardEl) {
      compassCardEl.textContent = liveCard;
    }
    if (compassAltEl) {
      const aSign = liveAltDeg >= 0 ? '+' : '';
      compassAltEl.textContent = `${aSign}${liveAltDeg.toFixed(1)}°`;
    }
    if (compassModeEl) {
      compassModeEl.classList.toggle('free', !isTargetSelected);
      compassModeEl.textContent = !isTargetSelected
        ? (lang === 'tr' ? 'BAĞIMSIZ' : 'UNBOUND')
        : (frameState.isPannedAway
            ? (lang === 'tr' ? 'SERBEST' : 'FREE')
            : (lang === 'tr' ? 'KİLİTLİ' : 'LOCKED'));
    }

    if (!isTargetSelected) {
      if (targetNameEl) targetNameEl.textContent = lang === 'tr' ? 'Serbest Gökyüzü' : 'Free Sky';
      if (targetTypeEl) targetTypeEl.textContent = lang === 'tr' ? 'BAĞIMSIZ GÖZLEM' : 'UNBOUND VIEW';
      if (magAppValEl) magAppValEl.textContent = '—';
      if (illumValEl) illumValEl.textContent = '—';
      if (distValEl) distValEl.textContent = '—';
      if (angDiamEl) angDiamEl.textContent = '—';
    } else {
      if (spec) {
        if (targetNameEl) targetNameEl.textContent = lang === 'tr' ? spec.nameTr : spec.nameEn;
        if (targetTypeEl) targetTypeEl.textContent = lang === 'tr' ? spec.typeTr : spec.typeEn;
      }

      if (magAppValEl && Number.isFinite(topo.magnitude)) {
        const mSign = topo.magnitude > 0 ? '+' : '';
        magAppValEl.textContent = `${mSign}${topo.magnitude.toFixed(1)} mag`;
      }

      if (illumValEl && Number.isFinite(topo.illumination)) {
        const pct = (topo.illumination * 100).toFixed(1);
        illumValEl.textContent = lang === 'tr' ? `%${pct}` : `${pct}%`;
      }

      if (distValEl && Number.isFinite(topo.distKm)) {
        if (isMoon || isIss) {
          distValEl.textContent = `${Math.round(topo.distKm).toLocaleString()} km`;
        } else {
          const milKm = (topo.distKm / 1e6).toFixed(1);
          distValEl.textContent = `${topo.distAU.toFixed(2)} AU (${milKm}M km)`;
        }
      }

      if (angDiamEl) {
        if (isMoon) {
          angDiamEl.textContent = `${topo.angularDiameterArcmin.toFixed(1)}′ (${topo.angularDiameterDeg.toFixed(2)}°)`;
        } else {
          angDiamEl.textContent = `${topo.angularDiameterArcsec.toFixed(1)}″`;
        }
      }
    }

    if (phaseFootEl) {
      phaseFootEl.classList.toggle('visible', isMoon);
      if (isMoon && phaseValEl && eph) {
        const phaseName = getPhaseName ? getPhaseName(eph.phaseKey) : '';
        phaseValEl.textContent = lang === 'tr' ? `EVRE: ${phaseName}` : `PHASE: ${phaseName}`;
      }
    }

    if (issStripEl) {
      issStripEl.classList.toggle('visible', isIss);
      if (isIss) {
        if (issSpeedValEl) issSpeedValEl.textContent = `${topo.speedKmS.toFixed(2)} km/s`;
        if (issAltValEl) issAltValEl.textContent = `${Math.round(topo.orbitAltKm)} km`;
        if (issSunValEl) {
          let sunLbl = '';
          if (topo.eclipseState === 'sunlit') {
            sunLbl = lang === 'tr' ? 'Güneş Işığında' : 'Sunlit';
          } else if (topo.eclipseState === 'penumbra') {
            sunLbl = lang === 'tr' ? 'Yarı Gölge' : 'Penumbra';
          } else {
            sunLbl = lang === 'tr' ? 'Dünya Gölgesinde' : 'In Shadow';
          }
          const tleTag = topo.tleSource === 'live' ? ' · TLE' : '';
          issSunValEl.textContent = `${sunLbl}${tleTag}`;
          issSunValEl.classList.toggle('warn', !topo.sunlit);
        }
      }
    }

    const isSpace = frameState.platformMode === 'space';
    const liveAirmass = liveAltDeg > 1.0
      ? Math.min(35.0, 1.0 / (Math.sin((liveAltDeg * Math.PI) / 180) + 0.025 * Math.exp(-11 * Math.sin((liveAltDeg * Math.PI) / 180))))
      : (isFreeLook ? NaN : topo.airmass);
    if (azValEl) azValEl.textContent = `${liveAzDeg.toFixed(1)}° ${liveCard}`;
    if (altValEl) {
      const sign = liveAltDeg >= 0 ? '+' : '';
      altValEl.textContent = `${sign}${liveAltDeg.toFixed(1)}°`;
      altValEl.classList.toggle('warn', !isSpace && liveAltDeg < 0);
    }
    if (airmassEl) {
      airmassEl.textContent = isSpace
        ? (lang === 'tr' ? '0.00× (Vakum)' : '0.00× (Vacuum)')
        : (liveAltDeg > 0 && Number.isFinite(liveAirmass) ? `${liveAirmass.toFixed(2)}×` : '—');
    }
    if (skyCondEl) {
      skyCondEl.textContent = isSpace
        ? (lang === 'tr' ? 'Derin Uzay (Yörünge)' : 'Deep Space (Orbital)')
        : formatSkyCondition(topo.sunAltitudeDeg, lang);
    }

    const fovLabel = frameState.tfovDeg < 0.05
      ? `${(frameState.tfovDeg * 3600).toFixed(0)}″`
      : frameState.tfovDeg >= 10
        ? `${frameState.tfovDeg.toFixed(1)}°`
        : `${frameState.tfovDeg.toFixed(2)}°`;
    const magLabel = formatMagLabel(frameState.magnification);
    if (magReadoutEl) magReadoutEl.textContent = magLabel;
    if (fovReadoutEl) fovReadoutEl.textContent = fovLabel;
    if (magValEl) magValEl.textContent = magLabel;
    if (fovValEl) fovValEl.textContent = fovLabel;
    if (magSliderEl && document.activeElement !== magSliderEl) {
      const maxMag = frameState.maxMag || (isSpace ? 4000 : 400);
      magSliderEl.value = String(magToLogSlider(frameState.magnification, maxMag));
    }

    if (raDecValEl) {
      raDecValEl.textContent = isTargetSelected
        ? `${formatRaHms(topo.raHours)} · ${formatDecDms(topo.decDeg)}`
        : '—';
    }

    if (locReadoutEl) {
      if (isSpace) {
        locReadoutEl.textContent = lang === 'tr'
          ? 'Uzay Teleskobu · Kırınım Sınırlı Yörünge'
          : 'Space Telescope · Diffraction-Limited Orbit';
      } else {
        const ns = lang === 'tr' ? (topo.latDeg >= 0 ? 'K' : 'G') : (topo.latDeg >= 0 ? 'N' : 'S');
        const ew = lang === 'tr' ? (topo.lonDeg >= 0 ? 'D' : 'B') : (topo.lonDeg >= 0 ? 'E' : 'W');
        const coords = `${Math.abs(topo.latDeg).toFixed(2)}°${ns} · ${Math.abs(topo.lonDeg).toFixed(2)}°${ew}`;
        const obsLabel = frameState.siteId === 'gps' && frameState.hasGpsFix
          ? getGpsBtnDefaultLabel(lang)
          : frameState.observerName;
        locReadoutEl.textContent = obsLabel ? `${obsLabel} (${coords})` : coords;
      }
    }

    if (driftBadgeEl && isTargetSelected && !frameState.trackingLocked) {
      const timeRate = getTimeRate ? getTimeRate() : 1;
      driftBadgeEl.textContent = formatDriftBadgeText(
        frameState.driftArcsecPerSec,
        frameState.transitSec,
        timeRate,
        lang
      );
    }

    // Dynamic below-horizon banner (hides cleanly in Space Mode, when NO target is selected, or when peering above sky!)
    if (horizonBannerEl) {
      const peeringAboveSky = Boolean(frameState.isPannedAway && Number.isFinite(frameState.viewAltDeg) && frameState.viewAltDeg > 1.5);
      const showBelow = isTargetSelected && !isSpace && frameState.mode === 'active' && !topo.isAboveHorizon && !peeringAboveSky;
      horizonBannerEl.classList.toggle('visible', showBelow);
      if (showBelow && horizonAltTextEl && spec) {
        const tLabel = (lang === 'tr' ? spec.nameTr : spec.nameEn).toUpperCase();
        horizonAltTextEl.textContent =
          lang === 'tr'
            ? `${tLabel} UFUK ALTINDA (${topo.altitudeDeg.toFixed(1)}°)`
            : `${tLabel} BELOW HORIZON (${topo.altitudeDeg.toFixed(1)}°)`;
      }
    }

    // Fade circular eyepiece crosshair reticle cleanly out at 1x-6x panoramic wide sky!
    if (reticleEl) {
      const reticleOpacity = Math.max(0, Math.min(1, (frameState.magnification - 3.0) / 10.0));
      reticleEl.style.opacity = frameState.reticleVisible ? reticleOpacity.toFixed(2) : '0';
    }

    // Scale inner reticle ring accurately across both Ground (1x-400x) and Space (1x-4000x) FOVs!
    if (reticleInnerRing && reticleOuterRing) {
      const targetFrac = Math.min(0.95, topo.angularDiameterDeg / Math.max(0.003, frameState.tfovDeg));
      const rInner = Math.max(4.5, Math.min(44, targetFrac * 50));
      reticleInnerRing.setAttribute('r', rInner.toFixed(2));
      reticleOuterRing.setAttribute('r', '48.8');
    }

    // Refresh target selector green/amber horizon dots every 2.5 seconds
    if (nowMs - lastTargetVisMs > 2500) {
      lastTargetVisMs = nowMs;
      const simDate = getSimulationDate ? getSimulationDate() : new Date();
      refreshTargetVisibilityDots(simDate, topo.latDeg, topo.lonDeg, topo.elevMeters || 0);
    }
  }

  // --- EVENT WIRING ---
  platformGroundBtn?.addEventListener('click', () => telescopeController.setPlatformMode('ground'));
  platformSpaceBtn?.addEventListener('click', () => telescopeController.setPlatformMode('space'));
  platformQuickBtn?.addEventListener('click', () => {
    const s = telescopeController.getStateSnapshot();
    telescopeController.setPlatformMode(s.platformMode === 'space' ? 'ground' : 'space');
  });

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

  locSearchEl?.addEventListener('focus', () => triggerLocationSearch(locSearchEl.value));
  locSearchEl?.addEventListener('input', () => triggerLocationSearch(locSearchEl.value));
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
      if (document.activeElement !== locSearchEl) closeSearchDropdown();
    }, 140);
  });

  locResultsEl?.addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });
  controlsPanelEl?.addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });

  autoLocBtn?.addEventListener('click', () => {
    locationSelectionVersion++;
    telescopeController.jumpToVisibleLocation();
    closeSearchDropdown();
  });

  gpsBtn?.addEventListener('click', () => {
    requestGpsLocation({ isAuto: false });
  });

  const applyCustomCoords = () => {
    if (!latInputEl || !lonInputEl) return;
    locationSelectionVersion++;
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
    const st = telescopeController.getStateSnapshot();
    const maxMag = st.maxMag || (st.platformMode === 'space' ? 4000 : 400);
    const nextMag = logSliderToMag(e.target.value, maxMag);
    telescopeController.setMagnification(nextMag, false);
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

  recenterBtn?.addEventListener('click', () => telescopeController.recenterOnMoon());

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
    locationSelectionVersion++;
    telescopeController.jumpToVisibleLocation();
  });
  horizonRiseBtn?.addEventListener('click', () => telescopeController.jumpToNextMoonrise());

  const triggerSkyDome = () => {
    if (onOpenSkyDome) onOpenSkyDome();
  };
  horizonCardEl?.addEventListener('click', triggerSkyDome);
  horizonCardEl?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      triggerSkyDome();
    }
  });

  buildTargetGrid();
  buildCompassTicks();
  updateSearchPlaceholder();
  resizeReticle();

  return {
    syncControlsFromState,
    updateTelemetry,
    resizeReticle,
    refreshLang: () => {
      buildTargetGrid();
      buildCompassTicks();
      updateSearchPlaceholder();
      syncControlsFromState(telescopeController.getStateSnapshot());
    },
  };
}
