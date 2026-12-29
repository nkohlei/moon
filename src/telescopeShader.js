import * as THREE from 'three';

/**
 * Real-Time Optical Telescope Eyepiece & Scientific Astrophotography Post-Processing Pipeline
 * (Single-Pass GLSL, 60 FPS + Native 4K UHD Offscreen Sensor Export).
 *
 * Supports both Visual Eyepiece Mode and Prime-Focus Scientific Camera Imaging:
 *   1. Multi-layer Atmospheric Seeing (thermal air-cell turbulence scaled by real airmass,
 *      physically reduced by IR-Pass wavelength and Lucky Imaging frame stacking!)
 *   2. Radial Eyepiece Chromatic Aberration + Vertical Atmospheric Dispersion
 *      (cancellable via Atmospheric Dispersion Corrector — ADC!)
 *   3. Optical Filter Wheel & Spectral Response:
 *        0 = Broadband Luminance / UV-IR Cut (True Color)
 *        1 = ND 0.9 Lunar Polarizer (glare control & subtle highlight recovery)
 *        2 = IR-Pass 685nm (near-infrared scientific mono, cuts seeing by ~55% & kills CA!)
 *        3 = H-Alpha 656nm (deep red narrowband, cuts daytime sky scatter)
 *        4 = UV/Blue 450nm (mineral titanium mare contrast filter)
 *   4. Mineral Moon Chromaticity Enhancement (amplifies subtle Ti/Fe regolith color chemistry!)
 *   5. Real-time GPU Wavelet / Unsharp Mask micro-contrast sharpening (RegiStax-style)
 *   6. Scientific Gamma Curve, True Sensor Shot/Read Noise (scaled by Gain & Stacking),
 *      and Circular Eyepiece OR Rectangular Prime-Focus Sensor Framing (3:2, 16:9, 4:3)!
 */

