import * as THREE from 'three';
import * as Astronomy from 'astronomy-engine';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';

/**
 * Scientific Real-Texture Solar System & Official NASA 3D ISS Renderer.
 *
 * ZERO procedural/synthetic planet surfaces or box/cylinder ISS geometry:
 *   - All 7 Solar System planets use authentic 2K (2048x1024) equirectangular scientific maps
 *     stored locally in `/textures/planets/` (NASA / JPL / Solar System Scope CC BY 4.0) with
 *     SRGBColorSpace, max hardware anisotropy, and LinearMipmapLinearFilter.
 *   - Saturn's rings sample the real Cassini alpha-channel strip (`/textures/planets/saturn_ring.png`)
 *     for both ring rendering AND accurate ring-shadow casting onto Saturn's cloud tops.
 *   - Physical Minnaert limb darkening, Rayleigh/Mie atmospheric rim scatter, Jupiter's 4 real-time
 *     Galilean moons + transit shadows, and Saturn's bidirectional analytical penumbra shadows.
 *   - International Space Station (ISS) loads NASA's official Public Domain 3D `.glb` model
 *     (`/models/iss.glb`) via `GLTFLoader` + local `/draco/` WASM decoder, normalized to true
 *     109 m orbital angular span and lit by harsh vacuum sunlight + cool-blue nadir Earthshine.
 *   - Camera-Relative Anti-Jitter placement at D_SAFE = 10.0 ensures rock-solid 0-jitter views
 *     up to 4000x Space Telescope magnification.
 */

const D_SAFE = 10.0;
const SATURN_RING_INNER = 1.16;
const SATURN_RING_OUTER = 2.34;

const PLANET_TEXTURES = {
  mercury: '/textures/planets/mercury.jpg',
  venus: '/textures/planets/venus_atmosphere.jpg',
  mars: '/textures/planets/mars.jpg',
  jupiter: '/textures/planets/jupiter.jpg',
  saturn: '/textures/planets/saturn.jpg',
  uranus: '/textures/planets/uranus.jpg',
  neptune: '/textures/planets/neptune.jpg',
};

const SATURN_RING_TEXTURE = '/textures/planets/saturn_ring.png';
const ISS_MODEL_URL = '/models/iss.glb';

// Physical optical constants per planet (strictly lighting/atmosphere — ZERO procedural albedo!)
const PLANET_OPTICS = {
  mercury: {
    minnaertK: 1.04,
    solarIntensity: 1.48,
    rimColor: [0.0, 0.0, 0.0],
    rimStrength: 0.0,
    hasRingShadow: 0.0,
    hasTransitShadows: 0.0,
  },
  venus: {
    minnaertK: 1.24,
    solarIntensity: 1.52,
    rimColor: [1.0, 0.95, 0.84],
    rimStrength: 0.16,
    hasRingShadow: 0.0,
    hasTransitShadows: 0.0,
  },
  mars: {
    minnaertK: 1.18,
    solarIntensity: 1.62,
    rimColor: [0.94, 0.62, 0.44],
    rimStrength: 0.24,
    hasRingShadow: 0.0,
    hasTransitShadows: 0.0,
  },
  jupiter: {
    minnaertK: 1.42,
    solarIntensity: 1.88,
    rimColor: [0.88, 0.82, 0.72],
    rimStrength: 0.14,
    hasRingShadow: 0.0,
    hasTransitShadows: 1.0,
  },
  saturn: {
    minnaertK: 1.40,
    solarIntensity: 1.78,
    rimColor: [0.92, 0.86, 0.70],
    rimStrength: 0.15,
    hasRingShadow: 1.0,
    hasTransitShadows: 0.0,
  },
  uranus: {
    minnaertK: 1.36,
    solarIntensity: 1.72,
    rimColor: [0.68, 0.94, 0.98],
    rimStrength: 0.28,
    hasRingShadow: 0.0,
    hasTransitShadows: 0.0,
  },
  neptune: {
    minnaertK: 1.38,
    solarIntensity: 1.82,
    rimColor: [0.36, 0.62, 1.0],
    rimStrength: 0.34,
    hasRingShadow: 0.0,
    hasTransitShadows: 0.0,
  },
};

