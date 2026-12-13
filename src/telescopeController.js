import * as THREE from 'three';
import {
  computeRealTimeEphemeris,
  computeTopocentricObservation,
  findNextMoonriseDate,
} from './ephemeris.js';
import { CURATED_LOCATIONS } from './worldLocations.js';

/**
 * Curated real-world observatories & cities spanning Northern and Southern Hemispheres.
 * @typedef {{ id: string, nameTr: string, nameEn: string, lat: number, lon: number, elevM: number }} ObserverSite
 */

/** @type {ObserverSite[]} */
export const OBSERVER_SITES = [
  { id: 'auto', nameTr: 'Otomatik (Ay Görünür Konum)', nameEn: 'Auto (Moon Visible Site)', lat: 41.0082, lon: 28.9784, elevM: 40 },
  { id: 'istanbul', nameTr: 'İstanbul, Türkiye', nameEn: 'Istanbul, Turkey', lat: 41.0082, lon: 28.9784, elevM: 40 },
  { id: 'tug', nameTr: 'TUG Bakırlıtepe, Antalya', nameEn: 'TUG Bakirlitepe Obs., Turkey', lat: 36.8242, lon: 30.3356, elevM: 2500 },
  { id: 'paranal', nameTr: 'Paranal / Atacama, Şili (Güney)', nameEn: 'Paranal / Atacama, Chile (South)', lat: -24.6272, lon: -70.4042, elevM: 2635 },
  { id: 'maunakea', nameTr: 'Mauna Kea, Hawaii', nameEn: 'Mauna Kea Obs., Hawaii', lat: 19.8207, lon: -155.4681, elevM: 4205 },
  { id: 'lapalma', nameTr: 'Roque de los Muchachos, La Palma', nameEn: 'La Palma Obs., Canary Is.', lat: 28.7606, lon: -17.8947, elevM: 2396 },
  { id: 'london', nameTr: 'Greenwich, Londra', nameEn: 'Greenwich, London', lat: 51.4769, lon: -0.0005, elevM: 46 },
  { id: 'newyork', nameTr: 'New York, ABD', nameEn: 'New York, USA', lat: 40.7128, lon: -74.006, elevM: 15 },
  { id: 'tokyo', nameTr: 'Tokyo, Japonya', nameEn: 'Tokyo, Japan', lat: 35.6762, lon: 139.6503, elevM: 40 },
  { id: 'sydney', nameTr: 'Sidney, Avustralya (Güney)', nameEn: 'Sydney, Australia (South)', lat: -33.8688, lon: 151.2093, elevM: 25 },
];

export const EYEPIECE_PRESETS = [
  { id: 'wide', mag: 25, eyepieceMm: 40 },
  { id: 'medium', mag: 50, eyepieceMm: 20 },
  { id: 'disc', mag: 100, eyepieceMm: 10 },
  { id: 'crater', mag: 200, eyepieceMm: 5 },
];

const AFOV_DEG = 52.0; // Standard 52° apparent field-of-view Plössl eyepiece
const MIN_MAG = 20;
const MAX_MAG = 350;
const FIELD_STOP_FRAC = 0.915; // Must match fieldRadius = minHalf * 0.915 in telescopeShader.js
const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

function easeInOutQuint(t) {
  return t < 0.5 ? 16 * t * t * t * t * t : 1 - Math.pow(-2 * t + 2, 5) / 2;
}

/**
 * Computes an optimal real Earth surface site where the Moon is cleanly ~42° above the horizon,
 * preferring the dark nightside of Earth when available so stars & lunar contrast shine.
 */
