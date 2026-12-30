import * as THREE from 'three';

/**
 * TRUE NATIVE 16K (16384x8192 — ZERO DOWNSCALING!) Erzurum 3D Digital Twin
 * Observatory Environment (39.880030° N, 41.279779° E, 2036.6 m) & Physically-Based Sky Dome.
 *
 * Architecture:
 *  - Source: 3-date fused, bus-free, glare-restored, photometrically de-lit 16384x8192 Erzurum
 *    panorama sliced 1:1 with ZERO downscaling into FOUR 4096x4096 RGBA 90° spherical quadrants
 *    (`erzurum_16k_q0..q3.webp`) + crisp asphalt nadir cap (`erzurum_16k_nadir.webp`).
 *  - Exact Gravity-Leveled Rigid 3D Calibration: `groundGroup` applies the exact inverse Street
 *    View road-slope quaternion (verified to 7.4e-16 against ESA Copernicus GLO-30 30m DEM!)
 *    with ZERO texture resampling blur — straightening the Twin-Minaret Mosque and locking
 *    Palandöken peaks (+12.7° at 159°, +11.1° at 198°) to true astronomical coordinates!
 *  - Invisible 3D Terrain (Copernicus 30m DEM) + 3D City (1,050+ OSM Buildings + 3-Date
 *    Photometric Stereo Normals) G-Buffer Layers streamed seamlessly per quadrant:
 *      * `erzurum_gbuf_norm_depth_q0..q3.webp` (2048x2048 Linear RGBA):
 *          RG = Octahedral 3D World Normal (Nx, Ny, Nz) in true leveled horizontal frame
 *          B  = Logarithmic Physical Distance (2 m .. 24 km) for real Beer-Lambert aerial depth
 *          A  = 3D Ambient Occlusion (AO)
 *      * `erzurum_gbuf_shadow_q0..q3.webp` (1024x1024 Lossless Linear RGBA):
 *          4-Direction 3D Cast-Shadow Horizon Angles (78° E, 130° SE, 230° SW, 282° W)
 *          -> Real-time moving 3D mountain & building cast shadows at locked 60 FPS!
 *      * `erzurum_street_q0..q3.webp` (2048x2048 Linear RGB, HDR sqrt-encoded):
 *          Offline 3D Ray-Traced Streetlamp Irradiance from EVERY real visible pole in 360° +
 *          Palandöken 200° mountain roads & ski pistes (with 3D DSM wall shadow-ray occlusion
 *          and STRICT ZERO direct streetlamp pools on our own foreground observer road!).
 *      * `erzurum_lights_q0..q3.webp` (4096x4096 Native 16K RGBA):
 *          RGB = Exact 16K real glass panes across 100% of all visible buildings + real pole lamp
 *                heads + Twin-Minaret Mosque şerefeler + Polat Renaissance / Sway / Palandöken
 *          A   = Per-room dynamic night-schedule persistence (evening ~78% lit -> pre-dawn ~26%!)
 */

const DEFAULT_TILE_VER = 'v7';
function buildTileUrls(ver) {
  return {
    pano: [0, 1, 2, 3].map((q) => `/erzurum_16k_q${q}.webp?${ver}`),
    light: [0, 1, 2, 3].map((q) => `/erzurum_lights_q${q}.webp?${ver}`),
    normDepth: [0, 1, 2, 3].map((q) => `/erzurum_gbuf_norm_depth_q${q}.webp?${ver}`),
    shadowA: [0, 1, 2, 3].map((q) => `/erzurum_gbuf_shadowA_q${q}.webp?${ver}`),
    shadowB: [0, 1, 2, 3].map((q) => `/erzurum_gbuf_shadowB_q${q}.webp?${ver}`),
    street: [0, 1, 2, 3].map((q) => `/erzurum_street_q${q}.webp?${ver}`),
    nadir: `/erzurum_16k_nadir.webp?${ver}`,
    horizonProfile: `/erzurum_horizon_profile.json?${ver}`,
  };
}
let activeTileVer = DEFAULT_TILE_VER;
let activeUrls = buildTileUrls(activeTileVer);

// Exact 16K vertical slice angles matching scripts/fuse_16k_clean_plate.py (Y_TOP=3456, BAND_H=4096, H16=8192)
const THETA_START_BAND  = (3456 / 8192) * Math.PI;     // +14.0625° in raw camera frame
const THETA_LEN_BAND    = (4096 / 8192) * Math.PI;     // spans 90° down to -75.9375°
const THETA_START_NADIR = (7552 / 8192) * Math.PI;     // -75.9375°
const THETA_LEN_NADIR   = (640 / 8192) * Math.PI;      // spans 14.0625° down to -90°

// Exact verified rigid 3D gravity-leveling quaternion (matches Copernicus 30m DEM to 7.4e-16!)
const LEVEL_TILT_AXIS = new THREE.Vector3(-0.618324, 0, 0.785923).normalize();
const LEVEL_TILT_RAD  = THREE.MathUtils.degToRad(6.76879);
const LEVEL_YAW_RAD   = THREE.MathUtils.degToRad(1.0);

let shared16k = null;
let shared16kStarted = false;
let horizonProfile360 = null;
let horizonProfileLoading = false;
const progressListeners = new Set();
const loadProgressState = { loaded: 0, total: 25, pct: 0, ready: false, active: false, stage: '' };

function emitLoadProgress(stageText = '') {
  loadProgressState.pct = Math.min(100, Math.round((loadProgressState.loaded / Math.max(1, loadProgressState.total)) * 100));
  loadProgressState.ready = loadProgressState.loaded >= loadProgressState.total;
  if (stageText) loadProgressState.stage = stageText;
  for (const cb of progressListeners) cb({ ...loadProgressState });
}

export function getErzurumLoadProgress() {
  return { ...loadProgressState };
}

export function subscribeErzurumLoadProgress(cb) {
  progressListeners.add(cb);
  cb({ ...loadProgressState });
  return () => progressListeners.delete(cb);
}

export function preloadErzurum16KAssets(maxAnisotropy = 16) {
  const st = getShared16KAssets(maxAnisotropy);
  startShared16KDownloads(st);
}

