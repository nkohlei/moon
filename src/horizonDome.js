import * as THREE from 'three';

/**
 * Photorealistic 360° Ground Observatory Landscape & Rayleigh/Mie Atmospheric Sky Dome.
 *
 * Calibrated specifically for Three.js ACESFilmicToneMapping (exposure = 0.62) so Earth's
 * landscape and night sky feel genuinely tangible, deep, and alive — NEVER flat #000000 void:
 *  - Atmospheric Sky Dome (`renderOrder = 1`, physically BETWEEN observer and celestial bodies):
 *      * Velvet midnight indigo zenith -> subtle rural Rayleigh horizon airglow
 *      * Real Lunar Atmospheric Aureole (inner silver corona + soft Mie sky scatter driven by live
 *        Moon direction & phase illumination!) so the Moon genuinely illuminates Earth's night sky
 *      * Directional Twilight Arch (cobalt zenith, Belt of Venus, copper-amber sunset/sunrise glow
 *        centered on exact live Sun azimuth) & crisp Rayleigh daytime sky
 *  - 3-Layer Natural Earth Landscape Silhouette (`renderOrder = 2`, opaque `depthWrite = true`):
 *      * Far alpine mountain peaks (+1.2°..+3.4°) veiled in aerial perspective mist
 *      * Mid rolling ridge (+0.5°..+1.8°) with directional moonlit/sunlit atmospheric depth
 *      * Near dark meadow & organic conifer/hill treeline (+0.0°..+0.8°) down to nadir
 *      * Physically occludes setting Stars, Milky Way, DSOs, Sun, Planets, Moon, and ISS!
 *  - Completely hidden (`visible = false`) in Space Telescope Mode and Main Space View!
 */

const SKY_VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>

varying vec3 vLocalDir;

void main() {
  vLocalDir = normalize(position);
  vec4 wp = modelMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * viewMatrix * wp;
  #include <logdepthbuf_vertex>
}
`;

const SKY_FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>

uniform vec3 uSunDirHoriz;   // unit Sun direction in local horizontal frame (+X=E, +Y=Up, -Z=N)
uniform float uSunAltDeg;    // real Sun altitude in degrees
uniform vec3 uMoonDirHoriz;  // unit Moon direction in local horizontal frame
uniform float uMoonIllum;    // 0..1 lunar phase illumination (0 = New, 1 = Full)
uniform float uMoonAbove;    // smooth 0..1 when Moon is near/above horizon
uniform float uOpacity;      // 0 in Space Mode, 1 in Ground Mode

varying vec3 vLocalDir;

void main() {
  #include <logdepthbuf_fragment>
  if (uOpacity <= 0.002) discard;

  vec3 d = normalize(vLocalDir);
  float alt = d.y;
  if (alt < -0.05) discard;

  float altPos = max(0.0, alt);
  float horizonBand = pow(1.0 - altPos, 4.2);
  float lowMist = pow(1.0 - altPos, 10.5);

  // Smooth solar elevation regimes
  float dayF = smoothstep(-2.0, 12.0, uSunAltDeg);
  float twiF = smoothstep(-16.0, -3.5, uSunAltDeg) * (1.0 - smoothstep(-1.0, 9.0, uSunAltDeg));
  float astroTwi = smoothstep(-19.0, -10.0, uSunAltDeg) * (1.0 - smoothstep(-6.0, 2.0, uSunAltDeg));
  float nightF = 1.0 - smoothstep(-14.0, -3.0, uSunAltDeg);

  // Sun directional scattering
  vec3 sunDir = normalize(uSunDirHoriz);
  float cosSun = max(0.0, dot(d, sunDir));
  vec2 dHor = normalize(vec2(d.x, d.z) + vec2(1e-5, 0.0));
  vec2 sHor = normalize(vec2(sunDir.x, sunDir.z) + vec2(1e-5, 0.0));
  float azMatchSun = max(0.0, dot(dHor, sHor));

  // Moon directional Rayleigh + Mie atmospheric aureole (strongest in night/twilight!)
  vec3 moonDir = normalize(uMoonDirHoriz);
  float cosMoon = max(0.0, dot(d, moonDir));
  float moonSkyFactor = uMoonIllum * uMoonIllum * uMoonAbove * (1.0 - dayF * 0.85);

  // 1. Velvet dark-sky night atmosphere + subtle natural rural horizon airglow
  vec3 nightZenith = vec3(0.0042, 0.0082, 0.0185) * (1.0 + moonSkyFactor * 1.35);
  vec3 nightHorizon = vec3(0.025, 0.041, 0.068) * (1.0 + moonSkyFactor * 1.15);
  vec3 nightAirglow = vec3(0.014, 0.024, 0.036) * lowMist * (1.0 + moonSkyFactor * 0.6);
  vec3 nightCol = (mix(nightZenith, nightHorizon, horizonBand) + nightAirglow) * nightF;

  // 1b. Authentic Lunar Atmospheric Corona & Mie Scattering Halo around the real Moon!
  //     Makes a 90%-100% Moon genuinely illuminate the surrounding night sky!
  float moonInnerCorona = pow(cosMoon, 320.0) * 0.32;
  float moonMidHalo     = pow(cosMoon, 36.0) * 0.11;
  float moonWideScatter = pow(cosMoon, 5.0) * 0.032;
  // Slightly warmer horizon scatter when the Moon is low near the mountains
  float moonLowWarm = smoothstep(0.28, 0.02, max(0.0, moonDir.y));
  vec3 moonGlowTint = mix(vec3(0.76, 0.86, 1.00), vec3(1.00, 0.86, 0.66), moonLowWarm * 0.65);
  vec3 lunarAureole = moonGlowTint * (moonInnerCorona + moonMidHalo + moonWideScatter) * moonSkyFactor;

  // 2. Authentic directional twilight arch (deep cobalt zenith -> Belt of Venus -> copper sunset!)
  vec3 twiZenith = vec3(0.012, 0.026, 0.072);
  vec3 twiAntiHor = vec3(0.062, 0.068, 0.115);
  vec3 twiSunGlow = vec3(0.48, 0.19, 0.07) * pow(azMatchSun, 2.4) * pow(1.0 - altPos, 5.2);
  vec3 twiAmberRim = vec3(0.78, 0.34, 0.11) * pow(azMatchSun, 6.5) * lowMist;
  vec3 twiCol = (mix(twiZenith, twiAntiHor, horizonBand) + twiSunGlow + twiAmberRim) * (twiF * 0.85 + astroTwi * 0.28);

  // 3. Crisp Rayleigh daytime sky + bright Mie forward solar aureole
  vec3 dayZenith = vec3(0.068, 0.175, 0.42);
  vec3 dayHorizon = vec3(0.34, 0.50, 0.68);
  vec3 daySunMie = vec3(0.72, 0.64, 0.48) * pow(cosSun, 12.0) * 0.62;
  vec3 dayCol = (mix(dayZenith, dayHorizon, pow(1.0 - altPos, 2.5)) + daySunMie) * dayF;

  float horizMask = smoothstep(-0.02, 0.012, alt);
  vec3 col = (nightCol + lunarAureole + twiCol + dayCol) * horizMask * uOpacity;

  gl_FragColor = vec4(col, 1.0);
}
`;