function pickAutoVisibleLocation(date, ephemeris) {
  // First check Istanbul: if Moon is comfortably above 12° altitude there right now, use Istanbul!
  const ist = computeTopocentricObservation(date, 41.0082, 28.9784, 40, ephemeris);
  if (ist.altitudeDeg >= 12.0) {
    return { lat: 41.0082, lon: 28.9784, elevM: 40, labelId: 'istanbul', name: 'İstanbul, Türkiye' };
  }

  // Next scan our global curated observatories & cities to pick the clearest real location on Earth!
  let bestReal = null;
  let bestRealScore = -1e9;
  for (let i = 0; i < CURATED_LOCATIONS.length; i++) {
    const loc = CURATED_LOCATIONS[i];
    const obs = computeTopocentricObservation(date, loc.lat, loc.lon, loc.elevM || 0, ephemeris);
    if (obs.altitudeDeg < 18) continue;
    const altScore = 100 - Math.abs(obs.altitudeDeg - 44) * 1.4;
    const nightScore = obs.sunAltitudeDeg < -12 ? 95 : obs.sunAltitudeDeg < 0 ? 45 : 0;
    const obsBonus = loc.elevM >= 1500 ? 8 : 0;
    const score = altScore + nightScore + obsBonus;
    if (score > bestRealScore) {
      bestRealScore = score;
      bestReal = loc;
    }
  }
  if (bestReal) {
    const displayName = bestReal.country ? `${bestReal.name}, ${bestReal.country}` : bestReal.name;
    return {
      lat: bestReal.lat,
      lon: bestReal.lon,
      elevM: bestReal.elevM || 0,
      labelId: bestReal.id,
      name: displayName,
    };
  }

  // Geometric fallback (e.g. if sub-Moon point is over open ocean)
  const subLat = ephemeris.subMoonEarthLatDeg;
  const subLon = ephemeris.subMoonEarthLonDeg;
  const candidates = [
    { lat: THREE.MathUtils.clamp(subLat + 32, -55, 58), lon: subLon + 34 },
    { lat: THREE.MathUtils.clamp(subLat + 32, -55, 58), lon: subLon - 34 },
    { lat: THREE.MathUtils.clamp(subLat - 32, -55, 58), lon: subLon + 34 },
    { lat: THREE.MathUtils.clamp(subLat - 32, -55, 58), lon: subLon - 34 },
    { lat: THREE.MathUtils.clamp(subLat + 20, -55, 58), lon: subLon + 45 },
    { lat: THREE.MathUtils.clamp(subLat + 20, -55, 58), lon: subLon - 45 },
  ];

  let best = { lat: THREE.MathUtils.clamp(subLat + 28, -50, 55), lon: subLon + 30, score: -1e9 };
  for (const c of candidates) {
    let lon = ((c.lon + 540) % 360) - 180;
    const obs = computeTopocentricObservation(date, c.lat, lon, 300, ephemeris);
    if (obs.altitudeDeg < 15) continue;
    const altScore = 100 - Math.abs(obs.altitudeDeg - 44) * 1.4;
    const nightScore = obs.sunAltitudeDeg < -12 ? 90 : obs.sunAltitudeDeg < 0 ? 45 : 0;
    const score = altScore + nightScore;
    if (score > best.score) {
      best = { lat: Number(c.lat.toFixed(3)), lon: Number(lon.toFixed(3)), score };
    }
  }
  return { lat: best.lat, lon: best.lon, elevM: 300, labelId: 'auto', name: 'Otomatik Konum' };
}

/**
 * Creates the modular TelescopeController managing Earth-surface topocentric positioning,
 * smooth space-to-eyepiece transitions, Equatorial Go-To tracking vs. real Earth-rotation drift,
 * optical magnification/FOV, and interactive eyepiece slewing.
 */