const TELESCOPE_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const TELESCOPE_FRAG = /* glsl */ `
#include <common>

uniform sampler2D uSceneTex;
uniform vec2 uResolution;
uniform float uTime;
uniform float uBlend;             // 0.0 = off/normal space, 1.0 = full telescope optics
uniform float uSeeingStrength;    // 0.0 (off) .. 1.0+ (altitude/airmass-scaled turbulence)
uniform float uChromaticStrength; // optical radial CA scaled by magnification
uniform float uDispersionStrength;// vertical atmospheric prism dispersion near horizon
uniform float uHorizonExtinction; // 0.0 (high sky) .. 1.0 (very low horizon warm tint)
uniform float uDaySkyFactor;      // 0.0 (night) .. 1.0 (observer in full daylight)
uniform float uTwilightFactor;    // 0.0 .. 1.0 (observer in civil/nautical twilight)
uniform float uBelowHorizon;      // 0.0 (above) .. 1.0 (below horizon dimming)

// Scientific Astrophotography Camera & Optical Train Uniforms
uniform float uSensorMode;        // 0 = circular eyepiece, 1 = rectangular prime-focus sensor
uniform float uSensorAspect;      // e.g. 1.5 (3:2), 1.7778 (16:9), 1.3333 (4:3)
uniform float uFilterType;        // 0=Lum, 1=ND Polarizer, 2=IR-Pass 685nm, 3=H-Alpha 656nm, 4=Blue/UV 450nm
uniform float uMonoSensor;        // 0 = RGB Bayer, 1 = Cooled Monochrome CCD
uniform float uMineralBoost;      // 0.0 .. 1.0 (scientific Ti/Fe lunar mineral chromaticity boost)
uniform float uWaveletSharp;      // 0.0 .. 1.0 (planetary wavelet/unsharp micro-contrast)
uniform float uGamma;             // 0.60 .. 1.60 (tonal response gamma)
uniform float uNoiseAmount;       // 0.0 .. 0.06 (sensor shot/read noise at high gain, reduced by stacking)
uniform float uExposureMult;      // 2^ΔEV sensor exposure multiplier applied before tone mapping
uniform float uVignetteStrength;  // 0.0 .. 1.0 (0.34 eyepiece, 0.14 prime-focus sensor, 0.06 space)
uniform float uBloomStrength;     // 0.0 .. 0.65 (optical halation on bright planets & ISS)
uniform float uCaptureCropMode;   // 0 = viewport with letterbox frame, 1 = native 4K edge-to-edge sensor export
uniform float uSpaceMode;         // 0.0 = Ground-Based Amateur Telescope, 1.0 = Orbital Space Telescope (Hubble-class)
uniform float uDiffractionSpikes; // 0.0 .. 1.0 (4-spoke secondary-mirror spider diffraction spikes in Space mode)
uniform float uSpikeThreshold;    // HDR threshold before 4-spoke spikes fire (0.78 point sources, 2.40 extended spacecraft)
uniform float uGroundReadNoise;   // 0.0 .. 0.03 (subtle ground CMOS read/thermal floor, 0.0 in Space mode)
uniform float uWideFieldBlend;    // 0.0 (eyepiece >=14x) .. 1.0 (panoramic wide sky 1x-4x)
uniform float uToneMappingExposure;

varying vec2 vUv;

vec3 rrtAndOdtFit(vec3 v) {
  vec3 a = v * (v + 0.0245786) - 0.000090537;
  vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
  return a / b;
}

vec3 applyThreeAcesFilmic(vec3 color, float exposure) {
  const mat3 ACESInputMat = mat3(
    vec3(0.59719, 0.07600, 0.02840),
    vec3(0.35458, 0.90834, 0.13383),
    vec3(0.04823, 0.01566, 0.83777)
  );
  const mat3 ACESOutputMat = mat3(
    vec3( 1.60475, -0.10208, -0.00327),
    vec3(-0.53108,  1.10813, -0.07276),
    vec3(-0.07367, -0.00605,  1.07602)
  );
  color *= exposure / 0.6;
  color = ACESInputMat * color;
  color = rrtAndOdtFit(color);
  color = ACESOutputMat * color;
  return clamp(color, 0.0, 1.0);
}

vec3 linearToSrgbExact(vec3 c) {
  vec3 lo = c * 12.92;
  vec3 hi = 1.055 * pow(max(c, vec3(1e-6)), vec3(1.0 / 2.4)) - 0.055;
  return mix(lo, hi, step(vec3(0.0031308), c));
}

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i + vec2(0.0, 0.0)), hash21(i + vec2(1.0, 0.0)), u.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

vec2 computeSeeingOffset(vec2 uv, float t, float strength) {
  if (strength <= 0.0005) return vec2(0.0);

  vec2 p1 = uv * 7.5 + vec2(t * 0.55, -t * 0.28);
  float n1x = vnoise(p1) - 0.5;
  float n1y = vnoise(p1 + vec2(17.3, 9.1)) - 0.5;

  vec2 p2 = uv * 18.0 + vec2(-t * 1.35, t * 0.92);
  float n2x = vnoise(p2) - 0.5;
  float n2y = vnoise(p2 + vec2(31.7, 14.9)) - 0.5;

  float w3 = sin(uv.y * 42.0 + t * 3.1 + n1x * 3.5) * 0.22;

  vec2 disp = vec2(
    n1x * 0.62 + n2x * 0.38,
    n1y * 0.62 + n2y * 0.38 + w3 * 0.18
  );

  return disp * (strength * 0.0024);
}

void main() {
  float aspect = uResolution.x / max(1.0, uResolution.y);
  vec2 centered = vUv - 0.5;
  vec2 circlePos = vec2(centered.x * aspect, centered.y);
  float rNorm = length(circlePos);

  float maskFactor = 1.0;
  float rOptic = 0.0;
  float stopRing = 0.0;
  float sensorBorder = 0.0;

  if (uCaptureCropMode > 0.5) {
    // Native 4K edge-to-edge prime-focus / Space / wide-field export (circular eyepiece at high-mag Ground mode)
    if (uSensorMode < 0.5 && uSpaceMode < 0.5) {
      float minHalf = min(0.5, 0.5 * aspect);
      float fieldRadius = minHalf * 0.96;
      rOptic = rNorm / max(0.001, fieldRadius);
      float circleMask = 1.0 - smoothstep(0.985, 1.006, rOptic);
      maskFactor = mix(circleMask, 1.0, uWideFieldBlend);
      stopRing = smoothstep(0.968, 0.992, rOptic) * (1.0 - smoothstep(0.992, 1.006, rOptic)) * (1.0 - uWideFieldBlend);
      rOptic = mix(rOptic, length(centered * 2.0) * 0.60, uWideFieldBlend);
    } else {
      rOptic = length(centered * 2.0) * 0.72;
      maskFactor = 1.0;
    }
  } else if (uSensorMode < 0.5) {
    if (uSpaceMode > 0.5) {
      // Orbital Space Telescope (Hubble / JWST focal plane): wide unobstructed deep-space optical field!
      rOptic = length(centered * 2.0) * 0.65;
      maskFactor = 1.0;
      stopRing = 0.0;
    } else {
      // Classic Ground Amateur Circular Eyepiece Field-Stop Mask (smoothly opens to full panoramic sky at 1x-8x!)
      float minHalf = min(0.5, 0.5 * aspect);
      float fieldRadius = minHalf * 0.915;
      rOptic = rNorm / max(0.001, fieldRadius);
      float insideMask = 1.0 - smoothstep(0.982, 1.008, rOptic);
      float eyepieceMask = mix(insideMask, 1.0, uWideFieldBlend);
      maskFactor = mix(1.0, eyepieceMask, uBlend);
      stopRing = smoothstep(0.962, 0.992, rOptic) * (1.0 - smoothstep(0.992, 1.008, rOptic)) * (1.0 - uWideFieldBlend);
      rOptic = mix(rOptic, length(centered * 2.0) * 0.55, uWideFieldBlend);
    }
  } else {
    // Precision Prime-Focus Rectangular Camera Sensor Frame (3:2 / 16:9 / 4:3)
    float maxH = aspect >= 1.0 ? 0.82 : 0.70;
    float maxW = aspect >= 1.0 ? 0.76 : 0.92;
    float boxH = maxH;
    float boxW = (boxH * uSensorAspect) / max(0.1, aspect);
    if (boxW > maxW) {
      boxW = maxW;
      boxH = (boxW * aspect) / max(0.1, uSensorAspect);
    }
    vec2 halfBox = vec2(boxW * 0.5, boxH * 0.5);
    vec2 rel = abs(centered) / max(halfBox, vec2(0.001));
    float maxRel = max(rel.x, rel.y);
    rOptic = length(rel) * 0.72;

    float pxEdge = 1.5 / max(min(uResolution.x * boxW, uResolution.y * boxH), 1.0);
    float insideRect = 1.0 - smoothstep(1.0 - pxEdge, 1.0 + pxEdge, maxRel);
    // Subtle dark-room dimming outside sensor active area so user sees framing cleanly!
    maskFactor = mix(1.0, mix(0.12, 1.0, insideRect), uBlend);
    // Crisp 1px viewfinder frame line right on the sensor edge
    sensorBorder = (1.0 - smoothstep(0.0, pxEdge * 2.2, abs(maxRel - 1.0))) * uBlend;
  }

  if (maskFactor <= 0.001 && sensorBorder <= 0.001) {
    gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
    return;
  }

  // 1. Atmospheric Seeing thermal distortion (strictly zero in Space Telescope mode!)
  float atmGate = 1.0 - uSpaceMode;
  float effSeeing = uSeeingStrength * uBlend * atmGate;
  vec2 seeingUv = computeSeeingOffset(vUv, uTime, effSeeing);
  vec2 baseUv = clamp(vUv + seeingUv, vec2(0.001), vec2(0.999));

  // 2. Optical Lateral Chromatic Aberration + Vertical Atmospheric Dispersion (zero in diffraction-limited Space optics!)
  vec2 radDir = rNorm > 1e-4 ? (centered / rNorm) : vec2(0.0);
  float edgeWeight = pow(clamp(rOptic, 0.0, 1.15), 2.1);
  vec2 caShift = radDir * (uChromaticStrength * (0.28 + 1.35 * edgeWeight) * uBlend * atmGate);
  vec2 atmDispShift = vec2(0.0, uDispersionStrength * uBlend * atmGate);

  vec2 uvR = clamp(baseUv + caShift - atmDispShift, vec2(0.001), vec2(0.999));
  vec2 uvG = baseUv;
  vec2 uvB = clamp(baseUv - caShift + atmDispShift, vec2(0.001), vec2(0.999));

  vec3 col;
  col.r = texture2D(uSceneTex, uvR).r;
  col.g = texture2D(uSceneTex, uvG).g;
  col.b = texture2D(uSceneTex, uvB).b;

  // 2a. Physical Airy Disk / Point Spread Function (PSF) in Ground Mode (replaces artificial Gaussian/box blur!)
  // Preserves sharp physical Airy central core (~74-94% peak energy) + subtle concentric first diffraction ring + speckle!
  vec2 pxSize = 1.0 / max(uResolution, vec2(1.0));
  vec3 nbFine = col;
  bool hasNbFine = false;

  if (effSeeing > 0.04) {
    float rCore = (0.85 + effSeeing * 0.58);
    float rRing = (2.15 + effSeeing * 1.10);
    vec2 p1 = pxSize * rCore;
    vec2 p2 = pxSize * rRing;

    // 4-axis inner Airy core
    vec3 coreCard = (
      texture2D(uSceneTex, clamp(uvG + vec2(p1.x, 0.0), vec2(0.001), vec2(0.999))).rgb +
      texture2D(uSceneTex, clamp(uvG - vec2(p1.x, 0.0), vec2(0.001), vec2(0.999))).rgb +
      texture2D(uSceneTex, clamp(uvG + vec2(0.0, p1.y), vec2(0.001), vec2(0.999))).rgb +
      texture2D(uSceneTex, clamp(uvG - vec2(0.0, p1.y), vec2(0.001), vec2(0.999))).rgb
    ) * 0.25;
    vec2 p1d = p1 * 0.7071;
    vec3 coreDiag = (
      texture2D(uSceneTex, clamp(uvG + vec2(p1d.x, p1d.y), vec2(0.001), vec2(0.999))).rgb +
      texture2D(uSceneTex, clamp(uvG - vec2(p1d.x, p1d.y), vec2(0.001), vec2(0.999))).rgb +
      texture2D(uSceneTex, clamp(uvG + vec2(p1d.x, -p1d.y), vec2(0.001), vec2(0.999))).rgb +
      texture2D(uSceneTex, clamp(uvG - vec2(p1d.x, -p1d.y), vec2(0.001), vec2(0.999))).rgb
    ) * 0.25;
    nbFine = coreCard * 0.55 + coreDiag * 0.45;
    hasNbFine = true;

    // Subtle first Airy diffraction ring (animated gently by atmospheric speckle phase)
    float specklePhase = 0.85 + 0.30 * sin(uTime * 11.5 + vUv.x * 23.0 + vUv.y * 19.0);
    vec2 p2d = p2 * 0.7071;
    vec3 firstRing = (
      texture2D(uSceneTex, clamp(uvG + vec2(p2d.x, p2d.y), vec2(0.001), vec2(0.999))).rgb +
      texture2D(uSceneTex, clamp(uvG - vec2(p2d.x, p2d.y), vec2(0.001), vec2(0.999))).rgb +
      texture2D(uSceneTex, clamp(uvG + vec2(p2d.x, -p2d.y), vec2(0.001), vec2(0.999))).rgb +
      texture2D(uSceneTex, clamp(uvG - vec2(p2d.x, -p2d.y), vec2(0.001), vec2(0.999))).rgb
    ) * 0.25;

    // Physical Strehl ratio energy distribution: sharp Airy peak + soft core halo + delicate first ring!
    float coreMix = clamp(effSeeing * 0.22, 0.0, 0.26);
    float ringWeight = clamp(effSeeing * 0.055, 0.0, 0.075) * specklePhase;
    col = col * (1.0 - coreMix - ringWeight) + nbFine * coreMix + firstRing * ringWeight;
  }

  // 2b. RegiStax-style GPU Wavelet Unsharp Masking (works in both Ground & Space modes!)
  if (uWaveletSharp > 0.01) {
    if (!hasNbFine) {
      vec2 px1 = 1.15 * pxSize;
      nbFine = (
        texture2D(uSceneTex, clamp(uvG + vec2(px1.x, 0.0), vec2(0.001), vec2(0.999))).rgb +
        texture2D(uSceneTex, clamp(uvG - vec2(px1.x, 0.0), vec2(0.001), vec2(0.999))).rgb +
        texture2D(uSceneTex, clamp(uvG + vec2(0.0, px1.y), vec2(0.001), vec2(0.999))).rgb +
        texture2D(uSceneTex, clamp(uvG - vec2(0.0, px1.y), vec2(0.001), vec2(0.999))).rgb
      ) * 0.25;
    }
    vec2 px2 = 2.35 * pxSize;
    vec3 nb2 = (
      texture2D(uSceneTex, clamp(uvG + vec2(px2.x, px2.y), vec2(0.001), vec2(0.999))).rgb +
      texture2D(uSceneTex, clamp(uvG - vec2(px2.x, px2.y), vec2(0.001), vec2(0.999))).rgb +
      texture2D(uSceneTex, clamp(uvG + vec2(px2.x, -px2.y), vec2(0.001), vec2(0.999))).rgb +
      texture2D(uSceneTex, clamp(uvG - vec2(px2.x, -px2.y), vec2(0.001), vec2(0.999))).rgb
    ) * 0.25;
    vec3 detailFine = col - nbFine;
    vec3 detailMed = nbFine - nb2;
    float lumaMask = smoothstep(0.004, 0.035, dot(col, vec3(0.299, 0.587, 0.114)));
    col = max(vec3(0.0), col + (detailFine * 1.65 + detailMed * 0.72) * uWaveletSharp * lumaMask);
  }

  // 2c. Tight Continuous Optical Micro-Halation (NEVER sparse wide-step taps that stamp 4 ghost dots around planets/stars!)
  float resScale = max(1.0, min(uResolution.x, uResolution.y) / 900.0);
  float effBloom = uBloomStrength * (1.0 - uWideFieldBlend) * uBlend;
  if (effBloom > 0.01) {
    vec2 bStep = pxSize * (1.25 * resScale);
    vec2 bStep2 = pxSize * (2.25 * resScale);
    float bThresh = mix(0.75, 1.05, uSpaceMode);
    vec3 bAcc = vec3(0.0);
    bAcc += max(vec3(0.0), texture2D(uSceneTex, clamp(uvG + vec2(bStep.x, 0.0), vec2(0.001), vec2(0.999))).rgb - bThresh);
    bAcc += max(vec3(0.0), texture2D(uSceneTex, clamp(uvG - vec2(bStep.x, 0.0), vec2(0.001), vec2(0.999))).rgb - bThresh);
    bAcc += max(vec3(0.0), texture2D(uSceneTex, clamp(uvG + vec2(0.0, bStep.y), vec2(0.001), vec2(0.999))).rgb - bThresh);
    bAcc += max(vec3(0.0), texture2D(uSceneTex, clamp(uvG - vec2(0.0, bStep.y), vec2(0.001), vec2(0.999))).rgb - bThresh);
    bAcc += max(vec3(0.0), texture2D(uSceneTex, clamp(uvG + vec2(bStep2.x, bStep2.y), vec2(0.001), vec2(0.999))).rgb - bThresh) * 0.45;
    bAcc += max(vec3(0.0), texture2D(uSceneTex, clamp(uvG - vec2(bStep2.x, bStep2.y), vec2(0.001), vec2(0.999))).rgb - bThresh) * 0.45;
    bAcc += max(vec3(0.0), texture2D(uSceneTex, clamp(uvG + vec2(bStep2.x, -bStep2.y), vec2(0.001), vec2(0.999))).rgb - bThresh) * 0.45;
    bAcc += max(vec3(0.0), texture2D(uSceneTex, clamp(uvG - vec2(bStep2.x, -bStep2.y), vec2(0.001), vec2(0.999))).rgb - bThresh) * 0.45;
    float bloomMul = mix(0.08, 0.06, uSpaceMode);
    col += (bAcc * bloomMul) * effBloom;
  }

  // 2d. Space Telescope Secondary-Mirror 4-Spoke Diffraction Spikes (Hubble-style!)
  // Triggered strictly by intense HDR point sources (Galilean moons, bright stars, sunlit ISS solar glints!)
  if (uSpaceMode > 0.5 && uDiffractionSpikes > 0.01) {
    vec2 armA = vec2(0.7071, 0.7071) * pxSize * resScale;
    vec2 armB = vec2(0.7071, -0.7071) * pxSize * resScale;
    vec3 spikeAcc = vec3(0.0);
    float centerLuma = dot(col, vec3(0.299, 0.587, 0.114));
    // Keep spikes razor-clean on dark space & point halos without washing out bright planet interiors
    float interiorDamp = 1.0 - smoothstep(0.32, 0.82, centerLuma) * 0.72;

    for (int i = 1; i <= 11; i++) {
      float fi = float(i);
      float distPx = pow(fi, 1.42) * 1.48;
      float w = exp(-fi * 0.28) * 0.21;
      // Authentic subtle spectral diffraction dispersion along spike arms (Hubble WFC3 signature)
      vec3 spectral = vec3(
        1.0 + 0.18 * sin(fi * 0.85),
        1.0,
        1.0 - 0.18 * sin(fi * 0.85)
      );

      vec3 s1 = texture2D(uSceneTex, clamp(uvG + armA * distPx, vec2(0.001), vec2(0.999))).rgb;
      vec3 s2 = texture2D(uSceneTex, clamp(uvG - armA * distPx, vec2(0.001), vec2(0.999))).rgb;
      vec3 s3 = texture2D(uSceneTex, clamp(uvG + armB * distPx, vec2(0.001), vec2(0.999))).rgb;
      vec3 s4 = texture2D(uSceneTex, clamp(uvG - armB * distPx, vec2(0.001), vec2(0.999))).rgb;

      vec3 hi =
        max(vec3(0.0), s1 - uSpikeThreshold) +
        max(vec3(0.0), s2 - uSpikeThreshold) +
        max(vec3(0.0), s3 - uSpikeThreshold) +
        max(vec3(0.0), s4 - uSpikeThreshold);

      spikeAcc += hi * spectral * w;
    }
    col += spikeAcc * uDiffractionSpikes * interiorDamp * uBlend;
  }

  // 3. Atmospheric Horizon Extinction (zero in Space Telescope mode!)
  float extScale = (abs(uFilterType - 2.0) < 0.4 ? 0.15 : 1.0) * atmGate;
  vec3 warmExtinction = mix(vec3(1.0), vec3(1.06, 0.91, 0.72), clamp(uHorizonExtinction * uBlend * extScale, 0.0, 0.85));
  col *= warmExtinction;

  // 4. Observer Local Sky Scatter (directional 3D Rayleigh/Mie sky dome handles primary atmospheric scatter;
  //    this subtle floor preserves high-mag telescopic sky contrast when looking through narrow FOVs!)
  float skyCut = atmGate * (1.0 - uWideFieldBlend * 0.72);
  if (abs(uFilterType - 2.0) < 0.4) skyCut *= 0.14;      // IR-Pass 685nm darkens daytime blue sky
  else if (abs(uFilterType - 3.0) < 0.4) skyCut *= 0.22; // H-Alpha 656nm darkens daytime blue sky
  vec3 twilightSky = vec3(0.0035, 0.0075, 0.019) * uTwilightFactor * skyCut;
  vec3 daySky = vec3(0.018, 0.052, 0.135) * uDaySkyFactor * skyCut;
  col += (twilightSky + daySky) * uBlend * (1.0 - uBelowHorizon * 0.85);

  // Dim softly ONLY when Ground observer's active sightline is peering underground (never dims open sky!)
  col *= mix(1.0, 0.35, uBelowHorizon * uBlend * atmGate);

  // 5. Sensor Exposure Multiplier (true 2^ΔEV physical stop scaling)
  col *= uExposureMult;

  // 6. Optical Filter Wheel & Spectral Response
  float lum = dot(col, vec3(0.299, 0.587, 0.114));
  if (abs(uFilterType - 1.0) < 0.4) {
    // ND 0.9 Lunar Polarizer: tames harsh highlight glare & subtly deepens mare contrast
    col = pow(max(col, vec3(0.0)), vec3(1.06)) * vec3(0.96, 0.98, 1.02);
  } else if (abs(uFilterType - 2.0) < 0.4) {
    // IR-Pass 685nm: crisp near-infrared scientific plate (red-weighted, pure neutral monochrome)
    float ir = dot(col, vec3(0.68, 0.26, 0.06));
    col = vec3(ir);
  } else if (abs(uFilterType - 3.0) < 0.4) {
    // H-Alpha 656nm narrowband red emission bandpass
    float ha = dot(col, vec3(0.82, 0.16, 0.02));
    col = uMonoSensor > 0.5 ? vec3(ha) : vec3(ha * 1.15, ha * 0.22, ha * 0.14);
  } else if (abs(uFilterType - 4.0) < 0.4) {
    // UV/Blue 450nm mineral titanium bandpass
    float bl = dot(col, vec3(0.10, 0.34, 0.56));
    col = uMonoSensor > 0.5 ? vec3(bl) : vec3(bl * 0.62, bl * 0.88, bl * 1.24);
  }

  // 7. Scientific Mineral Moon Chromaticity Boost (reveals Ti blue-slate maria vs Fe rust-ochre highlands)
  if (uMineralBoost > 0.01 && uMonoSensor < 0.5 && abs(uFilterType - 2.0) > 0.4) {
    float curL = dot(col, vec3(0.299, 0.587, 0.114));
    vec3 chroma = col - vec3(curL);
    // Physically amplify real LROC natural regolith color ratios + subtle maria/highland mineral contrast
    float mareWeight = smoothstep(0.28, 0.06, curL);
    vec3 mineralTint = mix(vec3(1.06, 0.98, 0.91), vec3(0.86, 0.96, 1.16), mareWeight);
    vec3 boosted = max(vec3(0.0), vec3(curL) + chroma * (1.0 + uMineralBoost * 3.8));
    col = mix(col, boosted * mix(vec3(1.0), mineralTint, uMineralBoost * 0.48), uMineralBoost);
  }

  // 8. Cooled Monochrome CCD conversion (zero Bayer chroma noise)
  if (uMonoSensor > 0.5) {
    float monoL = dot(col, vec3(0.26, 0.62, 0.12));
    col = vec3(monoL);
  }

  // 9. Scientific Gamma Curve
  if (abs(uGamma - 1.0) > 0.005) {
    col = pow(max(col, vec3(0.0)), vec3(1.0 / max(0.2, uGamma)));
  }

  // 10. Authentic Ground CMOS Read/Thermal Noise & High-Gain Shot Noise (zero background floor in Space mode!)
  float totalNoise = uNoiseAmount + uGroundReadNoise * atmGate * uBlend;
  if (totalNoise > 0.0004) {
    vec2 seed = gl_FragCoord.xy + fract(uTime * 17.3) * 193.0;
    float n1 = hash21(seed) - 0.5;
    float n2 = hash21(seed + vec2(37.1, 19.7)) - 0.5;
    float shot = sqrt(max(0.002, lum));
    if (uMonoSensor > 0.5) {
      col = max(vec3(0.0), col + vec3((n1 + n2) * totalNoise * (0.35 + shot * 0.85)));
    } else {
      float n3 = hash21(seed + vec2(71.9, 53.3)) - 0.5;
      col = max(vec3(0.0), col + vec3(n1, n2, n3) * totalNoise * (0.42 + shot * 0.90));
    }
  }

  // 11. Optical Vignette & Eyepiece Baffle / Sensor Viewfinder Border
  float r2 = rOptic * rOptic;
  float vignette = 1.0 - smoothstep(0.42, 1.04, r2) * uVignetteStrength;
  col *= mix(1.0, vignette, uBlend);
  col += vec3(0.012, 0.015, 0.020) * stopRing * uBlend;
  col *= maskFactor;

  // Crisp subtle viewfinder border on prime-focus rectangular cameras (never printed on 4K export!)
  if (sensorBorder > 0.001 && uCaptureCropMode < 0.5) {
    col = mix(col, vec3(0.32, 0.36, 0.44), sensorBorder * 0.72);
  }

  // Offscreen 4K WebGLRenderTarget export bypasses Three.js screen tonemapping/colorspace chunks:
  // apply exact Three.js ACES Filmic + sRGB transfer so 4K PNG plates match live view 1:1!
  if (uCaptureCropMode > 0.5) {
    col = linearToSrgbExact(applyThreeAcesFilmic(max(col, vec3(0.0)), uToneMappingExposure));
  }

  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/**
 * Creates a reusable GPU-optimized single-pass Telescope Optics & Scientific Astrophotography Post-Processor.
 *
 * @param {THREE.WebGLRenderer} renderer
 */
export function createTelescopePostProcessor(renderer) {
  const isWebGL2 = Boolean(renderer && renderer.capabilities && renderer.capabilities.isWebGL2);

  const initDpr = renderer ? renderer.getPixelRatio() : Math.min(window.devicePixelRatio || 1, 2.0);
  let rtWidth = Math.max(2, Math.floor(window.innerWidth * initDpr));
  let rtHeight = Math.max(2, Math.floor(window.innerHeight * initDpr));

  const renderTarget = new THREE.WebGLRenderTarget(rtWidth, rtHeight, {
    type: isWebGL2 ? THREE.HalfFloatType : THREE.UnsignedByteType,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: true,
    stencilBuffer: false,
    samples: isWebGL2 ? 4 : 0,
  });

  const postScene = new THREE.Scene();
  const postCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  const uniforms = {
    uSceneTex: { value: renderTarget.texture },
    uResolution: { value: new THREE.Vector2(rtWidth, rtHeight) },
    uTime: { value: 0 },
    uBlend: { value: 0 },
    uSeeingStrength: { value: 0.22 },
    uChromaticStrength: { value: 0.0012 },
    uDispersionStrength: { value: 0.0 },
    uHorizonExtinction: { value: 0.0 },
    uDaySkyFactor: { value: 0.0 },
    uTwilightFactor: { value: 0.0 },
    uBelowHorizon: { value: 0.0 },

    // Astrophotography camera uniforms
    uSensorMode: { value: 0.0 },
    uSensorAspect: { value: 1.5 },
    uFilterType: { value: 0.0 },
    uMonoSensor: { value: 0.0 },
    uMineralBoost: { value: 0.0 },
    uWaveletSharp: { value: 0.0 },
    uGamma: { value: 1.0 },
    uNoiseAmount: { value: 0.0 },
    uExposureMult: { value: 1.0 },
    uVignetteStrength: { value: 0.34 },
    uBloomStrength: { value: 0.05 },
    uCaptureCropMode: { value: 0.0 },
    uSpaceMode: { value: 0.0 },
    uDiffractionSpikes: { value: 0.0 },
    uSpikeThreshold: { value: 0.78 },
    uGroundReadNoise: { value: 0.006 },
    uWideFieldBlend: { value: 0.0 },
    uToneMappingExposure: { value: 0.62 },
  };

  const postMat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: TELESCOPE_VERT,
    fragmentShader: TELESCOPE_FRAG,
    depthTest: false,
    depthWrite: false,
    toneMapped: true,
  });

  const quadGeo = new THREE.PlaneGeometry(2, 2);
  const quadMesh = new THREE.Mesh(quadGeo, postMat);
  quadMesh.frustumCulled = false;
  postScene.add(quadMesh);

  function resize(cssWidth, cssHeight) {
    const dpr = renderer ? renderer.getPixelRatio() : Math.min(window.devicePixelRatio || 1, 1.75);
    const w = Math.max(2, Math.floor(cssWidth * dpr));
    const h = Math.max(2, Math.floor(cssHeight * dpr));
    if (w !== rtWidth || h !== rtHeight) {
      rtWidth = w;
      rtHeight = h;
      renderTarget.setSize(w, h);
    }
    uniforms.uResolution.value.set(w, h);
  }

  /**
   * Updates optical & astrophotography camera post-process uniforms.
   */
  function updateOptics(params) {
    const {
      timeSec,
      blend,
      magnification,
      seeingEnabled,
      seeingScale,
      altitudeDeg,
      viewAltDeg = altitudeDeg,
      airmass,
      sunAltitudeDeg,
      isAboveHorizon,
      bloomStrength = 0.05,
      spaceMode = false,
      targetId = 'moon',
      cameraProfile = null,
    } = params;

    uniforms.uTime.value = timeSec;
    uniforms.uBlend.value = THREE.MathUtils.clamp(blend, 0, 1);
    uniforms.uSpaceMode.value = spaceMode ? 1.0 : 0.0;

    // Smooth panoramic wide-field open-sky blend below 14x (full open view at 1x-4x!)
    const wideFieldBlend = 1.0 - THREE.MathUtils.smoothstep(magnification, 3.0, 14.0);
    uniforms.uWideFieldBlend.value = wideFieldBlend;

    const camActive = Boolean(cameraProfile && cameraProfile.enabled);
    const sensorMode = camActive ? cameraProfile.sensorMode : 0.0;
    const sensorAspect = camActive ? cameraProfile.sensorAspect : 1.5;
    const filterType = camActive ? cameraProfile.filterType : 0.0;
    const monoSensor = camActive ? (cameraProfile.mono ? 1.0 : 0.0) : 0.0;
    const adcOn = camActive ? Boolean(cameraProfile.adcEnabled) : false;
    const stackFrames = camActive ? Math.max(1, cameraProfile.stackFrames || 1) : 1;
    const mineralBoost = camActive ? THREE.MathUtils.clamp(cameraProfile.mineralBoost || 0, 0, 1) : 0.0;
    const waveletSharp = camActive ? THREE.MathUtils.clamp(cameraProfile.waveletSharp || 0, 0, 1) : 0.0;
    const gamma = camActive ? THREE.MathUtils.clamp(cameraProfile.gamma || 1.0, 0.6, 1.6) : 1.0;
    const exposureMult = camActive ? (cameraProfile.exposureMult || 1.0) : 1.0;
    const noiseBase = camActive ? (cameraProfile.noiseAmount || 0.0) : 0.0;
    const caFactor = camActive ? (cameraProfile.caFactor ?? 1.0) : 1.0;
    const defaultVig = spaceMode ? 0.06 : THREE.MathUtils.lerp(0.34, 0.08, wideFieldBlend);
    const vignetteStrength = camActive
      ? (spaceMode ? Math.min(0.10, cameraProfile.vignetteStrength ?? 0.08) : (cameraProfile.vignetteStrength ?? 0.34))
      : defaultVig;

    // Physical Lucky Imaging & IR-Pass seeing attenuation (zeroed cleanly in Space Mode and tapered at 1x-12x wide sky!)
    let wavelengthSeeingMul = 1.0;
    if (filterType === 2) wavelengthSeeingMul = 0.42;
    else if (filterType === 3) wavelengthSeeingMul = 0.65;
    else if (filterType === 4) wavelengthSeeingMul = 1.18;

    const stackDamp = stackFrames > 1 ? Math.max(0.08, 1.0 / Math.sqrt(stackFrames * 0.45)) : 1.0;
    const lowMagSeeingTaper = THREE.MathUtils.smoothstep(magnification, 4.0, 22.0);
    const effAltDeg = Number.isFinite(viewAltDeg) ? viewAltDeg : altitudeDeg;
    const effAirmass = effAltDeg > 1.0
      ? Math.min(20.0, 1.0 / Math.max(0.05, Math.sin(THREE.MathUtils.degToRad(effAltDeg))))
      : airmass;

    const airmassFactor = THREE.MathUtils.clamp((effAirmass - 0.85) / 2.8, 0.18, 2.2);
    const magBoost = THREE.MathUtils.clamp(Math.sqrt(magnification / 60), 0.25, 2.0);
    uniforms.uSeeingStrength.value = !spaceMode && seeingEnabled
      ? THREE.MathUtils.clamp(0.24 * airmassFactor * magBoost * seeingScale * wavelengthSeeingMul * stackDamp * lowMagSeeingTaper, 0, 1.45)
      : 0.0;

    // Lateral CA (zeroed in Space mode, narrowband, or naked-eye 1x-10x views)
    const isNarrowband = filterType === 2 || filterType === 3 || filterType === 4;
    const caMag = THREE.MathUtils.clamp((magnification - 12) / 260, 0, 1);
    uniforms.uChromaticStrength.value = spaceMode || isNarrowband
      ? 0.0
      : (0.00045 * lowMagSeeingTaper + caMag * 0.00145) * caFactor;

    // Vertical atmospheric prism dispersion (zeroed in Space mode, ADC ON, narrowband, or naked-eye wide sky)
    const lowDisp = !spaceMode && seeingEnabled && !adcOn && !isNarrowband
      ? THREE.MathUtils.clamp((25 - Math.max(0, effAltDeg)) / 25, 0, 1) * lowMagSeeingTaper
      : 0.0;
    uniforms.uDispersionStrength.value = lowDisp * lowDisp * 0.0014 * Math.min(1.5, magBoost);

    // Low-altitude Rayleigh horizon reddening (< 14 deg, zero in Space mode or 1x panoramic ground view)
    const viewAboveHorizon = effAltDeg > -1.0;
    uniforms.uHorizonExtinction.value = !spaceMode && viewAboveHorizon
      ? THREE.MathUtils.clamp((14 - Math.max(0, effAltDeg)) / 14, 0, 1) * 0.45 * lowMagSeeingTaper
      : 0.0;

    // Real observer solar altitude -> night / twilight / daytime sky (zero in Space mode)
    const dayF = spaceMode ? 0.0 : THREE.MathUtils.smoothstep(sunAltitudeDeg, -3, 12);
    const twiF = spaceMode
      ? 0.0
      : THREE.MathUtils.smoothstep(sunAltitudeDeg, -14, -4) *
        (1.0 - THREE.MathUtils.smoothstep(sunAltitudeDeg, -1, 8));
    uniforms.uDaySkyFactor.value = dayF;
    uniforms.uTwilightFactor.value = twiF;
    // Physical 360° ground panorama naturally blocks below-horizon celestial bodies; never dim panoramic ground views!
    uniforms.uBelowHorizon.value = !spaceMode && effAltDeg < -38.0 ? 1.0 : 0.0;

    // Subtle Ground CMOS thermal/read floor ONLY when Atmospheric Turbulence is active (strictly 0.0 when OFF or Space!)
    uniforms.uGroundReadNoise.value = (!spaceMode && seeingEnabled)
      ? ((0.0072 * (0.35 + 0.65 * lowMagSeeingTaper)) / Math.sqrt(stackFrames))
      : 0.0;

    // Space Telescope 4-spoke secondary-mirror Diffraction Spikes:
    //   - Unresolved point sources (Galilean moons, bright stars): clean Hubble spider spikes
    //   - Extended spacecraft (ISS): high HDR threshold (2.40) + restrained gain (0.22) so sunlit
    //     white Beta-cloth modules & truss joints NEVER fire artificial cartoon starbursts!
    if (spaceMode) {
      if (targetId === 'moon') {
        uniforms.uDiffractionSpikes.value = 0.20;
        uniforms.uSpikeThreshold.value = 1.10;
      } else if (targetId === 'iss') {
        uniforms.uDiffractionSpikes.value = 0.22;
        uniforms.uSpikeThreshold.value = 2.40;
      } else {
        uniforms.uDiffractionSpikes.value = 1.0;
        uniforms.uSpikeThreshold.value = 0.78;
      }
    } else {
      uniforms.uDiffractionSpikes.value = 0.0;
      uniforms.uSpikeThreshold.value = 0.78;
    }

    // Sensor / Filter / Astro processing uniforms
    uniforms.uSensorMode.value = sensorMode;
    uniforms.uSensorAspect.value = sensorAspect;
    uniforms.uFilterType.value = filterType;
    uniforms.uMonoSensor.value = monoSensor;
    uniforms.uMineralBoost.value = mineralBoost;
    uniforms.uWaveletSharp.value = waveletSharp;
    uniforms.uGamma.value = gamma;
    uniforms.uExposureMult.value = exposureMult;
    uniforms.uNoiseAmount.value = spaceMode
      ? (noiseBase * 0.25) / Math.sqrt(stackFrames)
      : noiseBase / Math.sqrt(stackFrames);
    uniforms.uVignetteStrength.value = vignetteStrength;
    uniforms.uBloomStrength.value = THREE.MathUtils.clamp(bloomStrength || 0.0, 0.0, 0.75);
    uniforms.uCaptureCropMode.value = 0.0;
  }

  /**
   * Renders scene into HDR MSAA RenderTarget and composites eyepiece/camera optics to screen.
   */
  function render(scene, camera) {
    uniforms.uSceneTex.value = renderTarget.texture;
    uniforms.uResolution.value.set(rtWidth, rtHeight);
    uniforms.uCaptureCropMode.value = 0.0;

    const prevTarget = renderer.getRenderTarget();
    renderer.setRenderTarget(renderTarget);
    renderer.clear();
    renderer.render(scene, camera);
    renderer.setRenderTarget(prevTarget);
    renderer.render(postScene, postCamera);
  }

  /**
   * Native 4K UHD Offscreen Astrophotography Sensor Export!
   * Renders the 3D scene directly at full target resolution (e.g. 3840x2560 / 3840x2160 / 3072x3072)
   * through the EXACT live telescope + filter + wavelet + mineral + ADC shader, then returns an
   * ImageData-backed 2D HTMLCanvasElement ready for optional Observatory Plate telemetry stamping & PNG download!
   *
   * @param {THREE.Scene} scene
   * @param {THREE.PerspectiveCamera} camera
   * @param {number} outW
   * @param {number} outH
   * @param {boolean} freezeSeeingForSharpStack
   * @returns {HTMLCanvasElement}
   */
  function renderCapture4K(scene, camera, outW, outH, freezeSeeingForSharpStack = false, roiFovDeg = null) {
    const maxTex = renderer.capabilities.maxTextureSize || 4096;
    const w = Math.max(256, Math.min(maxTex, Math.round(outW)));
    const h = Math.max(256, Math.min(maxTex, Math.round(outH)));

    const capSceneRT = new THREE.WebGLRenderTarget(w, h, {
      type: isWebGL2 ? THREE.HalfFloatType : THREE.UnsignedByteType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: true,
      stencilBuffer: false,
      samples: isWebGL2 ? 4 : 0,
    });
    const capFinalRT = new THREE.WebGLRenderTarget(w, h, {
      type: THREE.UnsignedByteType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      stencilBuffer: false,
    });

    const prevTarget = renderer.getRenderTarget();
    const prevAspect = camera.aspect;
    const prevFov = camera.fov;
    const prevSceneTex = uniforms.uSceneTex.value;
    const prevResX = uniforms.uResolution.value.x;
    const prevResY = uniforms.uResolution.value.y;
    const prevCropMode = uniforms.uCaptureCropMode.value;
    const prevSeeing = uniforms.uSeeingStrength.value;
    const prevSensorMode = uniforms.uSensorMode.value;

    try {
      const useRoi = Number.isFinite(roiFovDeg) && roiFovDeg > 0;
      if (useRoi) {
        // Native 4K UHD Auto-Frame / Planetary Crop (ROI): render directly at exact telephoto FOV!
        camera.fov = THREE.MathUtils.clamp(roiFovDeg, 0.002, 50.0);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        uniforms.uSensorMode.value = 1.0; // Edge-to-edge full-frame planetary astro-photo
      } else {
        // Match the exact sensor crop FOV so the 4K export captures the EXACT area inside the sensor viewfinder!
        const liveAspect = Math.max(0.25, window.innerWidth / Math.max(1, window.innerHeight));
        const sensorMode = uniforms.uSensorMode.value;
        const sensorAspect = uniforms.uSensorAspect.value;
        const spaceMode = uniforms.uSpaceMode.value > 0.5;
        let cropHFrac = 1.0;

        if (sensorMode > 0.5) {
          const maxH = liveAspect >= 1.0 ? 0.82 : 0.70;
          const maxW = liveAspect >= 1.0 ? 0.76 : 0.92;
          let boxH = maxH;
          let boxW = (boxH * sensorAspect) / liveAspect;
          if (boxW > maxW) {
            boxW = maxW;
            boxH = (boxW * liveAspect) / sensorAspect;
          }
          cropHFrac = boxH;
        } else if (!spaceMode) {
          // Circular eyepiece export: fit exact circular field stop cleanly inside square 4K frame;
          // when wide-field panoramic sky is open (1x-8x), keep full unobstructed vertical FOV!
          const minHalf = Math.min(0.5, 0.5 * liveAspect);
          const circleCropH = (minHalf * 0.915 * 2.0) / 0.96;
          cropHFrac = THREE.MathUtils.lerp(circleCropH, 1.0, uniforms.uWideFieldBlend.value);
        }

        const halfTan = Math.tan(THREE.MathUtils.degToRad(prevFov * 0.5)) * cropHFrac;
        camera.fov = 2 * Math.atan(halfTan) * (180 / Math.PI);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
      }

      // 1. Render 3D scene into full 4K HDR MSAA target
      renderer.setRenderTarget(capSceneRT);
      renderer.clear();
      renderer.render(scene, camera);

      // 2. Composite Telescope + Camera + Filter + Wavelet + Mineral + Diffraction Spikes into 4K RGBA8 target
      uniforms.uSceneTex.value = capSceneRT.texture;
      uniforms.uResolution.value.set(w, h);
      uniforms.uCaptureCropMode.value = 1.0;
      uniforms.uToneMappingExposure.value = renderer ? renderer.toneMappingExposure : 0.62;
      if (freezeSeeingForSharpStack) {
        uniforms.uSeeingStrength.value = prevSeeing * 0.15;
      }

      renderer.setRenderTarget(capFinalRT);
      renderer.clear();
      renderer.render(postScene, postCamera);

      // 3. Read pixels cleanly into a 2D Canvas (flipping WebGL Y-axis)
      const pixels = new Uint8Array(w * h * 4);
      renderer.readRenderTargetPixels(capFinalRT, 0, 0, w, h, pixels);

      const outCanvas = document.createElement('canvas');
      outCanvas.width = w;
      outCanvas.height = h;
      const ctx = outCanvas.getContext('2d');
      const imgData = ctx.createImageData(w, h);
      const dst = imgData.data;
      const rowBytes = w * 4;
      for (let y = 0; y < h; y++) {
        const srcRow = (h - 1 - y) * rowBytes;
        const dstRow = y * rowBytes;
        dst.set(pixels.subarray(srcRow, srcRow + rowBytes), dstRow);
      }
      ctx.putImageData(imgData, 0, 0);
      return outCanvas;
    } finally {
      camera.aspect = prevAspect;
      camera.fov = prevFov;
      camera.updateProjectionMatrix();
      uniforms.uSceneTex.value = prevSceneTex;
      uniforms.uResolution.value.set(prevResX, prevResY);
      uniforms.uCaptureCropMode.value = prevCropMode;
      uniforms.uSeeingStrength.value = prevSeeing;
      uniforms.uSensorMode.value = prevSensorMode;
      renderer.setRenderTarget(prevTarget);
      capSceneRT.dispose();
      capFinalRT.dispose();
    }
  }

  function dispose() {
    renderTarget.dispose();
    quadGeo.dispose();
    postMat.dispose();
  }

  return {
    resize,
    updateOptics,
    render,
    renderCapture4K,
    dispose,
  };
}
