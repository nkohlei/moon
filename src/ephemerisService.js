import * as THREE from 'three';
import * as Astronomy from 'astronomy-engine';
import {
  computeRealTimeEphemeris,
  computeTopocentricObservation,
  findNextMoonriseDate,
} from './ephemeris.js';
import { CURATED_LOCATIONS } from './worldLocations.js';

/**
 * Unified Real-Time Solar System, Lunar, & ISS Astronomical Ephemeris Service.
 *
 * Powered by `astronomy-engine` (VSOP87 + ELP2000 + JupiterMoons) and `ISSTracker` (SGP4).
 * Provides exact topocentric RA/Dec, Alt/Az, airmass, apparent magnitude, phase angle,
 * illumination %, real-time distance (km / AU), exact angular diameter (arcmin / arcsec),
 * 3D Sun direction & real IAU planetary pole orientation in the observer's horizontal frame,
 * and exact 3D Galilean moon positions for Jupiter!
 */

const AU_KM = 149597870.7;
const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

/**
 * @typedef {Object} TelescopeTargetSpec
 * @property {string} id
 * @property {string} nameTr
 * @property {string} nameEn
 * @property {string} typeTr
 * @property {string} typeEn
 * @property {string|null} astroBody
 * @property {number} radiusKm
 * @property {number} oblateness
 * @property {number} poleRaDeg
 * @property {number} poleDecDeg
 * @property {number} rotPeriodHours
 * @property {number} defaultMag
 * @property {number} spaceDefaultMag
 * @property {number} roiSpanMult
 * @property {number} bloomStrength
 */