export function createTelescopeController({
  camera,
  controls,
  domElement,
  moonRadius = 5,
  getSimulationDate,
  onDateJump,
  onStateChange,
}) {
  /** @type {'inactive' | 'entering' | 'active' | 'exiting'} */
  let mode = 'inactive';
  let transitionStartMs = 0;
  let transitionDurationMs = 1150;
  let blend = 0; // 0 = space, 1 = full eyepiece optics

  // Saved free-space orbital camera snapshot for clean smooth exit
  const savedOrbit = {
    pos: new THREE.Vector3(1.8, 0.9, 14.5),
    target: new THREE.Vector3(0, 0, 0),
    fov: 44,
    up: new THREE.Vector3(0, 1, 0),
  };

  // Observer coordinates & location metadata (supports any location on Earth!)
  let siteId = 'auto';
  let observerName = 'İstanbul, Türkiye';
  let observerLat = 41.0082;
  let observerLon = 28.9784;
  let observerElevM = 40;
  let customLocation = false;
  let lastDriftRateArcsecPerSec = 14.2;
  let lastDriftCalcMs = 0;

  // Optics & Mount state
  let magnification = 50;
  let targetMagnification = 50;
  let trackingLocked = true;
  let seeingEnabled = true;
  let seeingScale = 1.0; // User multiplier (0.2 .. 2.0, default 1.0 = physical airmass)
  let reticleVisible = true;
  let hudVisible = true;

  // Fine manual eyepiece pan offsets when Tracking Lock is ON (radians in Moon sky plane)
  let panRightRad = 0;
  let panUpRad = 0;
  let targetPanRightRad = 0;
  let targetPanUpRad = 0;

  // Earth-fixed Alt/Az telescope pointing when Tracking Lock is OFF (produces real Earth-rotation drift!)
  let fixedAzRad = 0;
  let fixedAltRad = 0;
  let hasFixedAltAz = false;

  // Interactive pointer / touch / keyboard slew state
  let dragging = false;
  let lastPointer = { x: 0, y: 0 };
  let isPinching = false;
  let lastPinchDist = 0;
  let lastPinchMid = { x: 0, y: 0 };
  let touchMoved = false;
  let hadMultiTouch = false;
  let touchStartPos = { x: 0, y: 0 };
  let lastTapMs = 0;
  let lastTapPos = { x: 0, y: 0 };
  const pressedKeys = { left: false, right: false, up: false, down: false };
  let lastFrameMs = performance.now();

  // Cached latest telemetry & ephemeris
  let latestTelemetry = null;
  let latestEphemeris = null;

  // Reusable scratch vectors (zero per-frame GC allocation!)
  const _lookDir = new THREE.Vector3();
  const _rightAxis = new THREE.Vector3();
  const _upAxis = new THREE.Vector3();
  const _camTarget = new THREE.Vector3();
  const _interpDir = new THREE.Vector3();
  const _interpLook = new THREE.Vector3();
  const _interpUp = new THREE.Vector3();
  const _savedDir = new THREE.Vector3();
  const _savedLook = new THREE.Vector3();

  function isEngaged() {
    return mode !== 'inactive';
  }

  function isFullyActive() {
    return mode === 'active';
  }

  function getTrueFovDeg(mag = magnification) {
    return AFOV_DEG / THREE.MathUtils.clamp(mag, MIN_MAG, MAX_MAG);
  }

  /**
   * Computes exact Three.js vertical camera FOV so the circular eyepiece stop
   * spans EXACTLY `tfovDeg` on both landscape desktop and portrait mobile screens.
   */
  function computeCameraVerticalFovDeg(mag = magnification) {
    const tfovDeg = getTrueFovDeg(mag);
    const aspect = Math.max(0.2, window.innerWidth / Math.max(1, window.innerHeight));
    if (aspect >= 1.0) {
      return tfovDeg / FIELD_STOP_FRAC;
    }
    const halfRad = THREE.MathUtils.degToRad(tfovDeg * 0.5);
    const tanV = Math.tan(halfRad) / (FIELD_STOP_FRAC * aspect);
    return 2 * Math.atan(tanV) * RAD2DEG;
  }

  function emitState() {
    if (onStateChange) {
      onStateChange(getStateSnapshot());
    }
  }

  function getStateSnapshot() {
    const tfovDeg = getTrueFovDeg(magnification);
    const transitSec = (tfovDeg * 3600) / Math.max(1.0, lastDriftRateArcsecPerSec);
    return {
      mode,
      active: mode === 'entering' || mode === 'active',
      blend,
      siteId,
      observerName,
      customLocation,
      observerLat,
      observerLon,
      observerElevM,
      magnification,
      targetMagnification,
      tfovDeg,
      focalLengthMm: Math.round(magnification * 10), // equivalent 10mm eyepiece focal length
      driftArcsecPerSec: lastDriftRateArcsecPerSec,
      transitSec,
      trackingLocked,
      seeingEnabled,
      seeingScale,
      reticleVisible,
      hudVisible,
      telemetry: latestTelemetry,
      ephemeris: latestEphemeris,
    };
  }

  /**
   * Computes exact real-time instantaneous lunar drift rate across a stationary Earth telescope
   * (in arcseconds per real second: Earth's 15.041″/s sidereal rotation × cos(dec) minus Moon's
   * ~0.55″/s eastward orbital motion -> typically 13.0″–14.5″/s!).
   */
  function computeExactDriftRate(simDate, lat, lon, elevM, topo0) {
    const tFuture = new Date(simDate.getTime() + 10000); // +10 real seconds
    const e1 = computeRealTimeEphemeris(tFuture, moonRadius);
    const o1 = computeTopocentricObservation(tFuture, lat, lon, elevM, e1, moonRadius);
    const v0n = topo0.moonDirFromObserver.dot(topo0.northTangentScene);
    const v0e = topo0.moonDirFromObserver.dot(topo0.eastTangentScene);
    const v0z = topo0.moonDirFromObserver.dot(topo0.zenithScene);
    const v1n = o1.moonDirFromObserver.dot(o1.northTangentScene);
    const v1e = o1.moonDirFromObserver.dot(o1.eastTangentScene);
    const v1z = o1.moonDirFromObserver.dot(o1.zenithScene);
    const dot = THREE.MathUtils.clamp(v0n * v1n + v0e * v1e + v0z * v1z, -1, 1);
    const sepArcsec = Math.acos(dot) * RAD2DEG * 3600;
    return sepArcsec / 10.0;
  }

  function buildPointingBasis(topo) {
    // Base Moon direction from Earth surface observer
    const moonDir = topo.moonDirFromObserver;
    // Project observer's local zenith perpendicular to moonDir -> authentic parallactic UP!
    _upAxis
      .copy(topo.zenithScene)
      .addScaledVector(moonDir, -topo.zenithScene.dot(moonDir));
    if (_upAxis.lengthSq() < 1e-6) {
      _upAxis.copy(topo.northTangentScene);
    } else {
      _upAxis.normalize();
    }
    // Right vector in eyepiece view (look × up = right)
    _rightAxis.crossVectors(moonDir, _upAxis).normalize();
    _upAxis.crossVectors(_rightAxis, moonDir).normalize();

    if (trackingLocked) {
      // Go-To Equatorial Tracking: stays centered on Moon + user's fine pan offset
      _lookDir
        .copy(moonDir)
        .addScaledVector(_rightAxis, Math.tan(panRightRad))
        .addScaledVector(_upAxis, Math.tan(panUpRad))
        .normalize();
    } else {
      // Un-tracked mount bolted to Earth's ground horizon at (fixedAzRad, fixedAltRad)!
      // As Earth rotates in real time, north/east/zenith rotate -> authentic lunar sky drift!
      const cosAlt = Math.cos(fixedAltRad);
      const sinAlt = Math.sin(fixedAltRad);
      const cosAz = Math.cos(fixedAzRad);
      const sinAz = Math.sin(fixedAzRad);
      _lookDir
        .set(0, 0, 0)
        .addScaledVector(topo.northTangentScene, cosAlt * cosAz)
        .addScaledVector(topo.eastTangentScene, cosAlt * sinAz)
        .addScaledVector(topo.zenithScene, sinAlt)
        .normalize();

      // Re-orthogonalize UP to the fixed ground pointing direction
      _upAxis
        .copy(topo.zenithScene)
        .addScaledVector(_lookDir, -topo.zenithScene.dot(_lookDir));
      if (_upAxis.lengthSq() < 1e-6) _upAxis.copy(topo.northTangentScene);
      else _upAxis.normalize();
      _rightAxis.crossVectors(_lookDir, _upAxis).normalize();
      _upAxis.crossVectors(_rightAxis, _lookDir).normalize();
    }
  }

  function snapshotCurrentAltAz(topo) {
    buildPointingBasis(topo);
    const nComp = _lookDir.dot(topo.northTangentScene);
    const eComp = _lookDir.dot(topo.eastTangentScene);
    const zComp = THREE.MathUtils.clamp(_lookDir.dot(topo.zenithScene), -1, 1);
    fixedAzRad = Math.atan2(eComp, nComp);
    fixedAltRad = Math.asin(zComp);
    hasFixedAltAz = true;
  }

  function enter() {
    if (mode === 'entering' || mode === 'active') return;

    // Save current free-space orbital camera pose
    savedOrbit.pos.copy(camera.position);
    savedOrbit.target.copy(controls.target);
    savedOrbit.fov = camera.fov;
    savedOrbit.up.copy(camera.up);

    // Clear any leftover Photo Mode viewOffset cleanly
    if (camera.view && camera.view.enabled) {
      camera.clearViewOffset();
    }

    // Lock OrbitControls completely while Telescope Mode owns the camera
    controls.enabled = false;
    controls.enableRotate = false;

    // Auto-select an optimal visible site if siteId === 'auto'
    const date = getSimulationDate ? getSimulationDate() : new Date();
    const eph = computeRealTimeEphemeris(date, moonRadius);
    if (siteId === 'auto' && !customLocation) {
      const picked = pickAutoVisibleLocation(date, eph);
      observerLat = picked.lat;
      observerLon = picked.lon;
      observerElevM = picked.elevM;
      observerName = picked.name || 'Otomatik Konum';
    }

    panRightRad = 0;
    panUpRad = 0;
    targetPanRightRad = 0;
    targetPanUpRad = 0;
    trackingLocked = true;
    hasFixedAltAz = false;

    latestEphemeris = eph;
    latestTelemetry = computeTopocentricObservation(
      date,
      observerLat,
      observerLon,
      observerElevM,
      eph,
      moonRadius
    );

    mode = 'entering';
    transitionStartMs = performance.now();
    transitionDurationMs = 1150;
    document.body.classList.add('telescope-mode-active');
    emitState();
  }

  function exit() {
    if (mode === 'inactive' || mode === 'exiting') return;
    dragging = false;
    isPinching = false;
    pressedKeys.left = pressedKeys.right = pressedKeys.up = pressedKeys.down = false;
    document.body.classList.remove('telescope-dragging');

    mode = 'exiting';
    transitionStartMs = performance.now();
    transitionDurationMs = 900;
    emitState();
  }

  function toggle() {
    if (mode === 'entering' || mode === 'active') exit();
    else enter();
  }

  function setMagnification(mag, immediate = false) {
    targetMagnification = THREE.MathUtils.clamp(Number(mag) || 50, MIN_MAG, MAX_MAG);
    if (immediate) magnification = targetMagnification;
    emitState();
  }

  function setTrackingLocked(locked) {
    const next = Boolean(locked);
    if (next === trackingLocked) return;

    if (!next && latestTelemetry) {
      // Transitioning ON -> OFF: bolt telescope to current ground Alt/Az so drift starts seamlessly!
      snapshotCurrentAltAz(latestTelemetry);
    } else if (next && latestTelemetry) {
      // Transitioning OFF -> ON: compute current offset from Moon center so re-locking doesn't snap harshly,
      // then smoothly damp back or preserve current offset cleanly!
      buildPointingBasis(latestTelemetry);
      const curLook = _lookDir.clone();
      const moonDir = latestTelemetry.moonDirFromObserver;
      const up = latestTelemetry.zenithScene
        .clone()
        .addScaledVector(moonDir, -latestTelemetry.zenithScene.dot(moonDir))
        .normalize();
      const right = new THREE.Vector3().crossVectors(moonDir, up).normalize();
      const fwd = Math.max(0.1, curLook.dot(moonDir));
      panRightRad = THREE.MathUtils.clamp(Math.atan2(curLook.dot(right), fwd), -0.06, 0.06);
      panUpRad = THREE.MathUtils.clamp(Math.atan2(curLook.dot(up), fwd), -0.06, 0.06);
      targetPanRightRad = 0;
      targetPanUpRad = 0;
    }

    trackingLocked = next;
    emitState();
  }

  function recenterOnMoon() {
    targetPanRightRad = 0;
    targetPanUpRad = 0;
    if (!trackingLocked && latestTelemetry) {
      const mDir = latestTelemetry.moonDirFromObserver;
      fixedAzRad = Math.atan2(
        mDir.dot(latestTelemetry.eastTangentScene),
        mDir.dot(latestTelemetry.northTangentScene)
      );
      fixedAltRad = Math.asin(THREE.MathUtils.clamp(mDir.dot(latestTelemetry.zenithScene), -1, 1));
      hasFixedAltAz = true;
    }
    emitState();
  }

  function setSeeingEnabled(enabled) {
    seeingEnabled = Boolean(enabled);
    emitState();
  }

  function setSeeingScale(scale) {
    seeingScale = THREE.MathUtils.clamp(Number(scale) || 1.0, 0.2, 2.2);
    emitState();
  }

  function setReticleVisible(visible) {
    reticleVisible = Boolean(visible);
    emitState();
  }

  function setHudVisible(visible) {
    hudVisible = Boolean(visible);
    document.body.classList.toggle('telescope-hud-hidden', !hudVisible);
    emitState();
  }

  function selectSite(id) {
    const date = getSimulationDate ? getSimulationDate() : new Date();
    const eph = computeRealTimeEphemeris(date, moonRadius);

    if (id === 'auto') {
      siteId = 'auto';
      customLocation = false;
      const picked = pickAutoVisibleLocation(date, eph);
      observerLat = picked.lat;
      observerLon = picked.lon;
      observerElevM = picked.elevM;
      observerName = picked.name || 'Otomatik Konum';
    } else {
      const found = OBSERVER_SITES.find((s) => s.id === id);
      if (!found) return;
      siteId = found.id;
      customLocation = false;
      observerLat = found.lat;
      observerLon = found.lon;
      observerElevM = found.elevM;
      observerName = found.nameTr;
    }

    latestEphemeris = eph;
    latestTelemetry = computeTopocentricObservation(
      date,
      observerLat,
      observerLon,
      observerElevM,
      eph,
      moonRadius
    );
    lastDriftCalcMs = 0;
    recenterOnMoon();
    emitState();
  }

  /**
   * Moves the telescope observer to ANY searched location on Earth (city, town, observatory, GPS).
   * @param {{ id?: string, name: string, region?: string, country?: string, lat: number, lon: number, elevM?: number }} loc
   */
  function setLocation(loc) {
    if (!loc) return;
    const lat = THREE.MathUtils.clamp(Number(loc.lat), -89.5, 89.5);
    const lon = THREE.MathUtils.clamp(Number(loc.lon), -180, 180);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;

    siteId = loc.id || 'custom';
    customLocation = true;
    observerLat = lat;
    observerLon = lon;
    observerElevM = Number.isFinite(Number(loc.elevM)) ? Number(loc.elevM) : 50;
    const suffix = loc.country && !String(loc.name).includes(loc.country) ? `, ${loc.country}` : '';
    observerName = `${loc.name || 'Özel Konum'}${suffix}`;

    const date = getSimulationDate ? getSimulationDate() : new Date();
    const eph = computeRealTimeEphemeris(date, moonRadius);
    latestEphemeris = eph;
    latestTelemetry = computeTopocentricObservation(
      date,
      observerLat,
      observerLon,
      observerElevM,
      eph,
      moonRadius
    );
    lastDriftCalcMs = 0;
    recenterOnMoon();
    emitState();
  }

  function setCustomCoordinates(latDeg, lonDeg, elevM = 50, label = '') {
    setLocation({
      id: 'custom',
      name: label || `${Number(latDeg).toFixed(2)}°, ${Number(lonDeg).toFixed(2)}°`,
      lat: latDeg,
      lon: lonDeg,
      elevM,
    });
  }

  function jumpToNextMoonrise() {
    const date = getSimulationDate ? getSimulationDate() : new Date();
    const riseDate = findNextMoonriseDate(date, observerLat, observerLon);
    if (riseDate && onDateJump) {
      onDateJump(riseDate);
      recenterOnMoon();
    }
  }

  // --- INTERACTIVE EYEPIECE SLEW & OPTICAL ZOOM INPUTS ---
  function applySlewDelta(dxPx, dyPx) {
    const minDim = Math.max(1, Math.min(window.innerWidth, window.innerHeight) * FIELD_STOP_FRAC);
    const tfovRad = THREE.MathUtils.degToRad(getTrueFovDeg(magnification));
    const radPerPx = tfovRad / minDim;

    // Dragging right pulls image right -> telescope pans left (negative right offset)
    const dRight = -dxPx * radPerPx;
    const dUp = dyPx * radPerPx;

    if (trackingLocked) {
      const maxOff = THREE.MathUtils.degToRad(1.8);
      targetPanRightRad = THREE.MathUtils.clamp(targetPanRightRad + dRight, -maxOff, maxOff);
      targetPanUpRad = THREE.MathUtils.clamp(targetPanUpRad + dUp, -maxOff, maxOff);
      panRightRad = targetPanRightRad;
      panUpRad = targetPanUpRad;
    } else if (hasFixedAltAz) {
      const cosAlt = Math.max(0.15, Math.cos(fixedAltRad));
      fixedAzRad += dRight / cosAlt;
      fixedAltRad = THREE.MathUtils.clamp(fixedAltRad + dUp, -Math.PI * 0.48, Math.PI * 0.48);
    }
  }

  function onMouseDown(e) {
    if (mode !== 'active' || e.button !== 0) return;
    e.preventDefault();
    dragging = true;
    lastPointer = { x: e.clientX, y: e.clientY };
    document.body.classList.add('telescope-dragging');
  }

  function onMouseMove(e) {
    if (!dragging || mode !== 'active') return;
    const dx = e.clientX - lastPointer.x;
    const dy = e.clientY - lastPointer.y;
    lastPointer = { x: e.clientX, y: e.clientY };
    applySlewDelta(dx, dy);
  }

  function onMouseUp() {
    if (!dragging) return;
    dragging = false;
    document.body.classList.remove('telescope-dragging');
  }

  function onWheel(e) {
    if (!isEngaged()) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const clamped = THREE.MathUtils.clamp(e.deltaY, -180, 180);
    const factor = Math.exp(-clamped * 0.0022);
    setMagnification(targetMagnification * factor, false);
  }

  function onDoubleClick(e) {
    if (!isEngaged()) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    recenterOnMoon();
  }

  function getTouchDist(t1, t2) {
    return Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
  }

  function onTouchStart(e) {
    if (!isEngaged()) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.touches.length >= 2) {
      isPinching = true;
      hadMultiTouch = true;
      dragging = false;
      lastPinchDist = Math.max(12, getTouchDist(e.touches[0], e.touches[1]));
      lastPinchMid = {
        x: (e.touches[0].clientX + e.touches[1].clientX) * 0.5,
        y: (e.touches[0].clientY + e.touches[1].clientY) * 0.5,
      };
    } else if (e.touches.length === 1) {
      isPinching = false;
      hadMultiTouch = false;
      touchMoved = false;
      dragging = true;
      touchStartPos = { x: e.touches[0].clientX, y: e.touches[0].clientY };
      lastPointer = { x: e.touches[0].clientX, y: e.touches[0].clientY };
    }
  }

  function onTouchMove(e) {
    if (!isEngaged()) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.touches.length >= 2) {
      const dist = Math.max(12, getTouchDist(e.touches[0], e.touches[1]));
      const midX = (e.touches[0].clientX + e.touches[1].clientX) * 0.5;
      const midY = (e.touches[0].clientY + e.touches[1].clientY) * 0.5;
      if (!isPinching) {
        isPinching = true;
        hadMultiTouch = true;
        dragging = false;
        lastPinchDist = dist;
        lastPinchMid = { x: midX, y: midY };
        return;
      }
      // Simultaneous 2-finger midpoint pan + smooth optical pinch zoom!
      if (mode === 'active') {
        applySlewDelta(midX - lastPinchMid.x, midY - lastPinchMid.y);
      }
      lastPinchMid = { x: midX, y: midY };
      if (Math.abs(dist - lastPinchDist) > 0.6) {
        const ratio = THREE.MathUtils.clamp(dist / Math.max(12, lastPinchDist), 0.75, 1.35);
        lastPinchDist = dist;
        setMagnification(targetMagnification * ratio, false);
      }
    } else if (e.touches.length === 1 && dragging && mode === 'active') {
      const tx = e.touches[0].clientX;
      const ty = e.touches[0].clientY;
      if (Math.hypot(tx - touchStartPos.x, ty - touchStartPos.y) > 8) {
        touchMoved = true;
      }
      applySlewDelta(tx - lastPointer.x, ty - lastPointer.y);
      lastPointer = { x: tx, y: ty };
    }
  }

  function onTouchEnd(e) {
    if (!isEngaged()) return;
    e.stopImmediatePropagation();
    if (e.touches.length < 2) {
      isPinching = false;
      lastPinchDist = 0;
    }
    if (e.touches.length === 1) {
      dragging = true;
      lastPointer = { x: e.touches[0].clientX, y: e.touches[0].clientY };
    } else if (e.touches.length === 0) {
      const wasMulti = hadMultiTouch;
      dragging = false;
      hadMultiTouch = false;
      // Double-tap inside telescope eyepiece smoothly re-centers the Moon!
      if (!wasMulti && !touchMoved && e.changedTouches.length === 1) {
        const now = performance.now();
        const tx = e.changedTouches[0].clientX;
        const ty = e.changedTouches[0].clientY;
        if (now - lastTapMs > 40 && now - lastTapMs < 320 && Math.hypot(tx - lastTapPos.x, ty - lastTapPos.y) < 40) {
          lastTapMs = 0;
          recenterOnMoon();
        } else {
          lastTapMs = now;
          lastTapPos = { x: tx, y: ty };
        }
      }
    }
  }

  function onKeyDown(e) {
    if (!isEngaged()) return;
    const tag = e.target && e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (e.key === 'ArrowLeft') { pressedKeys.left = true; e.preventDefault(); }
    else if (e.key === 'ArrowRight') { pressedKeys.right = true; e.preventDefault(); }
    else if (e.key === 'ArrowUp') { pressedKeys.up = true; e.preventDefault(); }
    else if (e.key === 'ArrowDown') { pressedKeys.down = true; e.preventDefault(); }
    else if (e.key === 'Escape') { exit(); }
  }

  function onKeyUp(e) {
    if (e.key === 'ArrowLeft') pressedKeys.left = false;
    else if (e.key === 'ArrowRight') pressedKeys.right = false;
    else if (e.key === 'ArrowUp') pressedKeys.up = false;
    else if (e.key === 'ArrowDown') pressedKeys.down = false;
  }

  // Register capture-phase listeners on domElement so Telescope Mode intercepts wheel/touch cleanly
  domElement.addEventListener('mousedown', onMouseDown, { capture: true });
  window.addEventListener('mousemove', onMouseMove);
  window.addEventListener('mouseup', onMouseUp);
  window.addEventListener('blur', onMouseUp);
  domElement.addEventListener('wheel', onWheel, { passive: false, capture: true });
  domElement.addEventListener('dblclick', onDoubleClick, { capture: true });
  domElement.addEventListener('touchstart', onTouchStart, { passive: false, capture: true });
  domElement.addEventListener('touchmove', onTouchMove, { passive: false, capture: true });
  domElement.addEventListener('touchend', onTouchEnd, { passive: true, capture: true });
  domElement.addEventListener('touchcancel', onTouchEnd, { passive: true, capture: true });
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);

  /**
   * Per-frame update driven by main animate() loop whenever Telescope Mode is engaged.
   * Recomputes exact real-time ephemeris & topocentric Alt/Az every frame for 60 FPS silky drift!
   *
   * @param {number} nowMs
   * @param {Date} simDate
   * @param {ReturnType<typeof computeRealTimeEphemeris>} [prebuiltEph]
   */
  function update(nowMs, simDate, prebuiltEph = null) {
    const dt = THREE.MathUtils.clamp((nowMs - lastFrameMs) / 1000, 0.001, 0.05);
    lastFrameMs = nowMs;

    if (mode === 'inactive') return null;

    // 1. Real-time continuous ephemeris & topocentric observer astrometry
    const eph = prebuiltEph || computeRealTimeEphemeris(simDate, moonRadius);
    const topo = computeTopocentricObservation(
      simDate,
      observerLat,
      observerLon,
      observerElevM,
      eph,
      moonRadius
    );
    latestEphemeris = eph;
    latestTelemetry = topo;

    if (nowMs - lastDriftCalcMs > 4000 || lastDriftCalcMs === 0) {
      lastDriftCalcMs = nowMs;
      lastDriftRateArcsecPerSec = computeExactDriftRate(simDate, observerLat, observerLon, observerElevM, topo);
    }

    // 2. Smooth magnification & pan damping
    const lerpK = 1 - Math.exp(-dt * 12.0);
    magnification += (targetMagnification - magnification) * lerpK;
    if (Math.abs(targetMagnification - magnification) < 0.02) {
      magnification = targetMagnification;
    }

    if (trackingLocked) {
      panRightRad += (targetPanRightRad - panRightRad) * lerpK;
      panUpRad += (targetPanUpRad - panUpRad) * lerpK;
    }

    // 3. Keyboard arrow gentle slewing
    if (mode === 'active') {
      const ix = (pressedKeys.right ? 1 : 0) - (pressedKeys.left ? 1 : 0);
      const iy = (pressedKeys.up ? 1 : 0) - (pressedKeys.down ? 1 : 0);
      if (ix !== 0 || iy !== 0) {
        const tfovRad = THREE.MathUtils.degToRad(getTrueFovDeg(magnification));
        const slewStep = tfovRad * 0.42 * dt;
        if (trackingLocked) {
          const maxOff = THREE.MathUtils.degToRad(1.8);
          targetPanRightRad = THREE.MathUtils.clamp(targetPanRightRad + ix * slewStep, -maxOff, maxOff);
          targetPanUpRad = THREE.MathUtils.clamp(targetPanUpRad + iy * slewStep, -maxOff, maxOff);
          panRightRad = targetPanRightRad;
          panUpRad = targetPanUpRad;
        } else if (hasFixedAltAz) {
          const cosAlt = Math.max(0.15, Math.cos(fixedAltRad));
          fixedAzRad += (ix * slewStep) / cosAlt;
          fixedAltRad = THREE.MathUtils.clamp(fixedAltRad + iy * slewStep, -Math.PI * 0.48, Math.PI * 0.48);
        }
      }
    }

    // 4. Compute exact target Earth-surface telescope pose (position, lookDir, parallactic UP, vertical FOV)
    buildPointingBasis(topo);
    const targetFovDeg = computeCameraVerticalFovDeg(magnification);

    if (mode === 'active') {
      blend = 1.0;
      camera.position.copy(topo.observerPosScene);
      camera.up.copy(_upAxis);
      _camTarget.copy(topo.observerPosScene).addScaledVector(_lookDir, 100);
      camera.lookAt(_camTarget);
      if (Math.abs(camera.fov - targetFovDeg) > 1e-4) {
        camera.fov = targetFovDeg;
        camera.updateProjectionMatrix();
      }
    } else {
      // Smooth Logarithmic Dolly-Zoom transition between Free Space & Earth Surface Telescope!
      const rawT = THREE.MathUtils.clamp((nowMs - transitionStartMs) / transitionDurationMs, 0, 1);
      const eased = easeInOutQuint(rawT);
      const k = mode === 'entering' ? eased : 1.0 - eased;
      blend = THREE.MathUtils.smoothstep(k, 0.35, 0.96);

      // Logarithmic radial distance + slerp direction -> Moon never shrinks to a speck mid-transition!
      const r0 = Math.max(moonRadius + 0.01, savedOrbit.pos.length());
      const r1 = Math.max(moonRadius + 1.0, topo.observerPosScene.length());
      const rNow = r0 * Math.pow(r1 / r0, k);

      _savedDir.copy(savedOrbit.pos).normalize();
      _interpDir.copy(topo.observerPosScene).normalize();
      _savedDir.lerp(_interpDir, k).normalize();
      camera.position.copy(_savedDir).multiplyScalar(rNow);

      // Smoothly blend UP vector from orbital Y-up to observer's real local Zenith!
      _interpUp.copy(savedOrbit.up).lerp(_upAxis, k).normalize();
      camera.up.copy(_interpUp);

      // Smoothly blend LookAt direction
      _savedLook.copy(savedOrbit.target).sub(savedOrbit.pos).normalize();
      _interpLook.copy(_savedLook).lerp(_lookDir, k).normalize();
      _camTarget.copy(camera.position).addScaledVector(_interpLook, 100);
      camera.lookAt(_camTarget);

      // Logarithmic tan(FOV/2) interpolation keeps apparent Moon disc scaling silky-smooth!
      const tan0 = Math.tan(THREE.MathUtils.degToRad(savedOrbit.fov * 0.5));
      const tan1 = Math.tan(THREE.MathUtils.degToRad(targetFovDeg * 0.5));
      const tanNow = tan0 * Math.pow(tan1 / Math.max(1e-6, tan0), k);
      camera.fov = 2 * Math.atan(tanNow) * RAD2DEG;
      camera.updateProjectionMatrix();

      if (rawT >= 1.0) {
        if (mode === 'entering') {
          mode = 'active';
          blend = 1.0;
          emitState();
        } else {
          // Completed clean exit back to free space!
          mode = 'inactive';
          blend = 0.0;
          camera.position.copy(savedOrbit.pos);
          camera.up.set(0, 1, 0);
          camera.fov = savedOrbit.fov;
          camera.updateProjectionMatrix();
          controls.target.copy(savedOrbit.target);
          controls.enabled = true;
          controls.enableRotate = true;
          controls.update();
          document.body.classList.remove('telescope-mode-active', 'telescope-hud-hidden', 'telescope-dragging');
          hudVisible = true;
          emitState();
          return null;
        }
      }
    }

    const tfovDeg = getTrueFovDeg(magnification);
    return {
      mode,
      blend,
      magnification,
      tfovDeg,
      observerName,
      driftArcsecPerSec: lastDriftRateArcsecPerSec,
      transitSec: (tfovDeg * 3600) / Math.max(1.0, lastDriftRateArcsecPerSec),
      trackingLocked,
      seeingEnabled,
      seeingScale,
      reticleVisible,
      hudVisible,
      telemetry: topo,
      ephemeris: eph,
    };
  }

  return {
    enter,
    exit,
    toggle,
    isEngaged,
    isFullyActive,
    setMagnification,
    setTrackingLocked,
    recenterOnMoon,
    setSeeingEnabled,
    setSeeingScale,
    setReticleVisible,
    setHudVisible,
    selectSite,
    setLocation,
    setCustomCoordinates,
    jumpToNextMoonrise,
    getStateSnapshot,
    update,
  };
}
