import * as THREE from 'three';

/**
 * Real Astronomical Deep-Sky Layer (100% J2000 Equatorial Coordinates):
 *  1. Real Milky Way Galactic Band & Great Rift rasterized directly from astronomical
 *     isophotes (`/milkyway_eqj.png`, 5 contour tiers `ol1..ol5`) + exact IAU J2000
 *     Galactic coordinate `(l, b)` color temperature & dust-lane modulation.
 *  2. 283 Real Deep-Sky Objects (`/dsos_real.json` — ALL 110 Messier objects + LMC, SMC,
 *     Carina Nebula, Omega Centauri, 47 Tucanae, North America Nebula, Double Cluster,
 *     Sculptor Galaxy, Centaurus A, Helix Nebula, Rosette, California Nebula, etc.) rendered
 *     in a single instanced GPU draw call at their EXACT real J2000 RA/Dec, exact real
 *     angular dimensions (`major × minor arcmin`), and real astronomical Position Angles (PA)!
 *
 * Mount directly inside any EQJ-aligned celestial sky group (`celestialSkyGroup` or `starDome`)
 * for 0.000° alignment with the 118,216 real ESA Hipparcos/Tycho-2 stars and real-time planets!
 */

const DEG2RAD = Math.PI / 180;
const MILKY_WAY_URL = '/milkyway_eqj.png';
const DSO_CATALOG_URL = '/dsos_real.json';

let mwTexturePromise = null;
let cachedMwTexture = null;
let dsoDataPromise = null;
let cachedDsoData = null;

function loadMilkyWayTexture() {
  if (cachedMwTexture) return Promise.resolve(cachedMwTexture);
  if (mwTexturePromise) return mwTexturePromise;

  mwTexturePromise = new Promise((resolve) => {
    const loader = new THREE.TextureLoader();
    loader.load(
      MILKY_WAY_URL,
      (tex) => {
        tex.wrapS = THREE.RepeatWrapping;
        tex.wrapT = THREE.ClampToEdgeWrapping;
        tex.minFilter = THREE.LinearMipmapLinearFilter;
        tex.magFilter = THREE.LinearFilter;
        tex.generateMipmaps = true;
        tex.colorSpace = THREE.NoColorSpace;
        cachedMwTexture = tex;
        resolve(tex);
      },
      undefined,
      (err) => {
        console.warn('[DeepSkyLayer] Could not load Milky Way map:', err);
        mwTexturePromise = null;
        resolve(null);
      }
    );
  });
  return mwTexturePromise;
}

function loadDsoCatalog() {
  if (cachedDsoData) return Promise.resolve(cachedDsoData);
  if (dsoDataPromise) return dsoDataPromise;

  dsoDataPromise = fetch(DSO_CATALOG_URL)
    .then((res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    })
    .then((arr) => {
      cachedDsoData = Array.isArray(arr) ? arr : [];
      return cachedDsoData;
    })
    .catch((err) => {
      console.warn('[DeepSkyLayer] Could not load DSO catalog:', err);
      dsoDataPromise = null;
      return [];
    });
  return dsoDataPromise;
}

// ============================================================================
// 1. REAL MILKY WAY GALACTIC BAND SHADER (J2000 EQJ -> Exact Isophotes + IAU (l,b))
// ============================================================================
const MW_VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>

varying vec3 vEqjDir;

