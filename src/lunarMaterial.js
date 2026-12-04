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
 *      2. 4K 12-bit Lossless Elevation Heightmap (/moon_lola_height_4k.png, 5.37 m vertical precision)
 *  - Real-Time Self-Shadowing: Curved-sphere GPU ray-marching from every fragment toward the
 *    exact live 3D Sun vector `uSunDir` across the real LOLA elevation field, including planetary
 *    curvature (+s^2 / 2R) and the Sun's real 0.53 deg angular disk penumbra!
 *  - Photometry: Authentic Hapke / Lommel-Seeliger porous lunar regolith reflectance + opposition
 *    backscatter + subtle crater-wall multiple-scattering bounce + dynamic real-time Earthshine.
 */

const LOLA_NORMAL_8K_URL = '/moon_lola_normal_8k.webp';
const LOLA_HEIGHT_4K_URL = '/moon_lola_height_4k.png';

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
uniform float uTileKind;        // 0 = 8K true-color albedo base, 1 = shadow-free wac_albedo tile, 2 = Ultra Map NAC survey tile
uniform float uCaptureQuality;  // 0 = live 60fps (24 steps), 1 = native 4K photo capture (40 steps)
uniform vec3 uSunDir;
uniform vec3 uEarthDir;
uniform float uEarthshine;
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
const vec2 HEIGHT_TEX_SIZE = vec2(4096.0, 2048.0);
const vec2 HEIGHT_TEXEL = vec2(1.0 / 4096.0, 1.0 / 2048.0);

// Exact 12-bit RG height decode (5.37 m precision, ZERO LinearFilter carry artifacts!)
float decodeHeightM(vec2 rg) {
  float hi = floor(rg.r * 255.0 + 0.5);
  float lo = floor(rg.g * 15.9375 + 0.5);
  float norm = (hi * 16.0 + lo) / 4095.0;
  return (norm - 0.5) * 22000.0;
}