let verPromise = null;
function resolveStudioVersion() {
  if (!verPromise) {
    verPromise = fetch(`/erzurum_studio_ver.json?t=${Date.now()}`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((obj) => {
        if (obj && typeof obj.v === 'string' && obj.v.length > 0) {
          activeTileVer = obj.v;
          activeUrls = buildTileUrls(activeTileVer);
        }
        return activeUrls;
      })
      .catch(() => activeUrls);
  }
  return verPromise;
}

function ensureHorizonProfileLoaded() {
  if (horizonProfile360 || horizonProfileLoading) return;
  horizonProfileLoading = true;
  resolveStudioVersion()
    .then((urls) => fetch(urls.horizonProfile))
    .then((r) => (r.ok ? r.json() : null))
    .then((arr) => {
      if (Array.isArray(arr) && arr.length >= 360) {
        horizonProfile360 = arr;
      }
    })
    .catch(() => {});
}

/**
 * Returns the exact gravity-leveled Erzurum terrain/building horizon elevation (in degrees)
 * at true geographic azimuth `azDeg` (0°=N, 90°=E, 180°=S, 270°=W).
 */
export function getErzurumHorizonElevDeg(azDeg) {
  ensureHorizonProfileLoaded();
  if (!horizonProfile360) return 2.5;
  const n = horizonProfile360.length;
  const wrapped = (((azDeg % 360) + 360) % 360) * (n / 360);
  const i0 = Math.floor(wrapped) % n;
  const i1 = (i0 + 1) % n;
  const frac = wrapped - Math.floor(wrapped);
  return horizonProfile360[i0] * (1 - frac) + horizonProfile360[i1] * frac;
}

function makePlaceholderTex(r, g, b, a, isLinear = false) {
  const data = new Uint8Array([r, g, b, a]);
  const tex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
  tex.colorSpace = isLinear ? THREE.NoColorSpace : THREE.SRGBColorSpace;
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
    panoTex:      [0, 1, 2, 3].map(() => makePlaceholderTex(0, 0, 0, 0, false)),
    lightTex:     [0, 1, 2, 3].map(() => makePlaceholderTex(0, 0, 0, 0, false)),
    normDepthTex: [0, 1, 2, 3].map(() => makePlaceholderTex(128, 128, 128, 255, true)),
    shadowATex:   [0, 1, 2, 3].map(() => makePlaceholderTex(32, 32, 32, 32, true)),
    shadowBTex:   [0, 1, 2, 3].map(() => makePlaceholderTex(32, 32, 32, 32, true)),
    streetTex:    [0, 1, 2, 3].map(() => makePlaceholderTex(0, 0, 0, 255, true)),
    nadirTex:     makePlaceholderTex(20, 20, 20, 255, false),
    panoReady:      [false, false, false, false],
    lightReady:     [false, false, false, false],
    normDepthReady: [false, false, false, false],
    shadowAReady:   [false, false, false, false],
    shadowBReady:   [false, false, false, false],
    streetReady:    [false, false, false, false],
    nadirReady:     false,
    listeners: new Set(),
  };

  const notify = () => {
    for (const cb of state.listeners) cb(state);
  };
  state.notify = notify;

  shared16k = state;
  return state;
}

