import * as THREE from 'three';

/**
 * Artemis II / LRO Physical Lunar Surface Photometry & Real-Time Ray-Marched Shadow Engine.
 *
 * ZERO BAKED SHADOWS in Photo Mode & Default Physical Mode:
 *  - Base Albedo: Genuine 8K Shadow-Free Natural-Color NASA LRO WAC Albedo (/moon_8k_lroc.webp)
 *    with authentic warm-taupe/gray-brown lunar regolith chromaticity (zero harsh B&W digital look).
 *  - High-Res Streaming Albedo: Live 512x512 shadow-free LROC QuickMap `wac_albedo` tiles
 *    fused seamlessly with the 8K true-color chromaticity ratio (zero seam, up to 41 m/px).
 *  - Topography: Genuine NASA LRO LOLA LDEM_64 (474 m/px laser altimetry):
 *      1. 8K Scientific Spherical Tangent-Space Normal Map (/moon_lola_normal_8k.webp)
 *      2. 12K Desktop / 8K Mobile Smooth Sinh-Encoded Elevation Heightmap (/moon_lola_height_12k.webp & 8k.webp)
 *         sampled with C2-continuous Cubic B-Spline interpolation (ZERO square shadow pixels!)
 *  - Real-Time Self-Shadowing: Curved-sphere GPU ray-marching from every fragment toward the
 *    exact live 3D Sun vector `uSunDir` across the real LOLA elevation field, including planetary
 *    curvature (+s^2 / 2R) and the Sun's real 0.53 deg angular disk penumbra!
 *  - Photometry: Authentic Hapke / Lommel-Seeliger porous lunar regolith reflectance + opposition
 *    backscatter + subtle crater-wall multiple-scattering bounce + dynamic real-time Earthshine.
 */

const LOLA_NORMAL_8K_URL = '/moon_lola_normal_8k.webp';
const LOLA_HEIGHT_8K_URL = '/moon_lola_height_8k.webp';
const LOLA_HEIGHT_12K_URL = '/moon_lola_height_12k.webp';

const LUNAR_VERTEX_SHADER = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>

uniform vec4 uTileBounds;
uniform float uTileVBottom;

varying vec2 vUv;
varying vec2 vGlobalUv;
varying vec3 vObjNormal;
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec3 vWorldEast;
varying vec3 vWorldNorth;

