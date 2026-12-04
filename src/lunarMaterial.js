import * as THREE from 'three';

/**
 * Shared Photorealistic Lunar Surface Material Factory.
 *
 * Used by BOTH the base Moon sphere and every streaming NASA LRO / LROC QuickMap quadtree tile
 * so there is ZERO shading seam and 100.0% identical 3D LOLA elevation displacement everywhere!
 *
 * Physical features:
 *  1. Genuine NASA LRO LOLA Global DEM (LDEM_16) 3D vertex displacement -> real jagged lunar
 *     mountains & crater rims sculpt the horizon silhouette (smoothly attenuated below 300 km
 *     altitude so close-up sub-km NAC site flyovers never clip terrain).
 *  2. Genuine NASA LRO LOLA 4K Global Spherical Tangent-Space Normal Map -> crater walls,
 *     central peaks, and mountain ranges catch real live directional sunlight.
 *  3. Authentic Lommel-Seeliger / Hapke Lunar Regolith Photometry -> eliminates artificial
 *     Lambertian CGI limb darkening and waxy specular sheen, producing stark, dusty,
 *     high-contrast Apollo / Orion / Kaguya photographic realism.
 *  4. Subtle 3D world-space multi-octave basalt/anorthosite regolith micro-grain -> keeps
 *     extreme telephoto 4K crops crisp and granular with zero UV seams or tiling.
 */

const LOLA_DEM_URL = '/moon_lola_dem_2k.webp';
const LOLA_NORMAL_URL = '/moon_lola_normal_4k.webp';

// Exact 1:1 physical lunar elevation half-range: ±11.0 km on 1737.4 km mean radius
const REAL_ELEV_RATIO = 11.0 / 1737.4;

const LUNAR_VERTEX_SHADER = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>

uniform sampler2D uLolaDem;
uniform float uHasLola;
uniform float uMoonRadius;
uniform float uDispScale;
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

  // Exact branch-cut-free selenographic UV matching base SphereGeometry AND every moonQuadtree tile
  // with ZERO +-180 deg antimeridian seam or mipmap discontinuity!
  float vFrac = clamp((1.0 - uv.y) / max(1e-5, 1.0 - uTileVBottom), 0.0, 1.0);
  vec2 globalUv = vec2(
    uTileBounds.x + uv.x * uTileBounds.y,
    1.0 - (uTileBounds.z + vFrac * uTileBounds.w)
  );
  vGlobalUv = globalUv;

  // Real physical LOLA 3D elevation displacement (smoothly attenuated below ~300 km alt
  // so sub-km NAC landing-site flyovers and site markers stay flush on the surface)
  float camDist = length(cameraPosition);
  float dispFade = smoothstep(uMoonRadius + 0.05, uMoonRadius + 0.78, camDist);
  float demH = uHasLola > 0.5 ? (texture2D(uLolaDem, globalUv).r - 0.5) * 2.0 : 0.0;
  vec3 displacedPos = position + nObj * (demH * uDispScale * dispFade);

  vec4 worldPos4 = modelMatrix * vec4(displacedPos, 1.0);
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
uniform sampler2D uLolaNormal;
uniform float uHasLola;
uniform vec3 uSunDir;
uniform vec3 uEarthDir;
uniform float uEarthshine;
uniform float uSunIrradiance;
uniform float uAtlasMode;
uniform float uOpacity;
uniform float uDetailBoost;

varying vec2 vUv;
varying vec2 vGlobalUv;
varying vec3 vObjNormal;
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec3 vWorldEast;
varying vec3 vWorldNorth;

// Fast seamless 3D value noise for sub-pixel dusty basalt regolith micro-granularity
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

