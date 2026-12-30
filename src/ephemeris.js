import * as THREE from 'three';
import * as Astronomy from 'astronomy-engine';

/**
 * High-Precision Real-Time Earth–Moon–Sun Ephemeris Engine (VSOP87 + ELP2000 via astronomy-engine).
 * Accurate to ~1 arcminute against NASA JPL Horizons DE405/DE440.
 *
 * Coordinate Frame Convention (matching main.js getVector3FromLatLng):
 *   Scene Frame = Lunar IAU Mean Earth / Polar Axis (ME/PA):
 *     +Z : Mean Sub-Earth point (0°N, 0°E)
 *     +X : Lunar East           (0°N, +90°E)
 *     +Y : Lunar North Pole     (+90°N)
 *   Physical Scale: MOON_RADIUS = 5 units -> 1 unit = 1737.4 / 5 = 347.48 km
 */

export const MOON_RADIUS_KM = 1737.4;
export const EARTH_RADIUS_KM = 6371.0;
const AU_KM = 149597870.7;
const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

function latLngToSceneUnit(latDeg, lonDeg) {
  const lat = latDeg * DEG2RAD;
  const lon = lonDeg * DEG2RAD;
  return new THREE.Vector3(
    Math.cos(lat) * Math.sin(lon),
    Math.sin(lat),
    Math.cos(lat) * Math.cos(lon)
  );
}

// IAU WGCCRE 2015 Lunar North Pole direction in ICRF / J2000 Equatorial (EQJ)
function computeLunarNorthPoleEQJ(ttDaysFromJ2000) {
  const d = ttDaysFromJ2000;
  const T = d / 36525.0;

  const E1 = (125.045 - 0.0529921 * d) * DEG2RAD;
  const E2 = (250.089 - 0.1059842 * d) * DEG2RAD;
  const E3 = (260.008 + 13.0120009 * d) * DEG2RAD;
  const E4 = (176.625 + 13.3407154 * d) * DEG2RAD;
  const E6 = (311.589 + 26.4057084 * d) * DEG2RAD;
  const E7 = (134.963 + 13.0649930 * d) * DEG2RAD;
  const E10 = (15.134 - 0.1589763 * d) * DEG2RAD;
  const E13 = (25.053 + 12.9590088 * d) * DEG2RAD;

  const ra0 =
    (269.9949 +
      0.0031 * T -
      3.8787 * Math.sin(E1) -
      0.1204 * Math.sin(E2) +
      0.0700 * Math.sin(E3) -
      0.0172 * Math.sin(E4) +
      0.0072 * Math.sin(E6) -
      0.0052 * Math.sin(E10) +
      0.0043 * Math.sin(E13)) *
    DEG2RAD;

  const dec0 =
    (66.5392 +
      0.0130 * T +
      1.5419 * Math.cos(E1) +
      0.0239 * Math.cos(E2) -
      0.0278 * Math.cos(E3) +
      0.0068 * Math.cos(E4) -
      0.0029 * Math.cos(E6) +
      0.0009 * Math.cos(E7) +
      0.0008 * Math.cos(E10) -
      0.0009 * Math.cos(E13)) *
    DEG2RAD;

  return new THREE.Vector3(
    Math.cos(dec0) * Math.cos(ra0),
    Math.cos(dec0) * Math.sin(ra0),
    Math.sin(dec0)
  ).normalize();
}

function classifyLunarPhaseKey(phaseDeg) {
  // Astronomy.MoonPhase returns ecliptic longitude difference in [0, 360):
  // 0 = New Moon, 90 = First Quarter, 180 = Full Moon, 270 = Last Quarter
  if (phaseDeg < 11 || phaseDeg >= 349) return 'new';
  if (phaseDeg < 79) return 'waxingCrescent';
  if (phaseDeg < 101) return 'firstQuarter';
  if (phaseDeg < 169) return 'waxingGibbous';
  if (phaseDeg < 191) return 'full';
  if (phaseDeg < 259) return 'waningGibbous';
  if (phaseDeg < 281) return 'lastQuarter';
  return 'waningCrescent';
}