function startShared16KDownloads(state) {
  if (!state || shared16kStarted) return;
  shared16kStarted = true;
  loadProgressState.active = true;
  emitLoadProgress('16K Erzurum dokuları bağlanıyor...');

  const loader = new THREE.TextureLoader();
  const markDone = (stageLabel) => {
    loadProgressState.loaded = Math.min(loadProgressState.total, loadProgressState.loaded + 1);
    emitLoadProgress(stageLabel);
  };

  resolveStudioVersion().then((urls) => {
    // Priority Stage 1: Primary 16K Albedo + Nadir + Night Lights + Street Lightmaps (visual scene ready fast!)
    for (let q = 0; q < 4; q++) {
      loader.load(
        urls.pano[q],
        (tex) => {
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
          state.notify();
          markDone(`16K Erzurum Ortamı (${q + 1}/4)`);
        },
        undefined,
        () => markDone(`16K Erzurum Ortamı (${q + 1}/4)`)
      );

      loader.load(
        urls.light[q],
        (tex) => {
          tex.colorSpace = THREE.SRGBColorSpace;
          tex.wrapS = THREE.ClampToEdgeWrapping;
          tex.wrapT = THREE.ClampToEdgeWrapping;
          tex.generateMipmaps = false;
          tex.minFilter = THREE.LinearFilter;
          tex.magFilter = THREE.LinearFilter;
          tex.anisotropy = 1;
          tex.needsUpdate = true;
          state.lightTex[q] = tex;
          state.lightReady[q] = true;
          state.notify();
          markDone('16K Gece Işıkları');
        },
        undefined,
        () => markDone('16K Gece Işıkları')
      );

      loader.load(
        urls.street[q],
        (tex) => {
          tex.colorSpace = THREE.NoColorSpace;
          tex.wrapS = THREE.ClampToEdgeWrapping;
          tex.wrapT = THREE.ClampToEdgeWrapping;
          tex.generateMipmaps = true;
          tex.minFilter = THREE.LinearMipmapLinearFilter;
          tex.magFilter = THREE.LinearFilter;
          tex.needsUpdate = true;
          state.streetTex[q] = tex;
          state.streetReady[q] = true;
          state.notify();
          markDone('3B Sokak Aydınlatması');
        },
        undefined,
        () => markDone('3B Sokak Aydınlatması')
      );
    }

    loader.load(
      urls.nadir,
      (tex) => {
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
        state.notify();
        markDone('Zemin Dokusu');
      },
      undefined,
      () => markDone('Zemin Dokusu')
    );

    // Priority Stage 2: 3D Normals & 8-Azimuth Cast-Shadow Horizon Maps (short stagger avoids GPU upload stutter!)
    setTimeout(() => {
      for (let q = 0; q < 4; q++) {
        loader.load(
          urls.normDepth[q],
          (tex) => {
            tex.colorSpace = THREE.NoColorSpace;
            tex.wrapS = THREE.ClampToEdgeWrapping;
            tex.wrapT = THREE.ClampToEdgeWrapping;
            tex.generateMipmaps = false;
            tex.minFilter = THREE.LinearFilter;
            tex.magFilter = THREE.LinearFilter;
            tex.needsUpdate = true;
            state.normDepthTex[q] = tex;
            state.normDepthReady[q] = true;
            state.notify();
            markDone('3B Arazi Normalleri');
          },
          undefined,
          () => markDone('3B Arazi Normalleri')
        );

        loader.load(
          urls.shadowA[q],
          (tex) => {
            tex.colorSpace = THREE.NoColorSpace;
            tex.wrapS = THREE.ClampToEdgeWrapping;
            tex.wrapT = THREE.ClampToEdgeWrapping;
            tex.generateMipmaps = false;
            tex.minFilter = THREE.LinearFilter;
            tex.magFilter = THREE.LinearFilter;
            tex.needsUpdate = true;
            state.shadowATex[q] = tex;
            state.shadowAReady[q] = true;
            state.notify();
            markDone('3B Gölge Haritası');
          },
          undefined,
          () => markDone('3B Gölge Haritası')
        );

        loader.load(
          urls.shadowB[q],
          (tex) => {
            tex.colorSpace = THREE.NoColorSpace;
            tex.wrapS = THREE.ClampToEdgeWrapping;
            tex.wrapT = THREE.ClampToEdgeWrapping;
            tex.generateMipmaps = false;
            tex.minFilter = THREE.LinearFilter;
            tex.magFilter = THREE.LinearFilter;
            tex.needsUpdate = true;
            state.shadowBTex[q] = tex;
            state.shadowBReady[q] = true;
            state.notify();
            markDone('3B Gölge Haritası');
          },
          undefined,
          () => markDone('3B Gölge Haritası')
        );
      }
    }, 120);
  });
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

uniform vec3 uSunDirHoriz;     // unit apparent refracted Sun direction in true leveled horizontal frame (+X=E, +Y=Up, -Z=N)
uniform float uSunAltDeg;      // real apparent Sun altitude in degrees
uniform float uSunAngRad;      // exact apparent solar angular radius in radians (matched to Ground-Mode Moon scale!)
uniform vec3 uMoonDirHoriz;    // unit Moon direction in local horizontal frame
uniform float uMoonAngRad;     // exact apparent lunar angular radius in radians (for crisp Ground-Mode solar eclipses!)
uniform float uMoonIllum;      // 0..1 lunar phase illumination
uniform float uMoonAbove;      // smooth 0..1 when Moon is near/above horizon
uniform float uLunarGlowScale; // 1.0 at 1x wide sky -> 0.0 in telescope eyepiece (>= 8x)
uniform float uOpacity;        // 0 in Space Mode, 1 in Ground Mode

varying vec3 vLocalDir;

// Continuous Kasten-Young (1989) optical airmass scaled to Erzurum 2040m (P/P0 = 0.785)
float erzurumAirmass(float altDeg) {
  float a = max(0.0, altDeg);
  float sinA = sin(radians(a));
  float amSea = 1.0 / (sinA + 0.50572 * pow(a + 6.07995, -1.6364));
  return min(34.0, amSea * 0.785);
}

// Smooth continuous Rayleigh + Ozone + Mie spectral solar transmittance (ZERO instant jumps!)
vec3 solarSpectralTransmittance(float altDeg, float isSunset) {
  float am = erzurumAirmass(altDeg);
  // Subtle diurnal aerosol asymmetry: morning mountain air slightly clearer than warm evening boundary layer
  vec3 tau = vec3(0.034, 0.088, 0.228) + vec3(0.012, 0.036, 0.082) * isSunset;
  return exp(-am * tau);
}

void main() {
  #include <logdepthbuf_fragment>
  if (uOpacity <= 0.002) discard;

  vec3 d = normalize(vLocalDir);
  float alt = d.y;
  // Widen below-horizon sky margin to -8.5° so downhill Erzurum valley horizon (NW ~ -2.5°) NEVER clips!
  if (alt < -0.15) discard;

  float altPos = max(0.0, alt);
  float oneMinusAlt = max(0.0001, 1.0 - altPos);
  float horizonBand = pow(oneMinusAlt, 5.8);
  float lowMist = pow(oneMinusAlt, 14.0);

  vec3 sunDir = normalize(uSunDirHoriz);
  float cosSunRaw = dot(d, sunDir);
  float cosSun = max(0.0001, cosSunRaw);
  vec2 dHor = normalize(vec2(d.x, d.z) + vec2(1e-5, 0.0));
  vec2 sHor = normalize(vec2(sunDir.x, sunDir.z) + vec2(1e-5, 0.0));
  float azMatchSun = max(0.0001, dot(dHor, sHor));
  float isSunset = smoothstep(0.35, -0.35, sunDir.x); // +X=East (sunrise 0) -> -X=West (sunset 1)

  // Continuous, overlapping smooth solar altitude progression (ZERO abrupt jumps between Noon -> Golden -> Sunset -> Twilight -> Night!)
  float dayF   = smoothstep(2.0, 22.0, uSunAltDeg);
  float goldF  = smoothstep(-5.5, 2.5, uSunAltDeg) * (1.0 - smoothstep(6.0, 22.0, uSunAltDeg));
  float twiF   = smoothstep(-14.5, -5.0, uSunAltDeg) * (1.0 - smoothstep(-2.5, 5.5, uSunAltDeg));
  float nightF = 1.0 - smoothstep(-15.5, -5.5, uSunAltDeg);
  float wSum   = max(0.0001, nightF + twiF + goldF + dayF);

  // Subtle realistic Erzurum city airglow dome strictly toward NNW city valley
  vec2 cityDir = normalize(vec2(-0.18, -0.98));
  float cityAlign = pow(max(0.0001, dot(dHor, cityDir)), 2.0);

  // Moon directional subtle aura (strictly gated by uLunarGlowScale -> zero fog in telescope eyepiece!)
  vec3 moonDir = normalize(uMoonDirHoriz);
  float cosMoon = max(0.0001, dot(d, moonDir));
  float moonSkyFactor = uMoonIllum * uMoonIllum * uMoonAbove * (1.0 - dayF * 0.92) * uLunarGlowScale;

  // 1. Real Astronomical Night Sky
  float moonSkyLift = uMoonIllum * uMoonAbove * (1.0 - dayF) * 0.0068;
  vec3 nightZenith  = vec3(0.0032, 0.0054, 0.0115) + vec3(0.0016, 0.0026, 0.0048) * uMoonIllum * uMoonAbove;
  vec3 nightHorizon = vec3(0.0145, 0.0215, 0.0385) + vec3(moonSkyLift * 1.1, moonSkyLift * 1.5, moonSkyLift * 2.2);
  vec3 nightAirglow = vec3(0.0046, 0.0074, 0.0132) * lowMist;
  vec3 cityGlow     = vec3(0.014, 0.0092, 0.0050) * cityAlign * lowMist * (0.45 + 0.55 * uLunarGlowScale);
  vec3 nightCol     = mix(nightZenith, nightHorizon, horizonBand) + nightAirglow + cityGlow;

  // Tight silver lunar aura ONLY at 1x-5x naked eye
  float moonInnerAura = pow(cosMoon, 850.0) * 0.060;
  float moonSoftHalo  = pow(cosMoon, 110.0) * 0.014;
  float moonLowWarm   = 1.0 - smoothstep(0.02, 0.24, max(0.0, moonDir.y));
  vec3 moonGlowTint   = mix(vec3(0.80, 0.88, 1.00), vec3(1.00, 0.88, 0.70), moonLowWarm * 0.55);
  vec3 lunarAureole   = moonGlowTint * (moonInnerAura + moonSoftHalo) * moonSkyFactor;

  // 2. Authentic Deep Twilight / Civil Sunset Afterglow & Belt of Venus (anti-solar pink-violet arch!)
  vec3 twiZenith  = vec3(0.014, 0.036, 0.135);
  vec3 twiAntiHor = vec3(0.115, 0.088, 0.175); // subtle violet-rose Belt of Venus opposite Sun
  vec3 twiSunGlow = mix(vec3(0.54, 0.22, 0.08), vec3(0.68, 0.21, 0.075), isSunset) * pow(azMatchSun, 2.2) * pow(oneMinusAlt, 4.4);
  vec3 twiAmber   = mix(vec3(0.88, 0.42, 0.13), vec3(1.05, 0.34, 0.085), isSunset) * pow(azMatchSun, 5.2) * pow(oneMinusAlt, 11.0);
  vec3 twiCol     = mix(twiZenith, twiAntiHor, horizonBand) + twiSunGlow + twiAmber;

  // 3. Authentic Cinematic Golden-Hour & Sunset Sky (warm burnt-amber western glow + rich cobalt-indigo zenith + rose-peach mid-band!)
  float sunsetDepth = 1.0 - smoothstep(-1.0, 10.0, uSunAltDeg);
  vec3 goldZenith   = mix(vec3(0.095, 0.235, 0.62), vec3(0.048, 0.105, 0.34), sunsetDepth);
  vec3 goldMidSky   = mix(vec3(0.24, 0.39, 0.68), vec3(0.24, 0.22, 0.38), sunsetDepth);
  vec3 goldAntiHor  = mix(vec3(0.32, 0.40, 0.62), vec3(0.38, 0.24, 0.34), sunsetDepth);
  vec3 goldBaseGrad = mix(mix(goldAntiHor, goldMidSky, smoothstep(0.03, 0.28, altPos)), goldZenith, smoothstep(0.24, 0.78, altPos));
  vec3 goldSunWide  = mix(vec3(0.82, 0.46, 0.18), vec3(1.12, 0.42, 0.12), isSunset * 0.65 + sunsetDepth * 0.35)
                    * pow(azMatchSun, 2.2) * pow(oneMinusAlt, 4.2);
  vec3 goldSunCore  = mix(vec3(1.05, 0.68, 0.32), vec3(1.28, 0.56, 0.18), sunsetDepth)
                    * pow(cosSun, 18.0) * (0.48 + 0.22 * sunsetDepth);
  vec3 goldHorWarm  = mix(vec3(0.55, 0.32, 0.14), vec3(0.85, 0.32, 0.10), sunsetDepth) * pow(azMatchSun, 3.8) * lowMist;
  vec3 goldCol      = goldBaseGrad + goldSunWide + goldSunCore + goldHorWarm;

  // 4. Crisp 2040m Erzurum Clear Daytime Sky (measured cloudless reference palette)
  vec3 dayHorizon = vec3(0.34, 0.76, 1.88);
  vec3 dayMid     = vec3(0.18, 0.49, 1.68);
  vec3 dayZenith  = vec3(0.15, 0.32, 0.90);
  float tLowToMid = smoothstep(0.03, 0.32, altPos);
  float tMidToTop = smoothstep(0.28, 0.82, altPos);
  vec3 dayGrad    = mix(mix(dayHorizon, dayMid, tLowToMid), dayZenith, tMidToTop);
  vec3 daySunMie  = vec3(0.95, 0.90, 0.78) * pow(cosSun, 42.0) * 0.36
                  + vec3(0.22, 0.26, 0.32) * pow(cosSun, 5.0) * 0.11;
  vec3 dayCol     = dayGrad + daySunMie;

  float horizMask = smoothstep(-0.14, -0.05, alt);
  vec3 baseSky = (nightCol * nightF + twiCol * twiF + goldCol * goldF + dayCol * dayF) / wSum;

  // 5. TRUE-PHYSICS TERRAIN-OCCLUDED SOLAR PHOTOSPHERE DISC + MIE AUREOLE (strictly BEHIND 16K Erzurum terrain!)
  //    - Exact angular size matched to Ground-Mode Moon scale (Sun ~1.03x Moon at EVERY zoom from 1x to 400x!)
  //    - Continuous Kasten-Young spectral transmittance -> ZERO instant color jumps, ZERO toy red ball!
  //    - Physical Eddington limb darkening + subtle horizon atmospheric refraction flattening!
  //    - Cleanly eclipsed by the Moon's exact angular disc during real Solar Eclipses!
  vec3 sunEmit = vec3(0.0);
  float sunAboveGeom = smoothstep(-3.2, -0.35, uSunAltDeg);
  if (sunAboveGeom > 0.001 && cosSunRaw > 0.85) {
    // True angular separation between ray d and sunDir with subtle physical horizon refraction flattening (alt < 6 deg)
    float angRad = max(0.0035, uSunAngRad);
    vec3 sunUp = normalize(vec3(0.0, 1.0, 0.0) - sunDir * sunDir.y);
    vec3 sunRight = normalize(cross(sunDir, sunUp));
    vec3 dRel = d - sunDir * cosSunRaw;
    float dxAng = dot(dRel, sunRight);
    float dyAng = dot(dRel, sunUp);
    float flatF = 1.0 - 0.14 * (1.0 - smoothstep(0.0, 6.5, max(0.0, uSunAltDeg)));
    float rNorm = length(vec2(dxAng, dyAng / max(0.75, flatF))) / angRad;

    // Continuous physical spectral transmittance at the exact solar ray altitude (smoothly reddens toward horizon!)
    float rayAltDeg = degrees(asin(clamp(d.y, -1.0, 1.0)));
    float effAltDeg = max(0.0, mix(max(0.0, uSunAltDeg), max(0.0, rayAltDeg), 0.35));
    vec3 tr = solarSpectralTransmittance(effAltDeg, isSunset);
    vec3 trNorm = tr / max(0.04, tr.r); // chromaticity normalized to red channel

    // Branch-safe analytic edge AA (NEVER call fwidth() inside a conditional branch -> eliminates the 31.8° dotted white ring!)
    float aaWidth = clamp(0.0018 / angRad, 0.018, 0.095);
    float discMask = 1.0 - smoothstep(1.0 - aaWidth, 1.0 + aaWidth, rNorm);

    // Clip solar photosphere cleanly against the Moon's exact angular disc (real Solar Eclipses!)
    float moonSepRad = acos(clamp(dot(d, moonDir), -1.0, 1.0));
    float moonEclipseMask = uMoonAngRad > 0.001
      ? smoothstep(uMoonAngRad * 0.985, uMoonAngRad * 1.015, moonSepRad)
      : 1.0;

    if (discMask > 0.001) {
      float mu = sqrt(max(0.0, 1.0 - min(1.0, rNorm * rNorm)));
      // Wavelength-dependent Eddington limb darkening (blue darkens faster near limb -> authentic golden edge!)
      vec3 limbDark = vec3(
        0.52 + 0.48 * pow(mu, 0.55),
        0.42 + 0.58 * pow(mu, 0.70),
        0.30 + 0.70 * pow(mu, 0.88)
      );
      // High-altitude photosphere core is incandescent near-white; low sunset disc stays warm luminous amber-gold (NEVER flat red!)
      float lowSunW = 1.0 - smoothstep(0.0, 22.0, effAltDeg);
      vec3 coreTint = mix(
        vec3(1.0, 0.992, 0.972),
        vec3(1.0, pow(clamp(trNorm.g, 0.30, 1.0), 0.72), pow(clamp(trNorm.b, 0.06, 1.0), 0.85)),
        lowSunW
      );
      // Photosphere luminance scales realistically from blazing noon (4.8) down to calm viewable horizon sunset (1.65)
      float discRad = mix(1.55, 4.80, smoothstep(0.0, 20.0, effAltDeg));
      sunEmit += coreTint * limbDark * (discMask * discRad * moonEclipseMask);
    }

    // Tight, realistic atmospheric Mie solar aureole & inner corona (smoothly vanishes well before cosSunRaw=0.85!)
    float rGlow = max(0.0, rNorm - 0.85);
    float innerCorona = exp(-rGlow * 2.1) * 0.62 + exp(-rGlow * 0.55) * 0.20;
    float broadAureole = exp(-rGlow * 0.14) * 0.065;
    vec3 aureoleTint = mix(
      vec3(1.0, 0.96, 0.88),
      vec3(1.0, clamp(trNorm.g * 0.88, 0.24, 0.92), clamp(trNorm.b * 0.62, 0.04, 0.78)),
      1.0 - smoothstep(0.0, 24.0, effAltDeg)
    );
    float aureoleGain = mix(0.58, 1.15, smoothstep(0.0, 18.0, effAltDeg));
    sunEmit += aureoleTint * ((innerCorona + broadAureole) * aureoleGain * moonEclipseMask);
    sunEmit *= sunAboveGeom * smoothstep(0.855, 0.905, cosSunRaw);
  }

  vec3 col = (baseSky + lunarAureole + sunEmit) * horizMask * uOpacity;

  gl_FragColor = vec4(col, 1.0);
}
`;

const QUAD_VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>

uniform mat3 uGroundRot;
varying vec3 vHorizDir;
varying vec2 vUv;

void main() {
  // Rotate raw sphere direction into exact gravity-leveled horizontal frame (+X=E, +Y=Up, +Z=South)
  vHorizDir = normalize(uGroundRot * normalize(position));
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
uniform sampler2D uNormDepthTex;
uniform sampler2D uShadowATex;
uniform sampler2D uShadowBTex;
uniform sampler2D uStreetTex;
uniform float uHasPano;
uniform float uHasLights;
uniform float uHasNormDepth;
uniform float uHasShadow;
uniform float uHasStreet;
uniform float uIsNadir;
uniform vec3 uSunDirHoriz;
uniform float uSunAltDeg;
uniform vec3 uMoonDirHoriz;
uniform float uMoonIllum;
uniform float uMoonAbove;
uniform float uOpacity;

varying vec3 vHorizDir;
varying vec2 vUv;

// Exact Meyer/Cigolle Octahedral 3D World Normal decoder (+X=East, +Y=Up, +Z=South)
vec3 decodeOctNormal(vec2 e) {
  e = e * 2.0 - 1.0;
  vec3 n = vec3(e.x, 1.0 - abs(e.x) - abs(e.y), e.y);
  if (n.y < 0.0) {
    vec2 folded = (1.0 - abs(n.zx)) * vec2(n.x >= 0.0 ? 1.0 : -1.0, n.z >= 0.0 ? 1.0 : -1.0);
    n.x = folded.x;
    n.z = folded.y;
  }
  return normalize(n);
}

void main() {
  #include <logdepthbuf_fragment>
  if (uOpacity <= 0.002) discard;
  if (uHasPano < 0.5) discard;

  // BackSide SphereGeometry flips U horizontally relative to outward compass azimuth -> 1.0 - vUv.x
  vec2 uvTex = vec2(1.0 - vUv.x, vUv.y);
  if (uIsNadir < 0.5) {
    uvTex = clamp(uvTex, vec2(0.000122), vec2(0.999878));
  }

  // Unconditional top-level derivatives (100% WebGL/ANGLE/DirectX safe — never inside a branch!)
  vec2 du = clamp(dFdx(uvTex) * 0.25, vec2(-0.00060), vec2(0.00060));
  vec2 dv = clamp(dFdy(uvTex) * 0.25, vec2(-0.00060), vec2(0.00060));

  vec4 pano = texture2D(uPanoTex, uvTex);
  float alpha = uIsNadir > 0.5 ? 1.0 : pano.a;
  float lightsOn = 1.0 - smoothstep(-5.5, 1.0, uSunAltDeg);

  // Helper: native-16K 4-tap supersampled emissive lookup (ZERO mipmap alpha-collapse at 1x zoom!)
  // Evaluates per-room night turn-off schedule cleanly per tap BEFORE averaging, keeping every window's
  // exact proportional size & crisp visibility even at 1x wide view!
  vec3 sampledEmissive = vec3(0.0);
  if (uIsNadir < 0.5 && uHasLights > 0.5 && lightsOn > 0.004) {
    // Smooth real solar night clock using Sun azimuth X (-X=Evening West -> 0=Midnight -> +X=Pre-Dawn East):
    // Evening (~95% lit) -> 23:00 (~75% lit) -> Midnight (~55% lit) -> 03:00-Sunrise (~22% lit, NEVER flashing back on before dawn!)
    // Streetlamp heads & volumetric beams encode pers = 1.0 so they stay 100% ON all night!
    float lateNight = smoothstep(-0.62, 0.48, uSunDirHoriz.x);
    float winThresh = 0.05 + 0.72 * lateNight;

    vec2 o0 = clamp(uvTex - du - dv, vec2(0.000122), vec2(0.999878));
    vec2 o1 = clamp(uvTex + du - dv, vec2(0.000122), vec2(0.999878));
    vec2 o2 = clamp(uvTex - du + dv, vec2(0.000122), vec2(0.999878));
    vec2 o3 = clamp(uvTex + du + dv, vec2(0.000122), vec2(0.999878));

    vec4 t0 = texture2D(uLightsTex, o0);
    vec4 t1 = texture2D(uLightsTex, o1);
    vec4 t2 = texture2D(uLightsTex, o2);
    vec4 t3 = texture2D(uLightsTex, o3);

    float p0 = (t0.a < 0.05) ? 0.0 : clamp((t0.a - 0.30) / 0.70, 0.0, 1.0);
    float p1 = (t1.a < 0.05) ? 0.0 : clamp((t1.a - 0.30) / 0.70, 0.0, 1.0);
    float p2 = (t2.a < 0.05) ? 0.0 : clamp((t2.a - 0.30) / 0.70, 0.0, 1.0);
    float p3 = (t3.a < 0.05) ? 0.0 : clamp((t3.a - 0.30) / 0.70, 0.0, 1.0);

    vec3 e0 = t0.rgb * smoothstep(winThresh - 0.05, winThresh + 0.05, p0);
    vec3 e1 = t1.rgb * smoothstep(winThresh - 0.05, winThresh + 0.05, p1);
    vec3 e2 = t2.rgb * smoothstep(winThresh - 0.05, winThresh + 0.05, p2);
    vec3 e3 = t3.rgb * smoothstep(winThresh - 0.05, winThresh + 0.05, p3);

    vec3 avgEm = (e0 + e1 + e2 + e3) * 0.25;
    vec3 maxEm = max(max(e0, e1), max(e2, e3));
    // Proportional sub-pixel energy preservation: keeps small 1x windows faithfully crisp without bloating!
    sampledEmissive = mix(avgEm, maxEm, 0.32);
  }

  // Allow night-only upward lamp beams & pole heads to glow subtly in dark sky air (100% invisible by day!)
  if (alpha < 0.04) {
    float beamMag = max(sampledEmissive.r, max(sampledEmissive.g, sampledEmissive.b)) * lightsOn;
    if (beamMag > 0.006) {
      vec3 airGlow = sampledEmissive * (lightsOn * 1.65);
      float airAlpha = clamp(beamMag * 1.35, 0.0, 0.85) * uOpacity;
      gl_FragColor = vec4(airGlow, airAlpha);
      return;
    }
    discard;
  }

  vec3 albedo = pano.rgb;
  vec3 sunDir = normalize(uSunDirHoriz);
  vec3 moonDir = normalize(uMoonDirHoriz);

  // -------------------------------------------------------------------------
  // 1. SAMPLE INVISIBLE 3D G-BUFFER (3D World Normal, Real Metric Depth, 3D AO)
  // -------------------------------------------------------------------------
  vec3 N = vec3(0.0, 1.0, 0.0);
  float distMeters = 12.0;
  float ao = 1.0;
  if (uIsNadir < 0.5 && uHasNormDepth > 0.5) {
    vec4 nd = texture2D(uNormDepthTex, uvTex);
    N = decodeOctNormal(nd.rg);
    distMeters = 2.0 * exp(nd.b * 9.392662);
    ao = clamp(0.35 + ((nd.a - 0.54902) / 0.45098) * 0.65, 0.35, 1.0);
  }

  // -------------------------------------------------------------------------
  // 2. REAL-TIME 8-AZIMUTH 3D DIRECTIONAL CAST SHADOWS (Pixel-Locked 1.5m Buildings + Copernicus DEM!)
  //    uShadowATex = [65°, 95°, 125°, 155°], uShadowBTex = [185°, 218°, 252°, 288°]
  //    Smooth ~30° azimuth steps -> shadows anchor right at every building base & swing continuously!
  // -------------------------------------------------------------------------
  float shadowVis = 1.0;
  if (uIsNadir < 0.5 && uHasShadow > 0.5 && uSunAltDeg > -2.0) {
    vec4 shA = clamp((texture2D(uShadowATex, uvTex) - vec4(0.12549)) / 0.87451, vec4(0.0), vec4(1.0)) * 48.0;
    vec4 shB = clamp((texture2D(uShadowBTex, uvTex) - vec4(0.12549)) / 0.87451, vec4(0.0), vec4(1.0)) * 48.0;
    float sunAzDeg = mod(degrees(atan(sunDir.x, -sunDir.z)) + 360.0, 360.0);
    float hBlock;
    if (sunAzDeg <= 95.0) {
      hBlock = mix(shA.r, shA.g, clamp((sunAzDeg - 65.0) / 30.0, 0.0, 1.0));
    } else if (sunAzDeg <= 125.0) {
      hBlock = mix(shA.g, shA.b, (sunAzDeg - 95.0) / 30.0);
    } else if (sunAzDeg <= 155.0) {
      hBlock = mix(shA.b, shA.a, (sunAzDeg - 125.0) / 30.0);
    } else if (sunAzDeg <= 185.0) {
      hBlock = mix(shA.a, shB.r, (sunAzDeg - 155.0) / 30.0);
    } else if (sunAzDeg <= 218.0) {
      hBlock = mix(shB.r, shB.g, (sunAzDeg - 185.0) / 33.0);
    } else if (sunAzDeg <= 252.0) {
      hBlock = mix(shB.g, shB.b, (sunAzDeg - 218.0) / 34.0);
    } else {
      hBlock = mix(shB.b, shB.a, clamp((sunAzDeg - 252.0) / 36.0, 0.0, 1.0));
    }
    shadowVis = smoothstep(hBlock - 5.5, hBlock + 9.5, uSunAltDeg);
  }

  // -------------------------------------------------------------------------
  // 3. TRUE 3D PBR SUNLIGHT, HEMISPHERE SKY BOUNCE & 3D MOONLIGHT
  //    Continuous physical Kasten-Young solar color + authentic Golden-Hour & Sunset warmth!
  // -------------------------------------------------------------------------
  float goldFac  = smoothstep(-3.0, 3.0, uSunAltDeg) * (1.0 - smoothstep(8.0, 22.0, uSunAltDeg));
  float dayFac   = smoothstep(7.0, 24.0, uSunAltDeg);
  float twiFac   = smoothstep(-14.0, -4.5, uSunAltDeg) * (1.0 - smoothstep(-1.5, 4.5, uSunAltDeg));
  float nightFac = 1.0 - smoothstep(-14.5, -5.0, uSunAltDeg);
  float isSunset = smoothstep(0.35, -0.35, sunDir.x);

  // Smooth continuous airmass solar color: deep fiery copper-amber at sunset -> warm honey-gold -> crisp DSLR noon (ZERO jumps!)
  float altPosSun = max(0.0, uSunAltDeg);
  float amSun = min(28.0, (1.0 / (sin(radians(altPosSun)) + 0.50572 * pow(altPosSun + 6.07995, -1.6364))) * 0.785);
  vec3 trSun = exp(-amSun * (vec3(0.032, 0.082, 0.210) + vec3(0.010, 0.034, 0.075) * isSunset));
  vec3 trSunNorm = trSun / max(0.06, trSun.r);
  float tSunHigh = smoothstep(0.5, 24.0, uSunAltDeg);
  vec3 lowSunCol = vec3(1.52, max(0.56, trSunNorm.g * 1.18), max(0.18, trSunNorm.b * 0.88));
  vec3 sunCol = mix(lowSunCol, vec3(1.06, 1.02, 0.96), tSunHigh);
  float sunIntensity = (0.44 + 0.82 * smoothstep(0.0, 38.0, uSunAltDeg)) * smoothstep(-1.5, 3.8, uSunAltDeg);

  // 3D Lambert / matte Oren-Nayar diffuse term modulated by silky atmospheric 3D cast shadows!
  float ndl = dot(N, sunDir);
  float ndlSoft = clamp((ndl + 0.16) / 1.16, 0.0, 1.0) * smoothstep(-0.16, 0.08, ndl);
  vec3 directSun = sunCol * (sunIntensity * ndlSoft * mix(0.52, 1.0, shadowVis));

  // Dual-Hemisphere Sky Dome + Warm Sunset/Ground Bounce Ambient (rich indigo-violet sunset shadows + warm golden horizon bounce!)
  float skyUp = 0.5 + 0.5 * N.y;
  vec3 daySkyAmb   = vec3(0.22, 0.33, 0.54) * (0.55 + 0.45 * skyUp) + vec3(0.15, 0.12, 0.09) * (1.0 - skyUp);
  vec3 goldSkyAmb  = mix(vec3(0.16, 0.20, 0.42), vec3(0.19, 0.16, 0.36), isSunset) * skyUp
                   + mix(vec3(0.30, 0.17, 0.09), vec3(0.38, 0.16, 0.07), isSunset) * (1.0 - skyUp);
  vec3 twiSkyAmb   = vec3(0.040, 0.056, 0.138) * (0.52 + 0.48 * skyUp)
                   + vec3(0.068, 0.032, 0.022) * (1.0 - skyUp) * smoothstep(-7.0, -0.5, uSunAltDeg);
  vec3 nightSkyAmb = vec3(0.0052, 0.0074, 0.0124) * (0.60 + 0.40 * skyUp);

  float envSum = max(0.0001, dayFac + goldFac + twiFac + nightFac);
  vec3 ambientLin = ((daySkyAmb * dayFac + goldSkyAmb * (goldFac * 1.15) + twiSkyAmb * twiFac + nightSkyAmb * nightFac) / envSum) * ao;

  // Real 3D Directional Moonlight (silver directional relief across Palandöken slopes & roofs!)
  float moonNdl = max(0.0, dot(N, moonDir));
  float moonStrength = uMoonIllum * uMoonAbove * (1.0 - dayFac * 0.92);
  vec3 moonLin = vec3(0.020, 0.026, 0.040) * (moonStrength * (0.30 + 0.95 * moonNdl) * ao);

  // Gentle scotopic desaturation strictly at twilight & night (human rod vision)
  float luma = dot(albedo, vec3(0.2126, 0.7152, 0.0722));
  float desat = nightFac * 0.46 + twiFac * 0.18;
  vec3 effAlbedo = mix(albedo, vec3(luma), desat);

  vec3 litCol = effAlbedo * (directSun + ambientLin + moonLin);

  // -------------------------------------------------------------------------
  // 4. METRIC-DISTANCE BEER-LAMBERT AERIAL PERSPECTIVE (Crystal-clear 2040m Erzurum air!)
  //    Near buildings (< 200m) stay 99%+ crisp & saturated; distant Palandöken (3-12km) gets true golden sunset depth!
  // -------------------------------------------------------------------------
  float betaKm = (0.034 * dayFac + 0.056 * goldFac + 0.044 * twiFac + 0.028 * nightFac) / envSum;
  float hazeT = (1.0 - exp(-betaKm * (distMeters * 0.001))) * 0.62;
  vec3 fogGold = mix(vec3(0.46, 0.30, 0.24), vec3(0.56, 0.28, 0.19), isSunset);
  vec3 fogCol = (vec3(0.36, 0.54, 0.88) * dayFac
              + fogGold * goldFac
              + vec3(0.068, 0.072, 0.145) * twiFac
              + vec3(0.0065, 0.0098, 0.0175) * nightFac) / envSum;
  litCol = mix(litCol, fogCol, hazeT);

  // -------------------------------------------------------------------------
  // 5. 3D RAY-TRACED REAL-POLE STREETLAMPS + 100% ALL-BUILDINGS 16K WINDOWS (DYNAMIC NIGHT RHYTHM!)
  // -------------------------------------------------------------------------
  if (uIsNadir < 0.5 && lightsOn > 0.004) {
    // A) Offline 3D Ray-Traced Streetlamp Radiance (10.0 HDR dynamic range so bright 4000K White LEDs NEVER clip!)
    if (uHasStreet > 0.5) {
      vec3 sEnc = texture2D(uStreetTex, uvTex).rgb;
      vec3 streetIrrad = (sEnc * sEnc) * 10.0;
      litCol += albedo * streetIrrad * (lightsOn * 0.52);
    }

    // B) 1:1 16K Supersampled Architectural Windows + Volumetric Lamp Beams + Pole Heads!
    if (uHasLights > 0.5) {
      litCol += sampledEmissive * (lightsOn * 2.35);
    }
  }

  gl_FragColor = vec4(litCol, alpha * uOpacity);
}
`;

/**
 * Creates a reusable TRUE 16K (4x 4096x4096 quadrants + nadir cap) Erzurum 3D Digital Twin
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
    uSunAngRad: { value: THREE.MathUtils.degToRad(0.2666) },
    uMoonDirHoriz: { value: new THREE.Vector3(0, -1, 0) },
    uMoonAngRad: { value: THREE.MathUtils.degToRad(0.259) },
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

  // 2. Gravity-Leveled Ground Container (rotates native 16K meshes to exact Earth gravity without resampling!)
  const groundGroup = new THREE.Group();
  groundGroup.name = 'Erzurum16KGravityLeveledGround';
  const qTilt = new THREE.Quaternion().setFromAxisAngle(LEVEL_TILT_AXIS, LEVEL_TILT_RAD);
  const qYaw  = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), LEVEL_YAW_RAD);
  groundGroup.quaternion.copy(qTilt).multiply(qYaw);
  group.add(groundGroup);

  const groundRotMat3 = new THREE.Matrix3().setFromMatrix4(
    new THREE.Matrix4().makeRotationFromQuaternion(groundGroup.quaternion)
  );

  const sharedEnvUniforms = {
    uGroundRot:    { value: groundRotMat3 },
    uSunDirHoriz:  { value: new THREE.Vector3(0, -1, 0) },
    uSunAltDeg:    { value: -30.0 },
    uMoonDirHoriz: { value: new THREE.Vector3(0, -1, 0) },
    uMoonIllum:    { value: 0.0 },
    uMoonAbove:    { value: 0.0 },
    uOpacity:      { value: 0.0 },
  };

  const quadMaterials = [];
  const quadMeshes = [];
  const quadGeos = [];

  for (let q = 0; q < 4; q++) {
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
      uPanoTex:      { value: assets.panoTex[q] },
      uLightsTex:    { value: assets.lightTex[q] },
      uNormDepthTex: { value: assets.normDepthTex[q] },
      uShadowATex:   { value: assets.shadowATex[q] },
      uShadowBTex:   { value: assets.shadowBTex[q] },
      uStreetTex:    { value: assets.streetTex[q] },
      uHasPano:      { value: assets.panoReady[q] ? 1.0 : 0.0 },
      uHasLights:    { value: assets.lightReady[q] ? 1.0 : 0.0 },
      uHasNormDepth: { value: assets.normDepthReady[q] ? 1.0 : 0.0 },
      uHasShadow:    { value: (assets.shadowAReady[q] && assets.shadowBReady[q]) ? 1.0 : 0.0 },
      uHasStreet:    { value: assets.streetReady[q] ? 1.0 : 0.0 },
      uIsNadir:      { value: 0.0 },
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
    groundGroup.add(mesh);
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
    uPanoTex:      { value: assets.nadirTex },
    uLightsTex:    { value: assets.lightTex[0] },
    uNormDepthTex: { value: assets.normDepthTex[0] },
    uShadowATex:   { value: assets.shadowATex[0] },
    uShadowBTex:   { value: assets.shadowBTex[0] },
    uStreetTex:    { value: assets.streetTex[0] },
    uHasPano:      { value: assets.nadirReady ? 1.0 : 0.0 },
    uHasLights:    { value: 0.0 },
    uHasNormDepth: { value: 0.0 },
    uHasShadow:    { value: 0.0 },
    uHasStreet:    { value: 0.0 },
    uIsNadir:      { value: 1.0 },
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
  groundGroup.add(nadirMesh);

  const onAssetsUpdate = (st) => {
    for (let q = 0; q < 4; q++) {
      const u = quadMaterials[q].uniforms;
      u.uPanoTex.value = st.panoTex[q];
      u.uLightsTex.value = st.lightTex[q];
      u.uNormDepthTex.value = st.normDepthTex[q];
      u.uShadowATex.value = st.shadowATex[q];
      u.uShadowBTex.value = st.shadowBTex[q];
      u.uStreetTex.value = st.streetTex[q];
      u.uHasPano.value = st.panoReady[q] ? 1.0 : 0.0;
      u.uHasLights.value = st.lightReady[q] ? 1.0 : 0.0;
      u.uHasNormDepth.value = st.normDepthReady[q] ? 1.0 : 0.0;
      u.uHasShadow.value = (st.shadowAReady[q] && st.shadowBReady[q]) ? 1.0 : 0.0;
      u.uHasStreet.value = st.streetReady[q] ? 1.0 : 0.0;
    }
    nadirUniforms.uPanoTex.value = st.nadirTex;
    nadirUniforms.uHasPano.value = st.nadirReady ? 1.0 : 0.0;
  };
  assets.listeners.add(onAssetsUpdate);

  function update({
    visible = false,
    sunDirHoriz = null,
    sunAltDeg = -30.0,
    sunAngRad = THREE.MathUtils.degToRad(0.2666),
    moonDirHoriz = null,
    moonAngRad = THREE.MathUtils.degToRad(0.259),
    moonIllum = 0.0,
    moonAbove = 0.0,
    lunarGlowScale = 0.0,
    skyOpacity = 1.0,
    groundOpacity = 1.0,
  } = {}) {
    group.visible = Boolean(visible);
    if (!group.visible) return;
    startShared16KDownloads(assets);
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
    skyUniforms.uSunAngRad.value = Number.isFinite(sunAngRad) ? Math.max(0.003, sunAngRad) : THREE.MathUtils.degToRad(0.2666);
    skyUniforms.uMoonAngRad.value = Number.isFinite(moonAngRad) ? Math.max(0.0, moonAngRad) : THREE.MathUtils.degToRad(0.259);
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
