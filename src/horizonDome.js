import * as THREE from 'three';

/**
 * TRUE NATIVE 16K (16384x8192 — ZERO DOWNSCALING!) Photorealistic Erzurum Observatory
 * 360° Environment (39.880030° N, 41.279779° E, 2040 m) & Physically-Based Sky Dome.
 *
 * Architecture:
 *  - Source: Cloudless 16384x8192 raw Erzurum panorama (`sv360-Hlcz2pCIRiEiELdrCCPoMQ`)
 *    sliced 1:1 with ZERO downscaling into FOUR 4096x4096 RGBA 90° spherical quadrants
 *    (`erzurum_16k_q0..q3.webp`, covering +14.0625° down to -75.9375°) + seamless nadir
 *    asphalt cap (`erzurum_16k_nadir.webp`, -75.9375° to -90°).
 *  - Every quadrant uses native smooth SphereGeometry UVs with hardware mipmaps + 16x
 *    anisotropy -> zero North-seam artifact, butter-smooth wide sky, and true 16K optical
 *    sharpness even when zoomed in 5x–15x with the telescope!
 *  - Matching 1:1 16K Night Lighting Maps (`erzurum_lights_q0..q3.webp`, 4096x4096 RGBA):
 *      * RGB = direct emissive light: exact 16K glass panes segmented behind real white PVC
 *              window frames + real streetlamp heads + bus depot LED floodlight/doorway +
 *              subtle distant Erzurum valley pinpoints
 *      * A   = physical downward streetlamp & floodlight bounce pools multiplied directly
 *              against real 16K asphalt road, bus, and wall albedos!
 *  - Exact Inverse-ACESFilmic(0.62) Calibration:
 *      * Daytime sky matches the EXACT measured Erzurum 2040m azure sky gradient from the
 *        user's own cloudless reference photograph (`sv360-Hlcz2pCIRiEiELdrCCPoMQ`).
 *      * Daytime ground passes through exact analytic inverse-ACES(0.62) so the landscape
 *        renders with 100% authentic original colors, contrast & vibrance (zero grey wash!).
 *      * Night unlit terrain stays strictly DARKER than the night sky silhouette; ONLY real
 *        streetlamp road pools & exact real lit window panes stand out warmly in the dark!
 *  - Also loads `/erzurum_horizon_profile.json` (360° real roof/mountain elevation profile)
 *    so the Main-Space-style Sun lens flare physically eclipses behind real roofs & peaks!
 */

const TILE_VER = 'v4';
const QUAD_PANO_URLS = [
  `/erzurum_16k_q0.webp?${TILE_VER}`,
  `/erzurum_16k_q1.webp?${TILE_VER}`,
  `/erzurum_16k_q2.webp?${TILE_VER}`,
  `/erzurum_16k_q3.webp?${TILE_VER}`,
];
const QUAD_LIGHT_URLS = [
  `/erzurum_lights_q0.webp?${TILE_VER}`,
  `/erzurum_lights_q1.webp?${TILE_VER}`,
  `/erzurum_lights_q2.webp?${TILE_VER}`,
  `/erzurum_lights_q3.webp?${TILE_VER}`,
];
const NADIR_URL = `/erzurum_16k_nadir.webp?${TILE_VER}`;
const HORIZON_PROFILE_URL = `/erzurum_horizon_profile.json?${TILE_VER}`;

// Exact 16K vertical slice angles matching scripts/build_erzurum_16k.py (Y_TOP=3456, BAND_H=4096, H16=8192)
const THETA_START_BAND = (3456 / 8192) * Math.PI;      // +14.0625° elevation
const THETA_LEN_BAND   = (4096 / 8192) * Math.PI;      // spans 90° down to -75.9375°
const THETA_START_NADIR = (7552 / 8192) * Math.PI;     // -75.9375°
const THETA_LEN_NADIR   = (640 / 8192) * Math.PI;      // spans 14.0625° down to -90°

let shared16k = null;
let horizonProfile360 = null;
let horizonProfileLoading = false;