/** @type {TelescopeTargetSpec[]} */
export const TELESCOPE_TARGETS = [
  {
    id: 'moon',
    nameTr: 'Ay',
    nameEn: 'Moon',
    typeTr: 'DOĞAL UYDU',
    typeEn: 'NATURAL SATELLITE',
    astroBody: Astronomy.Body.Moon,
    radiusKm: 1737.4,
    oblateness: 0.0012,
    poleRaDeg: 269.99,
    poleDecDeg: 66.54,
    rotPeriodHours: 655.72,
    defaultMag: 50,
    spaceDefaultMag: 65,
    roiSpanMult: 1.18,
    bloomStrength: 0.05,
  },
  {
    id: 'mercury',
    nameTr: 'Merkür',
    nameEn: 'Mercury',
    typeTr: 'KARASAL GEZEGEN',
    typeEn: 'TERRESTRIAL PLANET',
    astroBody: Astronomy.Body.Mercury,
    radiusKm: 2439.7,
    oblateness: 0.0,
    poleRaDeg: 281.01,
    poleDecDeg: 61.45,
    rotPeriodHours: 1407.6,
    defaultMag: 200,
    spaceDefaultMag: 1200,
    roiSpanMult: 1.65,
    bloomStrength: 0.16,
  },
  {
    id: 'venus',
    nameTr: 'Venüs',
    nameEn: 'Venus',
    typeTr: 'KARASAL GEZEGEN',
    typeEn: 'TERRESTRIAL PLANET',
    astroBody: Astronomy.Body.Venus,
    radiusKm: 6051.8,
    oblateness: 0.0,
    poleRaDeg: 272.76,
    poleDecDeg: 67.16,
    rotPeriodHours: -5832.5,
    defaultMag: 200,
    spaceDefaultMag: 1200,
    roiSpanMult: 1.55,
    bloomStrength: 0.52,
  },
  {
    id: 'mars',
    nameTr: 'Mars',
    nameEn: 'Mars',
    typeTr: 'KARASAL GEZEGEN',
    typeEn: 'TERRESTRIAL PLANET',
    astroBody: Astronomy.Body.Mars,
    radiusKm: 3396.2,
    oblateness: 0.0059,
    poleRaDeg: 317.68,
    poleDecDeg: 52.89,
    rotPeriodHours: 24.6229,
    defaultMag: 200,
    spaceDefaultMag: 1200,
    roiSpanMult: 1.65,
    bloomStrength: 0.18,
  },
  {
    id: 'jupiter',
    nameTr: 'Jüpiter',
    nameEn: 'Jupiter',
    typeTr: 'GAZ DEVİ · 4 UYDU',
    typeEn: 'GAS GIANT · 4 MOONS',
    astroBody: Astronomy.Body.Jupiter,
    radiusKm: 71492,
    oblateness: 0.0649,
    poleRaDeg: 268.06,
    poleDecDeg: 64.50,
    rotPeriodHours: 9.925,
    defaultMag: 200,
    spaceDefaultMag: 1200,
    roiSpanMult: 1.95,
    bloomStrength: 0.34,
  },
  {
    id: 'saturn',
    nameTr: 'Satürn',
    nameEn: 'Saturn',
    typeTr: 'HALKALI GAZ DEVİ',
    typeEn: 'RINGED GAS GIANT',
    astroBody: Astronomy.Body.Saturn,
    radiusKm: 60268,
    oblateness: 0.0980,
    poleRaDeg: 40.59,
    poleDecDeg: 83.54,
    rotPeriodHours: 10.656,
    defaultMag: 200,
    spaceDefaultMag: 1200,
    roiSpanMult: 2.75,
    bloomStrength: 0.28,
  },
  {
    id: 'uranus',
    nameTr: 'Uranüs',
    nameEn: 'Uranus',
    typeTr: 'BUZ DEVİ',
    typeEn: 'ICE GIANT',
    astroBody: Astronomy.Body.Uranus,
    radiusKm: 25559,
    oblateness: 0.0229,
    poleRaDeg: 257.31,
    poleDecDeg: -15.18,
    rotPeriodHours: -17.24,
    defaultMag: 200,
    spaceDefaultMag: 1200,
    roiSpanMult: 2.1,
    bloomStrength: 0.14,
  },
  {
    id: 'neptune',
    nameTr: 'Neptün',
    nameEn: 'Neptune',
    typeTr: 'BUZ DEVİ',
    typeEn: 'ICE GIANT',
    astroBody: Astronomy.Body.Neptune,
    radiusKm: 24764,
    oblateness: 0.0171,
    poleRaDeg: 299.33,
    poleDecDeg: 42.95,
    rotPeriodHours: 16.11,
    defaultMag: 200,
    spaceDefaultMag: 1200,
    roiSpanMult: 1.9,
    bloomStrength: 0.14,
  },
  {
    id: 'iss',
    nameTr: 'ISS (Uzay İstasyonu)',
    nameEn: 'ISS (Space Station)',
    typeTr: 'ALÇAK DÜNYA YÖRÜNGESİ',
    typeEn: 'LOW EARTH ORBIT (LEO)',
    astroBody: null,
    radiusKm: 0.0545, // 109 m span / 2
    oblateness: 0.0,
    poleRaDeg: 0,
    poleDecDeg: 90,
    rotPeriodHours: 1.55,
    defaultMag: 110,
    spaceDefaultMag: 1550,
    roiSpanMult: 1.48,
    bloomStrength: 0.14,
  },
];

export function getTargetSpec(targetId) {
  return TELESCOPE_TARGETS.find((t) => t.id === targetId) || TELESCOPE_TARGETS[0];
}

export function formatRaHms(raHours) {
  if (!Number.isFinite(raHours)) return '—';
  const norm = ((raHours % 24) + 24) % 24;
  const h = Math.floor(norm);
  const remM = (norm - h) * 60;
  const m = Math.floor(remM);
  const s = Math.floor((remM - m) * 60);
  return `${String(h).padStart(2, '0')}h ${String(m).padStart(2, '0')}m ${String(s).padStart(2, '0')}s`;
}

