import * as THREE from 'three';

/**
 * Real-Time Optical Telescope Eyepiece Post-Processing Pipeline (Single-Pass GLSL, 60 FPS).
 *
 * Renders the 3D lunar scene into an MSAA HalfFloat HDR RenderTarget and applies physically
 * motivated ground-based telescope optics in one lightweight fullscreen pass:
 *   1. Multi-layer Atmospheric Seeing (thermal air-cell turbulence scaled by real astronomical airmass)
 *   2. Radial Eyepiece Chromatic Aberration (increasing toward field stop & high magnification)
 *      + Vertical Atmospheric Dispersion (prism effect when Moon is low near the horizon)
 *   3. Physically Driven Local Sky Veil (pitch-black night / indigo twilight / daytime pale sky blue
 *      computed from the observer's real-time solar altitude, plus subtle low-altitude horizon warmth)
 *   4. Circular Eyepiece Field-Stop Mask & Soft Optical Vignette with smooth transition blending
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
uniform float uBlend;             // 0.0 = off/normal space, 1.0 = full eyepiece optics
uniform float uSeeingStrength;    // 0.0 (off) .. 1.0+ (altitude/airmass-scaled turbulence)
uniform float uChromaticStrength; // optical radial CA scaled by magnification
uniform float uDispersionStrength;// vertical atmospheric prism dispersion near horizon
uniform float uHorizonExtinction; // 0.0 (high sky) .. 1.0 (very low horizon warm tint)
uniform float uDaySkyFactor;      // 0.0 (night) .. 1.0 (observer in full daylight)
uniform float uTwilightFactor;    // 0.0 .. 1.0 (observer in civil/nautical twilight)
uniform float uBelowHorizon;      // 0.0 (above) .. 1.0 (below horizon dimming)

varying vec2 vUv;

// Fast smooth 2D gradient-like value noise for multi-layer atmospheric thermal seeing cells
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

// Two-layer jet-stream + ground-layer thermal refraction field (zero harsh grid artifacts!)
vec2 computeSeeingOffset(vec2 uv, float t, float strength) {
  if (strength <= 0.0005) return vec2(0.0);

  // Layer 1: Slow broad low-altitude thermal swells drifting diagonally
  vec2 p1 = uv * 7.5 + vec2(t * 0.85, -t * 0.42);
  float n1x = vnoise(p1) - 0.5;
  float n1y = vnoise(p1 + vec2(17.3, 9.1)) - 0.5;

  // Layer 2: Faster high-altitude jet-stream ripples
  vec2 p2 = uv * 19.0 + vec2(-t * 2.15, t * 1.45);
  float n2x = vnoise(p2) - 0.5;
  float n2y = vnoise(p2 + vec2(31.7, 14.9)) - 0.5;

  // Layer 3: Subtle fine shimmer wave
  float w3 = sin(uv.y * 46.0 + t * 5.2 + n1x * 4.0) * 0.25;

  vec2 disp = vec2(
    n1x * 0.62 + n2x * 0.38,
    n1y * 0.62 + n2y * 0.38 + w3 * 0.18
  );

  // Scale cleanly in UV units (subtle realistic arcsecond boiling — never cartoon melt!)
  float amp = strength * 0.0024;
  return disp * amp;
}

void main() {
  float aspect = uResolution.x / max(1.0, uResolution.y);
  vec2 centered = vUv - 0.5;
  vec2 circlePos = vec2(centered.x * aspect, centered.y);
  float rNorm = length(circlePos);

  // Circular eyepiece field stop radius (fits cleanly inside viewport height & narrow mobile width!)
  float minHalf = min(0.5, 0.5 * aspect);
  float fieldRadius = minHalf * 0.915;
  float rEyepiece = rNorm / max(0.001, fieldRadius);

  // Smoothly disable circular mask during transition (uBlend 0 -> 1)
  float insideMask = 1.0 - smoothstep(0.982, 1.008, rEyepiece);
  float maskFactor = mix(1.0, insideMask, uBlend);

  if (maskFactor <= 0.001) {
    gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
    return;
  }

  // 1. Atmospheric Seeing thermal distortion (zero distortion outside eyepiece)
  float effSeeing = uSeeingStrength * uBlend;
  vec2 seeingUv = computeSeeingOffset(vUv, uTime, effSeeing);
  vec2 baseUv = clamp(vUv + seeingUv, vec2(0.001), vec2(0.999));

  // 2. Optical Lateral Chromatic Aberration (radial, strongest toward field stop & high magnification)
  //    + Vertical Atmospheric Dispersion (prism split along local zenith when Moon is low!)
  vec2 radDir = rNorm > 1e-4 ? (centered / rNorm) : vec2(0.0);
  float edgeWeight = pow(clamp(rEyepiece, 0.0, 1.15), 2.1);
  vec2 caShift = radDir * (uChromaticStrength * (0.28 + 1.35 * edgeWeight) * uBlend);
  vec2 atmDispShift = vec2(0.0, uDispersionStrength * uBlend);

  vec2 uvR = clamp(baseUv + caShift - atmDispShift, vec2(0.001), vec2(0.999));
  vec2 uvG = baseUv;
  vec2 uvB = clamp(baseUv - caShift + atmDispShift, vec2(0.001), vec2(0.999));

  // Subtle seeing micro-blur (3-tap weighted average strictly when seeing is strong)
  vec3 col;
  col.r = texture2D(uSceneTex, uvR).r;
  col.g = texture2D(uSceneTex, uvG).g;
  col.b = texture2D(uSceneTex, uvB).b;

  if (effSeeing > 0.22) {
    float blurPx = (effSeeing - 0.22) * 1.15;
    vec2 px = blurPx / max(uResolution, vec2(1.0));
    vec3 blurTap = (
      texture2D(uSceneTex, clamp(uvG + vec2(px.x, 0.0), vec2(0.001), vec2(0.999))).rgb +
      texture2D(uSceneTex, clamp(uvG - vec2(px.x, 0.0), vec2(0.001), vec2(0.999))).rgb +
      texture2D(uSceneTex, clamp(uvG + vec2(0.0, px.y), vec2(0.001), vec2(0.999))).rgb +
      texture2D(uSceneTex, clamp(uvG - vec2(0.0, px.y), vec2(0.001), vec2(0.999))).rgb
    ) * 0.25;
    col = mix(col, blurTap, clamp((effSeeing - 0.22) * 0.34, 0.0, 0.36));
  }

  // 3. Atmospheric Horizon Extinction (subtle amber-warm Rayleigh reddening when Moon is < 12 deg altitude)
  vec3 warmExtinction = mix(vec3(1.0), vec3(1.06, 0.91, 0.72), clamp(uHorizonExtinction * uBlend, 0.0, 0.85));
  col *= warmExtinction;

  // 4. Observer Local Sky Scatter (pure black at night; deep indigo at twilight; pale daylight sky blue if daytime!)
  vec3 twilightSky = vec3(0.0055, 0.011, 0.028) * uTwilightFactor;
  vec3 daySky = vec3(0.032, 0.088, 0.215) * uDaySkyFactor;
  col += (twilightSky + daySky) * uBlend * (1.0 - uBelowHorizon * 0.85);

  // Dim softly when observer's chosen location currently has Moon below horizon
  col *= mix(1.0, 0.16, uBelowHorizon * uBlend);

  // 5. Realistic Telescope Eyepiece Vignette & Field-Stop Optical Baffle Ring
  float r2 = rEyepiece * rEyepiece;
  float vignette = 1.0 - smoothstep(0.42, 1.04, r2) * 0.34;
  // Subtle dark internal glass ring right at the field stop boundary
  float stopRing = smoothstep(0.962, 0.992, rEyepiece) * (1.0 - smoothstep(0.992, 1.008, rEyepiece));
  col *= mix(1.0, vignette, uBlend);
  col += vec3(0.012, 0.015, 0.020) * stopRing * uBlend;
  col *= maskFactor;

  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/**
 * Creates a reusable GPU-optimized single-pass Telescope Optics Post-Processor.
 *
 * @param {THREE.WebGLRenderer} renderer
 */
