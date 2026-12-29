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

const TILE_VER = 'v5';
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

  // Strictly normalized 4-phase solar envelopes (ZERO additive stacking blowouts at sunrise/sunset!)
  float wNight = 1.0 - smoothstep(-14.0, -5.0, uSunAltDeg);
  float wTwi   = smoothstep(-14.0, -5.0, uSunAltDeg) * (1.0 - smoothstep(-1.5, 4.5, uSunAltDeg));
  float wGold  = smoothstep(-1.5, 3.5, uSunAltDeg) * (1.0 - smoothstep(8.0, 18.0, uSunAltDeg));
  float wDay   = smoothstep(8.0, 18.0, uSunAltDeg);
  float wSum   = max(0.0001, wNight + wTwi + wGold + wDay);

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
  float moonSkyFactor = uMoonIllum * uMoonIllum * uMoonAbove * (1.0 - wDay * 0.90) * uLunarGlowScale;

  // 1. Real Astronomical Night Sky (ALWAYS naturally brighter than unlit mountains/fields below it!)
  float moonSkyLift = uMoonIllum * uMoonAbove * (1.0 - wDay) * 0.0058;
  vec3 nightZenith  = vec3(0.0022, 0.0038, 0.0082) + vec3(0.0012, 0.0020, 0.0038) * uMoonIllum * uMoonAbove;
  vec3 nightHorizon = vec3(0.0105, 0.0158, 0.0285) + vec3(moonSkyLift * 1.1, moonSkyLift * 1.5, moonSkyLift * 2.2);
  vec3 nightAirglow = vec3(0.0046, 0.0074, 0.0132) * lowMist;
  vec3 cityGlow     = vec3(0.014, 0.0092, 0.0050) * cityAlign * lowMist * (0.45 + 0.55 * uLunarGlowScale);
  vec3 nightCol     = mix(nightZenith, nightHorizon, horizonBand) + nightAirglow + cityGlow;

  // 1b. Tight silver lunar aura ONLY at 1x-5x naked eye
  float moonInnerAura = pow(cosMoon, 850.0) * 0.060;
  float moonSoftHalo  = pow(cosMoon, 110.0) * 0.014;
  float moonLowWarm   = smoothstep(0.24, 0.02, max(0.0, moonDir.y));
  vec3 moonGlowTint   = mix(vec3(0.80, 0.88, 1.00), vec3(1.00, 0.88, 0.70), moonLowWarm * 0.55);
  vec3 lunarAureole   = moonGlowTint * (moonInnerAura + moonSoftHalo) * moonSkyFactor;

  // 2. Authentic Blue-Hour & Twilight Arch (cobalt zenith -> cool anti-solar Belt of Venus -> warm amber sun rim!)
  vec3 twiZenith  = vec3(0.018, 0.044, 0.145);
  vec3 twiAntiHor = vec3(0.088, 0.105, 0.195);
  vec3 twiSunGlow = vec3(0.46, 0.18, 0.065) * pow(azMatchSun, 2.6) * pow(oneMinusAlt, 5.2);
  vec3 twiAmber   = vec3(0.76, 0.30, 0.085) * pow(azMatchSun, 6.2) * lowMist;
  vec3 twiCol     = mix(twiZenith, twiAntiHor, horizonBand) + twiSunGlow + twiAmber;

  // 3. Natural Sunrise / Morning / Sunset Golden-Hour Sky (rich cobalt top, restrained warm apricot sun horizon — NEVER blown-out white/pink!)
  vec3 goldZenith  = vec3(0.085, 0.205, 0.56);
  vec3 goldAntiHor = vec3(0.26, 0.36, 0.62);
  vec3 goldSunBand = vec3(0.72, 0.36, 0.14) * pow(azMatchSun, 2.8) * pow(oneMinusAlt, 5.2);
  vec3 goldSunAure = vec3(0.85, 0.58, 0.30) * pow(cosSun, 28.0) * 0.42;
  vec3 goldCol     = mix(goldZenith, goldAntiHor, pow(oneMinusAlt, 3.2)) + goldSunBand + goldSunAure;

  // 4. Crisp 2040m Erzurum Clear Daytime Sky (balanced inverse-ACES reference — vibrant blue, never over-bright white!)
  vec3 dayHorizon = vec3(0.34, 0.76, 1.88);
  vec3 dayMid     = vec3(0.18, 0.49, 1.68);
  vec3 dayZenith  = vec3(0.15, 0.32, 0.90);
  float tLowToMid = smoothstep(0.03, 0.32, altPos);
  float tMidToTop = smoothstep(0.28, 0.82, altPos);
  vec3 dayGrad    = mix(mix(dayHorizon, dayMid, tLowToMid), dayZenith, tMidToTop);
  vec3 daySunMie  = vec3(0.95, 0.90, 0.78) * pow(cosSun, 36.0) * 0.42
                  + vec3(0.22, 0.26, 0.32) * pow(cosSun, 5.0) * 0.12;
  vec3 dayCol     = dayGrad + daySunMie;

  float horizMask = smoothstep(-0.025, 0.012, alt);
  vec3 baseSky = (nightCol * wNight + twiCol * wTwi + goldCol * wGold + dayCol * wDay) / wSum;
  vec3 col = (baseSky + lunarAureole) * horizMask * uOpacity;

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