export function formatDecDms(decDeg) {
  if (!Number.isFinite(decDeg)) return '—';
  const sign = decDeg >= 0 ? '+' : '−';
  const abs = Math.abs(decDeg);
  const d = Math.floor(abs);
  const m = Math.floor((abs - d) * 60);
  return `${sign}${String(d).padStart(2, '0')}° ${String(m).padStart(2, '0')}′`;
}

/**
 * Converts an Astronomy.Vector in HOR frame (x=North, y=West, z=Zenith)
 * into our consistent RIGHT-HANDED horizontal Three.js basis:
 *   (+X = East, +Y = Up/Zenith, -Z = North, +Z = South)  [det = +1, matches Sky-Dome!]
 */
function astroHorToEnu(vHor) {
  return new THREE.Vector3(-vHor.y, vHor.z, -vHor.x);
}

/**
 * Converts a spherical (azDeg, altDeg) direction into our right-handed horizontal basis
 * (+X = East, +Y = Up/Zenith, -Z = North, +Z = South).
 */
export function azAltToEnu(azDeg, altDeg) {
  const az = azDeg * DEG2RAD;
  const alt = altDeg * DEG2RAD;
  const cosAlt = Math.cos(alt);
  return new THREE.Vector3(
    cosAlt * Math.sin(az),
    Math.sin(alt),
    -cosAlt * Math.cos(az)
  ).normalize();
}

/**
 * Computes complete topocentric astronomical telemetry & 3D orientation vectors for ANY target
 * (`moon`, `mercury`, `venus`, `mars`, `jupiter`, `saturn`, `uranus`, `neptune`, `iss`).
 */
