import * as THREE from 'three';

/**
 * Photorealistic 360° Erzurum Observatory Landscape (39.880030° N, 41.279779° E, 2040 m)
 * & Physically-Based Rayleigh/Mie Atmospheric Sky Dome.
 *
 * Renders the user's real 360° Erzurum neighborhood panorama (`/erzurum_360.webp`, pre-aligned
 * so u=0.0 is exact True Geographic North verified against Sultanseki Tepesi & OSM landmarks)
 * paired with subtle photorealistic nocturnal apartment/city lights (`/erzurum_night_lights.webp`)
 * and a 5-phase physically-based real-time relighting shader calibrated for ACESFilmicToneMapping:
 *
 *   1. Midday (sunAlt > +10°): crisp high-altitude 2040 m alpine daylight + subtle directional sunlight
 *   2. Golden Hour / Sunrise–Sunset (-1.5° .. +10°): warm amber directional sunlight toward uSunDirHoriz,
 *      cool violet-slate shadow side opposite Sun, and warm sunset horizon mist
 *   3. Civil & Nautical Twilight / Blue Hour (-12° .. -1.5°): deep cobalt-indigo twilight dropoff
 *      with apartment windows & distant Erzurum city pinpoints smoothly turning on
 *   4. Moonlit Night (sunAlt < -12°, Moon above horizon): real phase- & azimuth-driven silver moonlight
 *      revealing the spring meadow, road, buses, and snow-patched Palandöken ridges
 *   5. New-Moon Starlight Night: deep genuine astronomical darkness with ONLY subtle real apartment
 *      windows, depot doorway lamp, and sparse distant Erzurum valley lights
 *
 * Rendering order & physical occlusion:
 *   - Atmospheric Sky Dome (`renderOrder = 1`, AdditiveBlending, `depthWrite = false`) sits in front
 *     of Stars (-10), Milky Way (-12), DSOs (-11), and Moon/Planets/ISS (0) so daytime Moon blends
 *     naturally with blue sky.
 *   - Real 360° Erzurum Landscape (`renderOrder = 2`, NormalBlending, `depthWrite = true`) renders
 *     LAST with anti-aliased horizon cutout (`if (pano.a < 0.04) discard`), physically occluding
 *     setting/rising celestial bodies cleanly behind the real buildings and Palandöken peaks!
 *   - Completely hidden (`visible = false`) in Space Telescope Mode and Main Space View.
 */

const PANO_URL_8K = '/erzurum_360_8k.webp?v=3';
const PANO_URL_4K = '/erzurum_360.webp?v=3';
const NIGHT_LIGHTS_URL = '/erzurum_night_lights.webp?v=3';

// Shared texture cache so Moon Telescope (spaceEnvironment.js) and Planet/ISS Telescope
// (targetDetailRenderer.js) share ONE GPU upload with zero duplicate downloads!
let sharedAssets = null;