export function createTelescopePostProcessor(renderer) {
  const isWebGL2 = Boolean(renderer && renderer.capabilities && renderer.capabilities.isWebGL2);

  let rtWidth = Math.max(2, Math.floor(window.innerWidth * Math.min(window.devicePixelRatio || 1, 2)));
  let rtHeight = Math.max(2, Math.floor(window.innerHeight * Math.min(window.devicePixelRatio || 1, 2)));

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
  };

  const postMat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: TELESCOPE_VERT,
    fragmentShader: TELESCOPE_FRAG,
    depthTest: false,
    depthWrite: false,
    toneMapped: true,
  });

  // Single fullscreen triangle/quad
  const quadGeo = new THREE.PlaneGeometry(2, 2);
  const quadMesh = new THREE.Mesh(quadGeo, postMat);
  quadMesh.frustumCulled = false;
  postScene.add(quadMesh);

  function resize(cssWidth, cssHeight) {
    const dpr = renderer ? renderer.getPixelRatio() : Math.min(window.devicePixelRatio || 1, 2);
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
   * Updates optical post-process uniforms based on real astronomical telemetry & eyepiece settings.
   * @param {{
   *   timeSec: number,
   *   blend: number,
   *   magnification: number,
   *   seeingEnabled: boolean,
   *   seeingScale: number,
   *   altitudeDeg: number,
   *   airmass: number,
   *   sunAltitudeDeg: number,
   *   isAboveHorizon: boolean
   * }} params
   */
  function updateOptics(params) {
    const {
      timeSec,
      blend,
      magnification,
      seeingEnabled,
      seeingScale,
      altitudeDeg,
      airmass,
      sunAltitudeDeg,
      isAboveHorizon,
    } = params;

    uniforms.uTime.value = timeSec;
    uniforms.uBlend.value = THREE.MathUtils.clamp(blend, 0, 1);

    // Physical airmass-driven atmospheric seeing (calmer near zenith, visibly livelier near horizon)
    const airmassFactor = THREE.MathUtils.clamp((airmass - 0.85) / 2.8, 0.18, 2.2);
    const magBoost = THREE.MathUtils.clamp(Math.sqrt(magnification / 60), 0.55, 2.0);
    uniforms.uSeeingStrength.value = seeingEnabled
      ? THREE.MathUtils.clamp(0.24 * airmassFactor * magBoost * seeingScale, 0, 1.45)
      : 0.0;

    // Subtle lateral eyepiece chromatic aberration (stronger at high magnification & outer rim)
    const caMag = THREE.MathUtils.clamp((magnification - 20) / 260, 0, 1);
    uniforms.uChromaticStrength.value = 0.00055 + caMag * 0.00145;

    // Subtle vertical atmospheric prism dispersion when Moon is low (< 25 deg altitude)
    const lowDisp = seeingEnabled
      ? THREE.MathUtils.clamp((25 - Math.max(0, altitudeDeg)) / 25, 0, 1)
      : 0.0;
    uniforms.uDispersionStrength.value = lowDisp * lowDisp * 0.0014 * Math.min(1.5, magBoost);

    // Low-altitude Rayleigh horizon reddening (< 14 deg)
    uniforms.uHorizonExtinction.value = isAboveHorizon
      ? THREE.MathUtils.clamp((14 - Math.max(0, altitudeDeg)) / 14, 0, 1) * 0.55
      : 0.0;

    // Real observer solar altitude -> night / twilight / daytime sky
    const dayF = THREE.MathUtils.smoothstep(sunAltitudeDeg, -3, 12);
    const twiF =
      THREE.MathUtils.smoothstep(sunAltitudeDeg, -14, -4) *
      (1.0 - THREE.MathUtils.smoothstep(sunAltitudeDeg, -1, 8));
    uniforms.uDaySkyFactor.value = dayF;
    uniforms.uTwilightFactor.value = twiF;
    uniforms.uBelowHorizon.value = isAboveHorizon ? 0.0 : 1.0;
  }

  /**
   * Renders scene into HDR MSAA RenderTarget and composites eyepiece optics to screen.
   * @param {THREE.Scene} scene
   * @param {THREE.Camera} camera
   */
  function render(scene, camera) {
    const prevTarget = renderer.getRenderTarget();
    renderer.setRenderTarget(renderTarget);
    renderer.clear();
    renderer.render(scene, camera);
    renderer.setRenderTarget(prevTarget);
    renderer.render(postScene, postCamera);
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
    dispose,
  };
}