export function computeTargetObservation(
  targetId,
  date,
  latDeg,
  lonDeg,
  elevM = 0,
  moonEphemeris = null,
  issTracker = null,
  moonRadiusUnits = 5
) {
  const spec = getTargetSpec(targetId);
  const aTime = Astronomy.MakeTime(date);
  const obs = new Astronomy.Observer(latDeg, lonDeg, elevM || 0);

  // Observer's local Sun altitude (for night/twilight/daylight sky veil)
  const eqSun = Astronomy.Equator(Astronomy.Body.Sun, aTime, obs, true, true);
  const horSun = Astronomy.Horizon(aTime, obs, eqSun.ra, eqSun.dec, 'normal');

  // --- 1. MOON ---
  if (spec.id === 'moon') {
    const eph = moonEphemeris || computeRealTimeEphemeris(date, moonRadiusUnits);
    const topo = computeTopocentricObservation(date, latDeg, lonDeg, elevM, eph, moonRadiusUnits);
    const eqMoon = Astronomy.Equator(Astronomy.Body.Moon, aTime, obs, true, true);
    const illum = Astronomy.Illumination(Astronomy.Body.Moon, aTime);

    return {
      ...topo,
      targetId: 'moon',
      spec,
      raHours: eqMoon.ra,
      decDeg: eqMoon.dec,
      distKm: topo.topocentricDistKm,
      distAU: topo.topocentricDistKm / AU_KM,
      angularDiameterArcsec: topo.angularDiameterArcmin * 60,
      magnitude: illum.mag,
      phaseAngleDeg: illum.phase_angle,
      illumination: illum.phase_fraction,
      phaseKey: eph.phaseKey,
      targetDirHoriz: azAltToEnu(topo.azimuthDeg, topo.altitudeDeg),
      bloomStrength: spec.bloomStrength,
    };
  }

  // --- 2. INTERNATIONAL SPACE STATION (ISS) ---
  if (spec.id === 'iss') {
    const issObs = issTracker ? issTracker.computeObservation(date, latDeg, lonDeg, elevM) : null;
    if (!issObs) return null;
    return {
      ...issObs,
      targetId: 'iss',
      spec,
      latDeg,
      lonDeg,
      elevMeters: elevM || 0,
      sunAltitudeDeg: horSun.altitude,
      topocentricDistKm: issObs.rangeKm,
      geoAltitudeDeg: issObs.altitudeDeg,
      refractionDeg: 0,
      targetDirHoriz: azAltToEnu(issObs.azimuthDeg, issObs.altitudeDeg),
      targetDirHorizGeo: azAltToEnu(issObs.azimuthDeg, issObs.altitudeDeg),
      bloomStrength: issObs.sunlit ? spec.bloomStrength : 0.0,
    };
  }

  // --- 3. SOLAR SYSTEM PLANETS (Mercury .. Neptune) ---
  const body = spec.astroBody;
  const eq = Astronomy.Equator(body, aTime, obs, true, true);
  const hor = Astronomy.Horizon(aTime, obs, eq.ra, eq.dec, 'normal');
  const horGeo = Astronomy.Horizon(aTime, obs, eq.ra, eq.dec, null);
  const refractionDeg = hor.altitude - horGeo.altitude;
  const illum = Astronomy.Illumination(body, aTime);

  const distAU = eq.dist;
  const distKm = distAU * AU_KM;
  const isAboveHorizon = hor.altitude > 0;

  const altClamped = Math.max(0.5, hor.altitude);
  const altRad = altClamped * DEG2RAD;
  const airmass = isAboveHorizon
    ? 1.0 / (Math.sin(altRad) + 0.50572 * Math.pow(altClamped + 6.07995, -1.6364))
    : 38.0;

  const angularDiameterDeg = 2 * Math.asin(THREE.MathUtils.clamp(spec.radiusKm / distKm, 0, 1)) * RAD2DEG;
  const angularDiameterArcmin = angularDiameterDeg * 60;
  const angularDiameterArcsec = angularDiameterDeg * 3600;

  // Transform 3D J2000 Equatorial vectors into Observer's Horizontal (East, Up, North) frame!
  const rotEqjHor = Astronomy.Rotation_EQJ_HOR(aTime, obs);

  // Sun direction as seen FROM the planet = -HelioVector(body) in J2000 EQJ
  const helio = Astronomy.HelioVector(body, aTime);
  const hLen = Math.max(1e-6, Math.hypot(helio.x, helio.y, helio.z));
  const sunFromPlanetEqj = new Astronomy.Vector(-helio.x / hLen, -helio.y / hLen, -helio.z / hLen, aTime);
  const sunDirHoriz = astroHorToEnu(Astronomy.RotateVector(rotEqjHor, sunFromPlanetEqj)).normalize();

  // Planet's real IAU J2000 North Pole orientation in Observer's Horizontal frame
  const pRa = spec.poleRaDeg * DEG2RAD;
  const pDec = spec.poleDecDeg * DEG2RAD;
  const poleEqj = new Astronomy.Vector(
    Math.cos(pDec) * Math.cos(pRa),
    Math.cos(pDec) * Math.sin(pRa),
    Math.sin(pDec),
    aTime
  );
  const poleDirHoriz = astroHorToEnu(Astronomy.RotateVector(rotEqjHor, poleEqj)).normalize();

  // Planetary spin angle from J2000 (for Mars / Jupiter / Saturn cloud feature rotation)
  const hoursSinceJ2000 = aTime.tt * 24.0;
  const spinAngleRad = ((hoursSinceJ2000 / spec.rotPeriodHours) * Math.PI * 2) % (Math.PI * 2);

  // Jupiter's 4 real-time Galilean Moons (Io, Europa, Ganymede, Callisto) in Jupiter equatorial radii!
  let jupiterMoons = null;
  if (spec.id === 'jupiter') {
    const jm = Astronomy.JupiterMoons(aTime);
    const invRj = AU_KM / spec.radiusKm; // convert AU -> Jupiter radii
    const mapMoon = (id, name, stateVec, radiusRj, colorHex) => {
      const vEqj = new Astronomy.Vector(stateVec.x, stateVec.y, stateVec.z, aTime);
      const vHoriz = astroHorToEnu(Astronomy.RotateVector(rotEqjHor, vEqj));
      vHoriz.multiplyScalar(invRj);
      return { id, name, posHorizRj: vHoriz, radiusRj, colorHex };
    };
    jupiterMoons = [
      mapMoon('io', 'Io', jm.io, 0.0255, 0xf2d179),
      mapMoon('europa', 'Europa', jm.europa, 0.0218, 0xe8e4da),
      mapMoon('ganymede', 'Ganymede', jm.ganymede, 0.0368, 0xc8c0b4),
      mapMoon('callisto', 'Callisto', jm.callisto, 0.0337, 0x999086),
    ];
  }

  // Exact sidereal drift across stationary Earth telescope (15.041″/s * cos(dec))
  const driftArcsecPerSec = Math.max(0.5, 15.041 * Math.cos(eq.dec * DEG2RAD));

  return {
    targetId: spec.id,
    spec,
    latDeg,
    lonDeg,
    elevMeters: elevM || 0,
    azimuthDeg: hor.azimuth,
    altitudeDeg: hor.altitude,
    geoAltitudeDeg: horGeo.altitude,
    refractionDeg,
    isAboveHorizon,
    sunAltitudeDeg: horSun.altitude,
    airmass,
    raHours: eq.ra,
    decDeg: eq.dec,
    distKm,
    distAU,
    topocentricDistKm: distKm,
    angularDiameterDeg,
    angularDiameterArcmin,
    angularDiameterArcsec,
    magnitude: illum.mag,
    phaseAngleDeg: illum.phase_angle,
    illumination: illum.phase_fraction,
    targetDirHoriz: azAltToEnu(hor.azimuth, hor.altitude),
    targetDirHorizGeo: azAltToEnu(horGeo.azimuth, horGeo.altitude),
    sunDirHoriz,
    poleDirHoriz,
    spinAngleRad,
    jupiterMoons,
    driftArcsecPerSec,
    bloomStrength: spec.bloomStrength,
  };
}