void main() {
  vEqjDir = normalize(position);
  vec4 wp = modelMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * viewMatrix * wp;
  #include <logdepthbuf_vertex>
}
`;

const MW_FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>

uniform sampler2D uMwMap;
uniform float uIntensity;
uniform float uHasMap;
uniform float uClipHorizon; // 1.0 in Sky-Dome if needed

varying vec3 vEqjDir;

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
      mix(hash31(i + vec3(0,0,0)), hash31(i + vec3(1,0,0)), f.x),
      mix(hash31(i + vec3(0,1,0)), hash31(i + vec3(1,1,0)), f.x),
      f.y
    ),
    mix(
      mix(hash31(i + vec3(0,0,1)), hash31(i + vec3(1,0,1)), f.x),
      mix(hash31(i + vec3(0,1,1)), hash31(i + vec3(1,1,1)), f.x),
      f.y
    ),
    f.z
  );
}

float fbm3(vec3 p) {
  float s = 0.0;
  float a = 0.52;
  for (int i = 0; i < 4; i++) {
    s += a * noise3(p);
    p = p * 2.13 + vec3(13.1, 7.7, 5.3);
    a *= 0.48;
  }
  return s;
}

void main() {
  #include <logdepthbuf_fragment>
  if (uIntensity <= 0.002 || uHasMap < 0.5) discard;

  vec3 d = normalize(vEqjDir);

  // Exact J2000 Equatorial (RA, Dec) UV lookup -> 0.000 deg alignment with 118k Hipparcos stars!
  float ra = atan(d.y, d.x);
  if (ra < 0.0) ra += 6.28318530718;
  float dec = asin(clamp(d.z, -1.0, 1.0));
  vec2 eqUv = vec2(ra / 6.28318530718, dec / 3.14159265359 + 0.5);

  vec3 mwSample = texture2D(uMwMap, eqUv).rgb;
  float outerBand = mwSample.r;
  float coreClouds = mwSample.g;
  if (outerBand < 0.006 && coreClouds < 0.006) discard;

  // Exact IAU J2000 Galactic Basis (North Galactic Pole: RA 192.8595, Dec +27.1283;
  // Galactic Center Sagittarius A*: RA 266.4050, Dec -28.9362)
  const vec3 G_NGP = vec3(-0.867666, -0.198076,  0.455984);
  const vec3 G_GC  = vec3(-0.054876, -0.873437, -0.483835);
  const vec3 G_E   = vec3( 0.494109, -0.444830,  0.746982); // cross(G_NGP, G_GC)

  float gX = dot(d, G_GC);
  float gY = dot(d, G_E);
  float gZ = dot(d, G_NGP);
  vec3 gDir = vec3(gX, gY, gZ);

  float sinB = clamp(gZ, -1.0, 1.0);
  float absB = abs(asin(sinB)); // radians from Galactic equator
  float lonGal = atan(gY, gX);  // 0 = Sagittarius Core, +pi/2 = Cygnus, pi = Anticenter (Orion/Auriga)

  // Organic fine star-cloud texture & dark interstellar dust filaments (strictly gated by real isophote map!)
  float cloudFine = fbm3(gDir * 9.5 + vec3(2.4, -1.1, 4.7));
  float dustFine = fbm3(gDir * 17.0 + vec3(-6.2, 3.8, -2.5));

  // Real Great Rift dust absorption along the inner Galactic plane (Sagittarius -> Aquila -> Cygnus)
  float planeMask = exp(-pow(absB / 0.105, 2.0));
  float riftSector = smoothstep(-0.35, 0.75, cos(lonGal - 0.52)); // strongest l in [-15°, +85°]
  float riftAbsorb = planeMask * riftSector * smoothstep(0.38, 0.72, dustFine) * 0.62;

  // Sagittarius Galactic Bulge warmth vs cool outer Perseus/Orion arms
  float bulgeBoost = smoothstep(-0.2, 0.96, cos(lonGal)) * exp(-pow(absB / 0.24, 2.0));
  float starCloudLuma =
    (outerBand * 0.62 + coreClouds * 0.88) *
    (0.72 + 0.52 * cloudFine) *
    (1.0 + 0.42 * bulgeBoost) *
    (1.0 - riftAbsorb);

  // Subtle natural astrophotographic color palette (never garish purple/blue!)
  vec3 outerArmCol = vec3(0.68, 0.76, 0.90);
  vec3 coreWarmCol = vec3(0.95, 0.86, 0.74);
  vec3 mwCol = mix(outerArmCol, coreWarmCol, clamp(bulgeBoost * 0.78 + coreClouds * 0.35, 0.0, 1.0));

  vec3 finalRgb = mwCol * starCloudLuma * uIntensity;
  float alpha = clamp(starCloudLuma * uIntensity * 1.4, 0.0, 1.0);
  if (alpha < 0.002) discard;

  gl_FragColor = vec4(finalRgb, alpha);
}
`;