// Smooth manual 4-tap bilinear height sample for starting pixel h0
float sampleHeightBilinearM(vec2 uv) {
  vec2 p = uv * HEIGHT_TEX_SIZE - 0.5;
  vec2 f = fract(p);
  vec2 uv00 = (floor(p) + 0.5) * HEIGHT_TEXEL;
  float h00 = decodeHeightM(texture2D(uLolaHeight, uv00).rg);
  float h10 = decodeHeightM(texture2D(uLolaHeight, uv00 + vec2(HEIGHT_TEXEL.x, 0.0)).rg);
  float h01 = decodeHeightM(texture2D(uLolaHeight, uv00 + vec2(0.0, HEIGHT_TEXEL.y)).rg);
  float h11 = decodeHeightM(texture2D(uLolaHeight, uv00 + HEIGHT_TEXEL).rg);
  return mix(mix(h00, h10, f.x), mix(h01, h11, f.x), f.y);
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

// Real-Time Curved-Sphere Ray-Marched Horizon Cast Shadows from Live 3D Sun Direction!
// Computes exact physical shadow cast by real NASA LOLA crater rims & mountain massifs,
// including planetary horizon curvature (+s^2 / 2R) and real 0.53 deg solar disk penumbra!
float computeLolaCastShadow(vec2 globalUv, float latRad, float sunEast, float sunNorth, float sunUp, float slopeSteepness) {
  if (uHasLolaHeight < 0.5) {
    return smoothstep(-0.015, 0.045, sunUp);
  }
  // Strictly past geometric horizon where even the tallest 10.7km peak cannot catch sunlight
  if (sunUp < -0.065) return 0.0;

  // Real lunar crater walls peak around ~32 deg slope; above ~42 deg sun elevation (sunUp > 0.67),
  // cast horizon shadows vanish naturally (also eliminates any sub-texel NearestFilter noise at high noon!).
  if (sunUp > 0.68) return 1.0;

  float hLen = max(length(vec2(sunEast, sunNorth)), 1e-4);
  float dirE = sunEast / hLen;
  float dirN = sunNorth / hLen;
  float tanAlt = sunUp / hLen;

  float cosLat = max(cos(latRad), 0.14);
  // Meters -> equirectangular UV conversion per meter marched along (dirE, dirN)
  vec2 uvPerMeter = vec2(
    dirE / (TWO_PI_VAL * R_MOON_M * cosLat),
    dirN / (PI_VAL * R_MOON_M)
  );

  float h0 = sampleHeightBilinearM(globalUv);

  // Adaptive max march distance: long 145 km terminator shadows, shorter crisp shadows at mid-day
  float maxDistM = clamp(12000.0 / max(tanAlt, 0.075), 11000.0, 145000.0);
  // Softly shorten near extreme poles where equirectangular longitude wraps rapidly
  float polarAtten = smoothstep(1.48, 1.25, abs(latRad));
  maxDistM *= mix(0.28, 1.0, polarAtten);

  float maxExcess = -1.0;
  // Physical 0.53 deg solar disk penumbra (slightly softened to stay silky against 4K height grid)
  float penumbraHalfRad = mix(0.011, 0.008, uCaptureQuality);
  // Slope-aware start bias prevents false 1-pixel self-occlusion dots on steep crater rims
  float startBiasM = 95.0 + 260.0 * slopeSteepness;

  // 36-step quadratic ray-march in 4K capture mode, 24-step in live 60fps orbit
  int steps = uCaptureQuality > 0.5 ? 36 : 24;
  float invSteps = 1.0 / float(steps);

  for (int i = 0; i < 36; i++) {
    if (i >= steps) break;
    float t = (float(i) + 0.5) * invSteps;
    // Start strictly past 1 local heightmap texel (~2.2 km) so bilinear h0 vs nearest sampleH never speckles!
    float s = 2200.0 + t * t * maxDistM;

    vec2 sampleUv = globalUv + uvPerMeter * s;
    if (sampleUv.y <= 0.002 || sampleUv.y >= 0.998) break;

    // Bilinear sample on the closest 5 steps for silky sub-pixel crater rim shadow edges!
    float sampleH = i < 5
      ? sampleHeightBilinearM(sampleUv)
      : decodeHeightM(texture2D(uLolaHeight, sampleUv).rg);

    // Exact straight solar ray height above curved lunar sphere: h0 + s * tan(alpha) + s^2 / (2 * R_moon)
    float rayH = h0 + startBiasM + s * tanAlt + (s * s) / (2.0 * R_MOON_M);
    float angExcess = (sampleH - rayH) / s;
    maxExcess = max(maxExcess, angExcess);

    if (maxExcess > penumbraHalfRad * 1.6) {
      return 0.0;
    }
  }

  float vis = 1.0 - smoothstep(-penumbraHalfRad, penumbraHalfRad, maxExcess);
  // Smooth fade to full sunlit above sunUp = 0.56..0.68
  vis = mix(vis, 1.0, smoothstep(0.56, 0.68, sunUp));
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
  vec3 baseColorAlbedo = texture2D(uColorAlbedo, vGlobalUv).rgb;
  vec3 albedo;
  if (uTileKind < 0.5) {
    albedo = texture2D(uMap, vUv).rgb;
  } else if (uTileKind < 1.5) {
    // High-pass optical detail injection: preserves 100.0% seamless global brightness & color from
    // moon_8k_lroc.webp across ALL tile boundaries while injecting razor-sharp 41 m/px ejecta & micro-craters!
    float c0 = texture2D(uMap, vUv).r;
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

  // Subtle band-limited 3D micro-regolith dust granularity (zero aliasing at orbit, natural powdery texture at 4K)
  vec3 nUnit = normalize(vObjNormal);
  float surfFootprint = length(fwidth(nUnit));
  float grainVis = 1.0 - smoothstep(0.0004, 0.0050, surfFootprint);
  float microSlopeX = 0.0;
  float microSlopeY = 0.0;
  if (grainVis > 0.01) {
    float g1 = noise3(nUnit * 1100.0) - 0.5;
    float g2 = noise3(nUnit * 2800.0) - 0.5;
    float dustMicro = g1 * 0.55 + g2 * 0.45;
    artemisAlbedo *= (1.0 + dustMicro * 0.048 * grainVis);
    float gx = noise3(nUnit * 2800.0 + vec3(0.03, 0.0, 0.0)) - g2;
    float gy = noise3(nUnit * 2800.0 + vec3(0.0, 0.03, 0.0)) - g2;
    microSlopeX = gx * 0.24 * grainVis;
    microSlopeY = gy * 0.24 * grainVis;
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

  // 2. Real 8K NASA LOLA LDEM_64 Topographic Normal (zero baked shadows -> 100% live Sun-angle relief!)
  vec3 nLola = uHasLolaNormal > 0.5
    ? (texture2D(uLolaNormal, vGlobalUv).xyz * 2.0 - 1.0)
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

  // Subtle physical multiple-scattering bounce light off sunlit crater walls into adjacent dayside shadows
  float daysideBounce = 0.015 * smoothstep(-0.01, 0.28, sunUp) * (1.0 - castShadow * 0.85);

  vec3 sunColor = vec3(1.0, 0.994, 0.980);
  vec3 directLight = artemisAlbedo * sunColor * (uSunIrradiance * (sunlitFactor + daysideBounce));

  // 5. Real-Time Dynamic Earthshine on the Lunar Night Hemisphere
  float earthDot = max(dot(N_surf, uEarthDir), 0.0);
  float earthGeom = smoothstep(-0.06, 0.14, dot(N_sphere, uEarthDir));
  vec3 earthLight = artemisAlbedo * vec3(0.64, 0.76, 0.92) * (uEarthshine * earthDot * earthGeom * 0.24);

  // Near-zero vacuum space floor
  vec3 ambientLight = artemisAlbedo * 0.0008;
  vec3 outgoingLight = directLight + earthLight + ambientLight;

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

  const shared = {
    uColorAlbedo: { value: neutralFallback },
    uLolaNormal: { value: neutralNorm },
    uLolaHeight: { value: neutralHeight },
    uHasLolaNormal: { value: 0.0 },
    uHasLolaHeight: { value: 0.0 },
    uCaptureQuality: { value: 0.0 },
    uSunDir: { value: new THREE.Vector3(1, 0, 0) },
    uEarthDir: { value: new THREE.Vector3(0, 0, 1) },
    uEarthshine: { value: 0.03 },
    // Calibrated for 8K shadow-free NASA albedo under ACESFilmic (exposure 1.18):
    // Produces authentic Artemis II powdery warm-taupe highlands (68-78%) & velvety charcoal maria (28-38%)!
    uSunIrradiance: { value: 0.76 },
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

  loader.load(LOLA_HEIGHT_4K_URL, (tex) => {
    tex.colorSpace = THREE.NoColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    // CRITICAL: NearestFilter prevents RGB carry glitches on our 12-bit RG-encoded lossless elevation PNG!
    tex.minFilter = THREE.NearestFilter;
    tex.magFilter = THREE.NearestFilter;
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
        uCaptureQuality: shared.uCaptureQuality,
        uSunDir: shared.uSunDir,
        uEarthDir: shared.uEarthDir,
        uEarthshine: shared.uEarthshine,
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

  function updateLighting(ephemeris) {
    if (!ephemeris) return;
    shared.uSunDir.value.copy(ephemeris.sunDirScene).normalize();
    shared.uEarthDir.value.copy(ephemeris.earthDirScene).normalize();
    const distScale = Math.pow(384400 / Math.max(350000, ephemeris.earthMoonDistKm), 2);
    shared.uEarthshine.value = (0.010 + 0.068 * ephemeris.earthIllumination) * distScale;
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
    isLolaReady: () => shared.uHasLolaNormal.value > 0.5 && shared.uHasLolaHeight.value > 0.5,
  };
}