/**
 * Fast visibility summary for all 9 targets at the observer's current location (drives Target Selector UI).
 */
export function getAllTargetsVisibility(date, latDeg, lonDeg, elevM = 0, issTracker = null) {
  const aTime = Astronomy.MakeTime(date);
  const obs = new Astronomy.Observer(latDeg, lonDeg, elevM || 0);
  const out = {};

  for (let i = 0; i < TELESCOPE_TARGETS.length; i++) {
    const t = TELESCOPE_TARGETS[i];
    if (t.id === 'iss') {
      const issObs = issTracker ? issTracker.computeObservation(date, latDeg, lonDeg, elevM) : null;
      out.iss = {
        altitudeDeg: issObs ? issObs.altitudeDeg : -90,
        isAboveHorizon: Boolean(issObs && issObs.isAboveHorizon),
        sunlit: Boolean(issObs && issObs.sunlit),
      };
    } else {
      const eq = Astronomy.Equator(t.astroBody, aTime, obs, true, true);
      const hor = Astronomy.Horizon(aTime, obs, eq.ra, eq.dec, 'normal');
      out[t.id] = {
        altitudeDeg: hor.altitude,
        isAboveHorizon: hor.altitude > 0,
      };
    }
  }
  return out;
}

/**
 * Finds the best real Earth observer location where the requested target is cleanly above the horizon
 * (preferring clear dark night sky for Moon/Planets, and optimal overhead pass for ISS!).
 */