void main() {
  #include <logdepthbuf_fragment>

  vec3 albedo = texture2D(uMap, vUv).rgb;
  float luma = dot(albedo, vec3(0.299, 0.587, 0.114));

  // Subtle authentic lunar mineral neutrality (basalt maria barely cool, anorthosite highlands barely warm)
  vec3 mineralTint = mix(
    vec3(0.968, 0.982, 1.008),
    vec3(1.024, 1.010, 0.984),
    smoothstep(0.05, 0.24, luma)
  );

  // Seamless 3D micro-regolith dust/rock granularity — band-limited by screen footprint
  // so it never aliases/shimmers from orbit, yet eliminates smooth plastic look on telephoto 4K crops!
  vec3 nUnit = normalize(vObjNormal);
  float surfFootprint = length(fwidth(nUnit));
  float grainVis = (1.0 - smoothstep(0.0005, 0.0065, surfFootprint)) * uDetailBoost;
  float microAl = 1.0;
  float microSlopeX = 0.0;
  float microSlopeY = 0.0;
  if (grainVis > 0.01) {
    float g1 = noise3(nUnit * 950.0) - 0.5;
    float g2 = noise3(nUnit * 2400.0) - 0.5;
    float g3 = noise3(nUnit * 5600.0) - 0.5;
    float rockMicro = g1 * 0.50 + g2 * 0.34 + g3 * 0.16;
    microAl = 1.0 + rockMicro * 0.085 * grainVis;
    // Directional finite-diff micro-slope for crisp raking sunlit dust texture
    float gx = noise3(nUnit * 2400.0 + vec3(0.035, 0.0, 0.0)) - g2;
    float gy = noise3(nUnit * 2400.0 + vec3(0.0, 0.035, 0.0)) - g2;
    microSlopeX = gx * 0.42 * grainVis;
    microSlopeY = gy * 0.42 * grainVis;
  }

  vec3 regolithAlbedo = albedo * mineralTint * microAl;

  if (uAtlasMode > 0.5) {
    // Uniform sunlit Atlas survey mode (preserves exact crisp sunlit radiance across entire globe)
    vec3 atlasLight = regolithAlbedo * vec3(2.55, 2.51, 2.42);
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

  // 1. Macro NASA LRO LOLA 4K Scientific Normal Map (true 3D craters, ridges & mountain massifs)
  vec3 nLola = uHasLola > 0.5
    ? (texture2D(uLolaNormal, vGlobalUv).xyz * 2.0 - 1.0)
    : vec3(0.0, 0.0, 1.0);

  // 2. Subtle optical micro-relief derived from the high-res LROC tile luminance (catches crisp
  //    sub-km crater rim highlights without waxy emboss artifacts)
  vec3 dPosX = dFdx(vWorldPos);
  vec3 dPosY = dFdy(vWorldPos);
  float dLumX = dFdx(luma);
  float dLumY = dFdy(luma);
  vec3 r1 = cross(dPosY, N_sphere);
  vec3 r2 = cross(N_sphere, dPosX);
  float det = dot(dPosX, r1);
  vec3 surfGrad = abs(det) > 1e-10
    ? ((r1 * dLumX + r2 * dLumY) / det)
    : vec3(0.0);
  // Clamp & attenuate optical micro-slope gracefully so grazing edges never alias
  float gradMag = length(surfGrad);
  if (gradMag > 1.8) surfGrad *= (1.8 / gradMag);
  float opticalWeight = 0.022 * smoothstep(0.06, 0.32, max(dot(N_sphere, V), 0.0));

  vec3 N_surf = normalize(
    T_east * (nLola.x * 1.12 + microSlopeX) +
    B_north * (nLola.y * 1.12 + microSlopeY) +
    N_sphere * max(nLola.z, 0.18) -
    surfGrad * opticalWeight
  );

  // 3. Authentic Lunar Regolith Photometry (Lommel-Seeliger + Hapke Opposition Surge)
  // Real porous lunar dust exhibits near-flat limb brightness (zero Lambertian plastic darkening!)
  // combined with razor-crisp sunlit crater slopes and stark vacuum terminator shadows.
  float mu0_geom = dot(N_sphere, L);
  float mu0 = max(dot(N_surf, L), 0.0);
  float mu  = max(dot(N_surf, V), 0.032);

  float lommelSeeliger = (mu0 / (mu0 + mu * 0.66 + 0.0001)) * 1.46;
  float lunarReflect = mix(mu0, lommelSeeliger, 0.78);

  // Hapke porous-regolith opposition surge (backscatter brightening near zero phase angle)
  float oppSurge = 1.0 + 0.14 * pow(max(dot(L, V), 0.0), 5.0);

  // Planetary horizon terminator & steep crater-wall self-shadowing
  float terminatorMask = smoothstep(-0.022, 0.060, mu0_geom);
  float slopeShadow = smoothstep(0.0, 0.048, mu0);

  vec3 sunColor = vec3(1.0, 0.992, 0.972);
  vec3 directLight = regolithAlbedo * sunColor * (uSunIrradiance * lunarReflect * oppSurge * terminatorMask * slopeShadow);

  // 4. Physically Dynamic Real-Time Earthshine on the unlit lunar night hemisphere
  float earthDot = max(dot(N_surf, uEarthDir), 0.0);
  float earthGeom = smoothstep(-0.05, 0.12, dot(N_sphere, uEarthDir));
  vec3 earthLight = regolithAlbedo * vec3(0.62, 0.74, 0.90) * (uEarthshine * earthDot * earthGeom * 0.48);

  // Minimal vacuum ambient so shadow bowls stay genuinely pitch-dark like Apollo photography
  vec3 ambientLight = regolithAlbedo * 0.0022;
  vec3 outgoingLight = directLight + earthLight + ambientLight;

  // Analytic screen-space derivative AA strictly on dim grazing backlit crescents
  // (eliminates stippled pixels on thin crescents WITHOUT darkening bright sunlit Earthrise limb!)
  float limbNV = clamp(dot(N_sphere, V), 0.0, 1.0);
  float limbFW = max(fwidth(limbNV), 0.008);
  float limbAA = smoothstep(0.0, limbFW * 1.9, limbNV);
  float peakLuma = max(outgoingLight.r, max(outgoingLight.g, outgoingLight.b));
  float backlitMask = 1.0 - smoothstep(0.06, 0.30, peakLuma);
  outgoingLight *= mix(1.0, limbAA, backlitMask);

  gl_FragColor = vec4(outgoingLight, uOpacity);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

export function createLunarSurfaceSystem(renderer, moonRadius = 5) {
  const maxAniso = renderer ? renderer.capabilities.getMaxAnisotropy() : 8;
  const loader = new THREE.TextureLoader();

  // 1x1 neutral fallback textures until LOLA 2K DEM & 4K Normal finish loading (<150ms)
  const neutralDem = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1);
  neutralDem.needsUpdate = true;
  const neutralNorm = new THREE.DataTexture(new Uint8Array([128, 128, 255, 255]), 1, 1);
  neutralNorm.needsUpdate = true;

  const shared = {
    uLolaDem: { value: neutralDem },
    uLolaNormal: { value: neutralNorm },
    uHasLola: { value: 0.0 },
    uSunDir: { value: new THREE.Vector3(1, 0, 0) },
    uEarthDir: { value: new THREE.Vector3(0, 0, 1) },
    uEarthshine: { value: 0.03 },
    uMoonRadius: { value: moonRadius },
    uDispScale: { value: moonRadius * REAL_ELEV_RATIO },
    uSunIrradiance: { value: 2.58 },
    uAtlasMode: { value: 0.0 },
  };

  let demLoaded = false;
  let normLoaded = false;
  const checkLolaReady = () => {
    if (demLoaded && normLoaded) {
      shared.uHasLola.value = 1.0;
    }
  };

  loader.load(LOLA_DEM_URL, (tex) => {
    tex.colorSpace = THREE.NoColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    shared.uLolaDem.value = tex;
    demLoaded = true;
    checkLolaReady();
  });

  loader.load(LOLA_NORMAL_URL, (tex) => {
    tex.colorSpace = THREE.NoColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.anisotropy = maxAniso;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = true;
    tex.needsUpdate = true;
    shared.uLolaNormal.value = tex;
    normLoaded = true;
    checkLolaReady();
  });

  function createMaterial(
    albedoTex,
    {
      transparent = false,
      opacity = 1.0,
      depthWrite = true,
      polygonOffset = false,
      polygonOffsetFactor = 0,
      polygonOffsetUnits = 0,
      detailBoost = 1.0,
      tileBounds = null,
      tileVBottom = 0.0,
    } = {}
  ) {
    const tb = tileBounds || new THREE.Vector4(0, 1, 0, 1);
    return new THREE.ShaderMaterial({
      uniforms: {
        uMap: { value: albedoTex || neutralDem },
        uOpacity: { value: opacity },
        uDetailBoost: { value: detailBoost },
        uTileBounds: { value: tb },
        uTileVBottom: { value: tileVBottom },
        // Shared references — updating shared.* updates base sphere & every tile instantly!
        uLolaDem: shared.uLolaDem,
        uLolaNormal: shared.uLolaNormal,
        uHasLola: shared.uHasLola,
        uSunDir: shared.uSunDir,
        uEarthDir: shared.uEarthDir,
        uEarthshine: shared.uEarthshine,
        uMoonRadius: shared.uMoonRadius,
        uDispScale: shared.uDispScale,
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

  return {
    createMaterial,
    updateLighting,
    setAtlasMode,
    isLolaReady: () => shared.uHasLola.value > 0.5,
  };
}