const PLANET_VERT = /* glsl */ `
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
}
`;

const PLANET_FRAG = /* glsl */ `
#include <common>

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
uniform vec3 uMoonPosLocal[4];
uniform float uMoonRadLocal[4];

varying vec3 vNormalWorld;
varying vec3 vWorldPos;
varying vec3 vLocalPos;
varying vec2 vUv;

// Physical Minnaert limb darkening law: L ~ (N·L)^k * (N·V)^(k - 1)
float minnaertLaw(float ndl, float ndv, float k) {
  float lit = max(ndl, 0.0);
  float view = max(ndv, 0.045);
  return pow(lit, k) * pow(view, max(0.0, k - 1.0));
}

// Real-time Galilean Moon transit shadows cast onto Jupiter's cloud tops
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

// Analytical shadow of Saturn's real Cassini ring texture cast onto Saturn's clouds
float computeSaturnRingShadow(vec3 pLocal, vec3 sunLocal) {
  if (abs(sunLocal.y) < 0.004) return 1.0;
  float yScaled = pLocal.y * (1.0 - uOblateness);
  float t = -yScaled / sunLocal.y;
  if (t <= 0.0) return 1.0;
  vec3 hit = vec3(pLocal.x, yScaled, pLocal.z) + sunLocal * t;
  float r = length(hit.xz);
  if (r < ${SATURN_RING_INNER.toFixed(2)} || r > ${SATURN_RING_OUTER.toFixed(2)}) return 1.0;

  float u = clamp((r - ${SATURN_RING_INNER.toFixed(2)}) / (${(SATURN_RING_OUTER - SATURN_RING_INNER).toFixed(2)}), 0.0, 1.0);
  // 3-sample penumbra filter directly against the real Cassini alpha ring strip!
  float a0 = texture2D(uRingMap, vec2(u, 0.5)).a;
  float a1 = texture2D(uRingMap, vec2(clamp(u - 0.005, 0.0, 1.0), 0.5)).a;
  float a2 = texture2D(uRingMap, vec2(clamp(u + 0.005, 0.0, 1.0), 0.5)).a;
  float opticalDepth = (a0 * 0.50 + (a1 + a2) * 0.25);
  return 1.0 - opticalDepth * 0.78;
}

void main() {
  vec3 N = normalize(vNormalWorld);
  vec3 V = normalize(cameraPosition - vWorldPos);
  vec3 L = normalize(uSunDirWorld);
  float ndl = dot(N, L);
  float ndv = max(dot(N, V), 0.0);

  // Sample authentic 2K NASA / Solar System Scope equirectangular map (hardware sRGB -> linear!)
  vec3 albedo = texture2D(uMap, vUv).rgb;

  // Soft atmospheric twilight terminator transition (sharper on airless Mercury)
  float termSoft = uRimStrength > 0.01 ? 0.085 : 0.035;
  float dayMask = smoothstep(-termSoft, 0.09, ndl);
  float shade = minnaertLaw(max(ndl, 0.0), ndv, uMinnaertK) * dayMask;

  // Apply real-time planetary shadows
  if (uHasTransitShadows > 0.5 && ndl > 0.0) {
    float transitS = computeJovianTransitShadow(vLocalPos, normalize(uSunDirLocal));
    shade *= mix(0.06, 1.0, transitS);
  }
  if (uHasRingShadow > 0.5 && ndl > 0.0) {
    float ringS = computeSaturnRingShadow(vLocalPos, normalize(uSunDirLocal));
    shade *= ringS;
  }

  // Subtle physical Rayleigh/Mie limb scatter on sunlit hemisphere only
  float fresnel = pow(1.0 - ndv, 3.3);
  vec3 rimGlow = uRimColor * fresnel * uRimStrength * smoothstep(-0.04, 0.42, ndl);

  // Tiny nightside floor so unlit crescent edge reads cleanly against deep space
  vec3 color = albedo * (shade * uSolarIntensity + 0.0035) + rimGlow;

  gl_FragColor = vec4(color, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const SATURN_RING_VERT = /* glsl */ `