export function findBestVisibleLocationForTarget(targetId, date, issTracker = null) {
  if (targetId === 'iss' && issTracker) {
    return issTracker.getOptimalObserverLocation(date);
  }

  const spec = getTargetSpec(targetId);
  const aTime = Astronomy.MakeTime(date);

  let best = null;
  let bestScore = -1e9;
  for (let i = 0; i < CURATED_LOCATIONS.length; i++) {
    const loc = CURATED_LOCATIONS[i];
    const obs = new Astronomy.Observer(loc.lat, loc.lon, loc.elevM || 0);
    const eq = Astronomy.Equator(spec.astroBody, aTime, obs, true, true);
    const hor = Astronomy.Horizon(aTime, obs, eq.ra, eq.dec, 'normal');
    if (hor.altitude < 12) continue;

    const eqSun = Astronomy.Equator(Astronomy.Body.Sun, aTime, obs, true, true);
    const horSun = Astronomy.Horizon(aTime, obs, eqSun.ra, eqSun.dec, 'normal');

    const altScore = 100 - Math.abs(hor.altitude - 44) * 1.3;
    const nightScore = horSun.altitude < -12 ? 95 : horSun.altitude < -2 ? 48 : 0;
    const istBonus = loc.id === 'istanbul' && hor.altitude >= 18 ? 16 : 0;
    const elevBonus = (loc.elevM || 0) >= 1500 ? 6 : 0;
    const score = altScore + nightScore + istBonus + elevBonus;

    if (score > bestScore) {
      bestScore = score;
      best = loc;
    }
  }

  if (best) {
    return {
      lat: best.lat,
      lon: best.lon,
      elevM: best.elevM || 0,
      name: best.country ? `${best.name}, ${best.country}` : best.name,
    };
  }

  // Fallback: compute sub-target coordinates directly from RA/Dec & Greenwich Sidereal Time
  const eqGeo = Astronomy.Equator(spec.astroBody, aTime, new Astronomy.Observer(0, 0, 0), true, false);
  const gstHours = Astronomy.SiderealTime(aTime);
  let subLon = ((eqGeo.ra - gstHours) * 15 + 540) % 360 - 180;
  const subLat = THREE.MathUtils.clamp(eqGeo.dec, -55, 55);
  return {
    lat: Number(subLat.toFixed(3)),
    lon: Number(subLon.toFixed(3)),
    elevM: 250,
    name: 'Otomatik Gözlem Konumu',
  };
}

/**
 * Finds the next time the selected target rises cleanly into view at (latDeg, lonDeg)
 * (+45 min after rise for Moon/Planets so it clears the horizon; peak pass for ISS!).
 */
export function findNextTargetRiseDate(targetId, date, latDeg, lonDeg, elevM = 0, issTracker = null) {
  if (targetId === 'moon') {
    return findNextMoonriseDate(date, latDeg, lonDeg);
  }
  if (targetId === 'iss' && issTracker) {
    return issTracker.findNextPass(date, latDeg, lonDeg, elevM);
  }

  const spec = getTargetSpec(targetId);
  const obs = new Astronomy.Observer(latDeg, lonDeg, elevM || 0);
  const rise = Astronomy.SearchRiseSet(spec.astroBody, obs, +1, date, 2);
  if (rise && rise.date) {
    return new Date(rise.date.getTime() + 45 * 60 * 1000);
  }
  return new Date(date.getTime() + 6 * 3600 * 1000);
}

/**
 * Computes the real 24-hour diurnal horizontal trajectory (Azimuth / Altitude curve across the
 * observer's celestial hemisphere), live Sun horizontal position, and exact Rise / Transit / Set
 * events for the 3D Celestial Sky-Dome view.
 */