function createFallbackTexture(r, g, b, a) {
  const data = new Uint8Array([r, g, b, a]);
  const tex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function getSharedPanoramaAssets(maxAnisotropy = 8, maxTextureSize = 8192) {
  if (sharedAssets) {
    if (sharedAssets.panoReady && maxAnisotropy > sharedAssets.panoTex.anisotropy) {
      sharedAssets.panoTex.anisotropy = maxAnisotropy;
      sharedAssets.panoTex.needsUpdate = true;
    }
    return sharedAssets;
  }

  const fallbackPano = createFallbackTexture(20, 24, 28, 0);
  const fallbackLights = createFallbackTexture(0, 0, 0, 255);
  const use8k = maxTextureSize >= 8192;

  const state = {
    panoTex: fallbackPano,
    lightsTex: fallbackLights,
    panoWidth: use8k ? 8192 : 4096,
    panoHeight: use8k ? 4096 : 2048,
    panoReady: false,
    lightsReady: false,
    listeners: new Set(),
  };

  const notify = () => {
    for (const cb of state.listeners) cb(state);
  };

  const loader = new THREE.TextureLoader();

  const onPanoLoaded = (tex) => {
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    // LinearFilter without mipmaps eliminates the classic atan(x,-z) North-seam mip-jump line
    // while preserving 100% razor-sharp native 8K optical detail across 1x-400x viewing!
    tex.generateMipmaps = false;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.anisotropy = Math.max(1, maxAnisotropy);
    tex.needsUpdate = true;
    state.panoTex = tex;
    state.panoWidth = tex.image?.width || (use8k ? 8192 : 4096);
    state.panoHeight = tex.image?.height || (use8k ? 4096 : 2048);
    state.panoReady = true;
    notify();
  };

  loader.load(
    use8k ? PANO_URL_8K : PANO_URL_4K,
    onPanoLoaded,
    undefined,
    () => {
      // Fallback cleanly to 4K WebP if 8K fails on constrained mobile devices
      if (use8k) {
        loader.load(PANO_URL_4K, onPanoLoaded, undefined, () => {});
      }
    }
  );

  loader.load(
    NIGHT_LIGHTS_URL,
    (tex) => {
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.ClampToEdgeWrapping;
      tex.generateMipmaps = false;
      tex.minFilter = THREE.LinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.anisotropy = Math.max(1, maxAnisotropy);
      tex.needsUpdate = true;
      state.lightsTex = tex;
      state.lightsReady = true;
      notify();
    },
    undefined,
    () => {
      // Ignore optional night lights load failure
    }
  );

  sharedAssets = state;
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
uniform float uMoonIllum;      // 0..1 lunar phase illumination (0 = New, 1 = Full)
uniform float uMoonAbove;      // smooth 0..1 when Moon is near/above horizon
uniform float uLunarGlowScale; // 1.0 at 1x wide sky -> 0.0 in telescope eyepiece (>= 8x, ZERO fog in eyepiece!)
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
  float horizonBand = pow(oneMinusAlt, 6.8);
  float lowMist = pow(oneMinusAlt, 16.5);

  // Smooth 5-regime solar elevation envelopes
  float dayF      = smoothstep(-1.5, 11.5, uSunAltDeg);
  float goldenF   = smoothstep(-3.0, 1.5, uSunAltDeg) * (1.0 - smoothstep(4.0, 13.5, uSunAltDeg));
  float twiF      = smoothstep(-15.5, -3.5, uSunAltDeg) * (1.0 - smoothstep(-1.5, 7.5, uSunAltDeg));
  float astroTwi  = smoothstep(-19.0, -10.5, uSunAltDeg) * (1.0 - smoothstep(-6.5, 1.5, uSunAltDeg));
  float nightF    = 1.0 - smoothstep(-13.5, -2.5, uSunAltDeg);

  // Sun directional scattering
  vec3 sunDir = normalize(uSunDirHoriz);
  float cosSun = max(0.0001, dot(d, sunDir));
  vec2 dHor = normalize(vec2(d.x, d.z) + vec2(1e-5, 0.0));
  vec2 sHor = normalize(vec2(sunDir.x, sunDir.z) + vec2(1e-5, 0.0));
  float azMatchSun = max(0.0001, dot(dHor, sHor));

  // Subtle realistic Erzurum city light dome strictly toward NW-N (city valley), while Palandoken S-SW stays dark!
  vec2 cityDir = normalize(vec2(-0.18, -0.98)); // NNW toward Erzurum city center
  float cityAlign = pow(max(0.0001, dot(dHor, cityDir)), 2.2);

  // Moon directional subtle aura (STRICTLY gated by uLunarGlowScale -> ZERO grey fog in eyepiece!)
  vec3 moonDir = normalize(uMoonDirHoriz);
  float cosMoon = max(0.0001, dot(d, moonDir));
  float moonSkyFactor = uMoonIllum * uMoonIllum * uMoonAbove * (1.0 - dayF * 0.85) * uLunarGlowScale;

  // 1. Deep, crisp high-altitude (2040m) astronomical night sky
  vec3 nightZenith  = vec3(0.00055, 0.00105, 0.00245);
  vec3 nightHorizon = vec3(0.0044, 0.0068, 0.0118);
  vec3 nightAirglow = vec3(0.0022, 0.0036, 0.0060) * lowMist;
  vec3 cityGlow     = vec3(0.0085, 0.0056, 0.0032) * cityAlign * lowMist * (0.45 + 0.55 * uLunarGlowScale);
  vec3 nightCol     = (mix(nightZenith, nightHorizon, horizonBand) + nightAirglow + cityGlow) * nightF;

  // 1b. Tight silver lunar aura ONLY at 1x-5x naked eye
  float moonInnerAura = pow(cosMoon, 850.0) * 0.055;
  float moonSoftHalo  = pow(cosMoon, 110.0) * 0.013;
  float moonLowWarm   = smoothstep(0.24, 0.02, max(0.0, moonDir.y));
  vec3 moonGlowTint   = mix(vec3(0.80, 0.88, 1.00), vec3(1.00, 0.88, 0.70), moonLowWarm * 0.55);
  vec3 lunarAureole   = moonGlowTint * (moonInnerAura + moonSoftHalo) * moonSkyFactor;

  // 2. Authentic Blue-Hour & Twilight Arch (cobalt zenith -> Belt of Venus -> warm sunset horizon!)
  vec3 twiZenith  = vec3(0.014, 0.032, 0.095);
  vec3 twiAntiHor = vec3(0.072, 0.074, 0.130);
  vec3 twiSunGlow = vec3(0.56, 0.22, 0.075) * pow(azMatchSun, 2.2) * pow(oneMinusAlt, 4.6);
  vec3 twiAmber   = vec3(0.95, 0.40, 0.11)  * pow(azMatchSun, 5.8) * lowMist;
  vec3 twiCol     = (mix(twiZenith, twiAntiHor, horizonBand) + twiSunGlow + twiAmber) * (twiF * 0.90 + astroTwi * 0.26);

  // 2b. Golden Hour warm horizon scatter
  vec3 goldHorizon = vec3(0.62, 0.34, 0.14) * pow(azMatchSun, 2.4) * pow(oneMinusAlt, 3.8);
  vec3 goldMie     = vec3(0.95, 0.62, 0.30) * pow(cosSun, 10.0) * 0.55;
  vec3 goldCol     = (goldHorizon + goldMie) * goldenF;

  // 3. Crisp 2040m High-Altitude Erzurum Rayleigh Daytime Sky + Mie forward solar aureole
  vec3 dayZenith  = vec3(0.085, 0.225, 0.56);
  vec3 dayHorizon = vec3(0.42, 0.60, 0.82);
  vec3 daySunMie  = vec3(0.78, 0.70, 0.54) * pow(cosSun, 11.0) * 0.58;
  vec3 dayCol     = (mix(dayZenith, dayHorizon, pow(oneMinusAlt, 2.35)) + daySunMie) * dayF;

  float horizMask = smoothstep(-0.025, 0.015, alt);
  vec3 col = (nightCol + lunarAureole + twiCol + goldCol + dayCol) * horizMask * uOpacity;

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

uniform sampler2D uPanoTex;
uniform sampler2D uNightLightsTex;
uniform vec2 uPanoSize;
uniform float uHasPano;
uniform float uHasLights;
uniform vec3 uSunDirHoriz;
uniform float uSunAltDeg;
uniform vec3 uMoonDirHoriz;
uniform float uMoonIllum;
uniform float uMoonAbove;
uniform float uOpacity;

varying vec3 vLocalDir;

// Procedural fallback ridge (visible only for the first ~100ms before erzurum_360.webp finishes loading)
float fallbackRidge(float az) {
  return 0.010 + 0.012 * abs(sin(az * 2.0 + 0.45)) + 0.006 * sin(az * 5.0 - 1.1);
}

// Fast, artifact-free 2D value noise for physical micro-detail (asphalt aggregate, grass, masonry)
float hash21(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}

float vnoise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

// True 5-Tap Optimized GPU Catmull-Rom Bicubic Texture Filter (eliminates bilinear magnification blur!)
vec4 sampleCatmullRomPano(sampler2D tex, vec2 uv, vec2 texSize) {
  vec2 samplePos = uv * texSize;
  vec2 tc1 = floor(samplePos - 0.5) + 0.5;
  vec2 f = samplePos - tc1;
  vec2 f2 = f * f;
  vec2 f3 = f2 * f;

  vec2 w0 = f2 - 0.5 * (f3 + f);
  vec2 w1 = 1.5 * f3 - 2.5 * f2 + 1.0;
  vec2 w3 = 0.5 * (f3 - f2);
  vec2 w2 = 1.0 - w0 - w1 - w3;

  vec2 w12 = w1 + w2;
  vec2 offset12 = w2 / max(w12, vec2(1e-4));

  vec2 invSize = 1.0 / texSize;
  vec2 tc0  = (tc1 - 1.0) * invSize;
  vec2 tc3  = (tc1 + 2.0) * invSize;
  vec2 tc12 = (tc1 + offset12) * invSize;

  // Clamp V strictly inside [0.0005, 0.9995]; U wraps seamlessly around 360°!
  tc0.y  = clamp(tc0.y,  0.0005, 0.9995);
  tc3.y  = clamp(tc3.y,  0.0005, 0.9995);
  tc12.y = clamp(tc12.y, 0.0005, 0.9995);

  float c0  = w12.x * w0.y;
  float c1  = w0.x  * w12.y;
  float c2  = w12.x * w12.y;
  float c3  = w3.x  * w12.y;
  float c4  = w12.x * w3.y;

  vec4 sum =
      texture2D(tex, vec2(tc12.x, tc0.y))  * c0
    + texture2D(tex, vec2(tc0.x,  tc12.y)) * c1
    + texture2D(tex, vec2(tc12.x, tc12.y)) * c2
    + texture2D(tex, vec2(tc3.x,  tc12.y)) * c3
    + texture2D(tex, vec2(tc12.x, tc3.y))  * c4;

  float norm = c0 + c1 + c2 + c3 + c4;
  return max(vec4(0.0), sum / max(norm, 1e-4));
}

void main() {
  #include <logdepthbuf_fragment>
  if (uOpacity <= 0.002) discard;

  vec3 d = normalize(vLocalDir);
  // Exact Right-Handed Horizontal Azimuth: 0 = True North (-Z), +PI/2 = East (+X), PI = South (+Z)
  float az = atan(d.x, -d.z);

  // Smooth 5-phase solar elevation envelopes
  float dayF     = smoothstep(1.0, 13.0, uSunAltDeg);
  float goldenF  = smoothstep(-3.0, 2.0, uSunAltDeg) * (1.0 - smoothstep(4.5, 14.5, uSunAltDeg));
  float twiF     = smoothstep(-13.5, -3.5, uSunAltDeg) * (1.0 - smoothstep(-1.0, 6.5, uSunAltDeg));
  float nightF   = 1.0 - smoothstep(-12.5, -2.0, uSunAltDeg);

  // Directional Sun & Moon alignment in horizontal plane
  vec2 dHor = normalize(vec2(d.x, d.z) + vec2(1e-5, 0.0));
  vec2 sHor = normalize(vec2(uSunDirHoriz.x, uSunDirHoriz.z) + vec2(1e-5, 0.0));
  vec2 mHor = normalize(vec2(uMoonDirHoriz.x, uMoonDirHoriz.z) + vec2(1e-5, 0.0));
  float sunAlign  = dot(dHor, sHor);               // -1 (opposite Sun) .. +1 (toward Sun)
  float sunPos    = 0.5 + 0.5 * sunAlign;          // 0..1
  float moonPos   = 0.5 + 0.5 * dot(dHor, mHor);   // 0..1
  float moonLight = uMoonIllum * uMoonAbove * (1.0 - dayF * 0.85);

  if (uHasPano < 0.5) {
    // Instant lightweight dark terrain silhouette fallback while WebP loads
    if (d.y > fallbackRidge(az)) discard;
    vec3 fbCol = vec3(0.004, 0.006, 0.009) * nightF
               + vec3(0.032, 0.036, 0.055) * twiF
               + vec3(0.085, 0.115, 0.082) * (dayF + goldenF * 0.6);
    gl_FragColor = vec4(fbCol, uOpacity);
    return;
  }

  // Equirectangular UV: u=0.0 -> True North (Az=0°), u=0.25 -> East, u=0.5 -> South, u=0.75 -> West
  // Note: uses Three.js built-in RECIPROCAL_PI2 & RECIPROCAL_PI from <common> (never redefine PI!)
  float u = fract(az * RECIPROCAL_PI2);
  float elev = asin(clamp(d.y, -1.0, 1.0));
  float v = clamp(elev * RECIPROCAL_PI + 0.5, 0.0005, 0.9995);

  // Fast sky-dome skip well above the highest apartment/mountain peak (~+14°)
  if (elev > 0.25) discard;

  // Razor-sharp Catmull-Rom bicubic sampling on 4K panorama + crisp alpha boundary
  vec4 pano = sampleCatmullRomPano(uPanoTex, vec2(u, v), uPanoSize);
  if (pano.a < 0.04) discard;

  // AMD FidelityFX-style Contrast Adaptive Sharpening (CAS) strictly on solid interior pixels
  // (amplifies fine building/window/bus/mountain detail with ZERO ringing along sky silhouette!)
  vec3 albedo = pano.rgb;
  float interiorMask = smoothstep(0.88, 0.99, pano.a);
  if (interiorMask > 0.01) {
    vec2 px = 1.0 / uPanoSize;
    vec3 nN = texture2D(uPanoTex, vec2(u, clamp(v + px.y, 0.0005, 0.9995))).rgb;
    vec3 nS = texture2D(uPanoTex, vec2(u, clamp(v - px.y, 0.0005, 0.9995))).rgb;
    vec3 nE = texture2D(uPanoTex, vec2(u + px.x, v)).rgb;
    vec3 nW = texture2D(uPanoTex, vec2(u - px.x, v)).rgb;
    vec3 mn = min(albedo, min(min(nN, nS), min(nE, nW)));
    vec3 mx = max(albedo, max(max(nN, nS), max(nE, nW)));
    vec3 avgN = (nN + nS + nE + nW) * 0.25;
    // Adaptive weight weakens sharpening on already-clipped high-contrast edges -> zero white halos!
    float localSpan = dot(mx - mn, vec3(0.333));
    float casStrength = (0.24 - 0.14 * smoothstep(0.15, 0.55, localSpan)) * interiorMask;
    albedo = clamp(albedo + (albedo - avgN) * casStrength, mn * 0.96, mx * 1.03 + vec3(0.002));
  }

  // Ultra-subtle world-projected micro-grain strictly in the deep nadir asphalt below observer
  if (elev < -0.18) {
    vec2 groundXZ = d.xz / max(0.04, -d.y);
    float distScale = 1.0 / (1.0 + length(groundXZ) * 0.12);
    float g1 = vnoise2(groundXZ * 28.0) - 0.5;
    float g2 = vnoise2(groundXZ * 84.0 + 13.7) - 0.5;
    float micro = (g1 * 0.55 + g2 * 0.45) * smoothstep(-0.18, -0.45, elev) * distScale;
    albedo = max(vec3(0.0), albedo * (1.0 + micro * 0.08));
  }

  float luma = dot(albedo, vec3(0.2126, 0.7152, 0.0722));

  // Soft nocturnal contrast balance: slightly lifts crushed midday asphalt shadows & tames bright white
  // concrete roofs at night so baked daytime sunlight disappears naturally!
  vec3 softAlbedo = pow(max(albedo, vec3(0.0004)), vec3(0.84));
  // Subtle Purkinje scotopic desaturation in low light (human night vision perceives less vivid chroma!)
  vec3 nightAlbedo = mix(vec3(dot(softAlbedo, vec3(0.2126, 0.7152, 0.0722))), softAlbedo, 0.56);
  vec3 twiAlbedo   = mix(vec3(dot(softAlbedo, vec3(0.2126, 0.7152, 0.0722))), softAlbedo, 0.78);

  // Distance proxy: near horizon (elev ~ 0°..+6°) = distant hills/buildings -> stronger atmospheric perspective;
  // below horizon (elev < -5°) = immediate foreground asphalt/grass right around observer!
  float horizonProx = smoothstep(-0.18, 0.03, elev);

  // -------------------------------------------------------------------------
  // 5-PHASE PHYSICALLY-BASED TIME-OF-DAY RELIGHTING (calibrated for ACES 0.62)
  // -------------------------------------------------------------------------

  float sunPosSafe = max(0.0001, sunPos);

  // 1. Midday (crisp 2040m alpine daylight, natural spring colors + gentle solar directionality)
  float dayDirShade = 0.88 + 0.24 * sunPos;
  vec3 dayLit = albedo * vec3(1.14, 1.15, 1.12) * dayDirShade;
  // Subtle distant Rayleigh aerial perspective on far Palandöken ridges & skyline
  vec3 dayMist = vec3(0.34, 0.50, 0.72);
  dayLit = mix(dayLit, dayMist, horizonProx * 0.14);

  // 2. Golden Hour / Sunrise & Sunset (warm directional amber sun side vs cool lavender-blue shadow side!)
  vec3 goldSunSide    = vec3(1.18, 0.74, 0.42);
  vec3 goldShadowSide = vec3(0.36, 0.42, 0.62);
  vec3 goldTint = mix(goldShadowSide, goldSunSide, smoothstep(0.15, 0.88, sunPos));
  vec3 goldLit = mix(albedo, softAlbedo, 0.30) * goldTint * (0.72 + 0.36 * sunPos);
  // Warm horizon golden haze blending mountains into sunset sky
  vec3 goldHaze = mix(vec3(0.16, 0.17, 0.28), vec3(0.72, 0.36, 0.14), pow(sunPosSafe, 2.2));
  goldLit = mix(goldLit, goldHaze, horizonProx * 0.24);

  // 3. Civil & Nautical Twilight / Blue Hour (deep cobalt-indigo atmosphere + subtle warm sun-horizon rim)
  vec3 twiBaseTint = mix(vec3(0.085, 0.125, 0.225), vec3(0.22, 0.155, 0.145), pow(sunPosSafe, 3.0));
  vec3 twiLit = twiAlbedo * twiBaseTint;
  vec3 twiHaze = mix(vec3(0.032, 0.044, 0.088), vec3(0.26, 0.12, 0.065), pow(sunPosSafe, 3.2));
  twiLit = mix(twiLit, twiHaze, horizonProx * 0.22);

  // 4 & 5. Night (Starlight-only pitch-dark New Moon <-> Cool Silver Full Moonlight!)
  //   - New Moon (moonLight = 0): deep genuine nocturnal silhouette (~0.014..0.020 linear)
  //   - Full Moon (moonLight = 1): natural silver-blue moonlight (~0.048..0.094 linear), directional toward Moon!
  vec3 starlightTint = vec3(0.0145, 0.0195, 0.031);
  vec3 moonlightTint = vec3(0.048, 0.064, 0.094) * (0.72 + 0.56 * moonPos);
  vec3 nightTint = starlightTint + moonlightTint * moonLight;
  // Subtle warm urban bounce toward NW-N Erzurum city direction
  vec2 cityDir = normalize(vec2(-0.18, -0.98));
  float citySide = pow(max(0.0001, dot(dHor, cityDir)), 2.0);
  nightTint += vec3(0.0055, 0.0038, 0.0020) * citySide * horizonProx;
  vec3 nightLit = nightAlbedo * nightTint;
  // Very subtle horizon silhouette integration with dark midnight sky
  vec3 nightHaze = vec3(0.0042, 0.0066, 0.0115) * (1.0 + moonLight * 0.65);
  nightLit = mix(nightLit, nightHaze, horizonProx * 0.14);

  // Smooth energy-conserving blend across all 5 solar phases
  float wSum = max(0.0001, dayF + goldenF + twiF + nightF);
  vec3 litCol = (dayLit * dayF + goldLit * goldenF + twiLit * twiF + nightLit * nightF) / wSum;

  // Emissive Nocturnal Apartment Windows, Bus Depot Doorway & Distant Erzurum Lights
  // Smoothly switch on through late sunset -> Blue Hour -> full night; strictly 0.0 in daylight!
  if (uHasLights > 0.5) {
    float lightsOn = smoothstep(1.2, -7.2, uSunAltDeg);
    if (lightsOn > 0.005) {
      vec3 em = texture2D(uNightLightsTex, vec2(u, v)).rgb;
      // Calibrated realistic residential tungsten/LED luminance (warm & tangible, NEVER neon!)
      litCol += em * (lightsOn * 1.18);
    }
  }

  gl_FragColor = vec4(litCol, pano.a * uOpacity);
}
`;

/**
 * Creates a reusable 360° Photorealistic Erzurum Observatory Panorama + Atmospheric Sky Dome group.
 * Local coordinates follow Right-Handed Horizontal Frame: +X = East, +Y = Up/Zenith, -Z = North.
 */
export function createGroundHorizonDome({
  groundRadius = 4.2,
  skyRadius = 4.5,
  maxAnisotropy = 8,
  maxTextureSize = 8192,
} = {}) {
  const group = new THREE.Group();
  group.name = 'GroundHorizonAndAtmosphereDome';
  group.visible = false;

  const assets = getSharedPanoramaAssets(maxAnisotropy, maxTextureSize);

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

  const groundGeo = new THREE.SphereGeometry(groundRadius, 128, 64);
  const groundUniforms = {
    uPanoTex: { value: assets.panoTex },
    uNightLightsTex: { value: assets.lightsTex },
    uPanoSize: { value: new THREE.Vector2(assets.panoWidth || 4096, assets.panoHeight || 2048) },
    uHasPano: { value: assets.panoReady ? 1.0 : 0.0 },
    uHasLights: { value: assets.lightsReady ? 1.0 : 0.0 },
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
    transparent: true,
    depthWrite: true,
    depthTest: true,
    blending: THREE.NormalBlending,
    toneMapped: false,
  });
  const groundMesh = new THREE.Mesh(groundGeo, groundMat);
  groundMesh.frustumCulled = false;
  groundMesh.renderOrder = 2;
  group.add(groundMesh);

  const onAssetsUpdate = (st) => {
    groundUniforms.uPanoTex.value = st.panoTex;
    groundUniforms.uNightLightsTex.value = st.lightsTex;
    groundUniforms.uPanoSize.value.set(st.panoWidth || 4096, st.panoHeight || 2048);
    groundUniforms.uHasPano.value = st.panoReady ? 1.0 : 0.0;
    groundUniforms.uHasLights.value = st.lightsReady ? 1.0 : 0.0;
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
    skyUniforms.uLunarGlowScale.value = THREE.MathUtils.clamp(lunarGlowScale, 0, 1);
    skyUniforms.uOpacity.value = THREE.MathUtils.clamp(skyOpacity, 0, 1);
    groundUniforms.uOpacity.value = THREE.MathUtils.clamp(groundOpacity, 0, 1);
  }

  return {
    group,
    skyMesh,
    groundMesh,
    update,
    dispose: () => {
      assets.listeners.delete(onAssetsUpdate);
      skyGeo.dispose();
      skyMat.dispose();
      groundGeo.dispose();
      groundMat.dispose();
    },
  };
}
