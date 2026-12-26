import * as THREE from 'three';
import { computeRealTimeEphemeris } from './ephemeris.js';
import {
  TELESCOPE_TARGETS,
  getTargetSpec,
  computeTargetObservation,
  findBestVisibleLocationForTarget,
  findNextTargetRiseDate,
  azAltToEnu,
} from './ephemerisService.js';

export const EYEPIECE_PRESETS = [
  { id: 'sky', mag: 1, labelTr: '1× Gökyüzü', labelEn: '1× Sky' },
  { id: 'bino', mag: 7, labelTr: '7× Dürbün', labelEn: '7× Bino' },
  { id: 'wide', mag: 50, labelTr: '50× Geniş', labelEn: '50× Wide' },
  { id: 'planet', mag: 200, labelTr: '200× Gezegen', labelEn: '200× Planet' },
];

export const SPACE_OPTICS_PRESETS = [
  { id: 'sky', mag: 1, labelTr: '1× Gökyüzü', labelEn: '1× Sky' },
  { id: 'wide', mag: 25, labelTr: '25× Geniş', labelEn: '25× Wide' },
  { id: 'planet', mag: 400, labelTr: '400× Gezegen', labelEn: '400× Planet' },
  { id: 'ultra', mag: 2000, labelTr: '2000× Derin', labelEn: '2000× Deep' },
];

const AFOV_DEG = 52.0;        // Authentic Plössl / Nagler-class eyepiece apparent field of view (>= 10x)
const NAKED_EYE_1X_FOV_DEG = 46.0; // Sweeping real-world open-sky dome vertical FOV (~74° horizontal on 16:9!)
const FIELD_STOP_FRAC = 0.915;// Circular eyepiece diameter as fraction of min viewport dimension
const MIN_MAG = 1;
const GROUND_MAX_MAG = 400;
const SPACE_MAX_MAG = 4000;
const MIN_GROUND_ALT_RAD = THREE.MathUtils.degToRad(-2.5); // Ground Telescope lowers cleanly to physical Earth horizon!
const RAD2DEG = 180 / Math.PI;
const DEG2RAD = Math.PI / 180;

function easeInOutQuint(t) {
  return t < 0.5 ? 16 * t * t * t * t * t : 1 - Math.pow(-2 * t + 2, 5) / 2;
}

/**
 * Multi-Target Ground-Based Equatorial Go-To Telescope Controller.
 *
 * Supports Moon, all 7 Solar System Planets (Mercury..Neptune), and the ISS:
 *  - Smooth logarithmic space-to-eyepiece entry/exit transitions.
 *  - Smooth motorized Go-To target slewing with smart default magnification per target.
 *  - Equatorial Go-To Tracking Lock ON vs. Fixed Alt/Az Mount Drift OFF (authentic Earth rotation
 *    drift for Moon/Planets AND high-speed LEO pass streaking for ISS!).
 *  - Dynamic optical FOV (20× .. 400×) and interactive desktop/touch eyepiece slewing & pinch zoom.
 */