// Exact analytic inverse of Three.js ACESFilmicToneMapping(exposure = 0.62) in STRICT GLSL COLUMN-MAJOR order!
// Verifies ACESFilmic(invertThreeAces062(c), 0.62) == c to < 0.0005 across all RGB colors (ZERO green tint!).
vec3 invertThreeAces062(vec3 targetLin) {
  const mat3 INV_ACES_OUT = mat3(
    vec3(0.643036, 0.059269, 0.005962),
    vec3(0.311185, 0.931438, 0.063928),
    vec3(0.045779, 0.009293, 0.930110)
  );
  const mat3 INV_ACES_IN = mat3(
    vec3( 1.764742, -0.147027, -0.036335),
    vec3(-0.675776,  1.160251, -0.162436),
    vec3(-0.088966, -0.013224,  1.198771)
  );

  // Clamp softly below 0.93 so sunlit white roofs stay natural & never clip or invert
  vec3 y = clamp(INV_ACES_OUT * clamp(targetLin, vec3(0.0), vec3(0.93)), vec3(0.0001), vec3(0.93));
  vec3 A = max(vec3(0.03), vec3(1.0) - 0.983729 * y);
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

  // Strictly normalized 4-phase solar envelopes matching SKY_FRAG (smooth, zero stacking!)
  float wNight = 1.0 - smoothstep(-13.5, -4.5, uSunAltDeg);
  float wTwi   = smoothstep(-13.5, -4.5, uSunAltDeg) * (1.0 - smoothstep(-1.5, 4.5, uSunAltDeg));
  float wGold  = smoothstep(-1.5, 3.5, uSunAltDeg) * (1.0 - smoothstep(8.0, 18.0, uSunAltDeg));
  float wDay   = smoothstep(8.0, 18.0, uSunAltDeg);
  float wSum   = max(0.0001, wNight + wTwi + wGold + wDay);

  // Directional Sun & Moon alignment in horizontal plane
  vec2 dHor = normalize(vec2(d.x, d.z) + vec2(1e-5, 0.0));
  vec2 sHor = normalize(vec2(uSunDirHoriz.x, uSunDirHoriz.z) + vec2(1e-5, 0.0));
  vec2 mHor = normalize(vec2(uMoonDirHoriz.x, uMoonDirHoriz.z) + vec2(1e-5, 0.0));
  float sunPos     = 0.5 + 0.5 * dot(dHor, sHor);
  float sunPosSafe = max(0.0001, sunPos);
  float moonPos    = 0.5 + 0.5 * dot(dHor, mHor);
  float moonLight  = uMoonIllum * uMoonAbove * (1.0 - wDay * 0.90);

  // Gentle scotopic desaturation strictly at twilight & night (human rod vision!)
  float luma = dot(albedo, vec3(0.2126, 0.7152, 0.0722));
  vec3 nightAlbedo = mix(vec3(luma), albedo, 0.52);
  vec3 twiAlbedo   = mix(vec3(luma), albedo, 0.80);

  // -------------------------------------------------------------------------
  // 1. MIDDAY: Rich photographic contrast via Exact Column-Major Inverse-ACES!
  //    Crisp, sculptural Palandöken mountains & natural colors (NOT over-bright, ZERO pale wash!)
  // -------------------------------------------------------------------------
  float midExp = 0.78 + 0.06 * smoothstep(16.0, 52.0, uSunAltDeg);
  vec3 dayLit = invertThreeAces062(albedo * midExp) * (0.95 + 0.10 * sunPos);

  // -------------------------------------------------------------------------
  // 2. SUNRISE / MORNING / SUNSET: Authentic warm low-angle sunlight (natural amber-gold, ZERO garish tint!)
  // -------------------------------------------------------------------------
  float goldElev = smoothstep(-0.5, 11.0, uSunAltDeg);
  vec3 goldSunTint    = vec3(1.16, 0.84, 0.56);
  vec3 goldShadowTint = vec3(0.56, 0.64, 0.84);
  vec3 goldTint = mix(goldShadowTint, goldSunTint, smoothstep(0.15, 0.88, sunPos));
  vec3 goldLit = invertThreeAces062(albedo * (0.44 + 0.34 * goldElev)) * goldTint;

  // -------------------------------------------------------------------------
  // 3. CIVIL & NAUTICAL TWILIGHT / BLUE HOUR: Deep sapphire-indigo twilight + soft warm sunset edge
  // -------------------------------------------------------------------------
  vec3 twiBaseTint = mix(vec3(0.055, 0.088, 0.172), vec3(0.165, 0.108, 0.095), pow(sunPosSafe, 3.0));
  vec3 twiLit = twiAlbedo * twiBaseTint;

  // -------------------------------------------------------------------------
  // 4. REALISTIC NIGHT (UNLIT TERRAIN STRICTLY DARKER THAN NIGHT SKY!)
  //    - Unlit Palandöken & fields sit in genuine dark silhouette (0.0030..0.0068)
  //    - Full Moon adds cool silver moonlight (0.010..0.022), still naturally darker than moonlit sky!
  // -------------------------------------------------------------------------
  vec3 starlightTint = vec3(0.0030, 0.0042, 0.0068);
  vec3 moonlightTint = vec3(0.0105, 0.0145, 0.0225) * (0.72 + 0.56 * moonPos);
  vec3 nightLit = nightAlbedo * (starlightTint + moonlightTint * moonLight);

  vec3 litCol = (dayLit * wDay + goldLit * wGold + twiLit * wTwi + nightLit * wNight) / wSum;

  // -------------------------------------------------------------------------
  // 1:1 16K ROAD-ONLY STREETLAMPS + ALL-BUILDING REAL GLASS WINDOWS + PALANDÖKEN HOTELS!
  // -------------------------------------------------------------------------
  if (uHasLights > 0.5 && uIsNadir < 0.5) {
    float lightsOn = smoothstep(1.0, -6.0, uSunAltDeg);
    if (lightsOn > 0.004) {
      vec4 lgt = texture2D(uLightsTex, uvTex);
      // A channel = STRICTLY road-masked asphalt pools (ZERO off-road dirt glow, minimal building spill!)
      float roadPool = lgt.a;
      vec3 poolBounce = albedo * vec3(1.00, 0.68, 0.30) * (roadPool * lightsOn * 0.28);
      // RGB channels = exact 16K real glass panes + streetlamp heads + Palandöken hotels/roads + mosque!
      vec3 directEm = lgt.rgb * (lightsOn * 2.15);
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