export function computeDiurnalSkyTrack(targetId, date, latDeg, lonDeg, elevM = 0, issTracker = null) {
  const spec = getTargetSpec(targetId);
  const obs = new Astronomy.Observer(latDeg, lonDeg, elevM || 0);
  const aNow = Astronomy.MakeTime(date);

  // Live Sun horizontal position (for accurate 3D lunar phase lighting & Sun dome indicator)
  const eqSunNow = Astronomy.Equator(Astronomy.Body.Sun, aNow, obs, true, true);
  const horSunNow = Astronomy.Horizon(aNow, obs, eqSunNow.ra, eqSunNow.dec, 'normal');

  const points = [];
  let riseEvent = null;
  let transitEvent = null;
  let setEvent = null;

  if (spec.id === 'iss' && issTracker) {
    // Sample +/- 16 minutes around current time for live LEO pass arc
    const samples = 80;
    const spanMs = 32 * 60 * 1000;
    const startMs = date.getTime() - spanMs * 0.5;
    let peakPt = null;
    for (let i = 0; i <= samples; i++) {
      const tDate = new Date(startMs + (i / samples) * spanMs);
      const issObs = issTracker.computeObservation(tDate, latDeg, lonDeg, elevM);
      if (!issObs) continue;
      const pt = {
        date: tDate,
        azDeg: issObs.azimuthDeg,
        altDeg: issObs.altitudeDeg,
      };
      points.push(pt);
      if (!peakPt || pt.altDeg > peakPt.altDeg) peakPt = pt;
    }
    if (peakPt && peakPt.altDeg > 0) {
      transitEvent = { date: peakPt.date, azDeg: peakPt.azDeg, altDeg: peakPt.altDeg };
    }
    return {
      targetId: spec.id,
      sunAzDeg: horSunNow.azimuth,
      sunAltDeg: horSunNow.altitude,
      points,
      riseEvent,
      transitEvent,
      setEvent,
    };
  }

  // Sample 96 points spanning [-12h, +12h] around the current simulation time
  const samples = 96;
  const halfSpanMs = 12 * 3600 * 1000;
  const startMs = date.getTime() - halfSpanMs;
  const fullSpanMs = halfSpanMs * 2;

  for (let i = 0; i <= samples; i++) {
    const tDate = new Date(startMs + (i / samples) * fullSpanMs);
    const aTime = Astronomy.MakeTime(tDate);
    const eq = Astronomy.Equator(spec.astroBody, aTime, obs, true, true);
    const hor = Astronomy.Horizon(aTime, obs, eq.ra, eq.dec, 'normal');
    points.push({
      date: tDate,
      azDeg: hor.azimuth,
      altDeg: hor.altitude,
    });
  }

  // Exact Rise / Transit (Culmination) / Set within the surrounding 24h window
  const searchStart = new Date(date.getTime() - 12 * 3600 * 1000);
  try {
    const riseRes = Astronomy.SearchRiseSet(spec.astroBody, obs, +1, searchStart, 1.5);
    if (riseRes && riseRes.date) {
      const aR = Astronomy.MakeTime(riseRes.date);
      const eqR = Astronomy.Equator(spec.astroBody, aR, obs, true, true);
      const horR = Astronomy.Horizon(aR, obs, eqR.ra, eqR.dec, 'normal');
      riseEvent = { date: riseRes.date, azDeg: horR.azimuth, altDeg: 0 };
    }
  } catch (_) {}

  try {
    const setRes = Astronomy.SearchRiseSet(spec.astroBody, obs, -1, searchStart, 1.5);
    if (setRes && setRes.date) {
      const aS = Astronomy.MakeTime(setRes.date);
      const eqS = Astronomy.Equator(spec.astroBody, aS, obs, true, true);
      const horS = Astronomy.Horizon(aS, obs, eqS.ra, eqS.dec, 'normal');
      setEvent = { date: setRes.date, azDeg: horS.azimuth, altDeg: 0 };
    }
  } catch (_) {}

  try {
    const trRes = Astronomy.SearchHourAngle(spec.astroBody, obs, 0, searchStart, +1);
    if (trRes && trRes.time && trRes.hor) {
      transitEvent = {
        date: trRes.time.date,
        azDeg: trRes.hor.azimuth,
        altDeg: trRes.hor.altitude,
      };
    }
  } catch (_) {}

  return {
    targetId: spec.id,
    sunAzDeg: horSunNow.azimuth,
    sunAltDeg: horSunNow.altitude,
    points,
    riseEvent,
    transitEvent,
    setEvent,
  };
}