const GROUND_VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>

varying vec3 vLocalDir;

void main() {
  vLocalDir = normalize(position);
  vec4 wp = modelMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * viewMatrix * wp;
  #include <logdepthbuf_vertex>
}
`;

const GROUND_FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>

uniform vec3 uSunDirHoriz;
uniform float uSunAltDeg;
uniform vec3 uMoonDirHoriz;
uniform float uMoonIllum;
uniform float uMoonAbove;
uniform float uOpacity;

varying vec3 vLocalDir;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i + vec2(0.0, 0.0)), hash21(i + vec2(1.0, 0.0)), f.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}

// Ridged alpine mountain silhouette profile (smooth deterministic periodic harmonics around 360°)
float farMountainRidge(float az) {
  float r = 0.014;
  r += 0.016 * abs(sin(az * 2.0 + 0.45));
  r += 0.011 * (1.0 - abs(sin(az * 5.0 - 1.3)));
  r += 0.0065 * abs(sin(az * 9.0 + 2.1));
  r += 0.0038 * (1.0 - abs(sin(az * 17.0 - 0.7)));
  r += 0.0018 * sin(az * 31.0 + 1.5);
  // Natural lower valley pass on the East/West horizons so rising/setting targets stay clearly visible!
  float valleyDip = 0.42 + 0.58 * (0.5 + 0.5 * cos(az * 2.0 - 0.9));
  return max(0.003, r * valleyDip);
}

// Mid-distance rolling mountain foothills
float midHillsRidge(float az) {
  float r = 0.0075;
  r += 0.0075 * sin(az * 3.0 - 0.8);
  r += 0.0045 * sin(az * 7.0 + 1.9);
  r += 0.0024 * sin(az * 14.0 - 2.4);
  r += 0.0011 * sin(az * 27.0 + 0.3);
  return max(0.0015, r);
}

// Foreground meadow / treeline ridge along ~0.0°..+0.6°
float nearTreelineRidge(float az) {
  float base = 0.0025 + 0.0028 * sin(az * 4.0 + 1.1) + 0.0016 * sin(az * 11.0 - 0.6);
  // Subtle organic distant conifer / bush silhouette texture
  float trees = (vnoise(vec2(az * 145.0, 1.7)) * 0.6 + vnoise(vec2(az * 310.0, 4.3)) * 0.4) * 0.0028;
  return max(-0.001, base + trees);
}

void main() {
  #include <logdepthbuf_fragment>
  if (uOpacity <= 0.002) discard;

  vec3 d = normalize(vLocalDir);
  float az = atan(d.x, -d.z); // 0 = North, +pi/2 = East

  float hFar  = farMountainRidge(az);
  float hMid  = midHillsRidge(az);
  float hNear = nearTreelineRidge(az);
  float hMax  = max(hFar, max(hMid, hNear));

  // Strictly clip above the tallest silhouette layer so sky, stars, Milky Way & Moon shine freely!
  if (d.y > hMax) discard;

  float dayF = smoothstep(-2.0, 12.0, uSunAltDeg);
  float twiF = smoothstep(-14.0, -2.0, uSunAltDeg) * (1.0 - smoothstep(0.0, 9.0, uSunAltDeg));
  float nightF = 1.0 - smoothstep(-13.0, -2.0, uSunAltDeg);

  // Directional azimuth alignment with Sun and Moon for natural backlit/frontlit mountain depth!
  vec2 dHor = normalize(vec2(d.x, d.z) + vec2(1e-5, 0.0));
  vec2 sHor = normalize(vec2(uSunDirHoriz.x, uSunDirHoriz.z) + vec2(1e-5, 0.0));
  vec2 mHor = normalize(vec2(uMoonDirHoriz.x, uMoonDirHoriz.z) + vec2(1e-5, 0.0));
  float sunAlign = max(0.0, dot(dHor, sHor));
  float moonAlign = max(0.0, dot(dHor, mHor));
  float moonLight = uMoonIllum * uMoonAbove * (1.0 - dayF * 0.8);

  // Calibrated ACES-ready colors for each landscape depth tier (visible, moody, photographic!)
  vec3 farNight  = mix(vec3(0.022, 0.034, 0.056), vec3(0.048, 0.068, 0.102), moonLight * (0.45 + 0.55 * moonAlign));
  vec3 midNight  = mix(vec3(0.014, 0.022, 0.036), vec3(0.032, 0.046, 0.068), moonLight * (0.4 + 0.6 * moonAlign));
  vec3 nearNight = mix(vec3(0.010, 0.016, 0.020), vec3(0.024, 0.035, 0.038), moonLight * (0.35 + 0.65 * moonAlign));

  vec3 farTwi  = mix(vec3(0.042, 0.046, 0.072), vec3(0.18, 0.095, 0.062), pow(sunAlign, 2.2));
  vec3 midTwi  = mix(vec3(0.024, 0.028, 0.042), vec3(0.085, 0.048, 0.036), pow(sunAlign, 2.5));
  vec3 nearTwi = vec3(0.015, 0.020, 0.024);

  vec3 farDay  = mix(vec3(0.14, 0.21, 0.30), vec3(0.24, 0.31, 0.39), 0.35 + 0.65 * sunAlign);
  vec3 midDay  = mix(vec3(0.075, 0.125, 0.145), vec3(0.13, 0.18, 0.19), 0.4 + 0.6 * sunAlign);
  vec3 nearDay = vec3(0.055, 0.095, 0.052);

  vec3 col = vec3(0.0);

  if (d.y <= hNear) {
    // Foreground meadow & valley slope with gentle organic terrain relief
    float depthBelow = max(0.0, hNear - d.y);
    vec2 gUv = vec2(az * 24.0, log(depthBelow + 0.008) * 4.8);
    float patchN = vnoise(gUv) * 0.62 + vnoise(gUv * 2.8 + 4.3) * 0.38;
    float ridgeMist = exp(-depthBelow * 65.0);

    vec3 baseNear = (nearNight * nightF + nearTwi * twiF + nearDay * dayF) * (0.78 + 0.44 * patchN);
    vec3 mistTint = (midNight * nightF + midTwi * twiF + midDay * dayF);
    col = mix(baseNear, mistTint, ridgeMist * 0.38);
  } else if (d.y <= hMid) {
    // Mid-distance mountain ridge with subtle height mist gradient
    float crest = exp(-max(0.0, hMid - d.y) * 140.0);
    float slopeN = vnoise(vec2(az * 42.0, d.y * 220.0));
    vec3 baseMid = (midNight * nightF + midTwi * twiF + midDay * dayF) * (0.86 + 0.28 * slopeN);
    vec3 rimGlow = (farNight * nightF + farTwi * twiF + farDay * dayF) * 1.15;
    col = mix(baseMid, rimGlow, crest * 0.28);
  } else {
    // Far alpine mountain range veiled in real aerial perspective mist
    float crest = exp(-max(0.0, hFar - d.y) * 160.0);
    float slopeN = vnoise(vec2(az * 64.0, d.y * 280.0));
    vec3 baseFar = (farNight * nightF + farTwi * twiF + farDay * dayF) * (0.88 + 0.24 * slopeN);
    // Subtle backlit atmospheric rim right on mountain crest toward Moon or Sun
    vec3 skyRim = mix(vec3(0.035, 0.052, 0.082), vec3(0.26, 0.14, 0.07), twiF * pow(sunAlign, 2.0));
    col = mix(baseFar, skyRim * (1.0 + moonLight * 0.8), crest * 0.35);
  }

  gl_FragColor = vec4(col, 1.0);
}
`;