export function createTelescopeController({
  camera,
  controls,
  domElement,
  moonRadius = 5,
  issTracker = null,
  getSimulationDate,
  onDateJump,
  onStateChange,
}) {
  /** @type {'inactive' | 'entering' | 'active' | 'exiting'} */
  let mode = 'inactive';
  let transitionStartMs = 0;
  let transitionDurationMs = 1100;
  let blend = 0;

  // Saved free-space orbital camera snapshot for clean smooth exit
  const savedOrbit = {
    pos: new THREE.Vector3(0, 0, 18.5),
    target: new THREE.Vector3(0, 0, 0),
    fov: 44,
    up: new THREE.Vector3(0, 1, 0),
  };

  // Active Observation Platform ('ground' = Ground-Based Amateur Telescope, 'space' = Orbital Space Telescope)
  let platformMode = 'ground';

  // Active Celestial Target ('moon' | 'mercury' | 'venus' | 'mars' | 'jupiter' | 'saturn' | 'uranus' | 'neptune' | 'iss')
  let targetId = 'moon';
  let targetSelected = true; // true = bound/tracking selected target; false = unbound free-sky view (toggle off by clicking active target again!)
  let slewOffsetRightRad = 0;
  let slewOffsetUpRad = 0;

  // Observer coordinates & metadata (defaults to user's GPS location on telescope entry!)
  let siteId = 'gps';
  let observerName = 'GPS Konumum';
  let observerLat = 41.0082;
  let observerLon = 28.9784;
  let observerElevM = 40;
  let customLocation = false;
  let hasGpsFix = false;

  // Hydrate last granted GPS fix immediately for instant Frame-0 positioning while live GPS refreshes
  try {
    const savedGps = localStorage.getItem('seleno_gps_location');
    if (savedGps) {
      const parsed = JSON.parse(savedGps);
      const lat = Number(parsed?.lat);
      const lon = Number(parsed?.lon);
      if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 89.5 && Math.abs(lon) <= 180) {
        observerLat = lat;
        observerLon = lon;
        observerElevM = Number.isFinite(Number(parsed?.elevM)) ? Number(parsed.elevM) : 0;
        hasGpsFix = true;
      }
    }
  } catch (_) {
    // Ignore storage access errors in private browsing
  }
  let lastDriftRateArcsecPerSec = 14.2;
  let lastDriftCalcMs = 0;

  // Optics & Mount state
  let magnification = 50;
  let targetMagnification = 50;
  let trackingLocked = true;
  let seeingEnabled = true;
  let seeingScale = 1.0;
  let reticleVisible = true;
  let hudVisible = true;

  // Fine manual eyepiece pan offsets when Tracking Lock is ON (unbounded 360° spherical Az/Alt offsets!)
  let panAzRad = 0;
  let panAltRad = 0;
  let targetPanAzRad = 0;
  let targetPanAltRad = 0;
  // Natural wide-field inertial head-turn angular velocity (rad/s) for effortless horizon-to-zenith sweeps!
  let velAzRad = 0;
  let velAltRad = 0;
  let lastDragMs = 0;

  // Earth-fixed Alt/Az telescope pointing when Tracking Lock is OFF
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

  let latestTelemetry = null;
  let latestEphemeris = null;

  // Scratch vectors (zero per-frame allocations)
  const _lookDir = new THREE.Vector3();
  const _upAxis = new THREE.Vector3();
  const _rightAxis = new THREE.Vector3();
  const _lookDirHoriz = new THREE.Vector3(0, 0, 1);
  const _upDirHoriz = new THREE.Vector3(0, 1, 0);
  const _rightDirHoriz = new THREE.Vector3(1, 0, 0);
  const _zenithY = new THREE.Vector3(0, 1, 0);
  const _northZ = new THREE.Vector3(0, 0, -1);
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

  function getMaxMag() {
    return platformMode === 'space' ? SPACE_MAX_MAG : GROUND_MAX_MAG;
  }

  function getTrueFovDeg(mag = magnification) {
    const m = THREE.MathUtils.clamp(mag, MIN_MAG, getMaxMag());
    // Smooth, strictly monotonic transition from sweeping 46° naked-eye sky dome at 1×
    // to authentic 52° Plössl telescope eyepiece optics at >= 10×!
    if (m < 10.0) {
      const t = (m - 1.0) / 9.0;
      const effAfov = NAKED_EYE_1X_FOV_DEG + (AFOV_DEG - NAKED_EYE_1X_FOV_DEG) * Math.pow(t, 1.2);
      return effAfov / m;
    }
    return AFOV_DEG / m;
  }

  function computeCameraVerticalFovDeg(mag = magnification) {
    const tfovDeg = getTrueFovDeg(mag);
    const aspect = Math.max(0.2, window.innerWidth / Math.max(1, window.innerHeight));
    const wideOpen = 1.0 - THREE.MathUtils.smoothstep(mag, 3.0, 14.0);
    const stopFrac = platformMode === 'space'
      ? 0.98
      : THREE.MathUtils.lerp(FIELD_STOP_FRAC, 1.0, wideOpen);
    const halfRad = THREE.MathUtils.degToRad(tfovDeg * 0.5);
    if (aspect >= 1.0) {
      return Math.min(72.0, 2 * Math.atan(Math.tan(halfRad) / stopFrac) * RAD2DEG);
    }
    const tanV = Math.tan(halfRad) / (stopFrac * aspect);
    return Math.min(74.0, 2 * Math.atan(tanV) * RAD2DEG);
  }

  /**
   * Honest, physically consistent optical reference magnification by target category:
   *  - Moon (~1,860"): 50x Ground / 65x Space (full lunar disk comfortably framed)
   *  - ALL 7 Solar System Planets (Mercury..Neptune): unified 200x Ground / 1200x Space so
   *    each planet's REAL distance-dependent angular size (2.2" Neptune .. 62" Venus) is
   *    genuinely preserved instead of artificially stretched to the same screen size!
   *  - ISS (12"-54" depending on slant range): 120x Ground / 1200x Space.
   */
  function computeRecommendedMag(spec) {
    if (!spec) return platformMode === 'space' ? 1200 : 200;
    if (spec.id === 'moon') return platformMode === 'space' ? 65 : 50;
    if (spec.id === 'iss') return platformMode === 'space' ? 1200 : 120;
    return platformMode === 'space' ? 1200 : 200;
  }

  function emitState() {
    if (onStateChange) {
      onStateChange(getStateSnapshot());
    }
  }

  function getStateSnapshot() {
    const tfovDeg = getTrueFovDeg(magnification);
    const transitSec = (tfovDeg * 3600) / Math.max(0.5, lastDriftRateArcsecPerSec);
    return {
      mode,
      active: mode === 'entering' || mode === 'active',
      blend,
      platformMode,
      maxMag: getMaxMag(),
      targetId,
      targetSelected,
      targetSpec: getTargetSpec(targetId),
      siteId,
      observerName,
      customLocation,
      hasGpsFix,
      observerLat,
      observerLon,
      observerElevM,
      magnification,
      targetMagnification,
      tfovDeg,
      focalLengthMm: Math.round(magnification * 10),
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
   * Computes exact instantaneous lunar drift rate across stationary Earth telescope (arcsec/s).
   */
  function computeExactMoonDriftRate(simDate, lat, lon, elevM, topo0) {
    const tFuture = new Date(simDate.getTime() + 10000);
    const e1 = computeRealTimeEphemeris(tFuture, moonRadius);
    const o1 = computeTargetObservation('moon', tFuture, lat, lon, elevM, e1, issTracker, moonRadius);
    const v0n = topo0.moonDirFromObserver.dot(topo0.northTangentScene);
    const v0e = topo0.moonDirFromObserver.dot(topo0.eastTangentScene);
    const v0z = topo0.moonDirFromObserver.dot(topo0.zenithScene);
    const v1n = o1.moonDirFromObserver.dot(o1.northTangentScene);
    const v1e = o1.moonDirFromObserver.dot(o1.eastTangentScene);
    const v1z = o1.moonDirFromObserver.dot(o1.zenithScene);
    const dot = THREE.MathUtils.clamp(v0n * v1n + v0e * v1e + v0z * v1z, -1, 1);
    return (Math.acos(dot) * RAD2DEG * 3600) / 10.0;
  }

  const MAX_POLE_ALT_RAD = THREE.MathUtils.degToRad(89.2);

  let currentViewAzDeg = 0;
  let currentViewAltDeg = 0;

  /**
   * Computes camera basis in Lunar Scene Frame (when targetId === 'moon').
   * Unrestricted 360° azimuth; Ground Mode lowers cleanly right down to the Earth horizon (-2.5°),
   * while Space Mode keeps full ±89.2° orbital vacuum freedom!
   */
  function buildMoonPointingBasis(topo) {
    const moonDir = topo.moonDirFromObserver;
    const moonAz = Math.atan2(moonDir.dot(topo.eastTangentScene), moonDir.dot(topo.northTangentScene));
    const moonAlt = Math.asin(THREE.MathUtils.clamp(moonDir.dot(topo.zenithScene), -1, 1));

    let viewAz = moonAz;
    let viewAlt = moonAlt;

    if (trackingLocked) {
      const cosBase = Math.max(0.12, Math.cos(moonAlt));
      viewAz = moonAz + panAzRad + slewOffsetRightRad / cosBase;
      const rawAlt = moonAlt + panAltRad + slewOffsetUpRad;
      const minAlt = platformMode === 'ground' && Math.abs(panAltRad) > 1e-4
        ? Math.min(moonAlt, MIN_GROUND_ALT_RAD)
        : -MAX_POLE_ALT_RAD;
      viewAlt = THREE.MathUtils.clamp(rawAlt, minAlt, MAX_POLE_ALT_RAD);
    } else {
      if (!hasFixedAltAz) {
        fixedAzRad = moonAz;
        fixedAltRad = moonAlt;
        hasFixedAltAz = true;
      }
      viewAz = fixedAzRad;
      viewAlt = fixedAltRad;
    }

    currentViewAzDeg = (((viewAz * RAD2DEG) % 360) + 360) % 360;
    currentViewAltDeg = viewAlt * RAD2DEG;

    const cosA = Math.cos(viewAlt);
    _lookDir
      .set(0, 0, 0)
      .addScaledVector(topo.northTangentScene, cosA * Math.cos(viewAz))
      .addScaledVector(topo.eastTangentScene, cosA * Math.sin(viewAz))
      .addScaledVector(topo.zenithScene, Math.sin(viewAlt))
      .normalize();

    _upAxis.copy(topo.zenithScene).addScaledVector(_lookDir, -topo.zenithScene.dot(_lookDir));
    if (_upAxis.lengthSq() < 1e-6) _upAxis.copy(topo.northTangentScene);
    else _upAxis.normalize();
    _rightAxis.crossVectors(_lookDir, _upAxis).normalize();
    _upAxis.crossVectors(_rightAxis, _lookDir).normalize();
  }

  /**
   * Computes camera basis in Right-Handed Horizontal Frame (+X=East, +Y=Up, -Z=North)
   * for Solar System Planets & ISS.
   * Unrestricted 360° azimuth; Ground Mode lowers cleanly right down to the Earth horizon (-2.5°),
   * while Space Mode keeps full ±89.2° orbital vacuum freedom!
   */
  function buildHorizPointingBasis(topo) {
    const baseAz = topo.azimuthDeg * DEG2RAD;
    // In Orbital Space Telescope mode there is ZERO atmosphere -> use unrefracted geometric altitude!
    const useAltDeg =
      platformMode === 'space' && Number.isFinite(topo.geoAltitudeDeg)
        ? topo.geoAltitudeDeg
        : topo.altitudeDeg;
    const baseAlt = useAltDeg * DEG2RAD;

    let viewAz = baseAz;
    let viewAlt = baseAlt;

    if (trackingLocked) {
      const cosBase = Math.max(0.12, Math.cos(baseAlt));
      viewAz = baseAz + panAzRad + slewOffsetRightRad / cosBase;
      const rawAlt = baseAlt + panAltRad + slewOffsetUpRad;
      const minAlt = platformMode === 'ground' && Math.abs(panAltRad) > 1e-4
        ? Math.min(baseAlt, MIN_GROUND_ALT_RAD)
        : -MAX_POLE_ALT_RAD;
      viewAlt = THREE.MathUtils.clamp(rawAlt, minAlt, MAX_POLE_ALT_RAD);
    } else {
      if (!hasFixedAltAz) {
        fixedAzRad = baseAz;
        fixedAltRad = baseAlt;
        hasFixedAltAz = true;
      }
      viewAz = fixedAzRad;
      viewAlt = fixedAltRad;
    }

    currentViewAzDeg = (((viewAz * RAD2DEG) % 360) + 360) % 360;
    currentViewAltDeg = viewAlt * RAD2DEG;

    _lookDirHoriz.copy(azAltToEnu(viewAz * RAD2DEG, viewAlt * RAD2DEG));
    _upDirHoriz.copy(_zenithY).addScaledVector(_lookDirHoriz, -_zenithY.dot(_lookDirHoriz));
    if (_upDirHoriz.lengthSq() < 1e-6) _upDirHoriz.copy(_northZ);
    else _upDirHoriz.normalize();
    _rightDirHoriz.crossVectors(_lookDirHoriz, _upDirHoriz).normalize();
    _upDirHoriz.crossVectors(_rightDirHoriz, _lookDirHoriz).normalize();
  }

  function snapshotCurrentAltAz(topo) {
    if (!topo) return;
    if (targetId === 'moon') {
      buildMoonPointingBasis(topo);
      const nComp = _lookDir.dot(topo.northTangentScene);
      const eComp = _lookDir.dot(topo.eastTangentScene);
      const zComp = THREE.MathUtils.clamp(_lookDir.dot(topo.zenithScene), -1, 1);
      fixedAzRad = Math.atan2(eComp, nComp);
      fixedAltRad = Math.asin(zComp);
    } else {
      buildHorizPointingBasis(topo);
      fixedAzRad = Math.atan2(_lookDirHoriz.x, -_lookDirHoriz.z);
      fixedAltRad = Math.asin(THREE.MathUtils.clamp(_lookDirHoriz.y, -1, 1));
    }
    hasFixedAltAz = true;
  }

  function enter() {
    if (mode === 'entering' || mode === 'active') return;

    savedOrbit.pos.copy(camera.position);
    savedOrbit.target.copy(controls.target);
    savedOrbit.fov = camera.fov;
    savedOrbit.up.copy(camera.up);

    if (camera.view && camera.view.enabled) {
      camera.clearViewOffset();
    }

    controls.enabled = false;
    controls.enableRotate = false;

    const date = getSimulationDate ? getSimulationDate() : new Date();
    const eph = computeRealTimeEphemeris(date, moonRadius);
    if ((siteId === 'auto' && !customLocation) || (siteId === 'gps' && !hasGpsFix)) {
      const picked = findBestVisibleLocationForTarget(targetId, date, issTracker);
      observerLat = picked.lat;
      observerLon = picked.lon;
      observerElevM = picked.elevM;
      observerName = picked.name;
    }

    panAzRad = 0;
    panAltRad = 0;
    targetPanAzRad = 0;
    targetPanAltRad = 0;
    velAzRad = 0;
    velAltRad = 0;
    slewOffsetRightRad = 0;
    slewOffsetUpRad = 0;
    targetSelected = true;
    trackingLocked = true;
    hasFixedAltAz = false;

    latestEphemeris = eph;
    latestTelemetry = computeTargetObservation(
      targetId,
      date,
      observerLat,
      observerLon,
      observerElevM,
      eph,
      issTracker,
      moonRadius
    );

    mode = 'entering';
    transitionStartMs = performance.now();
    transitionDurationMs = targetId === 'moon' ? 1100 : 650;
    document.body.classList.add('telescope-mode-active');
    document.body.classList.toggle('telescope-space-platform', platformMode === 'space');
    emitState();
  }

  function exit() {
    if (mode === 'inactive' || mode === 'exiting') return;
    dragging = false;
    isPinching = false;
    pressedKeys.left = pressedKeys.right = pressedKeys.up = pressedKeys.down = false;
    document.body.classList.remove('telescope-dragging');

    // If exiting while observing a Planet/ISS, jump straight back cleanly so space orbit camera restores smoothly
    mode = 'exiting';
    transitionStartMs = performance.now();
    transitionDurationMs = targetId === 'moon' ? 880 : 420;
    emitState();
  }

  function toggle() {
    if (mode === 'entering' || mode === 'active') exit();
    else enter();
  }

  function setPlatformMode(nextPlatform) {
    const normalized = nextPlatform === 'space' ? 'space' : 'ground';
    if (normalized === platformMode) return;
    platformMode = normalized;
    document.body.classList.toggle('telescope-space-platform', platformMode === 'space');

    const spec = getTargetSpec(targetId);
    const date = getSimulationDate ? getSimulationDate() : new Date();
    const eph = latestEphemeris || computeRealTimeEphemeris(date, moonRadius);
    let topo = latestTelemetry || computeTargetObservation(
      targetId,
      date,
      observerLat,
      observerLon,
      observerElevM,
      eph,
      issTracker,
      moonRadius
    );

    // In Space Telescope Mode, if inspecting ISS while observer is on far side of Earth,
    // lock onto ISS's live orbital track (~425 km range) instead of peering 12,000 km through Earth!
    if (platformMode === 'space' && targetId === 'iss' && (!topo || topo.altitudeDeg < 20)) {
      const picked = findBestVisibleLocationForTarget('iss', date, issTracker);
      if (picked) {
        observerLat = picked.lat;
        observerLon = picked.lon;
        observerElevM = picked.elevM || 0;
        observerName = picked.name;
        topo = computeTargetObservation('iss', date, observerLat, observerLon, observerElevM, eph, issTracker, moonRadius);
      }
    }
    latestTelemetry = topo;

    // Smoothly adapt magnification to platform limits without artificially stretching planets!
    if (platformMode === 'ground') {
      targetMagnification = Math.min(targetMagnification, GROUND_MAX_MAG);
      magnification = Math.min(magnification, GROUND_MAX_MAG);
    } else {
      const minSpaceRef = computeRecommendedMag(spec);
      if (targetMagnification < minSpaceRef) {
        targetMagnification = minSpaceRef;
      }
    }
    emitState();
  }

  function deselectTarget() {
    if (!targetSelected) return;
    if (latestTelemetry) {
      snapshotCurrentAltAz(latestTelemetry);
    }
    targetSelected = false;
    trackingLocked = false;
    velAzRad = 0;
    velAltRad = 0;
    slewOffsetRightRad = 0;
    slewOffsetUpRad = 0;
    emitState();
  }

  function selectTarget(nextTargetId) {
    const spec = getTargetSpec(nextTargetId);
    if (!spec) return;

    // Clicking the currently selected target button again cleanly DESELECTS it -> completely unbound free sky!
    if (targetSelected && targetId === spec.id) {
      deselectTarget();
      return;
    }

    const wasSelected = targetSelected;
    const prevId = targetId;
    targetSelected = true;
    targetId = spec.id;

    panAzRad = 0;
    panAltRad = 0;
    targetPanAzRad = 0;
    targetPanAltRad = 0;
    velAzRad = 0;
    velAltRad = 0;
    trackingLocked = true;
    hasFixedAltAz = false;
    lastDriftCalcMs = 0;

    const date = getSimulationDate ? getSimulationDate() : new Date();
    const eph = computeRealTimeEphemeris(date, moonRadius);
    latestEphemeris = eph;
    let topo = computeTargetObservation(
      targetId,
      date,
      observerLat,
      observerLon,
      observerElevM,
      eph,
      issTracker,
      moonRadius
    );

    // In Space Telescope Mode, auto-lock onto ISS's live orbital track when far away on Earth's opposite side!
    if (platformMode === 'space' && targetId === 'iss' && (!topo || topo.altitudeDeg < 20)) {
      const picked = findBestVisibleLocationForTarget('iss', date, issTracker);
      if (picked) {
        observerLat = picked.lat;
        observerLon = picked.lon;
        observerElevM = picked.elevM || 0;
        observerName = picked.name;
        topo = computeTargetObservation('iss', date, observerLat, observerLon, observerElevM, eph, issTracker, moonRadius);
      }
    }
    latestTelemetry = topo;

    if (latestTelemetry && Number.isFinite(latestTelemetry.driftArcsecPerSec)) {
      lastDriftRateArcsecPerSec = latestTelemetry.driftArcsecPerSec;
    }

    // Preserve current magnification when re-selecting the same target or switching between planets;
    // otherwise smoothly adapt to the target's optical reference magnification.
    const isPlanetId = (id) => id !== 'moon' && id !== 'iss';
    let nextMag = targetMagnification;
    if (prevId === targetId || (wasSelected && isPlanetId(prevId) && isPlanetId(targetId))) {
      nextMag = THREE.MathUtils.clamp(targetMagnification, MIN_MAG, getMaxMag());
    } else {
      nextMag = computeRecommendedMag(spec);
    }
    targetMagnification = nextMag;
    if (prevId !== targetId || !wasSelected) {
      const tfovRad = THREE.MathUtils.degToRad(getTrueFovDeg(nextMag));
      slewOffsetRightRad = tfovRad * 0.18;
      slewOffsetUpRad = -tfovRad * 0.10;
    }

    emitState();
  }

  function setMagnification(mag, immediate = false) {
    targetMagnification = THREE.MathUtils.clamp(Number(mag) || 50, MIN_MAG, getMaxMag());
    if (immediate) magnification = targetMagnification;
    emitState();
  }

  function setTrackingLocked(locked) {
    if (!targetSelected) return;
    const next = Boolean(locked);
    if (next === trackingLocked) return;

    if (!next && latestTelemetry) {
      snapshotCurrentAltAz(latestTelemetry);
    } else if (next) {
      panAzRad = 0;
      panAltRad = 0;
      targetPanAzRad = 0;
      targetPanAltRad = 0;
    }

    trackingLocked = next;
    emitState();
  }

  function recenterOnMoon() {
    if (!targetSelected) return;
    targetPanAzRad = 0;
    targetPanAltRad = 0;
    velAzRad = 0;
    velAltRad = 0;
    slewOffsetRightRad = 0;
    slewOffsetUpRad = 0;
    if (!trackingLocked && latestTelemetry) {
      if (targetId === 'moon') {
        const mDir = latestTelemetry.moonDirFromObserver;
        fixedAzRad = Math.atan2(
          mDir.dot(latestTelemetry.eastTangentScene),
          mDir.dot(latestTelemetry.northTangentScene)
        );
        fixedAltRad = Math.asin(THREE.MathUtils.clamp(mDir.dot(latestTelemetry.zenithScene), -1, 1));
      } else {
        fixedAzRad = latestTelemetry.azimuthDeg * DEG2RAD;
        fixedAltRad = latestTelemetry.altitudeDeg * DEG2RAD;
      }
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

  function jumpToVisibleLocation() {
    const date = getSimulationDate ? getSimulationDate() : new Date();
    const picked = findBestVisibleLocationForTarget(targetId, date, issTracker);
    siteId = 'auto';
    customLocation = false;
    observerLat = picked.lat;
    observerLon = picked.lon;
    observerElevM = picked.elevM || 0;
    observerName = picked.name;
    refreshTelemetryNow(date);
  }

  function selectSite(id) {
    if (id === 'auto') {
      jumpToVisibleLocation();
    }
  }

  function setLocation(loc) {
    if (!loc) return;
    const lat = THREE.MathUtils.clamp(Number(loc.lat), -89.5, 89.5);
    const lon = THREE.MathUtils.clamp(Number(loc.lon), -180, 180);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;

    siteId = loc.id || 'custom';
    customLocation = true;
    observerLat = lat;
    observerLon = lon;
    observerElevM = Number.isFinite(Number(loc.elevM)) ? Number(loc.elevM) : 0;
    observerName = loc.name
      ? (loc.country && !String(loc.name).includes(loc.country) ? `${loc.name}, ${loc.country}` : loc.name)
      : `${lat.toFixed(2)}°, ${lon.toFixed(2)}°`;

    if (siteId === 'gps') {
      hasGpsFix = true;
      try {
        localStorage.setItem(
          'seleno_gps_location',
          JSON.stringify({ lat: observerLat, lon: observerLon, elevM: observerElevM })
        );
      } catch (_) {
        // Ignore storage write errors
      }
    }

    const date = getSimulationDate ? getSimulationDate() : new Date();
    refreshTelemetryNow(date);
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

  function refreshTelemetryNow(date) {
    const eph = computeRealTimeEphemeris(date, moonRadius);
    latestEphemeris = eph;
    latestTelemetry = computeTargetObservation(
      targetId,
      date,
      observerLat,
      observerLon,
      observerElevM,
      eph,
      issTracker,
      moonRadius
    );
    lastDriftCalcMs = 0;
    recenterOnMoon();
    emitState();
  }

  function jumpToNextMoonrise() {
    const date = getSimulationDate ? getSimulationDate() : new Date();
    const riseDate = findNextTargetRiseDate(targetId, date, observerLat, observerLon, observerElevM, issTracker);
    if (riseDate && onDateJump) {
      onDateJump(riseDate);
      recenterOnMoon();
    }
  }

  function getBaseTargetAltRad() {
    if (!latestTelemetry) return 0;
    if (targetId === 'moon' && latestTelemetry.moonDirFromObserver && latestTelemetry.zenithScene) {
      return Math.asin(
        THREE.MathUtils.clamp(latestTelemetry.moonDirFromObserver.dot(latestTelemetry.zenithScene), -1, 1)
      );
    }
    const useAltDeg =
      platformMode === 'space' && Number.isFinite(latestTelemetry.geoAltitudeDeg)
        ? latestTelemetry.geoAltitudeDeg
        : latestTelemetry.altitudeDeg;
    return (useAltDeg || 0) * DEG2RAD;
  }

  // --- INTERACTIVE EYEPIECE SLEW & OPTICAL ZOOM INPUTS (360° FREE PAN + EFFORTLESS HEAD-TURN INERTIA!) ---
  function applySlewDelta(dxPx, dyPx) {
    const wideOpen = 1.0 - THREE.MathUtils.smoothstep(magnification, 3.0, 14.0);
    const stopFrac = platformMode === 'space'
      ? 0.98
      : THREE.MathUtils.lerp(FIELD_STOP_FRAC, 1.0, wideOpen);
    const minDim = Math.max(1, Math.min(window.innerWidth, window.innerHeight) * stopFrac);
    const tfovRad = THREE.MathUtils.degToRad(getTrueFovDeg(magnification));
    // Natural head-turn sensitivity in wide sky (1.95x at 1x -> 1.0x precision at >= 14x):
    // ONE effortless drag lifts your gaze smoothly from the Earth horizon (0°) all the way to Zenith (90°)!
    const headTurnGain = THREE.MathUtils.lerp(1.0, 1.95, wideOpen);
    const radPerPx = (tfovRad / minDim) * headTurnGain;

    const dRight = -dxPx * radPerPx;
    const dUp = dyPx * radPerPx;

    const nowMs = performance.now();
    const dtDrag = THREE.MathUtils.clamp((nowMs - lastDragMs) / 1000, 0.008, 0.06);
    lastDragMs = nowMs;

    if (trackingLocked) {
      const baseAlt = getBaseTargetAltRad();
      const curAlt = THREE.MathUtils.clamp(baseAlt + targetPanAltRad, -MAX_POLE_ALT_RAD, MAX_POLE_ALT_RAD);
      const cosAlt = Math.max(0.12, Math.cos(curAlt));
      const dAz = dRight / cosAlt;
      targetPanAzRad += dAz;
      const minAltRad = platformMode === 'ground'
        ? Math.min(curAlt, MIN_GROUND_ALT_RAD)
        : -MAX_POLE_ALT_RAD;
      const nextAlt = THREE.MathUtils.clamp(curAlt + dUp, minAltRad, MAX_POLE_ALT_RAD);
      const actualDUp = nextAlt - curAlt;
      targetPanAltRad = nextAlt - baseAlt;
      panAzRad = targetPanAzRad;
      panAltRad = targetPanAltRad;
      // Record wide-field flick velocity for silky inertial coasting (zeroed at high telescopic mag!)
      if (wideOpen > 0.05) {
        velAzRad = THREE.MathUtils.lerp(velAzRad, THREE.MathUtils.clamp(dAz / dtDrag, -6.0, 6.0), 0.45);
        velAltRad = THREE.MathUtils.lerp(velAltRad, THREE.MathUtils.clamp(actualDUp / dtDrag, -4.5, 4.5), 0.45);
      } else {
        velAzRad = 0;
        velAltRad = 0;
      }
    } else if (hasFixedAltAz) {
      const cosAlt = Math.max(0.12, Math.cos(fixedAltRad));
      const dAz = dRight / cosAlt;
      fixedAzRad += dAz;
      const minAltRad = platformMode === 'ground'
        ? Math.min(fixedAltRad, MIN_GROUND_ALT_RAD)
        : -MAX_POLE_ALT_RAD;
      const nextAlt = THREE.MathUtils.clamp(fixedAltRad + dUp, minAltRad, MAX_POLE_ALT_RAD);
      const actualDUp = nextAlt - fixedAltRad;
      fixedAltRad = nextAlt;
      if (wideOpen > 0.05) {
        velAzRad = THREE.MathUtils.lerp(velAzRad, THREE.MathUtils.clamp(dAz / dtDrag, -6.0, 6.0), 0.45);
        velAltRad = THREE.MathUtils.lerp(velAltRad, THREE.MathUtils.clamp(actualDUp / dtDrag, -4.5, 4.5), 0.45);
      } else {
        velAzRad = 0;
        velAltRad = 0;
      }
    }
  }

  function onMouseDown(e) {
    if (mode !== 'active' || e.button !== 0) return;
    e.preventDefault();
    dragging = true;
    velAzRad = 0;
    velAltRad = 0;
    lastDragMs = performance.now();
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
    if (document.body.classList.contains('sky-dome-open')) return;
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

  domElement.addEventListener('mousedown', onMouseDown);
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
   * Per-frame update driving camera pose, smooth transitions, Go-To slew, optical zoom, and telemetry.
   */
  function update(nowMs, simDate, ephemeris) {
    if (mode === 'inactive') return null;

    const dt = THREE.MathUtils.clamp((nowMs - lastFrameMs) / 1000, 0.001, 0.05);
    lastFrameMs = nowMs;

    const eph = ephemeris || computeRealTimeEphemeris(simDate, moonRadius);
    const topo = computeTargetObservation(
      targetId,
      simDate,
      observerLat,
      observerLon,
      observerElevM,
      eph,
      issTracker,
      moonRadius
    );
    latestEphemeris = eph;
    latestTelemetry = topo;

    // Update exact instantaneous drift rate (arcsec/sec)
    if (targetId === 'moon') {
      if (nowMs - lastDriftCalcMs > 4000) {
        lastDriftCalcMs = nowMs;
        lastDriftRateArcsecPerSec = computeExactMoonDriftRate(simDate, observerLat, observerLon, observerElevM, topo);
      }
    } else if (topo && Number.isFinite(topo.driftArcsecPerSec)) {
      lastDriftRateArcsecPerSec = topo.driftArcsecPerSec;
    }

    // Smooth magnification, pan & Go-To slew damping
    const zoomLerp = 1 - Math.exp(-dt * 11.0);
    magnification = THREE.MathUtils.lerp(magnification, targetMagnification, zoomLerp);

    const panLerp = 1 - Math.exp(-dt * 12.0);
    panAzRad = THREE.MathUtils.lerp(panAzRad, targetPanAzRad, panLerp);
    panAltRad = THREE.MathUtils.lerp(panAltRad, targetPanAltRad, panLerp);

    // Silky physical inertial head-turn glide after releasing wide-sky drag (damps smoothly to zero!)
    if (!dragging && mode === 'active' && (Math.abs(velAzRad) > 1e-4 || Math.abs(velAltRad) > 1e-4)) {
      const wideCoast = 1.0 - THREE.MathUtils.smoothstep(magnification, 3.0, 14.0);
      if (wideCoast > 0.05) {
        const damp = Math.exp(-dt * 5.8);
        const stepAz = velAzRad * dt * wideCoast;
        const stepAlt = velAltRad * dt * wideCoast;
        if (trackingLocked) {
          const baseAlt = getBaseTargetAltRad();
          const curAlt = THREE.MathUtils.clamp(baseAlt + targetPanAltRad, -MAX_POLE_ALT_RAD, MAX_POLE_ALT_RAD);
          targetPanAzRad += stepAz;
          const minAltRad = platformMode === 'ground'
            ? Math.min(curAlt, MIN_GROUND_ALT_RAD)
            : -MAX_POLE_ALT_RAD;
          const nextAlt = THREE.MathUtils.clamp(curAlt + stepAlt, minAltRad, MAX_POLE_ALT_RAD);
          targetPanAltRad = nextAlt - baseAlt;
          panAzRad = targetPanAzRad;
          panAltRad = targetPanAltRad;
        } else if (hasFixedAltAz) {
          fixedAzRad += stepAz;
          const minAltRad = platformMode === 'ground'
            ? Math.min(fixedAltRad, MIN_GROUND_ALT_RAD)
            : -MAX_POLE_ALT_RAD;
          fixedAltRad = THREE.MathUtils.clamp(fixedAltRad + stepAlt, minAltRad, MAX_POLE_ALT_RAD);
        }
        velAzRad *= damp;
        velAltRad *= damp;
      } else {
        velAzRad = 0;
        velAltRad = 0;
      }
    }

    const slewDecay = Math.exp(-dt * 9.5);
    slewOffsetRightRad *= slewDecay;
    slewOffsetUpRad *= slewDecay;
    if (Math.abs(slewOffsetRightRad) < 1e-6) slewOffsetRightRad = 0;
    if (Math.abs(slewOffsetUpRad) < 1e-6) slewOffsetUpRad = 0;

    // Keyboard fine eyepiece slew (unrestricted 360° across the sky!)
    if (mode === 'active') {
      const ix = (pressedKeys.right ? 1 : 0) - (pressedKeys.left ? 1 : 0);
      const iy = (pressedKeys.up ? 1 : 0) - (pressedKeys.down ? 1 : 0);
      if (ix !== 0 || iy !== 0) {
        const tfovRad = THREE.MathUtils.degToRad(getTrueFovDeg(magnification));
        const slewStep = tfovRad * 0.48 * dt;
        if (trackingLocked) {
          const baseAlt = getBaseTargetAltRad();
          const curAlt = THREE.MathUtils.clamp(baseAlt + targetPanAltRad, -MAX_POLE_ALT_RAD, MAX_POLE_ALT_RAD);
          const cosAlt = Math.max(0.12, Math.cos(curAlt));
          targetPanAzRad += (ix * slewStep) / cosAlt;
          const minAltRad = platformMode === 'ground'
            ? Math.min(curAlt, MIN_GROUND_ALT_RAD)
            : -MAX_POLE_ALT_RAD;
          const nextAlt = THREE.MathUtils.clamp(curAlt + iy * slewStep, minAltRad, MAX_POLE_ALT_RAD);
          targetPanAltRad = nextAlt - baseAlt;
          panAzRad = targetPanAzRad;
          panAltRad = targetPanAltRad;
        } else if (hasFixedAltAz) {
          const cosAlt = Math.max(0.12, Math.cos(fixedAltRad));
          fixedAzRad += (ix * slewStep) / cosAlt;
          const minAltRad = platformMode === 'ground'
            ? Math.min(fixedAltRad, MIN_GROUND_ALT_RAD)
            : -MAX_POLE_ALT_RAD;
          fixedAltRad = THREE.MathUtils.clamp(fixedAltRad + iy * slewStep, minAltRad, MAX_POLE_ALT_RAD);
        }
      }
    }

    const targetFovDeg = computeCameraVerticalFovDeg(magnification);

    if (targetId === 'moon') {
      buildMoonPointingBasis(topo);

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
        const rawT = THREE.MathUtils.clamp((nowMs - transitionStartMs) / transitionDurationMs, 0, 1);
        const eased = easeInOutQuint(rawT);
        const k = mode === 'entering' ? eased : 1.0 - eased;
        blend = THREE.MathUtils.smoothstep(k, 0.35, 0.96);

        const r0 = Math.max(moonRadius + 0.01, savedOrbit.pos.length());
        const r1 = Math.max(moonRadius + 1.0, topo.observerPosScene.length());
        const rNow = r0 * Math.pow(r1 / r0, k);

        _savedDir.copy(savedOrbit.pos).normalize();
        _interpDir.copy(topo.observerPosScene).normalize();
        _savedDir.lerp(_interpDir, k).normalize();
        camera.position.copy(_savedDir).multiplyScalar(rNow);

        _interpUp.copy(savedOrbit.up).lerp(_upAxis, k).normalize();
        camera.up.copy(_interpUp);

        _savedLook.copy(savedOrbit.target).sub(savedOrbit.pos).normalize();
        _interpLook.copy(_savedLook).lerp(_lookDir, k).normalize();
        _camTarget.copy(camera.position).addScaledVector(_interpLook, 100);
        camera.lookAt(_camTarget);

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
            return finishExit();
          }
        }
      }
    } else {
      // Planet / ISS Camera-Relative Horizontal Basis
      buildHorizPointingBasis(topo);
      if (mode !== 'active') {
        const rawT = THREE.MathUtils.clamp((nowMs - transitionStartMs) / transitionDurationMs, 0, 1);
        const eased = easeInOutQuint(rawT);
        blend = mode === 'entering' ? eased : 1.0 - eased;
        if (rawT >= 1.0) {
          if (mode === 'entering') {
            mode = 'active';
            blend = 1.0;
            emitState();
          } else {
            return finishExit();
          }
        }
      } else {
        blend = 1.0;
      }
    }

    const tfovDeg = getTrueFovDeg(magnification);
    const panSepRad = Math.hypot(panAzRad, panAltRad);
    const panReleaseThresh = THREE.MathUtils.degToRad(Math.min(0.4, Math.max(0.02, tfovDeg * 0.12)));
    const isPannedAway = panSepRad > panReleaseThresh || !trackingLocked;
    return {
      mode,
      blend,
      platformMode,
      maxMag: getMaxMag(),
      targetId,
      targetSelected,
      targetSpec: getTargetSpec(targetId),
      magnification,
      tfovDeg,
      verticalFovDeg: targetFovDeg,
      viewAzDeg: currentViewAzDeg,
      viewAltDeg: currentViewAltDeg,
      isPannedAway,
      lookDirHoriz: _lookDirHoriz,
      upDirHoriz: _upDirHoriz,
      siteId,
      hasGpsFix,
      observerName,
      observerLat,
      observerLon,
      observerElevM,
      driftArcsecPerSec: lastDriftRateArcsecPerSec,
      transitSec: (tfovDeg * 3600) / Math.max(0.5, lastDriftRateArcsecPerSec),
      trackingLocked,
      seeingEnabled,
      seeingScale,
      reticleVisible,
      hudVisible,
      telemetry: topo,
      ephemeris: eph,
    };
  }

  function finishExit() {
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
    document.body.classList.remove(
      'telescope-mode-active',
      'telescope-hud-hidden',
      'telescope-dragging',
      'telescope-space-platform'
    );
    hudVisible = true;
    emitState();
    return null;
  }

  return {
    enter,
    exit,
    toggle,
    isEngaged,
    isFullyActive,
    getTargetId: () => targetId,
    setPlatformMode,
    selectTarget,
    deselectTarget,
    setMagnification,
    setTrackingLocked,
    recenterOnMoon,
    setSeeingEnabled,
    setSeeingScale,
    setReticleVisible,
    setHudVisible,
    selectSite,
    jumpToVisibleLocation,
    setLocation,
    setCustomCoordinates,
    jumpToNextMoonrise,
    getStateSnapshot,
    update,
  };
}