/**
 * Computes complete instantaneous Earth–Moon–Sun geometry in our Lunar ME/PA Three.js scene frame.
 */
export function computeRealTimeEphemeris(date = new Date(), moonRadiusUnits = 5) {
  const time = Astronomy.MakeTime(date);
  const lib = Astronomy.Libration(time);
  const illum = Astronomy.Illumination(Astronomy.Body.Moon, time);
  const moonPhaseDeg = Astronomy.MoonPhase(time);

  // J2000 Equatorial geocentric vectors (in AU)
  const gMoon = Astronomy.GeoVector(Astronomy.Body.Moon, time, false);
  const gSun = Astronomy.GeoVector(Astronomy.Body.Sun, time, false);

  const earthFromMoonEQJ = new THREE.Vector3(-gMoon.x, -gMoon.y, -gMoon.z).normalize();
  const sunFromMoonVecAU = new THREE.Vector3(
    gSun.x - gMoon.x,
    gSun.y - gMoon.y,
    gSun.z - gMoon.z
  );
  const sunDistKm = sunFromMoonVecAU.length() * AU_KM;
  const sunFromMoonEQJ = sunFromMoonVecAU.clone().normalize();

  // Exact Lunar North Pole in J2000 EQJ
  const lunarPoleEQJ = computeLunarNorthPoleEQJ(time.tt);

  // Exact Earth direction in Lunar ME/PA Scene Frame from optical libration (sub-Earth lat/lon!)
  const earthDirScene = latLngToSceneUnit(lib.elat, lib.elon);
  const lunarPoleScene = new THREE.Vector3(0, 1, 0);

  // Orthonormal triad transform EQJ -> Lunar ME/PA Scene Frame
  const uEqj = earthFromMoonEQJ.clone();
  const wEqj = new THREE.Vector3().crossVectors(lunarPoleEQJ, uEqj).normalize();
  const vEqj = new THREE.Vector3().crossVectors(uEqj, wEqj).normalize();

  const uSc = earthDirScene.clone();
  const wSc = new THREE.Vector3().crossVectors(lunarPoleScene, uSc).normalize();
  const vSc = new THREE.Vector3().crossVectors(uSc, wSc).normalize();

  const eqjToScene = (v) => {
    const c1 = v.dot(uEqj);
    const c2 = v.dot(vEqj);
    const c3 = v.dot(wEqj);
    return new THREE.Vector3(
      c1 * uSc.x + c2 * vSc.x + c3 * wSc.x,
      c1 * uSc.y + c2 * vSc.y + c3 * wSc.y,
      c1 * uSc.z + c2 * vSc.z + c3 * wSc.z
    );
  };

  // Exact proper orthogonal rotation quaternion mapping J2000 Equatorial (EQJ) -> Lunar ME/PA Scene Frame
  const eqjBasisXScene = eqjToScene(new THREE.Vector3(1, 0, 0)).normalize();
  const eqjBasisYScene = eqjToScene(new THREE.Vector3(0, 1, 0)).normalize();
  const eqjBasisZScene = eqjToScene(new THREE.Vector3(0, 0, 1)).normalize();
  const eqjToSceneMatrix = new THREE.Matrix4().makeBasis(eqjBasisXScene, eqjBasisYScene, eqjBasisZScene);
  const eqjToSceneQuaternion = new THREE.Quaternion().setFromRotationMatrix(eqjToSceneMatrix);

  // Exact Sun direction in Lunar ME/PA Scene Frame (selenocentric = from Moon)
  const sunDirScene = eqjToScene(sunFromMoonEQJ).normalize();
  // Exact Geocentric Sun direction in Lunar ME/PA Scene Frame (from Earth, for Moon Telescope eclipses!)
  const gSunLen = Math.max(1e-6, Math.hypot(gSun.x, gSun.y, gSun.z));
  const sunFromEarthDirScene = eqjToScene(
    new THREE.Vector3(gSun.x / gSunLen, gSun.y / gSunLen, gSun.z / gSunLen)
  ).normalize();
  const subsolarLatDeg = Math.asin(THREE.MathUtils.clamp(sunDirScene.y, -1, 1)) * RAD2DEG;
  const subsolarLonDeg = Math.atan2(sunDirScene.x, sunDirScene.z) * RAD2DEG;

  // Exact 3D Earth axial tilt (23.44° obliquity of date) + Greenwich Sidereal Time (GMST) rotation!
  const rotEqdToEqj = Astronomy.Rotation_EQD_EQJ(time);
  const gmstRad = (Astronomy.SiderealTime(time) * 15.0) * DEG2RAD;

  // Earth North Pole (0, 0, 1) and Greenwich Prime Meridian (cos(gmst), sin(gmst), 0) in EQD -> EQJ -> Scene
  const ePoleEqjRaw = Astronomy.RotateVector(rotEqdToEqj, new Astronomy.Vector(0, 0, 1, time));
  const eGreenwichEqjRaw = Astronomy.RotateVector(
    rotEqdToEqj,
    new Astronomy.Vector(Math.cos(gmstRad), Math.sin(gmstRad), 0, time)
  );

  const earthNorthPoleScene = eqjToScene(
    new THREE.Vector3(ePoleEqjRaw.x, ePoleEqjRaw.y, ePoleEqjRaw.z)
  ).normalize();
  const earthGreenwichScene = eqjToScene(
    new THREE.Vector3(eGreenwichEqjRaw.x, eGreenwichEqjRaw.y, eGreenwichEqjRaw.z)
  ).normalize();

  // Re-orthogonalize cleanly and build Three.js SphereGeometry basis:
  // +X = Greenwich (0°E), +Y = North Pole (+90°N), +Z = West 90° (-90°W) = X × Y
  const basisY = earthNorthPoleScene.clone();
  const basisX = earthGreenwichScene
    .clone()
    .addScaledVector(basisY, -earthGreenwichScene.dot(basisY))
    .normalize();
  const basisZ = new THREE.Vector3().crossVectors(basisX, basisY).normalize();

  const earthRotMat = new THREE.Matrix4().makeBasis(basisX, basisY, basisZ);
  const earthQuaternion = new THREE.Quaternion().setFromRotationMatrix(earthRotMat);

  // Exact physical Earth–Moon distance in km and scene units
  const earthMoonDistKm = lib.dist_km;
  const unitsPerKm = moonRadiusUnits / MOON_RADIUS_KM;
  const earthDistUnits = earthMoonDistKm * unitsPerKm;
  const earthRadiusUnits = EARTH_RADIUS_KM * unitsPerKm;
  const earthPositionScene = earthDirScene.clone().multiplyScalar(earthDistUnits);

  // Earth illumination fraction as seen from the Moon (exact complementary phase to Moon!)
  // cos(Sun-Earth-Moon) = -dot(sunDir, earthDir) -> earthLitFraction = (1 + cos(phase_from_moon)) / 2
  const cosSunEarthMoon = THREE.MathUtils.clamp(-sunDirScene.dot(earthDirScene), -1, 1);
  const earthIllumination = (1 + cosSunEarthMoon) * 0.5;

  // Sub-Moon geographic coordinates on Earth (which part of Earth currently faces the Moon!)
  const rotEqjToEqd = Astronomy.Rotation_EQJ_EQD(time);
  const moonEqd = Astronomy.RotateVector(rotEqjToEqd, gMoon);
  const moonEqdLen = Math.hypot(moonEqd.x, moonEqd.y, moonEqd.z);
  const subMoonEarthLatDeg = Math.asin(THREE.MathUtils.clamp(moonEqd.z / moonEqdLen, -1, 1)) * RAD2DEG;
  const raMoonDeg = Math.atan2(moonEqd.y, moonEqd.x) * RAD2DEG;
  let subMoonEarthLonDeg = ((raMoonDeg - Astronomy.SiderealTime(time) * 15 + 540) % 360) - 180;

  return {
    date,
    // Exact real-time Lunar phase
    phase: moonPhaseDeg / 360,
    phaseDeg: moonPhaseDeg,
    phaseAngleDeg: illum.phase_angle,
    illumination: illum.phase_fraction,
    phaseKey: classifyLunarPhaseKey(moonPhaseDeg),

    // Sun in Lunar ME/PA Scene Frame
    sunDirScene,
    sunFromEarthDirScene,
    subsolarLatDeg,
    subsolarLonDeg,
    sunDistKm,

    // Exact J2000 Equatorial (EQJ) -> Lunar ME/PA Scene Frame transform (for real Hipparcos stars & planets!)
    eqjToSceneQuaternion,
    eqjToScene,

    // Earth in Lunar ME/PA Scene Frame (true scale, distance, libration & UTC sidereal rotation!)
    earthDirScene,
    earthPositionScene,
    earthQuaternion,
    earthBasisX: basisX,
    earthBasisY: basisY,
    earthBasisZ: basisZ,
    earthMoonDistKm,
    earthDistUnits,
    earthRadiusUnits,
    earthIllumination,
    librationLatDeg: lib.elat,
    librationLonDeg: lib.elon,
    subMoonEarthLatDeg,
    subMoonEarthLonDeg,
  };
}