/**
 * Creates a reusable 360° Photorealistic Ground Landscape + Atmospheric Sky Dome group.
 * Local coordinates follow Right-Handed Horizontal Frame: +X = East, +Y = Up/Zenith, -Z = North.
 */
export function createGroundHorizonDome({
  groundRadius = 4.2,
  skyRadius = 4.5,
} = {}) {
  const group = new THREE.Group();
  group.name = 'GroundHorizonAndAtmosphereDome';
  group.visible = false;

  const skyGeo = new THREE.SphereGeometry(skyRadius, 64, 40);
  const skyUniforms = {
    uSunDirHoriz: { value: new THREE.Vector3(0, -1, 0) },
    uSunAltDeg: { value: -30.0 },
    uMoonDirHoriz: { value: new THREE.Vector3(0, -1, 0) },
    uMoonIllum: { value: 0.0 },
    uMoonAbove: { value: 0.0 },
    uOpacity: { value: 0.0 },
  };
  const skyMat = new THREE.ShaderMaterial({
    uniforms: skyUniforms,
    vertexShader: SKY_VERT,
    fragmentShader: SKY_FRAG,
    side: THREE.BackSide,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
  });
  const skyMesh = new THREE.Mesh(skyGeo, skyMat);
  skyMesh.frustumCulled = false;
  skyMesh.renderOrder = 1;
  group.add(skyMesh);

  const groundGeo = new THREE.SphereGeometry(groundRadius, 96, 48);
  const groundUniforms = {
    uSunDirHoriz: { value: new THREE.Vector3(0, -1, 0) },
    uSunAltDeg: { value: -30.0 },
    uMoonDirHoriz: { value: new THREE.Vector3(0, -1, 0) },
    uMoonIllum: { value: 0.0 },
    uMoonAbove: { value: 0.0 },
    uOpacity: { value: 0.0 },
  };
  const groundMat = new THREE.ShaderMaterial({
    uniforms: groundUniforms,
    vertexShader: GROUND_VERT,
    fragmentShader: GROUND_FRAG,
    side: THREE.BackSide,
    transparent: false,
    depthWrite: true,
    depthTest: true,
    toneMapped: false,
  });
  const groundMesh = new THREE.Mesh(groundGeo, groundMat);
  groundMesh.frustumCulled = false;
  groundMesh.renderOrder = 2;
  group.add(groundMesh);

  function update({
    visible = false,
    sunDirHoriz = null,
    sunAltDeg = -30.0,
    moonDirHoriz = null,
    moonIllum = 0.0,
    moonAbove = 0.0,
    skyOpacity = 1.0,
    groundOpacity = 1.0,
  } = {}) {
    group.visible = Boolean(visible);
    if (!group.visible) return;
    if (sunDirHoriz) {
      skyUniforms.uSunDirHoriz.value.copy(sunDirHoriz).normalize();
      groundUniforms.uSunDirHoriz.value.copy(sunDirHoriz).normalize();
    }
    if (moonDirHoriz) {
      skyUniforms.uMoonDirHoriz.value.copy(moonDirHoriz).normalize();
      groundUniforms.uMoonDirHoriz.value.copy(moonDirHoriz).normalize();
    }
    const safeSunAlt = Number.isFinite(sunAltDeg) ? sunAltDeg : -30.0;
    const safeIllum = THREE.MathUtils.clamp(moonIllum, 0, 1);
    const safeAbove = THREE.MathUtils.clamp(moonAbove, 0, 1);

    skyUniforms.uSunAltDeg.value = safeSunAlt;
    groundUniforms.uSunAltDeg.value = safeSunAlt;
    skyUniforms.uMoonIllum.value = safeIllum;
    groundUniforms.uMoonIllum.value = safeIllum;
    skyUniforms.uMoonAbove.value = safeAbove;
    groundUniforms.uMoonAbove.value = safeAbove;
    skyUniforms.uOpacity.value = THREE.MathUtils.clamp(skyOpacity, 0, 1);
    groundUniforms.uOpacity.value = THREE.MathUtils.clamp(groundOpacity, 0, 1);
  }

  return {
    group,
    skyMesh,
    groundMesh,
    update,
    dispose: () => {
      skyGeo.dispose();
      skyMat.dispose();
      groundGeo.dispose();
      groundMat.dispose();
    },
  };
}
