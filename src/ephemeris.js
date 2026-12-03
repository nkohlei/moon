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

  // Exact Sun direction in Lunar ME/PA Scene Frame
  const sunDirScene = eqjToScene(sunFromMoonEQJ).normalize();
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
    subsolarLatDeg,
    subsolarLonDeg,
    sunDistKm,

    // Earth in Lunar ME/PA Scene Frame (true scale, distance, libration & UTC sidereal rotation!)
    earthDirScene,
    earthPositionScene,
    earthQuaternion,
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