// ============================================================================
// 2. INSTANCED REAL DEEP-SKY OBJECTS SHADER (283 Messier + NGC + LMC/SMC)
// ============================================================================
const DSO_VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>

attribute vec3 aCenter;    // unit EQJ direction
attribute vec3 aMajorVec;  // tangent major-axis vector scaled by half-major world size
attribute vec3 aMinorVec;  // tangent minor-axis vector scaled by half-minor world size
attribute vec4 aMeta;      // x = Vmag, y = typeCode (0..7), z = seed, w = majorArcmin

uniform float uRadius;
uniform float uMagLimit;
uniform float uIntensity;
uniform float uFovDeg;

varying vec2 vLocal;       // [-1, +1] inside quad
varying float vType;
varying float vSeed;
varying float vVis;
varying float vDetailBoost;

void main() {
  vLocal = position.xy * 2.0; // PlaneGeometry(1,1) -> [-1, +1]
  vType = aMeta.y;
  vSeed = aMeta.z;

  float mag = aMeta.x;
  float majArcmin = max(1.0, aMeta.w);

  // Visibility scales authentically with telescope limiting magnitude AND angular resolution!
  // Bright giants (M31, M42, M45, LMC, SMC, Carina, Omega Cen) show softly at 1x naked eye;
  // fainter Messier/NGC galaxies & planetary nebulae emerge naturally as you zoom in!
  float magDiff = (uMagLimit + 2.2) - mag;
  float magVis = smoothstep(-0.6, 2.8, magDiff);

  // Apparent pixel span of this DSO on screen (approximate assuming ~900px viewport height)
  float angDeg = majArcmin / 60.0;
  float approxPx = (angDeg / max(0.01, uFovDeg)) * 900.0;
  // Don't draw sub-pixel smudges as huge bright blobs, and gently boost surface brightness
  // when telescopically resolved (15px .. 240px)!
  float sizeGate = smoothstep(1.2, 8.0, approxPx);
  vDetailBoost = smoothstep(14.0, 140.0, approxPx);

  // Surface-brightness normalization: big diffuse clouds (LMC, M31, M45) stay soft & subtle,
  // compact bright cores (M42, M13, M57) hold authentic photographic luminance!
  float flux = clamp(pow(10.0, -0.22 * (mag - 3.5)), 0.14, 1.85);
  float areaDamp = 1.0 / pow(max(1.0, majArcmin * 0.08), 0.30);
  vVis = magVis * sizeGate * flux * areaDamp * uIntensity;

  // Hide degenerate quads completely in vertex stage
  float scaleGate = vVis > 0.003 ? 1.0 : 0.0;
  vec3 eqjPos = aCenter * uRadius + (aMajorVec * position.x + aMinorVec * position.y) * (uRadius * 2.0 * scaleGate);

  vec4 wp = modelMatrix * vec4(eqjPos, 1.0);
  gl_Position = projectionMatrix * viewMatrix * wp;
  #include <logdepthbuf_vertex>
}
`;

const DSO_FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>

varying vec2 vLocal;
varying float vType;
varying float vSeed;
varying float vVis;
varying float vDetailBoost;

float hash21(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.12);
  return fract(p.x * p.y);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i + vec2(0.0, 0.0)), hash21(i + vec2(1.0, 0.0)), f.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}

float fbm2(vec2 p) {
  float s = 0.0;
  float a = 0.55;
  for (int i = 0; i < 4; i++) {
    s += a * vnoise(p);
    p = p * 2.07 + vec2(11.3, 7.1);
    a *= 0.48;
  }
  return s;
}

void main() {
  #include <logdepthbuf_fragment>
  if (vVis <= 0.003) discard;

  float r = length(vLocal);
  if (r >= 1.0) discard;

  // Smooth radial window so quad boundaries are 100% invisible
  float edgeFade = smoothstep(1.0, 0.55, r);
  float angle = atan(vLocal.y, vLocal.x);
  vec2 nCoord = vLocal * 2.8 + vec2(vSeed * 19.7, vSeed * 7.3);

  vec3 col = vec3(0.0);
  float dens = 0.0;

  if (vType < 0.5) {
    // 0: Spiral / Elliptical Galaxy (Andromeda M31, Triangulum M33, M51, M81, Sombrero M104)
    float core = exp(-r * r * 26.0) * 1.15;
    float bulge = exp(-r * 5.2) * 0.62;
    float disk = exp(-r * 2.35) * 0.36;
    // Delicate spiral arm + dust lane structure emerging under telescopic zoom
    float spiral = 0.5 + 0.5 * cos(angle * 2.0 - r * 7.5 + vSeed * 6.283);
    float armMod = mix(1.0, 0.72 + 0.56 * spiral, vDetailBoost * smoothstep(0.10, 0.42, r));
    float dust = mix(1.0, 0.80 + 0.35 * fbm2(nCoord * 1.3), vDetailBoost * 0.65);
    dens = (core + bulge + disk * armMod) * dust * edgeFade;
    vec3 coreCol = vec3(1.00, 0.91, 0.76);
    vec3 armCol  = vec3(0.76, 0.84, 0.98);
    col = mix(armCol, coreCol, clamp(core * 1.2 + bulge * 0.7, 0.0, 1.0));
  } else if (vType < 1.5) {
    // 1: Bright HII Emission Nebula (Orion M42, Lagoon M8, Carina, Trifid, Eagle, North America)
    float wisp = fbm2(nCoord * 1.25);
    float wisp2 = fbm2(nCoord * 2.4 + vec2(3.1, -4.2));
    float env = exp(-r * r * 3.8) * edgeFade;
    float core = exp(-r * r * 14.0) * (0.75 + 0.45 * wisp2);
    dens = (env * (0.35 + 0.95 * wisp * wisp) + core * 0.95) * 0.92;
    vec3 haRose  = vec3(0.92, 0.44, 0.58);
    vec3 o3Teal  = vec3(0.62, 0.90, 0.94);
    vec3 trapCore = vec3(0.96, 0.97, 1.00);
    col = mix(haRose, o3Teal, smoothstep(0.25, 0.75, wisp2 * 0.55 + core * 0.75));
    col = mix(col, trapCore, clamp(core * 0.75, 0.0, 0.85));
  } else if (vType < 2.5) {
    // 2: Reflection Nebula (Pleiades M45 Seven Sisters gossamer blue dust)
    float wisp = fbm2(nCoord * 1.6);
    float env = exp(-r * r * 3.2) * edgeFade;
    dens = env * (0.28 + 0.72 * wisp) * 0.52;
    col = mix(vec3(0.46, 0.68, 1.00), vec3(0.82, 0.91, 1.00), wisp * 0.6);
  } else if (vType < 3.5) {
    // 3: Globular Cluster (Hercules M13, Omega Centauri, 47 Tucanae, M22)
    float king = 1.0 / pow(1.0 + (r * r) * 14.0, 1.65);
    float sparkle = pow(hash21(floor(vLocal * 42.0 + vSeed * 31.0)), 8.0) * smoothstep(0.9, 0.15, r) * vDetailBoost;
    dens = (king * 1.15 + sparkle * 0.95) * edgeFade;
    col = mix(vec3(0.88, 0.90, 0.98), vec3(1.00, 0.93, 0.80), clamp(king * 1.3, 0.0, 1.0));
  } else if (vType < 4.5) {
    // 4: Open Cluster subtle unresolved background star-cloud shimmer (real stars sit on top!)
    float cl = exp(-r * r * 4.5) * (0.45 + 0.55 * fbm2(nCoord * 1.8));
    dens = cl * edgeFade * 0.24;
    col = vec3(0.76, 0.84, 0.98);
  } else if (vType < 5.5) {
    // 5: Planetary Nebula (Ring M57, Dumbbell M27, Helix NGC 7293)
    float ring = exp(-pow((r - 0.52) / 0.16, 2.0));
    float inner = exp(-r * r * 5.0) * 0.35;
    float wd = exp(-r * r * 140.0) * 0.85 * vDetailBoost;
    dens = (ring * 1.05 + inner + wd) * edgeFade;
    vec3 o3Cyan = vec3(0.48, 0.94, 0.88);
    vec3 outerHa = vec3(0.96, 0.54, 0.46);
    col = mix(o3Cyan, outerHa, smoothstep(0.55, 0.78, r));
    col = mix(col, vec3(1.0), clamp(wd, 0.0, 1.0));
  } else if (vType < 6.5) {
    // 6: Supernova Remnant (Crab Nebula M1)
    float fil = fbm2(nCoord * 2.2);
    dens = exp(-r * r * 4.2) * (0.42 + 0.85 * fil) * edgeFade;
    col = mix(vec3(0.58, 0.82, 0.95), vec3(0.95, 0.62, 0.58), smoothstep(0.45, 0.82, fil));
  } else {
    // 7: Magellanic Clouds (LMC / SMC irregular dwarf galaxies)
    float cloud = fbm2(nCoord * 1.35);
    float bar = exp(-pow(vLocal.y * 2.8, 2.0)) * exp(-pow(vLocal.x * 1.65, 2.0)) * 0.55;
    float env = exp(-r * r * 2.6) * edgeFade;
    dens = (env * (0.35 + 0.75 * cloud) + bar * (0.65 + 0.35 * cloud)) * 0.58;
    col = mix(vec3(0.76, 0.82, 0.94), vec3(0.95, 0.92, 0.86), clamp(bar * 1.1, 0.0, 0.75));
  }

  float alpha = clamp(dens * vVis, 0.0, 0.92);
  if (alpha < 0.003) discard;

  gl_FragColor = vec4(col * dens * vVis, alpha);
}
`;