/**
 * Computes exact real-time topocentric lunar observation telemetry and 3D scene camera vectors
 * for an observer standing on Earth's surface at (latDeg, lonDeg, elevMeters).
 *
 * @typedef {Object} TopocentricTelemetry
 * @property {number} latDeg
 * @property {number} lonDeg
 * @property {number} azimuthDeg
 * @property {number} altitudeDeg
 * @property {number} sunAltitudeDeg
 * @property {number} topocentricDistKm
 * @property {number} angularDiameterDeg
 * @property {number} angularDiameterArcmin
 * @property {number} airmass
 * @property {boolean} isAboveHorizon
 * @property {THREE.Vector3} observerPosScene
 * @property {THREE.Vector3} zenithScene
 * @property {THREE.Vector3} northTangentScene
 * @property {THREE.Vector3} eastTangentScene
 * @property {THREE.Vector3} moonDirFromObserver
 */

/**
 * @param {Date} date
 * @param {number} latDeg
 * @param {number} lonDeg
 * @param {number} [elevMeters=0]
 * @param {ReturnType<typeof computeRealTimeEphemeris>} [ephemeris]
 * @param {number} [moonRadiusUnits=5]
 * @returns {TopocentricTelemetry}
 */
export function computeTopocentricObservation(
  date,
  latDeg,
  lonDeg,
  elevMeters = 0,
  ephemeris = null,
  moonRadiusUnits = 5
) {
  const eph = ephemeris || computeRealTimeEphemeris(date, moonRadiusUnits);
  const time = Astronomy.MakeTime(date);
  const observer = new Astronomy.Observer(latDeg, lonDeg, elevMeters);

  // Exact apparent topocentric coordinates (includes diurnal parallax & aberration)
  const eqMoon = Astronomy.Equator(Astronomy.Body.Moon, time, observer, true, true);
  const horMoon = Astronomy.Horizon(time, observer, eqMoon.ra, eqMoon.dec, 'normal');

  // Observer's local apparent refracted Sun coordinates (exact real trajectory for Erzurum/any GPS!)
  const eqSun = Astronomy.Equator(Astronomy.Body.Sun, time, observer, true, true);
  const horSun = Astronomy.Horizon(time, observer, eqSun.ra, eqSun.dec, 'normal');
  const sunAngularRadiusRad = Math.asin(THREE.MathUtils.clamp(695700.0 / Math.max(1e6, eqSun.dist * AU_KM), 0, 1));

  const topocentricDistKm = eqMoon.dist * AU_KM;
  const angularDiameterDeg = 2 * Math.asin(THREE.MathUtils.clamp(MOON_RADIUS_KM / topocentricDistKm, 0, 1)) * RAD2DEG;
  const angularDiameterArcmin = angularDiameterDeg * 60;

  // Rozenberg / Kasten-Young optical airmass (1.0 at zenith, ~3.8 at 15 deg, ~10+ near horizon)
  const altClamped = Math.max(0.5, horMoon.altitude);
  const altRad = altClamped * DEG2RAD;
  const airmass = horMoon.altitude > 0
    ? 1.0 / (Math.sin(altRad) + 0.50572 * Math.pow(altClamped + 6.07995, -1.6364))
    : 38.0;

  // Exact local surface zenith, north & east unit vectors in Lunar ME/PA Scene Frame
  // Basis convention from computeRealTimeEphemeris:
  //   earthBasisX = 0°E (Greenwich), earthBasisY = +90°N (North Pole), earthBasisZ = 90°W (-90°E)
  const lat = latDeg * DEG2RAD;
  const lon = lonDeg * DEG2RAD;
  const cosLat = Math.cos(lat);
  const sinLat = Math.sin(lat);
  const cosLon = Math.cos(lon);
  const sinLon = Math.sin(lon);

  const bx = eph.earthBasisX;
  const by = eph.earthBasisY;
  const bz = eph.earthBasisZ;

  // Zenith = radial outward normal on Earth's surface at (lat, lon)
  const zenithScene = new THREE.Vector3()
    .addScaledVector(bx, cosLat * cosLon)
    .addScaledVector(by, sinLat)
    .addScaledVector(bz, -cosLat * sinLon)
    .normalize();

  // Local Geographic East = d(zenith)/d(lon) normalized
  const eastTangentScene = new THREE.Vector3()
    .addScaledVector(bx, -sinLon)
    .addScaledVector(bz, -cosLon)
    .normalize();

  // Local Geographic North = zenith × east (right-handed: East × North = Zenith -> North = Zenith × East? Let's verify!)
  // Check at lat=0, lon=0: zenith=+X, east=-Z. North should be +Y.
  // (-Z) × (+X) = -Y? No: Z × X = +Y, so (-Z) × (+X) = -Y -> (+X) × (-Z) = +Y -> zenith × east = +Y! EXACT!
  const northTangentScene = new THREE.Vector3().crossVectors(zenithScene, eastTangentScene).normalize();

  // Exact physical observer position on Earth's surface in scene units (~1,106 units from Moon!)
  const observerPosScene = eph.earthPositionScene
    .clone()
    .addScaledVector(zenithScene, eph.earthRadiusUnits);

  const moonDirFromObserver = observerPosScene.clone().negate().normalize();

  return {
    latDeg,
    lonDeg,
    azimuthDeg: horMoon.azimuth,
    altitudeDeg: horMoon.altitude,
    sunAzimuthDeg: horSun.azimuth,
    sunAltitudeDeg: horSun.altitude,
    sunAngularRadiusRad,
    topocentricDistKm,
    angularDiameterDeg,
    angularDiameterArcmin,
    airmass,
    isAboveHorizon: horMoon.altitude > -0.35,
    observerPosScene,
    zenithScene,
    northTangentScene,
    eastTangentScene,
    moonDirFromObserver,
  };
}

/**
 * Finds the next Moonrise Date for an observer (or returns null if circumpolar).
 * @param {Date} fromDate
 * @param {number} latDeg
 * @param {number} lonDeg
 * @returns {Date|null}
 */
export function findNextMoonriseDate(fromDate, latDeg, lonDeg) {
  try {
    const obs = new Astronomy.Observer(latDeg, lonDeg, 0);
    const rise = Astronomy.SearchRiseSet(Astronomy.Body.Moon, obs, +1, fromDate, 2);
    if (!rise) return null;
    // Jump ~45 minutes after mathematical moonrise so the Moon is cleanly ~8-10 deg above horizon
    return new Date(rise.date.getTime() + 45 * 60 * 1000);
  } catch {
    return null;
  }
}