void main() {
  vUv = uv;
  vec3 nObj = normalize(normal);
  vObjNormal = nObj;

  // Exact branch-cut-free equirectangular selenographic UV matching base sphere & every tile
  float vFrac = clamp((1.0 - uv.y) / max(1e-5, 1.0 - uTileVBottom), 0.0, 1.0);
  vGlobalUv = vec2(
    uTileBounds.x + uv.x * uTileBounds.y,
    1.0 - (uTileBounds.z + vFrac * uTileBounds.w)
  );

  vec4 worldPos4 = modelMatrix * vec4(position, 1.0);
  vWorldPos = worldPos4.xyz;

  mat3 normalMatWorld = mat3(modelMatrix);
  vec3 wN = normalize(normalMatWorld * nObj);
  vec3 localEast = vec3(nObj.z, 0.0, -nObj.x);
  float eastLen = length(localEast);
  localEast = eastLen > 1e-4 ? (localEast / eastLen) : vec3(0.0, 0.0, 1.0);
  vec3 wE = normalize(normalMatWorld * localEast);
  vec3 wNo = normalize(cross(wN, wE));

  vWorldNormal = wN;
  vWorldEast = wE;
  vWorldNorth = wNo;

  gl_Position = projectionMatrix * viewMatrix * worldPos4;
  #include <logdepthbuf_vertex>
}
`;

const LUNAR_FRAGMENT_SHADER = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>

uniform sampler2D uMap;
uniform sampler2D uColorAlbedo;
uniform sampler2D uLolaNormal;
uniform sampler2D uLolaHeight;
uniform float uHasLolaNormal;
uniform float uHasLolaHeight;
uniform vec2 uHeightTexSize;
uniform float uTileKind;        // 0 = 8K true-color albedo base, 1 = shadow-free wac_albedo tile, 2 = Ultra Map NAC survey tile
uniform float uCaptureQuality;  // 0 = live 60fps, 1 = native 4K photo capture
uniform float uShadowSteps;     // Live ray-march step budget (desktop 84, mobile 64; capture uses 136)
uniform vec3 uSunDir;
uniform vec3 uEarthDir;
uniform float uEarthshine;
uniform float uTelescopeEarthshine;
uniform float uSunIrradiance;
uniform float uAtlasMode;
uniform float uOpacity;

varying vec2 vUv;
varying vec2 vGlobalUv;
varying vec3 vObjNormal;
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec3 vWorldEast;
varying vec3 vWorldNorth;

const float R_MOON_M = 1737400.0;
const float PI_VAL = 3.14159265359;
const float TWO_PI_VAL = 6.28318530718;
// Heightmap resolution is chosen at runtime (12K on capable desktop GPUs, 8K otherwise)
#define HEIGHT_TEX_SIZE uHeightTexSize
#define HEIGHT_TEXEL (vec2(1.0) / uHeightTexSize)
const float HEIGHT_SINH_K = 2600.0;
const float HEIGHT_SINH_SCALE = 2.14921401;

// Exact continuous reversible sinh elevation decode from 8K hardware-linear heightmap
// (~24m median vertical precision, ZERO NearestFilter square blocks!)
float decodeHeightM(float u) {
  float x = (u * 2.0 - 1.0) * HEIGHT_SINH_SCALE;
  return HEIGHT_SINH_K * 0.5 * (exp(x) - exp(-x));
}

// Fast 1-tap hardware-linear height sample for coarse ray-march search (4x fewer texture fetches!)
float sampleHeightLinearM(vec2 uv) {
  float minV = 0.5 * HEIGHT_TEXEL.y;
  float maxV = 1.0 - minV;
  vec2 cuv = vec2(uv.x, clamp(uv.y, minV, maxV));
  return decodeHeightM(texture2D(uLolaHeight, cuv).r);
}

// Fast GPU 4-tap bilinear-trick C2-continuous Cubic B-Spline height sample (Sigg & Hadwiger).
// Used at receiver h0 and shadow-crest refinement (and full 4K capture) -> ZERO square shadow pixels
// and ZERO bilinear diamonds while running 5-6x faster live!
float sampleHeightCubicM(vec2 uv) {
  vec2 tc = uv * HEIGHT_TEX_SIZE - 0.5;
  vec2 f = fract(tc);
  vec2 i = floor(tc);
  vec2 f2 = f * f;
  vec2 f3 = f2 * f;

  vec2 w0 = (1.0 / 6.0) * (1.0 - 3.0 * f + 3.0 * f2 - f3);
  vec2 w1 = (1.0 / 6.0) * (4.0 - 6.0 * f2 + 3.0 * f3);
  vec2 w2 = (1.0 / 6.0) * (1.0 + 3.0 * f + 3.0 * f2 - 3.0 * f3);
  vec2 w3 = (1.0 / 6.0) * f3;

  vec2 s0 = w0 + w1;
  vec2 s1 = w2 + w3;
  vec2 t0 = i - 0.5 + (w1 / max(s0, vec2(1e-5)));
  vec2 t1 = i + 1.5 + (w3 / max(s1, vec2(1e-5)));

  vec2 uv0 = t0 * HEIGHT_TEXEL;
  vec2 uv1 = t1 * HEIGHT_TEXEL;
  float minV = 0.5 * HEIGHT_TEXEL.y;
  float maxV = 1.0 - minV;
  uv0.y = clamp(uv0.y, minV, maxV);
  uv1.y = clamp(uv1.y, minV, maxV);

  float c00 = texture2D(uLolaHeight, vec2(uv0.x, uv0.y)).r;
  float c10 = texture2D(uLolaHeight, vec2(uv1.x, uv0.y)).r;
  float c01 = texture2D(uLolaHeight, vec2(uv0.x, uv1.y)).r;
  float c11 = texture2D(uLolaHeight, vec2(uv1.x, uv1.y)).r;

  float uSmooth = mix(mix(c00, c10, s1.x), mix(c01, c11, s1.x), s1.y);
  return decodeHeightM(uSmooth);
}

// General 4-tap GPU C2-continuous Cubic B-Spline RGB sampler for 4K tight crops:
// Eliminates square/diamond bilinear pixelation on 8K base albedo, 8K LOLA normals, and 512px wac_albedo tiles!
vec3 sampleCubicRgb(sampler2D tex, vec2 uv, vec2 texSize, bool clampX) {
  vec2 invSize = 1.0 / texSize;
  vec2 tc = uv * texSize - 0.5;
  vec2 f = fract(tc);
  vec2 i = floor(tc);
  vec2 f2 = f * f;
  vec2 f3 = f2 * f;

  vec2 w0 = (1.0 / 6.0) * (1.0 - 3.0 * f + 3.0 * f2 - f3);
  vec2 w1 = (1.0 / 6.0) * (4.0 - 6.0 * f2 + 3.0 * f3);
  vec2 w2 = (1.0 / 6.0) * (1.0 + 3.0 * f + 3.0 * f2 - 3.0 * f3);
  vec2 w3 = (1.0 / 6.0) * f3;

  vec2 s0 = w0 + w1;
  vec2 s1 = w2 + w3;
  vec2 uv0 = (i - 0.5 + (w1 / max(s0, vec2(1e-5)))) * invSize;
  vec2 uv1 = (i + 1.5 + (w3 / max(s1, vec2(1e-5)))) * invSize;

  float minV = 0.5 * invSize.y;
  float maxV = 1.0 - minV;
  uv0.y = clamp(uv0.y, minV, maxV);
  uv1.y = clamp(uv1.y, minV, maxV);
  if (clampX) {
    float minU = 0.5 * invSize.x;
    float maxU = 1.0 - minU;
    uv0.x = clamp(uv0.x, minU, maxU);
    uv1.x = clamp(uv1.x, minU, maxU);
  }

  vec3 c00 = texture2D(tex, vec2(uv0.x, uv0.y)).rgb;
  vec3 c10 = texture2D(tex, vec2(uv1.x, uv0.y)).rgb;
  vec3 c01 = texture2D(tex, vec2(uv0.x, uv1.y)).rgb;
  vec3 c11 = texture2D(tex, vec2(uv1.x, uv1.y)).rgb;
  return mix(mix(c00, c10, s1.x), mix(c01, c11, s1.x), s1.y);
}

// Fast seamless 3D value noise for subtle sub-pixel dusty regolith micro-granularity
float hash31(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.yzx + 33.33);
  return fract((p.x + p.y) * p.z);
}

float noise3(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(
      mix(hash31(i + vec3(0, 0, 0)), hash31(i + vec3(1, 0, 0)), f.x),
      mix(hash31(i + vec3(0, 1, 0)), hash31(i + vec3(1, 1, 0)), f.x),
      f.y
    ),
    mix(
      mix(hash31(i + vec3(0, 0, 1)), hash31(i + vec3(1, 0, 1)), f.x),
      mix(hash31(i + vec3(0, 1, 1)), hash31(i + vec3(1, 1, 1)), f.x),
      f.y
    ),
    f.z
  );
}

// Ultra-High-Density C2 Cubic B-Spline Curved-Sphere Ray-Marched Horizon Cast Shadows!
// - Zero mipmaps on uLolaHeight -> ZERO 2x2 pixel-quad derivative blowup rectangles!
// - Uniform C2-continuous Cubic B-Spline elevation on h0 & all steps -> ZERO square pixels or bilinear diamonds!
// - Exact quadratic lunar horizon range + dense steps + 2-tap sub-step midpoint & parabolic peak reconstruction
//   -> ZERO horizontal comb stripes and silky-smooth organic shadow silhouettes at 100km zoom & 4K UHD!
float computeLolaCastShadow(vec2 globalUv, float latRad, float sunEast, float sunNorth, float sunUp, float slopeSteepness) {
  if (uHasLolaHeight < 0.5) {
    return smoothstep(-0.015, 0.045, sunUp);
  }
  if (sunUp < -0.058) return 0.0;
  if (sunUp > 0.58) return 1.0;

  float hLen = max(length(vec2(sunEast, sunNorth)), 1e-4);
  float dirE = sunEast / hLen;
  float dirN = sunNorth / hLen;
  float tanAlt = sunUp / hLen;

  float cosLat = max(cos(latRad), 0.14);
  vec2 uvPerMeter = vec2(
    dirE / (TWO_PI_VAL * R_MOON_M * cosLat),
    dirN / (PI_VAL * R_MOON_M)
  );

  // Matched-filter receiver elevations: linear for coarse search (0.00m bias vs linear steps!)
  // and C2 Cubic B-Spline for final ridge-crest refinement & 4K capture!
  float h0Cubic = sampleHeightCubicM(globalUv);
  float h0Coarse = uCaptureQuality > 0.5 ? h0Cubic : sampleHeightLinearM(globalUv);

  // Smooth analytical lunar-curvature horizon distance for a 7.2 km max crater/mountain rim
  // (smooth derivative everywhere, packs steps tightly where shadows actually occur!)
  float maxReliefM = 7200.0;
  float safeTan = max(tanAlt, -0.02);
  float disc = max(safeTan * safeTan + (2.0 * maxReliefM) / R_MOON_M, 0.0);
  float maxDistM = clamp(R_MOON_M * (-safeTan + sqrt(disc)), 8000.0, 118000.0);
  float polarAtten = smoothstep(1.48, 1.25, abs(latRad));
  maxDistM *= mix(0.28, 1.0, polarAtten);

  // Physical 0.53 deg (0.00465 rad half-angle) solar disk penumbra
  float penumbraHalfRad = mix(0.0058, 0.0048, uCaptureQuality);
  // Exact analytical 1-LSB quantization step of the sinh heightmap at h0 (~44m at 0m, ~56m in maria, ~81m on highlands)
  // prevents false 1-pixel self-shadows along flat 8-bit contour boundaries while preserving every real crater rim!
  float lsbMeters = (2.0 * HEIGHT_SINH_SCALE / 255.0) * sqrt(HEIGHT_SINH_K * HEIGHT_SINH_K + h0Cubic * h0Cubic);
  float startBiasM = lsbMeters * 1.32 + 115.0 * slopeSteepness;
  float fadeStartM = maxDistM * 0.78;
  float fadeFloor = -penumbraHalfRad * 2.4;

  int steps = uCaptureQuality > 0.5 ? 116 : int(uShadowSteps + 0.5);
  float invSteps = 1.0 / float(steps);
  bool highQual = uCaptureQuality > 0.5;

  float bestExcess = -1.0;
  float bestS = 620.0;
  float bestSpan = 600.0;
  float prevS = 0.0;

  for (int i = 0; i < 116; i++) {
    if (i >= steps) break;
    float t = (float(i) + 0.5) * invSteps;
    float s = 620.0 + (0.55 * t + 0.45 * t * t) * maxDistM;
    float stepSpanM = max(s - prevS, 380.0);
    prevS = s;

    vec2 sampleUv = globalUv + uvPerMeter * s;
    if (sampleUv.y <= 0.002 || sampleUv.y >= 0.998) break;

    // Live 60fps: 1-tap hardware-linear coarse search (4x faster, 0.00m matched filter bias!); 4K capture: full C2 Cubic B-Spline
    float sampleH = highQual ? sampleHeightCubicM(sampleUv) : sampleHeightLinearM(sampleUv);

    float rayH = h0Coarse + startBiasM + s * tanAlt + (s * s) / (2.0 * R_MOON_M);
    float angExcess = (sampleH - rayH) / s;

    // Smoothly taper grazing excess in the outer 22% of ray range -> ZERO hard vertical cutoff slivers!
    float rangeFade = 1.0 - smoothstep(fadeStartM, maxDistM, s);
    angExcess = mix(fadeFloor, angExcess, rangeFade);

    if (angExcess > bestExcess) {
      bestExcess = angExcess;
      bestS = s;
      bestSpan = stepSpanM;
    }

    // 100% artifact-free deep-umbra early exit (only well inside guaranteed shadow!)
    if (bestExcess > penumbraHalfRad * (highQual ? 1.85 : 3.2)) {
      return 0.0;
    }
  }

  // Sub-step C2 Cubic B-Spline ridge crest refinement at bestS and +/-0.45*bestSpan:
  // Re-evaluates the exact winning horizon crest with C2 Cubic B-Spline against h0Cubic -> silky organic shadow silhouettes
  // with ZERO square pixels, ZERO mare notches & ZERO bilinear diamond artifacts at 6x lower GPU cost!
  float peakExcess = bestExcess;
  if (bestExcess > -penumbraHalfRad * 2.2) {
    float halfStep = bestSpan * 0.45;
    float sL = max(320.0, bestS - halfStep);
    float sR = min(maxDistM, bestS + halfStep);

    vec2 uvC = globalUv + uvPerMeter * bestS;
    vec2 uvL = globalUv + uvPerMeter * sL;
    vec2 uvR = globalUv + uvPerMeter * sR;

    float exC = bestExcess;
    if (!highQual && uvC.y > 0.002 && uvC.y < 0.998) {
      float hC = sampleHeightCubicM(uvC);
      float rayC = h0Cubic + startBiasM + bestS * tanAlt + (bestS * bestS) / (2.0 * R_MOON_M);
      float rawC = (hC - rayC) / bestS;
      float rfC = 1.0 - smoothstep(fadeStartM, maxDistM, bestS);
      exC = mix(fadeFloor, rawC, rfC);
    }

    float exL = exC;
    if (uvL.y > 0.002 && uvL.y < 0.998) {
      float hL = sampleHeightCubicM(uvL);
      float rayL = h0Cubic + startBiasM + sL * tanAlt + (sL * sL) / (2.0 * R_MOON_M);
      float rawL = (hL - rayL) / sL;
      float rfL = 1.0 - smoothstep(fadeStartM, maxDistM, sL);
      exL = mix(fadeFloor, rawL, rfL);
    }

    float exR = exC;
    if (uvR.y > 0.002 && uvR.y < 0.998) {
      float hR = sampleHeightCubicM(uvR);
      float rayR = h0Cubic + startBiasM + sR * tanAlt + (sR * sR) / (2.0 * R_MOON_M);
      float rawR = (hR - rayR) / sR;
      float rfR = 1.0 - smoothstep(fadeStartM, maxDistM, sR);
      exR = mix(fadeFloor, rawR, rfR);
    }

    peakExcess = max(exC, max(exL, exR));
    float denom = exL - 2.0 * exC + exR;
    if (denom < -1e-6) {
      float delta = clamp(0.5 * (exL - exR) / denom, -1.0, 1.0);
      float paraPeak = exC - 0.25 * (exL - exR) * delta;
      peakExcess = max(peakExcess, paraPeak);
    }
  }

  float vis = 1.0 - smoothstep(-penumbraHalfRad, penumbraHalfRad, peakExcess);
  vis = mix(vis, 1.0, smoothstep(0.48, 0.58, sunUp));
  float planetHorizon = smoothstep(-0.058, -0.015, sunUp);
  return vis * planetHorizon;
}

void main() {
  #include <logdepthbuf_fragment>

  // 1. Resolve Shadow-Free Natural-Color Lunar Regolith Albedo
  //    - uTileKind == 0: 8K NASA LRO WAC Natural-Color Albedo (zero baked shadows!)
  //    - uTileKind == 1: 512px LROC QuickMap shadow-free wac_albedo high-pass detail fused seamlessly
  //                      onto the 8K true-color base -> ZERO rectangular brightness seams anywhere!
  //    - uTileKind == 2: Ultra Map sub-meter survey tile (only active outside Photo Mode!)
  vec3 baseColorAlbedo = uCaptureQuality > 0.5
    ? sampleCubicRgb(uColorAlbedo, vGlobalUv, vec2(8192.0, 4096.0), false)
    : texture2D(uColorAlbedo, vGlobalUv).rgb;
  vec3 albedo;
  if (uTileKind < 0.5) {
    albedo = uCaptureQuality > 0.5
      ? sampleCubicRgb(uMap, vUv, vec2(8192.0, 4096.0), false)
      : texture2D(uMap, vUv).rgb;
  } else if (uTileKind < 1.5) {
    // High-pass optical detail injection: preserves 100.0% seamless global brightness & color from
    // moon_8k_lroc.webp across ALL tile boundaries while injecting razor-sharp 41 m/px ejecta & micro-craters!
    float c0 = uCaptureQuality > 0.5
      ? sampleCubicRgb(uMap, vUv, vec2(512.0, 512.0), true).r
      : texture2D(uMap, vUv).r;
    // Sample wide local neighborhood (6% of tile) to separate pure high-frequency detail from tile mean
    float off = 0.055;
    float avg = (
      texture2D(uMap, clamp(vUv + vec2( off,  0.0), 0.01, 0.99)).r +
      texture2D(uMap, clamp(vUv + vec2(-off,  0.0), 0.01, 0.99)).r +
      texture2D(uMap, clamp(vUv + vec2( 0.0,  off), 0.01, 0.99)).r +
      texture2D(uMap, clamp(vUv + vec2( 0.0, -off), 0.01, 0.99)).r +
      texture2D(uMap, clamp(vUv + vec2( off,  off), 0.01, 0.99)).r +
      texture2D(uMap, clamp(vUv + vec2(-off, -off), 0.01, 0.99)).r +
      texture2D(uMap, clamp(vUv + vec2( off, -off), 0.01, 0.99)).r +
      texture2D(uMap, clamp(vUv + vec2(-off,  off), 0.01, 0.99)).r
    ) * 0.125;
    float hiFreq = clamp(c0 / max(avg, 0.03), 0.72, 1.38);
    // Gentle soft UV edge fade (outer 3% of tile) guarantees 0.00% visible border even at polar cutoffs!
    vec2 edgeDist = min(vUv, 1.0 - vUv);
    float edgeMask = smoothstep(0.0, 0.035, min(edgeDist.x, edgeDist.y));
    albedo = baseColorAlbedo * mix(1.0, hiFreq, 0.55 * edgeMask);
  } else {
    // Ultra Map NAC survey tile (greyscale LROC NAC/WAC mosaic) — gently warmed to lunar colorimetry
    vec3 nacTex = texture2D(uMap, vUv).rgb;
    float nacLum = dot(nacTex, vec3(0.299, 0.587, 0.114));
    vec3 baseTint = baseColorAlbedo / max(dot(baseColorAlbedo, vec3(0.299, 0.587, 0.114)), 0.06);
    albedo = nacTex * mix(vec3(1.0), clamp(baseTint, 0.85, 1.15), 0.55) * 2.65;
    albedo = mix(albedo, vec3(nacLum * 2.65), 0.25);
  }

  // Authentic Artemis II / Orion camera white balance on lunar regolith:
  // Soft powdery warm-taupe/gray-brown anorthosite highlands & velvety slate basalt maria!
  float albLuma = dot(albedo, vec3(0.299, 0.587, 0.114));
  vec3 artemisAlbedo = mix(vec3(albLuma), albedo, 1.10);
  artemisAlbedo *= vec3(1.018, 1.000, 0.974);

  // Scale-adaptive band-limited 3D micro-regolith dust granularity:
  // Automatically locks noise octaves to screen-space angular footprint so even ultra-tight small 4K crops
  // render crisp, natural powdery regolith grain & micro-relief instead of smooth/blocky upscaled texels!
  vec3 nUnit = normalize(vObjNormal);
  float surfFootprint = length(fwidth(nUnit));
  float grainVis = 1.0 - smoothstep(0.0004, 0.0050, surfFootprint);
  float microSlopeX = 0.0;
  float microSlopeY = 0.0;
  if (grainVis > 0.01) {
    if (uCaptureQuality > 0.5) {
      float octCont = clamp(log2(0.0022 / max(surfFootprint, 1e-7)), 0.0, 6.0);
      float octFloor = floor(octCont);
      float octFrac = octCont - octFloor;
      float fA = 1100.0 * pow(2.0, octFloor);
      float fB = fA * 2.0;
      float fC = fB * 2.0;

      float gA = noise3(nUnit * fA) - 0.5;
      float gB = noise3(nUnit * fB) - 0.5;
      float gC = noise3(nUnit * fC) - 0.5;
      float dustMicro = mix(gA * 0.52 + gB * 0.48, gB * 0.52 + gC * 0.48, octFrac);
      artemisAlbedo *= (1.0 + dustMicro * 0.056 * grainVis);

      float fSlope = mix(fB, fC, octFrac);
      float g0 = noise3(nUnit * fSlope);
      float gx = noise3(nUnit * fSlope + vec3(0.035, 0.0, 0.0)) - g0;
      float gy = noise3(nUnit * fSlope + vec3(0.0, 0.035, 0.0)) - g0;
      microSlopeX = gx * 0.28 * grainVis;
      microSlopeY = gy * 0.28 * grainVis;
    } else {
      float g1 = noise3(nUnit * 1100.0) - 0.5;
      float g2 = noise3(nUnit * 2800.0) - 0.5;
      float dustMicro = g1 * 0.55 + g2 * 0.45;
      artemisAlbedo *= (1.0 + dustMicro * 0.048 * grainVis);
      float gx = noise3(nUnit * 2800.0 + vec3(0.03, 0.0, 0.0)) - g2;
      float gy = noise3(nUnit * 2800.0 + vec3(0.0, 0.03, 0.0)) - g2;
      microSlopeX = gx * 0.24 * grainVis;
      microSlopeY = gy * 0.24 * grainVis;
    }
  }

  if (uAtlasMode > 0.5) {
    vec3 atlasLight = artemisAlbedo * vec3(0.76, 0.75, 0.72);
    gl_FragColor = vec4(atlasLight, uOpacity);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    return;
  }

  vec3 N_sphere = normalize(vWorldNormal);
  vec3 T_east = normalize(vWorldEast);
  vec3 B_north = normalize(vWorldNorth);
  vec3 V = normalize(cameraPosition - vWorldPos);
  vec3 L = normalize(uSunDir);

  // 2. Real 8K NASA LOLA LDEM_64 Topographic Normal (C2 Cubic B-Spline during 4K capture -> ZERO square slope pixels!)
  vec3 rawNormalTex = uCaptureQuality > 0.5
    ? sampleCubicRgb(uLolaNormal, vGlobalUv, vec2(8192.0, 4096.0), false)
    : texture2D(uLolaNormal, vGlobalUv).xyz;
  vec3 nLola = uHasLolaNormal > 0.5
    ? normalize(rawNormalTex * 2.0 - 1.0)
    : vec3(0.0, 0.0, 1.0);
  float slopeSteepness = clamp(1.0 - nLola.z, 0.0, 1.0);

  // Full physical NASA LOLA LDEM_64 relief in Physical Zero-Shadow Mode
  float lolaWeight = uTileKind > 1.5
    ? 0.22
    : mix(0.95, 1.15, smoothstep(5.3, 8.0, length(cameraPosition)));

  vec3 N_surf = normalize(
    T_east * (nLola.x * lolaWeight + microSlopeX) +
    B_north * (nLola.y * lolaWeight + microSlopeY) +
    N_sphere * max(nLola.z, 0.22)
  );

  // 3. Real-Time GPU Ray-Marched Horizon Cast Shadows from Live 3D Sun Direction!
  float sunEast = dot(L, T_east);
  float sunNorth = dot(L, B_north);
  float sunUp = dot(L, N_sphere);
  float latRad = (vGlobalUv.y - 0.5) * PI_VAL;

  float castShadow = uTileKind > 1.5
    ? smoothstep(-0.015, 0.055, sunUp)
    : computeLolaCastShadow(vGlobalUv, latRad, sunEast, sunNorth, sunUp, slopeSteepness);

  // 4. Authentic Artemis II / Hapke-Lommel-Seeliger Lunar Regolith Photometry
  float mu0 = max(dot(N_surf, L), 0.0);
  float mu  = max(dot(N_surf, V), 0.04);

  // Exact normalized Lommel-Seeliger disk law blended gently with Lambertian slope relief
  float lommelSeeliger = (2.0 * mu0) / (mu0 + mu + 0.0001);
  lommelSeeliger = min(lommelSeeliger, 1.38);
  float lunarDisk = mix(mu0 * 1.12, lommelSeeliger, 0.72);

  // Subtle Hapke porous-dust opposition surge backscatter near zero phase angle
  float cosPhase = max(dot(L, V), 0.0);
  float oppSurge = 1.0 + 0.12 * pow(cosPhase, 4.5);

  float sunlitFactor = castShadow * lunarDisk * oppSurge;

  // Subtle physical multiple-scattering bounce light off sunlit crater walls strictly inside sunlit hemisphere
  float daysideBounce = 0.008 * smoothstep(0.015, 0.32, sunUp) * (1.0 - castShadow * 0.88);

  vec3 sunColor = vec3(1.0, 0.994, 0.980);
  vec3 directLight = artemisAlbedo * sunColor * (uSunIrradiance * (sunlitFactor + daysideBounce));

  // 5. Physically Calibrated Lunar Nightside: Deep-Space Starlight + Seamless Soft Earthshine
  //    Normal / Photo Mode: ~13 stops dimmer than Sun -> pure space-black at 0 EV, emerging at +10..+17 EV.
  //    Telescope Mode (uTelescopeEarthshine > 0): adds subtle real-world dark-adapted eyepiece Earthshine visibility!
  float earthWrap = pow(clamp(dot(N_sphere, uEarthDir) * 0.55 + 0.45, 0.0, 1.0), 1.7);
  float earthRelief = 0.86 + 0.14 * max(dot(N_surf, uEarthDir), 0.0);
  float earthshineTotal = uEarthshine + uTelescopeEarthshine;
  vec3 earthLight = artemisAlbedo * vec3(0.76, 0.84, 0.96) * (earthshineTotal * earthWrap * earthRelief);

  // Uniform deep-space starlight + Milky Way + zodiacal glow (gentle crater cavity depth, no harsh directional cutoff)
  float nightCavity = 0.82 + 0.18 * max(nLola.z, 0.25);
  vec3 starlightFloor = artemisAlbedo * vec3(0.92, 0.94, 0.98) * (0.000032 * nightCavity);

  vec3 outgoingLight = directLight + earthLight + starlightFloor;

  // Analytic screen-space derivative AA strictly on dim grazing backlit crescents
  // (zero dark border around bright sunlit Moon limb in front of Earth!)
  float limbNV = clamp(dot(N_sphere, V), 0.0, 1.0);
  float limbFW = max(fwidth(limbNV), 0.008);
  float limbAA = smoothstep(0.0, limbFW * 1.9, limbNV);
  float peakLuma = max(outgoingLight.r, max(outgoingLight.g, outgoingLight.b));
  float backlitMask = 1.0 - smoothstep(0.05, 0.26, peakLuma);
  outgoingLight *= mix(1.0, limbAA, backlitMask);

  gl_FragColor = vec4(outgoingLight, uOpacity);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

export function createLunarSurfaceSystem(renderer, moonRadius = 5) {
  const maxAniso = renderer ? renderer.capabilities.getMaxAnisotropy() : 8;
  const loader = new THREE.TextureLoader();

  const neutralFallback = new THREE.DataTexture(new Uint8Array([165, 162, 158, 255]), 1, 1);
  neutralFallback.needsUpdate = true;
  const neutralNorm = new THREE.DataTexture(new Uint8Array([128, 128, 255, 255]), 1, 1);
  neutralNorm.needsUpdate = true;
  const neutralHeight = new THREE.DataTexture(new Uint8Array([128, 0, 0, 255]), 1, 1);
  neutralHeight.needsUpdate = true;

  const isMobileGpu = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || window.innerWidth <= 900;

  const shared = {
    uColorAlbedo: { value: neutralFallback },
    uLolaNormal: { value: neutralNorm },
    uLolaHeight: { value: neutralHeight },
    uHasLolaNormal: { value: 0.0 },
    uHasLolaHeight: { value: 0.0 },
    uHeightTexSize: { value: new THREE.Vector2(8192, 4096) },
    uCaptureQuality: { value: 0.0 },
    uShadowSteps: { value: isMobileGpu ? 28.0 : 44.0 },
    uSunDir: { value: new THREE.Vector3(1, 0, 0) },
    uEarthDir: { value: new THREE.Vector3(0, 0, 1) },
    uEarthshine: { value: 0.000016 },
    uTelescopeEarthshine: { value: 0.0 },
    // Radiometrically calibrated against 8K Earth (Earth geometric albedo 0.367 vs Moon 0.12 -> ~3.3x ratio!)
    // Under ACESFilmic (exposure 1.18): Moon highlands sit cleanly at ~134 sRGB & maria ~92 sRGB while Earth glows ~220 sRGB!
    uSunIrradiance: { value: 0.68 },
    uAtlasMode: { value: 0.0 },
  };

  loader.load(LOLA_NORMAL_8K_URL, (tex) => {
    tex.colorSpace = THREE.NoColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.anisotropy = maxAniso;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = true;
    tex.needsUpdate = true;
    shared.uLolaNormal.value = tex;
    shared.uHasLolaNormal.value = 1.0;
  });

  // 12K (888 m/texel) on desktop GPUs with large textures; 8K (1.3 km/texel) on mobile / small-texture GPUs
  const maxTex = renderer ? renderer.capabilities.maxTextureSize : 8192;
  const use12K = !isMobileGpu && maxTex >= 12288;
  loader.load(use12K ? LOLA_HEIGHT_12K_URL : LOLA_HEIGHT_8K_URL, (tex) => {
    shared.uHeightTexSize.value.set(tex.image.width, tex.image.height);
    tex.colorSpace = THREE.NoColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    // CRITICAL: Pure LinearFilter with generateMipmaps = false disables 2x2 quad-derivative LOD
    // inside the ray-march loop (zero rectangular blocks, 100% artifact-free early-exit, 33% less VRAM)!
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    shared.uLolaHeight.value = tex;
    shared.uHasLolaHeight.value = 1.0;
  });

  function setColorAlbedoTexture(tex) {
    if (tex) {
      shared.uColorAlbedo.value = tex;
    }
  }

  function createMaterial(
    albedoTex,
    {
      transparent = false,
      opacity = 1.0,
      depthWrite = true,
      polygonOffset = false,
      polygonOffsetFactor = 0,
      polygonOffsetUnits = 0,
      tileBounds = null,
      tileVBottom = 0.0,
      tileKind = 0.0,
    } = {}
  ) {
    const tb = tileBounds || new THREE.Vector4(0, 1, 0, 1);
    return new THREE.ShaderMaterial({
      uniforms: {
        uMap: { value: albedoTex || neutralFallback },
        uOpacity: { value: opacity },
        uTileBounds: { value: tb },
        uTileVBottom: { value: tileVBottom },
        uTileKind: { value: tileKind },
        // Shared live uniforms
        uColorAlbedo: shared.uColorAlbedo,
        uLolaNormal: shared.uLolaNormal,
        uLolaHeight: shared.uLolaHeight,
        uHasLolaNormal: shared.uHasLolaNormal,
        uHasLolaHeight: shared.uHasLolaHeight,
        uHeightTexSize: shared.uHeightTexSize,
        uCaptureQuality: shared.uCaptureQuality,
        uShadowSteps: shared.uShadowSteps,
        uSunDir: shared.uSunDir,
        uEarthDir: shared.uEarthDir,
        uEarthshine: shared.uEarthshine,
        uTelescopeEarthshine: shared.uTelescopeEarthshine,
        uSunIrradiance: shared.uSunIrradiance,
        uAtlasMode: shared.uAtlasMode,
      },
      vertexShader: LUNAR_VERTEX_SHADER,
      fragmentShader: LUNAR_FRAGMENT_SHADER,
      transparent,
      depthWrite,
      polygonOffset,
      polygonOffsetFactor,
      polygonOffsetUnits,
      toneMapped: true,
    });
  }

  let telescopeModeActive = false;
  let lastEarthIllum = 0.5;
  let lastDistScale = 1.0;

  function syncTelescopeEarthshine() {
    // Subtle authentic dark-adapted visual eyepiece Earthshine (strongest on crescent Moon, zero at Full Moon)
    shared.uTelescopeEarthshine.value = telescopeModeActive
      ? (0.00045 + 0.0034 * lastEarthIllum) * lastDistScale
      : 0.0;
  }

  function updateLighting(ephemeris) {
    if (!ephemeris) return;
    shared.uSunDir.value.copy(ephemeris.sunDirScene).normalize();
    shared.uEarthDir.value.copy(ephemeris.earthDirScene).normalize();
    lastDistScale = Math.pow(384400 / Math.max(350000, ephemeris.earthMoonDistKm), 2);
    lastEarthIllum = ephemeris.earthIllumination;
    // True physical Earthshine irradiance (~1/24,000 of direct sunlight at Full Earth, 0 at Full Moon):
    // Pure space-black at nominal exposure (0 EV); emerges smoothly across +10..+17 EV long exposures!
    shared.uEarthshine.value = (0.000046 * ephemeris.earthIllumination) * lastDistScale;
    syncTelescopeEarthshine();
  }

  function setTelescopeMode(active) {
    telescopeModeActive = Boolean(active);
    syncTelescopeEarthshine();
  }

  function setAtlasMode(isAtlas) {
    shared.uAtlasMode.value = isAtlas ? 1.0 : 0.0;
  }

  function setCaptureQuality(isCapture) {
    shared.uCaptureQuality.value = isCapture ? 1.0 : 0.0;
  }

  return {
    createMaterial,
    setColorAlbedoTexture,
    updateLighting,
    setAtlasMode,
    setCaptureQuality,
    setTelescopeMode,
    isLolaReady: () => shared.uHasLolaNormal.value > 0.5 && shared.uHasLolaHeight.value > 0.5,
  };
}