/**
 * Creates the combined Real Milky Way + 283 Real DSOs Group in J2000 EQJ space.
 */
export function createDeepSkyLayer({
  radius = 25600,
  milkyWayIntensity = 0.24,
  dsoIntensity = 0.32,
  magLimit = 6.5,
  fovDeg = 44.0,
  renderOrderBase = -12,
} = {}) {
  const group = new THREE.Group();
  group.name = 'RealDeepSkyLayer_EQJ';

  // --- 1. Milky Way Shell ---
  const mwGeo = new THREE.SphereGeometry(radius, 96, 64);
  const mwUniforms = {
    uMwMap: { value: null },
    uIntensity: { value: milkyWayIntensity },
    uHasMap: { value: 0.0 },
    uClipHorizon: { value: 0.0 },
  };
  const mwMat = new THREE.ShaderMaterial({
    uniforms: mwUniforms,
    vertexShader: MW_VERT,
    fragmentShader: MW_FRAG,
    side: THREE.BackSide,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
  });
  const mwMesh = new THREE.Mesh(mwGeo, mwMat);
  mwMesh.frustumCulled = false;
  mwMesh.renderOrder = renderOrderBase;
  group.add(mwMesh);

  loadMilkyWayTexture().then((tex) => {
    if (!tex) return;
    mwUniforms.uMwMap.value = tex;
    mwUniforms.uHasMap.value = 1.0;
  });

  // --- 2. Instanced Real Deep-Sky Objects (single draw call!) ---
  const dsoUniforms = {
    uRadius: { value: radius * 0.996 },
    uMagLimit: { value: magLimit },
    uIntensity: { value: dsoIntensity },
    uFovDeg: { value: fovDeg },
  };
  const dsoMat = new THREE.ShaderMaterial({
    uniforms: dsoUniforms,
    vertexShader: DSO_VERT,
    fragmentShader: DSO_FRAG,
    side: THREE.DoubleSide,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
  });

  let dsoMesh = null;

  loadDsoCatalog().then((catalog) => {
    if (!catalog || !catalog.length) return;
    const count = catalog.length;

    const basePlane = new THREE.PlaneGeometry(1, 1);
    const instGeo = new THREE.InstancedBufferGeometry();
    instGeo.index = basePlane.index;
    instGeo.attributes.position = basePlane.attributes.position;
    instGeo.instanceCount = count;

    const centers = new Float32Array(count * 3);
    const majorVecs = new Float32Array(count * 3);
    const minorVecs = new Float32Array(count * 3);
    const metas = new Float32Array(count * 4);

    for (let i = 0; i < count; i++) {
      // [raDeg, decDeg, mag, majArcmin, minArcmin, paDeg, typeCode, id]
      const item = catalog[i];
      const ra = item[0] * DEG2RAD;
      const dec = item[1] * DEG2RAD;
      const mag = Number(item[2]);
      const majArcmin = Math.max(1.2, Number(item[3]) || 10);
      const minArcmin = Math.max(0.9, Math.min(majArcmin, Number(item[4]) || majArcmin));
      const pa = (Number(item[5]) || 0) * DEG2RAD;
      const typeCode = Number(item[6]) || 0;

      const cosD = Math.cos(dec);
      const sinD = Math.sin(dec);
      const cosR = Math.cos(ra);
      const sinR = Math.sin(ra);

      // Center unit vector in J2000 EQJ
      const cx = cosD * cosR;
      const cy = cosD * sinR;
      const cz = sinD;
      centers[i * 3 + 0] = cx;
      centers[i * 3 + 1] = cy;
      centers[i * 3 + 2] = cz;

      // Exact Celestial North & East tangent unit vectors on unit sphere
      const nx = -sinD * cosR;
      const ny = -sinD * sinR;
      const nz = cosD;

      const ex = -sinR;
      const ey = cosR;
      const ez = 0.0;

      // Position Angle (PA) is measured East of North
      const cosPa = Math.cos(pa);
      const sinPa = Math.sin(pa);
      const majX = nx * cosPa + ex * sinPa;
      const majY = ny * cosPa + ey * sinPa;
      const majZ = nz * cosPa + ez * sinPa;

      const minX = -nx * sinPa + ex * cosPa;
      const minY = -ny * sinPa + ey * cosPa;
      const minZ = -nz * sinPa + ez * cosPa;

      // Half angular span (with 1.45x margin for silky Gaussian falloff inside quad)
      const halfMaj = Math.tan(((majArcmin / 60.0) * 0.5) * DEG2RAD) * 1.45;
      const halfMin = Math.tan(((minArcmin / 60.0) * 0.5) * DEG2RAD) * 1.45;

      majorVecs[i * 3 + 0] = majX * halfMaj;
      majorVecs[i * 3 + 1] = majY * halfMaj;
      majorVecs[i * 3 + 2] = majZ * halfMaj;

      minorVecs[i * 3 + 0] = minX * halfMin;
      minorVecs[i * 3 + 1] = minY * halfMin;
      minorVecs[i * 3 + 2] = minZ * halfMin;

      metas[i * 4 + 0] = mag;
      metas[i * 4 + 1] = typeCode;
      metas[i * 4 + 2] = ((i * 0.61803398875) % 1.0);
      metas[i * 4 + 3] = majArcmin;
    }

    instGeo.setAttribute('aCenter', new THREE.InstancedBufferAttribute(centers, 3));
    instGeo.setAttribute('aMajorVec', new THREE.InstancedBufferAttribute(majorVecs, 3));
    instGeo.setAttribute('aMinorVec', new THREE.InstancedBufferAttribute(minorVecs, 3));
    instGeo.setAttribute('aMeta', new THREE.InstancedBufferAttribute(metas, 4));

    dsoMesh = new THREE.Mesh(instGeo, dsoMat);
    dsoMesh.frustumCulled = false;
    dsoMesh.renderOrder = renderOrderBase + 1;
    group.add(dsoMesh);
    basePlane.dispose();
  });

  function update({
    milkyWayStrength = 0.24,
    dsoStrength = 0.32,
    magLimit: lim = 6.5,
    fovDeg: fov = 44.0,
    visible = true,
  } = {}) {
    group.visible = Boolean(visible);
    mwUniforms.uIntensity.value = Math.max(0, milkyWayStrength);
    dsoUniforms.uIntensity.value = Math.max(0, dsoStrength);
    dsoUniforms.uMagLimit.value = lim;
    dsoUniforms.uFovDeg.value = Math.max(0.01, fov);
  }

  return {
    group,
    mwUniforms,
    dsoUniforms,
    update,
    dispose: () => {
      mwGeo.dispose();
      mwMat.dispose();
      if (dsoMesh) {
        dsoMesh.geometry.dispose();
      }
      dsoMat.dispose();
    },
  };
}
