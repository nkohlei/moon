import * as THREE from 'three';

/**
 * Shared Scientific 3D Solar System Planet Rig Factory (Mercury .. Neptune + Saturn Cassini Rings
 * + Jupiter's 4 Galilean Moons + Optional 3D Companion Moon).
 *
 * Used identically by BOTH:
 *   1. `targetDetailRenderer.js` (Planets & ISS Telescope Modes — Right-Handed Horizontal Frame)
 *   2. `spaceEnvironment.js`     (Main Space View & Moon Telescope Mode — Lunar ME/PA / EQJ Frame,
 *      with automatic `#include <logdepthbuf_*>` support!)
 *
 * Enables simultaneous full-3D rendering of EVERY planet (and the Moon!) whenever two or more
 * celestial bodies appear in the same field of view (e.g. Jupiter–Saturn Great Conjunction,
 * Venus–Jupiter conjunction, Lunar occultation of Saturn/Mars/Jupiter) — completely independent
 * of which target is currently selected!
 */

export const SATURN_RING_INNER = 1.16;
export const SATURN_RING_OUTER = 2.34;

export const PLANET_IDS = ['mercury', 'venus', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune'];

export const PLANET_TEXTURES = {
  mercury: '/textures/planets/mercury.jpg',
  venus: '/textures/planets/venus_atmosphere.jpg',
  mars: '/textures/planets/mars.jpg',
  jupiter: '/textures/planets/jupiter.jpg',
  saturn: '/textures/planets/saturn.jpg',
  uranus: '/textures/planets/uranus.jpg',
  neptune: '/textures/planets/neptune.jpg',
};

export const SATURN_RING_TEXTURE = '/textures/planets/saturn_ring.png';
export const COMPANION_MOON_TEXTURE = '/moon_wac_base_4k.webp';

// Physical optical constants per planet (authentic 2K NASA / Solar System Scope albedo maps only!)
export const PLANET_OPTICS = {
  mercury: {
    oblateness: 0.0,
    minnaertK: 1.04,
    solarIntensity: 1.48,
    rimColor: [0.0, 0.0, 0.0],
    rimStrength: 0.0,
    hasRingShadow: 0.0,
    hasTransitShadows: 0.0,
    spanMult: 1.0,
  },
  venus: {
    oblateness: 0.0,
    minnaertK: 1.24,
    solarIntensity: 1.52,
    rimColor: [1.0, 0.95, 0.84],
    rimStrength: 0.16,
    hasRingShadow: 0.0,
    hasTransitShadows: 0.0,
    spanMult: 1.0,
  },
  mars: {
    oblateness: 0.0059,
    minnaertK: 1.18,
    solarIntensity: 1.62,
    rimColor: [0.94, 0.62, 0.44],
    rimStrength: 0.24,
    hasRingShadow: 0.0,
    hasTransitShadows: 0.0,
    spanMult: 1.0,
  },
  jupiter: {
    oblateness: 0.0649,
    minnaertK: 1.42,
    solarIntensity: 1.88,
    rimColor: [0.88, 0.82, 0.72],
    rimStrength: 0.14,
    hasRingShadow: 0.0,
    hasTransitShadows: 1.0,
    spanMult: 1.0,
  },
  saturn: {
    oblateness: 0.0980,
    minnaertK: 1.40,
    solarIntensity: 1.78,
    rimColor: [0.92, 0.86, 0.70],
    rimStrength: 0.15,
    hasRingShadow: 1.0,
    hasTransitShadows: 0.0,
    spanMult: SATURN_RING_OUTER,
  },
  uranus: {
    oblateness: 0.0229,
    minnaertK: 1.36,
    solarIntensity: 1.72,
    rimColor: [0.68, 0.94, 0.98],
    rimStrength: 0.28,
    hasRingShadow: 0.0,
    hasTransitShadows: 0.0,
    spanMult: 1.0,
  },
  neptune: {
    oblateness: 0.0171,
    minnaertK: 1.38,
    solarIntensity: 1.82,
    rimColor: [0.36, 0.62, 1.0],
    rimStrength: 0.34,
    hasRingShadow: 0.0,
    hasTransitShadows: 0.0,
    spanMult: 1.0,
  },
};

const PLANET_VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>

varying vec3 vNormalWorld;
varying vec3 vWorldPos;
varying vec3 vLocalPos;
varying vec2 vUv;

void main() {
  vUv = uv;
  vLocalPos = position;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  vNormalWorld = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * wp;
  #include <logdepthbuf_vertex>
}
`;

const PLANET_FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>

uniform sampler2D uMap;
uniform sampler2D uRingMap;
uniform vec3 uSunDirWorld;
uniform vec3 uSunDirLocal;
uniform float uOblateness;
uniform float uMinnaertK;
uniform float uSolarIntensity;
uniform vec3 uRimColor;
uniform float uRimStrength;
uniform float uHasRingShadow;
uniform float uHasTransitShadows;
uniform float uCaptureQuality;
uniform vec3 uMoonPosLocal[4];
uniform float uMoonRadLocal[4];

varying vec3 vNormalWorld;
varying vec3 vWorldPos;
varying vec3 vLocalPos;
varying vec2 vUv;

// 4-tap GPU C2-continuous Cubic B-Spline sampler (zero square texel blocks on tight 4K crops!)
vec3 samplePlanetCubic(sampler2D tex, vec2 uv) {
  vec2 texSize = vec2(2048.0, 1024.0);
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
  uv0.y = clamp(uv0.y, 0.5 * invSize.y, 1.0 - 0.5 * invSize.y);
  uv1.y = clamp(uv1.y, 0.5 * invSize.y, 1.0 - 0.5 * invSize.y);

  vec3 c00 = texture2D(tex, vec2(uv0.x, uv0.y)).rgb;
  vec3 c10 = texture2D(tex, vec2(uv1.x, uv0.y)).rgb;
  vec3 c01 = texture2D(tex, vec2(uv0.x, uv1.y)).rgb;
  vec3 c11 = texture2D(tex, vec2(uv1.x, uv1.y)).rgb;
  return mix(mix(c00, c10, s1.x), mix(c01, c11, s1.x), s1.y);
}

float minnaertLaw(float ndl, float ndv, float k) {
  float lit = max(ndl, 0.0);
  float view = max(ndv, 0.045);
  return pow(lit, k) * pow(view, max(0.0, k - 1.0));
}

float computeJovianTransitShadow(vec3 pLocal, vec3 sunLocal) {
  float shadow = 1.0;
  vec3 pScaled = vec3(pLocal.x, pLocal.y * (1.0 - uOblateness), pLocal.z);
  for (int i = 0; i < 4; i++) {
    vec3 toMoon = uMoonPosLocal[i] - pScaled;
    float proj = dot(toMoon, sunLocal);
    if (proj > 0.0) {
      vec3 perp = toMoon - sunLocal * proj;
      float d = length(perp);
      float rUmbra = uMoonRadLocal[i] * 0.90;
      float rPen = uMoonRadLocal[i] * 1.48;
      shadow = min(shadow, smoothstep(rUmbra, rPen, d));
    }
  }
  return shadow;
}

float computeSaturnRingShadow(vec3 pLocal, vec3 sunLocal) {
  if (abs(sunLocal.y) < 0.004) return 1.0;
  float yScaled = pLocal.y * (1.0 - uOblateness);
  float t = -yScaled / sunLocal.y;
  if (t <= 0.0) return 1.0;
  vec3 hit = vec3(pLocal.x, yScaled, pLocal.z) + sunLocal * t;
  float r = length(hit.xz);
  if (r < ${SATURN_RING_INNER.toFixed(2)} || r > ${SATURN_RING_OUTER.toFixed(2)}) return 1.0;

  float u = clamp((r - ${SATURN_RING_INNER.toFixed(2)}) / (${(SATURN_RING_OUTER - SATURN_RING_INNER).toFixed(2)}), 0.0, 1.0);
  float a0 = texture2D(uRingMap, vec2(u, 0.5)).a;
  float a1 = texture2D(uRingMap, vec2(clamp(u - 0.005, 0.0, 1.0), 0.5)).a;
  float a2 = texture2D(uRingMap, vec2(clamp(u + 0.005, 0.0, 1.0), 0.5)).a;
  float opticalDepth = (a0 * 0.50 + (a1 + a2) * 0.25);
  return 1.0 - opticalDepth * 0.78;
}

void main() {
  #include <logdepthbuf_fragment>

  vec3 N = normalize(vNormalWorld);
  vec3 V = normalize(cameraPosition - vWorldPos);
  vec3 L = normalize(uSunDirWorld);
  float ndl = dot(N, L);
  float ndv = max(dot(N, V), 0.0);

  vec3 albedo = uCaptureQuality > 0.5
    ? samplePlanetCubic(uMap, vUv)
    : texture2D(uMap, vUv).rgb;

  float termSoft = uRimStrength > 0.01 ? 0.085 : 0.035;
  float dayMask = smoothstep(-termSoft, 0.09, ndl);
  float shade = minnaertLaw(max(ndl, 0.0), ndv, uMinnaertK) * dayMask;

  if (uHasTransitShadows > 0.5 && ndl > 0.0) {
    float transitS = computeJovianTransitShadow(vLocalPos, normalize(uSunDirLocal));
    shade *= mix(0.06, 1.0, transitS);
  }
  if (uHasRingShadow > 0.5 && ndl > 0.0) {
    float ringS = computeSaturnRingShadow(vLocalPos, normalize(uSunDirLocal));
    shade *= ringS;
  }

  float fresnel = pow(1.0 - ndv, 3.3);
  vec3 rimGlow = uRimColor * fresnel * uRimStrength * smoothstep(-0.04, 0.42, ndl);

  vec3 color = albedo * (shade * uSolarIntensity + 0.0035) + rimGlow;

  gl_FragColor = vec4(color, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const SATURN_RING_VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>

varying vec3 vLocalPos;
varying vec3 vWorldPos;

void main() {
  vLocalPos = position;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
  #include <logdepthbuf_vertex>
}
`;

const SATURN_RING_FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>

uniform sampler2D uRingMap;
uniform vec3 uSunDirLocal;
uniform float uOblateness;

varying vec3 vLocalPos;
varying vec3 vWorldPos;

float ringSphereShadowSample(vec3 p, vec3 sDir) {
  float invRy = 1.0 / (1.0 - uOblateness);
  vec3 po = vec3(p.x, p.y * invRy, p.z);
  vec3 lo = normalize(vec3(sDir.x, sDir.y * invRy, sDir.z));
  float b = dot(po, lo);
  if (b >= 0.0) return 1.0;
  float dist2 = dot(po, po) - b * b;
  return smoothstep(0.985, 1.018, sqrt(max(0.0, dist2)));
}

void main() {
  #include <logdepthbuf_fragment>

  float r = length(vLocalPos.xz);
  if (r < ${SATURN_RING_INNER.toFixed(2)} || r > ${SATURN_RING_OUTER.toFixed(2)}) discard;

  float u = clamp((r - ${SATURN_RING_INNER.toFixed(2)}) / (${(SATURN_RING_OUTER - SATURN_RING_INNER).toFixed(2)}), 0.0, 1.0);
  vec4 ringTex = texture2D(uRingMap, vec2(u, 0.5));
  if (ringTex.a < 0.015) discard;

  vec3 sDir = normalize(uSunDirLocal);
  vec3 ortho = normalize(cross(sDir, vec3(0.0, 1.0, 0.001)));
  float planetShadow =
    ringSphereShadowSample(vLocalPos, sDir) * 0.50 +
    ringSphereShadowSample(vLocalPos + ortho * 0.014, sDir) * 0.25 +
    ringSphereShadowSample(vLocalPos - ortho * 0.014, sDir) * 0.25;

  vec3 col = ringTex.rgb * (0.04 + 1.92 * planetShadow);

  gl_FragColor = vec4(col, ringTex.a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

// Self-lit Galilean moon shader (completely independent of scene DirectionalLights -> works cleanly alongside ISS/Saturn/Moon!)
const GALILEAN_MOON_VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>

varying vec3 vNormalWorld;
void main() {
  vNormalWorld = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  #include <logdepthbuf_vertex>
}
`;

const GALILEAN_MOON_FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>

uniform vec3 uColor;
uniform vec3 uSunDirWorld;
uniform float uEclipsed;

varying vec3 vNormalWorld;
void main() {
  #include <logdepthbuf_fragment>

  vec3 N = normalize(vNormalWorld);
  vec3 L = normalize(uSunDirWorld);
  float ndl = max(dot(N, L), 0.0);
  float lit = mix(0.28 + 1.85 * pow(ndl, 0.72), 0.015, uEclipsed);
  vec3 col = uColor * lit;

  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

// Companion 3D Moon shader (used in Planets/ISS Telescope mode whenever the real Moon enters the FOV!)
const COMPANION_MOON_VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>

varying vec3 vNormalWorld;
varying vec2 vUv;
void main() {
  vUv = uv;
  vNormalWorld = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  #include <logdepthbuf_vertex>
}
`;

const COMPANION_MOON_FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>

uniform sampler2D uMap;
uniform vec3 uSunDirWorld;

varying vec3 vNormalWorld;
varying vec2 vUv;
void main() {
  #include <logdepthbuf_fragment>

  vec3 N = normalize(vNormalWorld);
  vec3 L = normalize(uSunDirWorld);
  float ndl = dot(N, L);
  // Lommel-Seeliger-like flat lunar regolith response + very subtle Earthshine floor
  float diffuse = smoothstep(-0.025, 0.04, ndl) * pow(max(ndl, 0.0), 0.74);
  vec3 albedo = uCaptureQuality > 0.5
    ? samplePlanetCubic(uMap, vUv)
    : texture2D(uMap, vUv).rgb;
  vec3 col = albedo * (diffuse * 1.95 + 0.0045);

  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

// Shared texture cache & promise cache (guarantees 4K Photo Mode awaits real 2K NASA maps before rendering!)
const _texLoader = new THREE.TextureLoader();
const _sharedTextures = {};
const _sharedTexturePromises = {};
let _placeholderTex = null;
let _sharedSaturnRingTex = null;
let _sharedSaturnRingPromise = null;
let _sharedMoonTex = null;

function configureScientificTexture(tex, maxAnisotropy, isRing = false) {
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.wrapS = isRing ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

function getPlaceholderTexture() {
  if (_placeholderTex) return _placeholderTex;
  const data = new Uint8Array([36, 36, 38, 255]);
  _placeholderTex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
  _placeholderTex.colorSpace = THREE.SRGBColorSpace;
  _placeholderTex.needsUpdate = true;
  return _placeholderTex;
}

function getOrLoadPlanetTexture(planetId, maxAnisotropy) {
  if (_sharedTextures[planetId]) return _sharedTextures[planetId];
  const url = PLANET_TEXTURES[planetId];
  if (!url) return getPlaceholderTexture();
  let resolveTex;
  _sharedTexturePromises[planetId] = new Promise((res) => {
    resolveTex = res;
  });
  const tex = _texLoader.load(
    url,
    (loaded) => {
      configureScientificTexture(loaded, maxAnisotropy, false);
      resolveTex(loaded);
    },
    undefined,
    (err) => {
      console.error(`[PlanetMeshes] Failed to load real planet map: ${url}`, err);
      resolveTex(null);
    }
  );
  configureScientificTexture(tex, maxAnisotropy, false);
  _sharedTextures[planetId] = tex;
  return tex;
}

function getOrLoadSaturnRingTexture(maxAnisotropy) {
  if (_sharedSaturnRingTex) return _sharedSaturnRingTex;
  let resolveTex;
  _sharedSaturnRingPromise = new Promise((res) => {
    resolveTex = res;
  });
  const tex = _texLoader.load(
    SATURN_RING_TEXTURE,
    (loaded) => {
      configureScientificTexture(loaded, maxAnisotropy, true);
      resolveTex(loaded);
    },
    undefined,
    (err) => {
      console.error(`[PlanetMeshes] Failed to load Saturn ring map: ${SATURN_RING_TEXTURE}`, err);
      resolveTex(null);
    }
  );
  configureScientificTexture(tex, maxAnisotropy, true);
  _sharedSaturnRingTex = tex;
  return tex;
}

/**
 * Awaits authentic 2K NASA surface maps (and Saturn's Cassini ring alpha strip) for all
 * requested planet IDs so 4K Photo Mode captures NEVER render with a placeholder texture.
 */
export function preloadPlanetTextures(planetIds = [], maxAnisotropy = 16, timeoutMs = 6000) {
  const tasks = [];
  for (let i = 0; i < planetIds.length; i++) {
    const id = planetIds[i];
    if (!PLANET_TEXTURES[id]) continue;
    getOrLoadPlanetTexture(id, maxAnisotropy);
    if (_sharedTexturePromises[id]) tasks.push(_sharedTexturePromises[id]);
    if (id === 'saturn') {
      getOrLoadSaturnRingTexture(maxAnisotropy);
      if (_sharedSaturnRingPromise) tasks.push(_sharedSaturnRingPromise);
    }
  }
  if (!tasks.length) return Promise.resolve();
  return Promise.race([
    Promise.all(tasks),
    new Promise((resolve) => setTimeout(resolve, timeoutMs)),
  ]);
}

function getOrLoadCompanionMoonTexture(maxAnisotropy) {
  if (_sharedMoonTex) return _sharedMoonTex;
  const tex = _texLoader.load(
    COMPANION_MOON_TEXTURE,
    (loaded) => configureScientificTexture(loaded, maxAnisotropy, false),
    undefined,
    (err) => console.error(`[PlanetMeshes] Failed to load companion Moon map`, err)
  );
  configureScientificTexture(tex, maxAnisotropy, false);
  _sharedMoonTex = tex;
  return tex;
}

/**
 * Creates a complete simultaneous 7-Planet 3D Rig (+ optional 3D Companion Moon Rig)
 * sharing lightweight unit sphere & ring geometries. Textures stream lazily on first visibility!
 */
export function createSolarSystemPlanetRigs({
  maxAnisotropy = 16,
  sphereWidthSegs = 96,
  sphereHeightSegs = 72,
  includeCompanionMoon = false,
} = {}) {
  const rootGroup = new THREE.Group();
  rootGroup.name = 'Real3DSolarSystemPlanets';

  const sharedSphereGeo = new THREE.SphereGeometry(1.0, sphereWidthSegs, sphereHeightSegs);
  const sharedRingGeo = new THREE.RingGeometry(SATURN_RING_INNER, SATURN_RING_OUTER, 240, 4);
  sharedRingGeo.rotateX(-Math.PI * 0.5);
  const sharedMoonGeo = new THREE.SphereGeometry(1.0, 24, 18);

  const placeholder = getPlaceholderTexture();
  const rigs = {};

  for (let i = 0; i < PLANET_IDS.length; i++) {
    const id = PLANET_IDS[i];
    const optics = PLANET_OPTICS[id];
    const group = new THREE.Group();
    group.name = `Planet3D_${id}`;
    group.visible = false;
    rootGroup.add(group);

    const uniforms = {
      uMap: { value: placeholder },
      uRingMap: { value: placeholder },
      uSunDirWorld: { value: new THREE.Vector3(1, 0, 0) },
      uSunDirLocal: { value: new THREE.Vector3(1, 0, 0) },
      uOblateness: { value: optics.oblateness },
      uMinnaertK: { value: optics.minnaertK },
      uSolarIntensity: { value: optics.solarIntensity },
      uRimColor: { value: new THREE.Vector3(optics.rimColor[0], optics.rimColor[1], optics.rimColor[2]) },
      uRimStrength: { value: optics.rimStrength },
      uHasRingShadow: { value: optics.hasRingShadow },
      uHasTransitShadows: { value: optics.hasTransitShadows },
      uCaptureQuality: { value: 0.0 },
      uMoonPosLocal: {
        value: [
          new THREE.Vector3(100, 0, 0),
          new THREE.Vector3(100, 0, 0),
          new THREE.Vector3(100, 0, 0),
          new THREE.Vector3(100, 0, 0),
        ],
      },
      uMoonRadLocal: { value: [0.025, 0.022, 0.037, 0.034] },
    };

    const mat = new THREE.ShaderMaterial({
      uniforms,
      vertexShader: PLANET_VERT,
      fragmentShader: PLANET_FRAG,
      toneMapped: true,
    });
    const mesh = new THREE.Mesh(sharedSphereGeo, mat);
    mesh.scale.set(1.0, 1.0 - optics.oblateness, 1.0);
    mesh.frustumCulled = false;
    group.add(mesh);

    let ringUniforms = null;
    let ringMesh = null;
    if (id === 'saturn') {
      ringUniforms = {
        uRingMap: { value: placeholder },
        uSunDirLocal: { value: new THREE.Vector3(1, 0, 0) },
        uOblateness: { value: optics.oblateness },
      };
      const ringMat = new THREE.ShaderMaterial({
        uniforms: ringUniforms,
        vertexShader: SATURN_RING_VERT,
        fragmentShader: SATURN_RING_FRAG,
        transparent: true,
        side: THREE.DoubleSide,
        depthWrite: false,
        toneMapped: true,
      });
      ringMesh = new THREE.Mesh(sharedRingGeo, ringMat);
      ringMesh.frustumCulled = false;
      group.add(ringMesh);
    }

    let galileanGroup = null;
    let galileanMeshes = null;
    if (id === 'jupiter') {
      galileanGroup = new THREE.Group();
      galileanGroup.name = 'JupiterGalileanMoons';
      galileanGroup.visible = false;
      rootGroup.add(galileanGroup);
      galileanMeshes = [];
      for (let m = 0; m < 4; m++) {
        const mUniforms = {
          uColor: { value: new THREE.Color(0xffffff) },
          uSunDirWorld: { value: new THREE.Vector3(1, 0, 0) },
          uEclipsed: { value: 0.0 },
        };
        const mMat = new THREE.ShaderMaterial({
          uniforms: mUniforms,
          vertexShader: GALILEAN_MOON_VERT,
          fragmentShader: GALILEAN_MOON_FRAG,
          toneMapped: true,
        });
        const mMesh = new THREE.Mesh(sharedMoonGeo, mMat);
        mMesh.frustumCulled = false;
        galileanGroup.add(mMesh);
        galileanMeshes.push({ mesh: mMesh, uniforms: mUniforms });
      }
    }

    rigs[id] = {
      id,
      group,
      mesh,
      uniforms,
      ringUniforms,
      ringMesh,
      galileanGroup,
      galileanMeshes,
      texBound: false,
    };
  }

  // Optional Companion 3D Moon (rendered in Planets/ISS Telescope mode during Lunar conjunctions/occultations!)
  let companionMoon = null;
  if (includeCompanionMoon) {
    const moonGroup = new THREE.Group();
    moonGroup.name = 'CompanionMoon3D';
    moonGroup.visible = false;
    rootGroup.add(moonGroup);

    const moonUniforms = {
      uMap: { value: placeholder },
      uSunDirWorld: { value: new THREE.Vector3(1, 0, 0) },
    };
    const moonMat = new THREE.ShaderMaterial({
      uniforms: moonUniforms,
      vertexShader: COMPANION_MOON_VERT,
      fragmentShader: COMPANION_MOON_FRAG,
      toneMapped: true,
    });
    const moonMesh = new THREE.Mesh(sharedSphereGeo, moonMat);
    moonMesh.rotation.y = -Math.PI / 2;
    moonMesh.frustumCulled = false;
    moonGroup.add(moonMesh);

    companionMoon = {
      group: moonGroup,
      mesh: moonMesh,
      uniforms: moonUniforms,
      texBound: false,
    };
  }

  // Scratch objects (zero GC churn per frame)
  const _upY = new THREE.Vector3(0, 1, 0);
  const _poleQuat = new THREE.Quaternion();
  const _spinQuat = new THREE.Quaternion();
  const _invQuat = new THREE.Quaternion();
  const _sunLocal = new THREE.Vector3();
  const _sunWorld = new THREE.Vector3();
  const _moonLocal = new THREE.Vector3();

  /**
   * Updates one planet's 3D pose, lighting, ring shadow, and (for Jupiter) 4 Galilean moons.
   *
   * Note: `sunDirInRoot`, `poleDirInRoot`, `positionInRoot`, and `jupiterMoons[i].posRj` are all
   * expressed in `rootGroup`'s local coordinate frame (Horizontal in targetDetailRenderer, EQJ in spaceEnv).
   * `worldSunDir` is the sun direction in Three.js world space (equals `sunDirInRoot` when rootGroup has
   * identity rotation, or `sunDirInRoot.applyQuaternion(rootGroup.quaternion)` when rotated!).
   */
  function updatePlanet(id, state) {
    const rig = rigs[id];
    if (!rig) return;

    if (!state || !state.visible) {
      rig.group.visible = false;
      if (rig.galileanGroup) rig.galileanGroup.visible = false;
      return;
    }

    // Lazy-bind authentic 2K NASA planet map on first visibility
    if (!rig.texBound) {
      rig.texBound = true;
      rig.uniforms.uMap.value = getOrLoadPlanetTexture(id, maxAnisotropy);
      if (id === 'saturn') {
        const ringTex = getOrLoadSaturnRingTexture(maxAnisotropy);
        rig.uniforms.uRingMap.value = ringTex;
        if (rig.ringUniforms) rig.ringUniforms.uRingMap.value = ringTex;
      }
    }

    rig.group.visible = true;
    rig.group.position.copy(state.position);
    rig.group.scale.setScalar(state.radius);

    _poleQuat.setFromUnitVectors(_upY, state.poleDir || _upY);
    _spinQuat.setFromAxisAngle(_upY, state.spinAngleRad || 0);
    rig.group.quaternion.copy(_poleQuat).multiply(_spinQuat);

    _invQuat.copy(rig.group.quaternion).invert();
    _sunLocal.copy(state.sunDir).applyQuaternion(_invQuat).normalize();

    if (state.worldSunDir) {
      _sunWorld.copy(state.worldSunDir).normalize();
    } else {
      _sunWorld.copy(state.sunDir).normalize();
    }

    rig.uniforms.uSunDirWorld.value.copy(_sunWorld);
    rig.uniforms.uSunDirLocal.value.copy(_sunLocal);

    if (rig.ringUniforms) {
      rig.ringUniforms.uSunDirLocal.value.copy(_sunLocal);
    }

    if (id === 'jupiter' && rig.galileanGroup && rig.galileanMeshes) {
      if (Array.isArray(state.jupiterMoons) && state.jupiterMoons.length === 4) {
        rig.galileanGroup.visible = true;
        const rSafe = state.radius;
        const minMoonR = state.minMoonRadius || rSafe * 0.03;

        for (let i = 0; i < 4; i++) {
          const md = state.jupiterMoons[i];
          const entry = rig.galileanMeshes[i];
          if (!md || !entry) continue;

          const posRj = md.posRj;
          entry.mesh.position.set(
            state.position.x + posRj.x * rSafe,
            state.position.y + posRj.y * rSafe,
            state.position.z + posRj.z * rSafe
          );
          // True physical Galilean moon radius (Io 0.0255 Rj .. Ganymede 0.0368 Rj),
          // floored strictly at the optical Airy diffraction / 1-pixel visibility limit!
          const moonR = Math.max(minMoonR, md.radiusRj * rSafe);
          entry.mesh.scale.setScalar(moonR);

          // Real-time transit shadow uniforms on Jupiter's cloud tops
          _moonLocal.copy(posRj).applyQuaternion(_invQuat);
          rig.uniforms.uMoonPosLocal.value[i].copy(_moonLocal);
          rig.uniforms.uMoonRadLocal.value[i] = md.radiusRj;

          // Real-time Jovian shadow-cone eclipse check
          const projBehind = posRj.dot(state.sunDir);
          let eclipsed = false;
          if (projBehind < 0) {
            const perpSq = posRj.lengthSq() - projBehind * projBehind;
            if (perpSq < 0.96) eclipsed = true;
          }
          entry.uniforms.uColor.value.setHex(md.colorHex);
          entry.uniforms.uSunDirWorld.value.copy(_sunWorld);
          entry.uniforms.uEclipsed.value = eclipsed ? 1.0 : 0.0;
        }
      } else {
        rig.galileanGroup.visible = false;
      }
    }
  }

  function updateCompanionMoon(state) {
    if (!companionMoon) return;
    if (!state || !state.visible) {
      companionMoon.group.visible = false;
      return;
    }
    if (!companionMoon.texBound) {
      companionMoon.texBound = true;
      companionMoon.uniforms.uMap.value = getOrLoadCompanionMoonTexture(maxAnisotropy);
    }
    companionMoon.group.visible = true;
    companionMoon.group.position.copy(state.position);
    companionMoon.group.scale.setScalar(state.radius);
    if (state.quaternion) {
      companionMoon.group.quaternion.copy(state.quaternion);
    } else {
      companionMoon.group.quaternion.identity();
    }
    companionMoon.uniforms.uSunDirWorld.value.copy(state.sunDir).normalize();
  }

  function setCaptureQuality(isCapture) {
    const val = isCapture ? 1.0 : 0.0;
    for (let i = 0; i < PLANET_IDS.length; i++) {
      rigs[PLANET_IDS[i]].uniforms.uCaptureQuality.value = val;
    }
  }

  function hideAll() {
    for (let i = 0; i < PLANET_IDS.length; i++) {
      const rig = rigs[PLANET_IDS[i]];
      rig.group.visible = false;
      if (rig.galileanGroup) rig.galileanGroup.visible = false;
    }
    if (companionMoon) companionMoon.group.visible = false;
  }

  return {
    rootGroup,
    rigs,
    updatePlanet,
    updateCompanionMoon,
    setCaptureQuality,
    hideAll,
  };
}