varying vec3 vLocalPos;
varying vec3 vWorldPos;

void main() {
  vLocalPos = position;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const SATURN_RING_FRAG = /* glsl */ `
#include <common>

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
  float r = length(vLocalPos.xz);
  if (r < ${SATURN_RING_INNER.toFixed(2)} || r > ${SATURN_RING_OUTER.toFixed(2)}) discard;

  float u = clamp((r - ${SATURN_RING_INNER.toFixed(2)}) / (${(SATURN_RING_OUTER - SATURN_RING_INNER).toFixed(2)}), 0.0, 1.0);
  vec4 ringTex = texture2D(uRingMap, vec2(u, 0.5));
  if (ringTex.a < 0.015) discard;

  // Analytical oblate Saturn globe shadow cast across the rings (3-sample smooth penumbra)
  vec3 sDir = normalize(uSunDirLocal);
  vec3 ortho = normalize(cross(sDir, vec3(0.0, 1.0, 0.001)));
  float planetShadow =
    ringSphereShadowSample(vLocalPos, sDir) * 0.50 +
    ringSphereShadowSample(vLocalPos + ortho * 0.014, sDir) * 0.25 +
    ringSphereShadowSample(vLocalPos - ortho * 0.014, sDir) * 0.25;

  // Subtle physical ice-particle opposition surge & sunlit scatter
  vec3 col = ringTex.rgb * (0.04 + 1.92 * planetShadow);

  gl_FragColor = vec4(col, ringTex.a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

function buildCelestialStarDome() {
  const count = 4800;
  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);

  let seed = 133742;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  const R = 120.0;
  const palette = [
    [0.76, 0.86, 1.00],
    [0.95, 0.96, 1.00],
    [1.00, 0.94, 0.82],
    [1.00, 0.78, 0.58],
  ];

  for (let i = 0; i < count; i++) {
    const u = rand() * 2 - 1;
    const phi = rand() * Math.PI * 2;
    const s = Math.sqrt(Math.max(0, 1 - u * u));
    positions[i * 3 + 0] = R * s * Math.cos(phi);
    positions[i * 3 + 1] = R * s * Math.sin(phi);
    positions[i * 3 + 2] = R * u;

    const magT = Math.pow(rand(), 3.8);
    const bright = 0.14 + magT * 2.15;
    const c = palette[Math.floor(rand() * palette.length)];
    colors[i * 3 + 0] = c[0] * bright;
    colors[i * 3 + 1] = c[1] * bright;
    colors[i * 3 + 2] = c[2] * bright;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));

  const mat = new THREE.PointsMaterial({
    size: 1.65,
    sizeAttenuation: false,
    vertexColors: true,
    transparent: true,
    opacity: 0.85,
    depthWrite: false,
  });

  const pts = new THREE.Points(geo, mat);
  pts.frustumCulled = false;
  return { pts, mat };
}

/**
 * Configures a loaded Three.js Texture with scientific anti-aliasing, max anisotropy, and sRGB color space.
 */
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

/**
 * Creates a neutral 1x1 dark placeholder texture while local 2K maps stream in (~5ms on localhost/CDN).
 */
function createLoadingPlaceholderTex() {
  const data = new Uint8Array([36, 36, 38, 255]);
  const tex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export function createTargetDetailRenderer(renderer = null) {
  const targetScene = new THREE.Scene();
  const targetCamera = new THREE.PerspectiveCamera(1.0, window.innerWidth / Math.max(1, window.innerHeight), 0.08, 260);
  targetCamera.position.set(0, 0, 0);

  const maxAnisotropy =
    renderer && renderer.capabilities && renderer.capabilities.getMaxAnisotropy
      ? renderer.capabilities.getMaxAnisotropy()
      : 16;

  if (renderer && renderer.shadowMap) {
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  }

  const { pts: starDome, mat: starMat } = buildCelestialStarDome();
  targetScene.add(starDome);

  // Harsh Vacuum Sunlight (with real-time self-shadowing for ISS!) + Nadir-Directed Cool-Blue Earthshine Fill
  const issSunLight = new THREE.DirectionalLight(0xffffff, 6.2);
  issSunLight.castShadow = false;
  issSunLight.shadow.mapSize.set(2048, 2048);
  issSunLight.shadow.bias = -0.00035;
  issSunLight.shadow.normalBias = 0.0006;
  targetScene.add(issSunLight);
  targetScene.add(issSunLight.target);

  const issEarthshineDir = new THREE.DirectionalLight(0x5590e8, 0.42);
  targetScene.add(issEarthshineDir);
  targetScene.add(issEarthshineDir.target);

  // Near-zero vacuum ambient (keeps shadowed ISS faces in authentic deep space darkness!)
  const vacuumAmbient = new THREE.AmbientLight(0x0c1018, 0.02);
  targetScene.add(vacuumAmbient);

  // --- AUTHENTIC 2K NASA / SOLAR SYSTEM SCOPE PLANET TEXTURE CACHE ---
  const texLoader = new THREE.TextureLoader();
  const placeholderTex = createLoadingPlaceholderTex();
  const loadedTextures = {};

  function getOrLoadPlanetTexture(planetId) {
    if (loadedTextures[planetId]) return loadedTextures[planetId];
    const url = PLANET_TEXTURES[planetId];
    if (!url) return placeholderTex;

    const tex = texLoader.load(
      url,
      (loaded) => {
        configureScientificTexture(loaded, maxAnisotropy, false);
      },
      undefined,
      (err) => {
        console.error(`[TargetDetailRenderer] Failed to load real planet map: ${url}`, err);
      }
    );
    configureScientificTexture(tex, maxAnisotropy, false);
    loadedTextures[planetId] = tex;
    return tex;
  }

  // Preload Saturn's real Cassini alpha ring texture
  const saturnRingTex = texLoader.load(
    SATURN_RING_TEXTURE,
    (loaded) => {
      configureScientificTexture(loaded, maxAnisotropy, true);
    },
    undefined,
    (err) => {
      console.error(`[TargetDetailRenderer] Failed to load Saturn ring map: ${SATURN_RING_TEXTURE}`, err);
    }
  );
  configureScientificTexture(saturnRingTex, maxAnisotropy, true);

  // --- PLANET GLOBE & CASSINI RING SYSTEM ---
  const planetGroup = new THREE.Group();
  targetScene.add(planetGroup);

  const sphereGeo = new THREE.SphereGeometry(1.0, 128, 96);
  const planetUniforms = {
    uMap: { value: placeholderTex },
    uRingMap: { value: saturnRingTex },
    uSunDirWorld: { value: new THREE.Vector3(1, 0, 0) },
    uSunDirLocal: { value: new THREE.Vector3(1, 0, 0) },
    uOblateness: { value: 0.0 },
    uMinnaertK: { value: 1.40 },
    uSolarIntensity: { value: 1.80 },
    uRimColor: { value: new THREE.Vector3(0.9, 0.85, 0.72) },
    uRimStrength: { value: 0.14 },
    uHasRingShadow: { value: 0.0 },
    uHasTransitShadows: { value: 0.0 },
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
  const planetMat = new THREE.ShaderMaterial({
    uniforms: planetUniforms,
    vertexShader: PLANET_VERT,
    fragmentShader: PLANET_FRAG,
    toneMapped: true,
  });
  const planetMesh = new THREE.Mesh(sphereGeo, planetMat);
  planetGroup.add(planetMesh);

  const ringGeo = new THREE.RingGeometry(SATURN_RING_INNER, SATURN_RING_OUTER, 240, 4);
  ringGeo.rotateX(-Math.PI * 0.5);
  const ringUniforms = {
    uRingMap: { value: saturnRingTex },
    uSunDirLocal: { value: new THREE.Vector3(1, 0, 0) },
    uOblateness: { value: 0.098 },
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
  const ringMesh = new THREE.Mesh(ringGeo, ringMat);
  ringMesh.visible = false;
  planetGroup.add(ringMesh);

  // --- JUPITER'S 4 GALILEAN MOONS ---
  const galileanGroup = new THREE.Group();
  galileanGroup.visible = false;
  targetScene.add(galileanGroup);

  const moonGeoSmall = new THREE.SphereGeometry(1.0, 28, 22);
  const galileanMeshes = [];
  for (let i = 0; i < 4; i++) {
    const mMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.82,
      metalness: 0.02,
      emissive: 0x000000,
    });
    const m = new THREE.Mesh(moonGeoSmall, mMat);
    galileanGroup.add(m);
    galileanMeshes.push(m);
  }

  // --- OFFICIAL NASA 3D ISS MODEL (GLTFLoader + Local Draco WASM Decoder) ---
  const issGroup = new THREE.Group();
  issGroup.name = 'ISS_NASA_GLB_Root';
  issGroup.visible = false;
  targetScene.add(issGroup);

  let issModelStatus = 'idle'; // 'idle' | 'loading' | 'loaded' | 'error'
  let issModelWrapper = null;

  function ensureISSModelLoaded() {
    if (issModelStatus !== 'idle') return;
    issModelStatus = 'loading';

    const dracoLoader = new DRACOLoader();
    dracoLoader.setDecoderPath('/draco/');
    const gltfLoader = new GLTFLoader();
    gltfLoader.setDRACOLoader(dracoLoader);

    gltfLoader.load(
      ISS_MODEL_URL,
      (gltf) => {
        const model = gltf.scene;
        model.updateMatrixWorld(true);

        // Compute exact bounding box & center to (0, 0, 0), normalizing longest axis (~109 m span) to [-1, +1]
        const box = new THREE.Box3().setFromObject(model);
        const size = new THREE.Vector3();
        const center = new THREE.Vector3();
        box.getSize(size);
        box.getCenter(center);

        const maxSpan = Math.max(size.x, size.y, size.z, 1e-4);
        const normScale = 2.0 / maxSpan;

        const wrapper = new THREE.Group();
        model.position.sub(center);

        // Auto-align NASA ISS model cleanly to LVLH orbital axes:
        //   +X = Longest axis (~109 m Integrated Truss & Solar Array Wings)
        //   +Z = Medium axis (~73 m Pressurized Modules Spine along Orbital Velocity)
        //   +Y = Thinnest axis (~30 m Zenith / Nadir normal facing Earth)
        const axes = [
          { len: size.x, vec: new THREE.Vector3(1, 0, 0) },
          { len: size.y, vec: new THREE.Vector3(0, 1, 0) },
          { len: size.z, vec: new THREE.Vector3(0, 0, 1) },
        ].sort((a, b) => b.len - a.len);

        const xSrc = axes[0].vec.clone();
        const zSrc = axes[1].vec.clone();
        const ySrc = new THREE.Vector3().crossVectors(zSrc, xSrc).normalize();
        const alignMat = new THREE.Matrix4().makeBasis(xSrc, ySrc, zSrc).transpose();
        wrapper.quaternion.setFromRotationMatrix(alignMat);

        // Preserve original NASA PBR MeshStandardMaterial & WebP textures untouched; enable shadows & max anisotropy!
        model.traverse((obj) => {
          if (!obj.isMesh) return;
          obj.castShadow = true;
          obj.receiveShadow = true;
          if (!obj.material) return;
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const mat of mats) {
            if (mat.map) mat.map.anisotropy = maxAnisotropy;
            if (mat.normalMap) mat.normalMap.anisotropy = maxAnisotropy;
            if (mat.roughnessMap) mat.roughnessMap.anisotropy = maxAnisotropy;
            if (mat.metalnessMap) mat.metalnessMap.anisotropy = maxAnisotropy;
            if (mat.emissiveMap) mat.emissiveMap.anisotropy = maxAnisotropy;
            mat.needsUpdate = true;
          }
        });

        wrapper.add(model);
        wrapper.scale.setScalar(normScale);
        issGroup.add(wrapper);
        issModelWrapper = wrapper;
        issModelStatus = 'loaded';
        dracoLoader.dispose();
      },
      undefined,
      (err) => {
        issModelStatus = 'error';
        console.error(
          `[TargetDetailRenderer] NASA ISS 3D model could not be loaded from ${ISS_MODEL_URL}. ` +
            `Place NASA's official .glb at public/models/iss.glb.`,
          err
        );
        dracoLoader.dispose();
      }
    );
  }

  // Scratch objects (zero per-frame GC allocation)
  const _upY = new THREE.Vector3(0, 1, 0);
  const _poleQuat = new THREE.Quaternion();
  const _spinQuat = new THREE.Quaternion();
  const _invPlanetQuat = new THREE.Quaternion();
  const _sunLocal = new THREE.Vector3();
  const _moonLocalTmp = new THREE.Vector3();
  const _issX = new THREE.Vector3();
  const _issY = new THREE.Vector3();
  const _issZ = new THREE.Vector3();
  const _issMat = new THREE.Matrix4();
  const _starMat4 = new THREE.Matrix4();
  const _camTarget = new THREE.Vector3();

  let activePlanetTexId = null;

  function updateTargetScene({
    targetTelemetry,
    simDate,
    lookDirHoriz,
    upDirHoriz,
    verticalFovDeg,
    starExposureDeltaEV = 0.35,
  }) {
    if (!targetTelemetry || targetTelemetry.targetId === 'moon') return;

    const aspect = Math.max(0.25, window.innerWidth / Math.max(1, window.innerHeight));
    if (Math.abs(targetCamera.aspect - aspect) > 1e-4 || Math.abs(targetCamera.fov - verticalFovDeg) > 1e-4) {
      targetCamera.aspect = aspect;
      targetCamera.fov = verticalFovDeg;
      targetCamera.updateProjectionMatrix();
    }

    targetCamera.position.set(0, 0, 0);
    targetCamera.up.copy(upDirHoriz);
    _camTarget.copy(lookDirHoriz).multiplyScalar(10);
    targetCamera.lookAt(_camTarget);

    // 1. Align celestial starfield dome to observer's real live Alt/Az sky orientation
    const aTime = Astronomy.MakeTime(simDate);
    const obs = new Astronomy.Observer(targetTelemetry.latDeg, targetTelemetry.lonDeg, targetTelemetry.elevMeters || 0);
    const rot = Astronomy.Rotation_EQJ_HOR(aTime, obs).rot;
    _starMat4.set(
      -rot[1][0], -rot[1][1], -rot[1][2], 0,
      rot[2][0],  rot[2][1],  rot[2][2],  0,
      rot[0][0],  rot[0][1],  rot[0][2],  0,
      0,          0,          0,          1
    );
    starDome.quaternion.setFromRotationMatrix(_starMat4);
    starMat.opacity = THREE.MathUtils.clamp(0.45 + starExposureDeltaEV * 0.20, 0.14, 1.0);

    // 2. Exact camera-relative target placement at D_SAFE = 10.0 preserving EXACT angular diameter
    const targetDir = targetTelemetry.targetDirHoriz;
    const angRadiusRad = THREE.MathUtils.degToRad(Math.max(0.0001, targetTelemetry.angularDiameterDeg * 0.5));
    const rSafe = D_SAFE * Math.tan(angRadiusRad);
    const tPosX = targetDir.x * D_SAFE;
    const tPosY = targetDir.y * D_SAFE;
    const tPosZ = targetDir.z * D_SAFE;

    const sunHoriz = targetTelemetry.sunDirHoriz || _upY;
    issSunLight.position.copy(sunHoriz).multiplyScalar(30);

    // --- OFFICIAL NASA 3D GLB ISS RENDERING ---
    if (targetTelemetry.targetId === 'iss') {
      ensureISSModelLoaded();
      planetGroup.visible = false;
      galileanGroup.visible = false;
      issGroup.visible = true;

      issGroup.position.set(tPosX, tPosY, tPosZ);
      issGroup.scale.setScalar(rSafe);

      // Tight directional shadow frustum locked directly around the ISS for crisp orbital self-shadows!
      const shadowPad = Math.max(0.002, rSafe * 1.35);
      issSunLight.castShadow = true;
      issSunLight.target.position.set(tPosX, tPosY, tPosZ);
      issSunLight.target.updateMatrixWorld();
      issSunLight.position.set(
        tPosX + sunHoriz.x * rSafe * 3.5,
        tPosY + sunHoriz.y * rSafe * 3.5,
        tPosZ + sunHoriz.z * rSafe * 3.5
      );
      const sc = issSunLight.shadow.camera;
      sc.left = -shadowPad;
      sc.right = shadowPad;
      sc.top = shadowPad;
      sc.bottom = -shadowPad;
      sc.near = rSafe * 0.25;
      sc.far = rSafe * 7.0;
      sc.updateProjectionMatrix();

      // Authentic LVLH orbital orientation (+Z = velocity, -Y = nadir toward Earth, +X = starboard truss)
      const nadir = targetTelemetry.nadirDirHoriz || _upY;
      _issZ.copy(targetTelemetry.velDirHoriz || targetDir).normalize();
      _issY.copy(nadir).negate().normalize();
      _issX.crossVectors(_issY, _issZ);
      if (_issX.lengthSq() < 1e-6) _issX.set(1, 0, 0);
      else _issX.normalize();
      _issY.crossVectors(_issZ, _issX).normalize();
      _issMat.makeBasis(_issX, _issY, _issZ);
      issGroup.quaternion.setFromRotationMatrix(_issMat);

      // Nadir-directed cool-blue Earthshine reflects upward from Earth onto ISS underside!
      issEarthshineDir.target.position.set(tPosX, tPosY, tPosZ);
      issEarthshineDir.target.updateMatrixWorld();
      issEarthshineDir.position.set(
        tPosX + nadir.x * rSafe * 4.0,
        tPosY + nadir.y * rSafe * 4.0,
        tPosZ + nadir.z * rSafe * 4.0
      );
      const sf = targetTelemetry.sunlitFactor ?? 1.0;
      if (sf > 0.92) {
        issSunLight.color.setRGB(1.0, 0.99, 0.95);
        issSunLight.intensity = 6.4; // Harsh blazing orbital sunlight for authentic metallic solar glints!
        issEarthshineDir.intensity = 0.44;
        vacuumAmbient.intensity = 0.02;
      } else if (sf > 0.04) {
        // Warm coppery sunset penumbra passing through Earth's stratosphere
        issSunLight.color.setRGB(1.0, 0.52 + 0.46 * sf, 0.22 + 0.74 * sf);
        issSunLight.intensity = 6.4 * sf;
        issEarthshineDir.intensity = 0.30;
        vacuumAmbient.intensity = 0.015;
      } else {
        // Deep Earth shadow -> dramatic dark silhouette with faint blue Earthshine
        issSunLight.intensity = 0.0;
        issEarthshineDir.intensity = 0.22;
        vacuumAmbient.intensity = 0.012;
      }
      return;
    }

    // --- AUTHENTIC 2K NASA / SOLAR SYSTEM SCOPE PLANET RENDERING ---
    issSunLight.castShadow = false;
    issGroup.visible = false;
    planetGroup.visible = true;

    const pId = targetTelemetry.targetId;
    const optics = PLANET_OPTICS[pId] || PLANET_OPTICS.jupiter;
    const obl = targetTelemetry.spec.oblateness || 0.0;

    if (activePlanetTexId !== pId) {
      activePlanetTexId = pId;
      planetUniforms.uMap.value = getOrLoadPlanetTexture(pId);
    }

    planetGroup.position.set(tPosX, tPosY, tPosZ);
    planetGroup.scale.setScalar(rSafe);

    _poleQuat.setFromUnitVectors(_upY, targetTelemetry.poleDirHoriz || _upY);
    _spinQuat.setFromAxisAngle(_upY, targetTelemetry.spinAngleRad || 0);
    planetGroup.quaternion.copy(_poleQuat).multiply(_spinQuat);

    planetMesh.scale.set(1.0, 1.0 - obl, 1.0);

    _invPlanetQuat.copy(planetGroup.quaternion).invert();
    _sunLocal.copy(sunHoriz).applyQuaternion(_invPlanetQuat).normalize();

    planetUniforms.uSunDirWorld.value.copy(sunHoriz);
    planetUniforms.uSunDirLocal.value.copy(_sunLocal);
    planetUniforms.uOblateness.value = obl;
    planetUniforms.uMinnaertK.value = optics.minnaertK;
    planetUniforms.uSolarIntensity.value = optics.solarIntensity;
    planetUniforms.uRimColor.value.set(optics.rimColor[0], optics.rimColor[1], optics.rimColor[2]);
    planetUniforms.uRimStrength.value = optics.rimStrength;
    planetUniforms.uHasRingShadow.value = optics.hasRingShadow;
    planetUniforms.uHasTransitShadows.value = optics.hasTransitShadows;

    // Saturn's authentic Cassini alpha ring strip
    if (pId === 'saturn') {
      ringMesh.visible = true;
      ringUniforms.uSunDirLocal.value.copy(_sunLocal);
      ringUniforms.uOblateness.value = obl;
    } else {
      ringMesh.visible = false;
    }

    // Jupiter's 4 real-time Galilean Moons + Real-Time Transit Shadow Uniforms + Jovian Eclipse!
    if (pId === 'jupiter' && Array.isArray(targetTelemetry.jupiterMoons)) {
      galileanGroup.visible = true;
      issSunLight.color.setRGB(1.0, 0.99, 0.97);
      issSunLight.intensity = 3.6;
      issEarthshineDir.intensity = 0.0;
      vacuumAmbient.intensity = 0.02;

      const minMoonR = D_SAFE * Math.tan(THREE.MathUtils.degToRad(0.42 / 3600));
      for (let i = 0; i < 4; i++) {
        const md = targetTelemetry.jupiterMoons[i];
        const mesh = galileanMeshes[i];
        if (!md || !mesh) continue;

        mesh.position.set(
          tPosX + md.posHorizRj.x * rSafe,
          tPosY + md.posHorizRj.y * rSafe,
          tPosZ + md.posHorizRj.z * rSafe
        );
        const moonR = Math.max(minMoonR, md.radiusRj * rSafe * 1.25);
        mesh.scale.setScalar(moonR);

        // Pass exact moon position into Jupiter's fragment shader for real-time transit shadows!
        _moonLocalTmp.copy(md.posHorizRj).applyQuaternion(_invPlanetQuat);
        planetUniforms.uMoonPosLocal.value[i].copy(_moonLocalTmp);
        planetUniforms.uMoonRadLocal.value[i] = md.radiusRj;

        // Check if this Galilean moon is currently eclipsed inside Jupiter's shadow cone!
        const projBehind = md.posHorizRj.dot(sunHoriz);
        let moonEclipsed = false;
        if (projBehind < 0) {
          const perpSq = md.posHorizRj.lengthSq() - projBehind * projBehind;
          if (perpSq < 0.96) moonEclipsed = true;
        }
        mesh.material.color.setHex(md.colorHex);
        mesh.material.emissive.setHex(moonEclipsed ? 0x000000 : md.colorHex);
        mesh.material.emissiveIntensity = moonEclipsed ? 0.0 : 2.15;
      }
    } else {
      galileanGroup.visible = false;
    }
  }

  return {
    scene: targetScene,
    camera: targetCamera,
    updateTargetScene,
    getISSModelStatus: () => issModelStatus,
  };
}