function ensureHorizonProfileLoaded() {
  if (horizonProfile360 || horizonProfileLoading) return;
  horizonProfileLoading = true;
  fetch(HORIZON_PROFILE_URL)
    .then((r) => (r.ok ? r.json() : null))
    .then((arr) => {
      if (Array.isArray(arr) && arr.length === 360) {
        horizonProfile360 = arr;
      }
    })
    .catch(() => {});
}

/**
 * Returns the exact real Erzurum terrain/building horizon elevation (in degrees)
 * at true geographic azimuth `azDeg` (0°=N, 90°=E, 180°=S, 270°=W).
 */
export function getErzurumHorizonElevDeg(azDeg) {
  ensureHorizonProfileLoaded();
  if (!horizonProfile360) return 2.5;
  const wrapped = ((azDeg % 360) + 360) % 360;
  const i0 = Math.floor(wrapped) % 360;
  const i1 = (i0 + 1) % 360;
  const frac = wrapped - Math.floor(wrapped);
  return horizonProfile360[i0] * (1 - frac) + horizonProfile360[i1] * frac;
}

function makePlaceholderTex(r, g, b, a) {
  const data = new Uint8Array([r, g, b, a]);
  const tex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function getShared16KAssets(maxAnisotropy = 16) {
  ensureHorizonProfileLoaded();
  if (shared16k) {
    if (maxAnisotropy > shared16k.aniso) {
      shared16k.aniso = maxAnisotropy;
      for (const tex of shared16k.panoTex) {
        if (tex && tex.isTexture) {
          tex.anisotropy = maxAnisotropy;
          tex.needsUpdate = true;
        }
      }
    }
    return shared16k;
  }

  const aniso = Math.max(1, maxAnisotropy);
  const state = {
    aniso,
    panoTex: [0, 1, 2, 3].map(() => makePlaceholderTex(0, 0, 0, 0)),
    lightTex: [0, 1, 2, 3].map(() => makePlaceholderTex(0, 0, 0, 0)),
    nadirTex: makePlaceholderTex(20, 20, 20, 255),
    panoReady: [false, false, false, false],
    lightReady: [false, false, false, false],
    nadirReady: false,
    listeners: new Set(),
  };

  const notify = () => {
    for (const cb of state.listeners) cb(state);
  };

  const loader = new THREE.TextureLoader();

  for (let q = 0; q < 4; q++) {
    loader.load(QUAD_PANO_URLS[q], (tex) => {
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.wrapS = THREE.ClampToEdgeWrapping;
      tex.wrapT = THREE.ClampToEdgeWrapping;
      tex.generateMipmaps = true;
      tex.minFilter = THREE.LinearMipmapLinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.anisotropy = state.aniso;
      tex.needsUpdate = true;
      state.panoTex[q] = tex;
      state.panoReady[q] = true;
      notify();
    });

    loader.load(QUAD_LIGHT_URLS[q], (tex) => {
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.wrapS = THREE.ClampToEdgeWrapping;
      tex.wrapT = THREE.ClampToEdgeWrapping;
      tex.generateMipmaps = true;
      tex.minFilter = THREE.LinearMipmapLinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.anisotropy = Math.min(8, state.aniso);
      tex.needsUpdate = true;
      state.lightTex[q] = tex;
      state.lightReady[q] = true;
      notify();
    });
  }

  loader.load(NADIR_URL, (tex) => {
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.anisotropy = state.aniso;
    tex.needsUpdate = true;
    state.nadirTex = tex;
    state.nadirReady = true;
    notify();
  });

  shared16k = state;
  return state;
}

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

uniform vec3 uSunDirHoriz;     // unit Sun direction in local horizontal frame (+X=E, +Y=Up, -Z=N)
uniform float uSunAltDeg;      // real Sun altitude in degrees
uniform vec3 uMoonDirHoriz;    // unit Moon direction in local horizontal frame
uniform float uMoonIllum;      // 0..1 lunar phase illumination
uniform float uMoonAbove;      // smooth 0..1 when Moon is near/above horizon
uniform float uLunarGlowScale; // 1.0 at 1x wide sky -> 0.0 in telescope eyepiece (>= 8x)
uniform float uOpacity;        // 0 in Space Mode, 1 in Ground Mode

varying vec3 vLocalDir;

void main() {
  #include <logdepthbuf_fragment>
  if (uOpacity <= 0.002) discard;

  vec3 d = normalize(vLocalDir);
  float alt = d.y;
  if (alt < -0.06) discard;

  float altPos = max(0.0, alt);
  float oneMinusAlt = max(0.0001, 1.0 - altPos);
  float horizonBand = pow(oneMinusAlt, 6.2);
  float lowMist = pow(oneMinusAlt, 15.0);

  // Smooth 5-regime solar elevation envelopes
  float dayF      = smoothstep(-1.5, 11.0, uSunAltDeg);
  float goldenF   = smoothstep(-3.0, 1.5, uSunAltDeg) * (1.0 - smoothstep(4.5, 14.0, uSunAltDeg));
  float twiF      = smoothstep(-15.0, -3.5, uSunAltDeg) * (1.0 - smoothstep(-1.5, 7.0, uSunAltDeg));
  float astroTwi  = smoothstep(-18.5, -10.0, uSunAltDeg) * (1.0 - smoothstep(-6.0, 1.5, uSunAltDeg));
  float nightF    = 1.0 - smoothstep(-13.5, -2.5, uSunAltDeg);

  // Sun directional scattering
  vec3 sunDir = normalize(uSunDirHoriz);
  float cosSun = max(0.0001, dot(d, sunDir));
  vec2 dHor = normalize(vec2(d.x, d.z) + vec2(1e-5, 0.0));
  vec2 sHor = normalize(vec2(sunDir.x, sunDir.z) + vec2(1e-5, 0.0));
  float azMatchSun = max(0.0001, dot(dHor, sHor));

  // Subtle realistic Erzurum city airglow dome strictly toward NNW city valley
  vec2 cityDir = normalize(vec2(-0.18, -0.98));
  float cityAlign = pow(max(0.0001, dot(dHor, cityDir)), 2.0);

  // Moon directional subtle aura (strictly gated by uLunarGlowScale -> zero fog in telescope eyepiece!)
  vec3 moonDir = normalize(uMoonDirHoriz);
  float cosMoon = max(0.0001, dot(d, moonDir));
  float moonSkyFactor = uMoonIllum * uMoonIllum * uMoonAbove * (1.0 - dayF * 0.88) * uLunarGlowScale;

  // 1. Real Astronomical Night Sky (ALWAYS naturally brighter than unlit mountains/fields below it!)
  //    Calibrated cleanly above ACESFilmic(0.62)'s dark toe so midnight navy sky stays crisp & starry!
  float moonSkyLift = uMoonIllum * uMoonAbove * (1.0 - dayF) * 0.0065;
  vec3 nightZenith  = vec3(0.0024, 0.0040, 0.0086) + vec3(0.0014, 0.0022, 0.0042) * uMoonIllum * uMoonAbove;
  vec3 nightHorizon = vec3(0.0115, 0.0172, 0.0310) + vec3(moonSkyLift * 1.1, moonSkyLift * 1.5, moonSkyLift * 2.2);
  vec3 nightAirglow = vec3(0.0052, 0.0082, 0.0145) * lowMist;
  vec3 cityGlow     = vec3(0.016, 0.0105, 0.0056) * cityAlign * lowMist * (0.45 + 0.55 * uLunarGlowScale);
  vec3 nightCol     = (mix(nightZenith, nightHorizon, horizonBand) + nightAirglow + cityGlow) * nightF;

  // 1b. Tight silver lunar aura ONLY at 1x-5x naked eye
  float moonInnerAura = pow(cosMoon, 850.0) * 0.065;
  float moonSoftHalo  = pow(cosMoon, 110.0) * 0.016;
  float moonLowWarm   = smoothstep(0.24, 0.02, max(0.0, moonDir.y));
  vec3 moonGlowTint   = mix(vec3(0.80, 0.88, 1.00), vec3(1.00, 0.88, 0.70), moonLowWarm * 0.55);
  vec3 lunarAureole   = moonGlowTint * (moonInnerAura + moonSoftHalo) * moonSkyFactor;

  // 2. Authentic Blue-Hour & Twilight Arch (cobalt zenith -> Belt of Venus -> warm sunset horizon!)
  vec3 twiZenith  = vec3(0.022, 0.052, 0.165);
  vec3 twiAntiHor = vec3(0.115, 0.125, 0.225);
  vec3 twiSunGlow = vec3(0.75, 0.28, 0.09) * pow(azMatchSun, 2.2) * pow(oneMinusAlt, 4.4);
  vec3 twiAmber   = vec3(1.25, 0.50, 0.14) * pow(azMatchSun, 5.5) * lowMist;
  vec3 twiCol     = (mix(twiZenith, twiAntiHor, horizonBand) + twiSunGlow + twiAmber) * (twiF * 0.92 + astroTwi * 0.28);

  // 2b. Golden Hour warm directional scatter
  vec3 goldHorizon = vec3(0.88, 0.48, 0.18) * pow(azMatchSun, 2.3) * pow(oneMinusAlt, 3.6);
  vec3 goldMie     = vec3(1.35, 0.88, 0.42) * pow(cosSun, 9.0) * 0.65;
  vec3 goldCol     = (goldHorizon + goldMie) * goldenF;

  // 3. EXACT Reference Erzurum 2040m Clear Daytime Sky (Newton-solved inverse-ACES 0.62 from RAW3!)
  //    Reproduces sRGB(176,206,236) horizon -> sRGB(132,174,232) mid -> sRGB(104,143,205) zenith!
  vec3 dayHorizon = vec3(0.4206, 0.9551, 2.3740);
  vec3 dayMid     = vec3(0.2024, 0.5469, 1.9658);
  vec3 dayZenith  = vec3(0.1750, 0.3550, 0.9900);
  float tLowToMid  = smoothstep(0.03, 0.32, altPos);
  float tMidToTop  = smoothstep(0.28, 0.82, altPos);
  vec3 dayGrad = mix(mix(dayHorizon, dayMid, tLowToMid), dayZenith, tMidToTop);
  // Crisp physical Mie solar forward scattering halo around the daytime Sun
  vec3 daySunMie = vec3(1.85, 1.72, 1.45) * pow(cosSun, 14.0) * 0.72
                 + vec3(0.55, 0.62, 0.72) * pow(cosSun, 3.0) * 0.22;
  vec3 dayCol = (dayGrad + daySunMie) * dayF;

  float horizMask = smoothstep(-0.025, 0.012, alt);
  vec3 col = (nightCol + lunarAureole + twiCol + goldCol + dayCol) * horizMask * uOpacity;

  gl_FragColor = vec4(col, 1.0);
}
`;

const QUAD_VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>

varying vec3 vLocalDir;
varying vec2 vUv;

void main() {
  vLocalDir = normalize(position);
  vUv = uv;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * viewMatrix * wp;
  #include <logdepthbuf_vertex>
}
`;

const QUAD_FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>

uniform sampler2D uPanoTex;
uniform sampler2D uLightsTex;
uniform float uHasPano;
uniform float uHasLights;
uniform float uIsNadir;
uniform vec3 uSunDirHoriz;
uniform float uSunAltDeg;
uniform vec3 uMoonDirHoriz;
uniform float uMoonIllum;
uniform float uMoonAbove;
uniform float uOpacity;

varying vec3 vLocalDir;
varying vec2 vUv;

// Exact analytic inverse of Three.js ACESFilmicToneMapping(exposure = 0.62):
// Ensures the daytime Erzurum photograph reproduces its EXACT original natural color,
// brightness & contrast on screen (zero ACES highlight crushing or muted grey wash!).
vec3 invertThreeAces062(vec3 targetLin) {
  const mat3 INV_ACES_OUT = mat3(
    vec3(0.643036, 0.311185, 0.045779),
    vec3(0.059269, 0.931438, 0.009293),
    vec3(0.005962, 0.063928, 0.930110)
  );
  const mat3 INV_ACES_IN = mat3(
    vec3( 1.764742, -0.675776, -0.088966),
    vec3(-0.147027,  1.160251, -0.013224),
    vec3(-0.036335, -0.162436,  1.198771)
  );

  // Clamp softly below 0.955 so near-white roofs stay crisp & never divide by zero
  vec3 y = clamp(INV_ACES_OUT * clamp(targetLin, vec3(0.0), vec3(0.955)), vec3(0.0001), vec3(0.955));
  vec3 A = max(vec3(0.02), vec3(1.0) - 0.983729 * y);
  vec3 B = vec3(0.0245786) - 0.4329510 * y;
  vec3 C = vec3(-0.000090537) - 0.238081 * y;
  vec3 disc = max(vec3(0.0), B * B - 4.0 * A * C);
  vec3 x = (-B + sqrt(disc)) / (2.0 * A);
  vec3 lin = max(vec3(0.0), INV_ACES_IN * x);
  return lin * (0.6 / 0.62);
}

void main() {
  #include <logdepthbuf_fragment>
  if (uOpacity <= 0.002) discard;

  vec3 d = normalize(vLocalDir);
  if (uHasPano < 0.5) discard;

  // BackSide SphereGeometry UV flips horizontally relative to outward compass azimuth -> 1.0 - vUv.x!
  // Clamp half-texel inside [0.5/4096, 1 - 0.5/4096] for 100% invisible quadrant seams!
  vec2 uvTex = vec2(1.0 - vUv.x, vUv.y);
  if (uIsNadir < 0.5) {
    uvTex = clamp(uvTex, vec2(0.000122), vec2(0.999878));
  }

  vec4 pano = texture2D(uPanoTex, uvTex);
  float alpha = uIsNadir > 0.5 ? 1.0 : pano.a;
  if (alpha < 0.04) discard;

  vec3 albedo = pano.rgb;

  // Smooth 5-phase solar elevation envelopes
  float dayF     = smoothstep(1.0, 12.5, uSunAltDeg);
  float goldenF  = smoothstep(-3.0, 2.0, uSunAltDeg) * (1.0 - smoothstep(4.5, 14.0, uSunAltDeg));
  float twiF     = smoothstep(-13.5, -3.5, uSunAltDeg) * (1.0 - smoothstep(-1.0, 6.5, uSunAltDeg));
  float nightF   = 1.0 - smoothstep(-12.5, -2.0, uSunAltDeg);

  // Directional Sun & Moon alignment in horizontal plane
  vec2 dHor = normalize(vec2(d.x, d.z) + vec2(1e-5, 0.0));
  vec2 sHor = normalize(vec2(uSunDirHoriz.x, uSunDirHoriz.z) + vec2(1e-5, 0.0));
  vec2 mHor = normalize(vec2(uMoonDirHoriz.x, uMoonDirHoriz.z) + vec2(1e-5, 0.0));
  float sunPos    = 0.5 + 0.5 * dot(dHor, sHor);
  float sunPosSafe = max(0.0001, sunPos);
  float moonPos   = 0.5 + 0.5 * dot(dHor, mHor);
  float moonLight = uMoonIllum * uMoonAbove * (1.0 - dayF * 0.88);

  float elev = asin(clamp(d.y, -1.0, 1.0));
  float horizonProx = smoothstep(-0.16, 0.03, elev);

  // Gentle scotopic desaturation strictly at twilight & night (human rod vision!)
  float luma = dot(albedo, vec3(0.2126, 0.7152, 0.0722));
  vec3 nightAlbedo = mix(vec3(luma), albedo, 0.52);
  vec3 twiAlbedo   = mix(vec3(luma), albedo, 0.82);

  // -------------------------------------------------------------------------
  // 1. MIDDAY: 100% Authentic Original Photo Colors via Exact Inverse-ACES(0.62)!
  //    Zero washed-out grey haze; subtle solar elevation brightness scaling!
  // -------------------------------------------------------------------------
  float sunHighScale = 0.88 + 0.14 * smoothstep(12.0, 48.0, uSunAltDeg);
  vec3 dayPhotoExact = invertThreeAces062(albedo * sunHighScale);
  // Subtle directional Sun warmth (keeps natural photograph colors 100% intact!)
  vec3 dayLit = dayPhotoExact * (0.94 + 0.12 * sunPos);

  // -------------------------------------------------------------------------
  // 2. GOLDEN HOUR / SUNRISE & SUNSET: Warm golden amber sun side vs cool slate shadow side
  // -------------------------------------------------------------------------
  vec3 goldSunSide    = vec3(1.42, 0.86, 0.44);
  vec3 goldShadowSide = vec3(0.34, 0.42, 0.68);
  vec3 goldTint = mix(goldShadowSide, goldSunSide, smoothstep(0.12, 0.88, sunPos));
  vec3 goldLit = invertThreeAces062(albedo * 0.78) * goldTint * (0.58 + 0.34 * sunPos);
  vec3 goldHaze = mix(vec3(0.14, 0.18, 0.32), vec3(0.85, 0.42, 0.14), pow(sunPosSafe, 2.2));
  goldLit = mix(goldLit, goldHaze, horizonProx * 0.16);

  // -------------------------------------------------------------------------
  // 3. CIVIL & NAUTICAL TWILIGHT / BLUE HOUR: Deep cobalt indigo + fading sunset rim
  // -------------------------------------------------------------------------
  vec3 twiBaseTint = mix(vec3(0.068, 0.105, 0.205), vec3(0.20, 0.13, 0.11), pow(sunPosSafe, 3.0));
  vec3 twiLit = twiAlbedo * twiBaseTint;
  vec3 twiHaze = mix(vec3(0.030, 0.046, 0.095), vec3(0.26, 0.11, 0.055), pow(sunPosSafe, 3.2));
  twiLit = mix(twiLit, twiHaze, horizonProx * 0.16);

  // -------------------------------------------------------------------------
  // 4 & 5. REALISTIC NIGHT (UNLIT TERRAIN STRICTLY DARKER THAN NIGHT SKY!)
  //    - Unlit hills/fields/asphalt sit in genuine deep dark silhouette (0.0024..0.0048)
  //      strictly darker than the midnight sky (0.0082..0.0235) behind them!
  //    - Full Moon gently illuminates terrain with cool silver moonlight (0.008..0.015),
  //      still naturally darker than the moonlit sky!
  // -------------------------------------------------------------------------
  vec3 starlightTint = vec3(0.0034, 0.0046, 0.0074);
  vec3 moonlightTint = vec3(0.0115, 0.0158, 0.0245) * (0.72 + 0.56 * moonPos);
  vec3 nightLit = nightAlbedo * (starlightTint + moonlightTint * moonLight);

  // Smooth energy-conserving blend across all 5 solar phases
  float wSum = max(0.0001, dayF + goldenF + twiF + nightF);
  vec3 litCol = (dayLit * dayF + goldLit * goldenF + twiLit * twiF + nightLit * nightF) / wSum;

  // -------------------------------------------------------------------------
  // 1:1 16K REAL STREETLAMP ROAD POOLS & PIXEL-EXACT GLASS WINDOW LIGHTS!
  //   - Lights turn on naturally from late sunset through Blue Hour into full night
  //   - Strictly 0.0 in daylight!
  // -------------------------------------------------------------------------
  if (uHasLights > 0.5 && uIsNadir < 0.5) {
    float lightsOn = smoothstep(1.2, -6.5, uSunAltDeg);
    if (lightsOn > 0.004) {
      vec4 lgt = texture2D(uLightsTex, uvTex);
      // A channel = physical downward streetlamp & depot floodlight bounce on real 16K asphalt/walls!
      // Multiplied by real albedo so every stone, yellow stripe & bus catches genuine warm streetlamp light!
      float roadPool = lgt.a;
      vec3 poolBounce = albedo * vec3(1.00, 0.72, 0.36) * (roadPool * lightsOn * 0.30);
      // RGB channels = direct emissive (exact 16K glass panes behind crisp PVC mullions + streetlamp heads!)
      vec3 directEm = lgt.rgb * (lightsOn * 1.48);
      litCol += poolBounce + directEm;
    }
  }

  gl_FragColor = vec4(litCol, alpha * uOpacity);
}
`;

/**
 * Creates a reusable TRUE 16K (4x 4096x4096 quadrants + nadir cap) Erzurum Observatory
 * Landscape + Physically-Based Rayleigh/Mie Atmospheric Sky Dome group.
 * Local coordinates follow Right-Handed Horizontal Frame: +X = East, +Y = Up/Zenith, -Z = North.
 */
export function createGroundHorizonDome({
  groundRadius = 4.2,
  skyRadius = 4.5,
  maxAnisotropy = 16,
} = {}) {
  const group = new THREE.Group();
  group.name = 'GroundHorizonAndAtmosphereDome';
  group.visible = false;

  const assets = getShared16KAssets(maxAnisotropy);

  // 1. Atmospheric Sky Dome (renderOrder = 1, AdditiveBlending, depthWrite = false)
  const skyGeo = new THREE.SphereGeometry(skyRadius, 64, 40);
  const skyUniforms = {
    uSunDirHoriz: { value: new THREE.Vector3(0, -1, 0) },
    uSunAltDeg: { value: -30.0 },
    uMoonDirHoriz: { value: new THREE.Vector3(0, -1, 0) },
    uMoonIllum: { value: 0.0 },
    uMoonAbove: { value: 0.0 },
    uLunarGlowScale: { value: 0.0 },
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

  // 2. FOUR 1:1 16K (4096x4096) Quadrant Meshes (+14.0625° down to -75.9375°) + Nadir Cap (-75.9375°..-90°)
  const sharedEnvUniforms = {
    uSunDirHoriz: { value: new THREE.Vector3(0, -1, 0) },
    uSunAltDeg: { value: -30.0 },
    uMoonDirHoriz: { value: new THREE.Vector3(0, -1, 0) },
    uMoonIllum: { value: 0.0 },
    uMoonAbove: { value: 0.0 },
    uOpacity: { value: 0.0 },
  };

  const quadMaterials = [];
  const quadMeshes = [];
  const quadGeos = [];

  for (let q = 0; q < 4; q++) {
    // BackSide SphereGeometry maps increasing phi counter-clockwise (N -> W -> S -> E);
    // starting at -PI/2 - (q+1)*PI/2 with u_tex = 1 - vUv.x aligns q0..q3 to exact N->E->S->W!
    const phiStart = -Math.PI * 0.5 - (q + 1) * (Math.PI * 0.5);
    const geo = new THREE.SphereGeometry(
      groundRadius,
      48,
      48,
      phiStart,
      Math.PI * 0.5,
      THETA_START_BAND,
      THETA_LEN_BAND
    );
    const uniforms = {
      ...sharedEnvUniforms,
      uPanoTex: { value: assets.panoTex[q] },
      uLightsTex: { value: assets.lightTex[q] },
      uHasPano: { value: assets.panoReady[q] ? 1.0 : 0.0 },
      uHasLights: { value: assets.lightReady[q] ? 1.0 : 0.0 },
      uIsNadir: { value: 0.0 },
    };
    const mat = new THREE.ShaderMaterial({
      uniforms,
      vertexShader: QUAD_VERT,
      fragmentShader: QUAD_FRAG,
      side: THREE.BackSide,
      transparent: true,
      depthWrite: true,
      depthTest: true,
      blending: THREE.NormalBlending,
      toneMapped: false,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    mesh.renderOrder = 2;
    group.add(mesh);
    quadGeos.push(geo);
    quadMaterials.push(mat);
    quadMeshes.push(mesh);
  }

  // Seamless Nadir Asphalt Cap (-75.9375° to -90°)
  const nadirGeo = new THREE.SphereGeometry(
    groundRadius,
    64,
    12,
    -Math.PI * 2.5,
    Math.PI * 2.0,
    THETA_START_NADIR,
    THETA_LEN_NADIR
  );
  const nadirUniforms = {
    ...sharedEnvUniforms,
    uPanoTex: { value: assets.nadirTex },
    uLightsTex: { value: assets.lightTex[0] },
    uHasPano: { value: assets.nadirReady ? 1.0 : 0.0 },
    uHasLights: { value: 0.0 },
    uIsNadir: { value: 1.0 },
  };
  const nadirMat = new THREE.ShaderMaterial({
    uniforms: nadirUniforms,
    vertexShader: QUAD_VERT,
    fragmentShader: QUAD_FRAG,
    side: THREE.BackSide,
    transparent: false,
    depthWrite: true,
    depthTest: true,
    toneMapped: false,
  });
  const nadirMesh = new THREE.Mesh(nadirGeo, nadirMat);
  nadirMesh.frustumCulled = false;
  nadirMesh.renderOrder = 2;
  group.add(nadirMesh);

  const onAssetsUpdate = (st) => {
    for (let q = 0; q < 4; q++) {
      const u = quadMaterials[q].uniforms;
      u.uPanoTex.value = st.panoTex[q];
      u.uLightsTex.value = st.lightTex[q];
      u.uHasPano.value = st.panoReady[q] ? 1.0 : 0.0;
      u.uHasLights.value = st.lightReady[q] ? 1.0 : 0.0;
    }
    nadirUniforms.uPanoTex.value = st.nadirTex;
    nadirUniforms.uHasPano.value = st.nadirReady ? 1.0 : 0.0;
  };
  assets.listeners.add(onAssetsUpdate);

  function update({
    visible = false,
    sunDirHoriz = null,
    sunAltDeg = -30.0,
    moonDirHoriz = null,
    moonIllum = 0.0,
    moonAbove = 0.0,
    lunarGlowScale = 0.0,
    skyOpacity = 1.0,
    groundOpacity = 1.0,
  } = {}) {
    group.visible = Boolean(visible);
    if (!group.visible) return;
    if (sunDirHoriz) {
      skyUniforms.uSunDirHoriz.value.copy(sunDirHoriz).normalize();
      sharedEnvUniforms.uSunDirHoriz.value.copy(sunDirHoriz).normalize();
    }
    if (moonDirHoriz) {
      skyUniforms.uMoonDirHoriz.value.copy(moonDirHoriz).normalize();
      sharedEnvUniforms.uMoonDirHoriz.value.copy(moonDirHoriz).normalize();
    }
    const safeSunAlt = Number.isFinite(sunAltDeg) ? sunAltDeg : -30.0;
    const safeIllum = THREE.MathUtils.clamp(moonIllum, 0, 1);
    const safeAbove = THREE.MathUtils.clamp(moonAbove, 0, 1);

    skyUniforms.uSunAltDeg.value = safeSunAlt;
    sharedEnvUniforms.uSunAltDeg.value = safeSunAlt;
    skyUniforms.uMoonIllum.value = safeIllum;
    sharedEnvUniforms.uMoonIllum.value = safeIllum;
    skyUniforms.uMoonAbove.value = safeAbove;
    sharedEnvUniforms.uMoonAbove.value = safeAbove;
    skyUniforms.uLunarGlowScale.value = THREE.MathUtils.clamp(lunarGlowScale, 0, 1);
    skyUniforms.uOpacity.value = THREE.MathUtils.clamp(skyOpacity, 0, 1);
    sharedEnvUniforms.uOpacity.value = THREE.MathUtils.clamp(groundOpacity, 0, 1);
  }

  return {
    group,
    skyMesh,
    groundMesh: quadMeshes[0],
    update,
    dispose: () => {
      assets.listeners.delete(onAssetsUpdate);
      skyGeo.dispose();
      skyMat.dispose();
      quadGeos.forEach((g) => g.dispose());
      quadMaterials.forEach((m) => m.dispose());
      nadirGeo.dispose();
      nadirMat.dispose();
    },
  };
}
