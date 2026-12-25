import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls';
import { computeDiurnalSkyTrack } from './ephemerisService.js';

/**
 * Observatory-Grade 3D Celestial Hemisphere Sky-Dome View.
 *
 * - Gently curved realistic grassy hilltop earth terrain (with 3D instanced swaying grass blades
 *   and beveled soil cross-section rim) framed by an engraved 360° horizon compass bezel.
 * - Sculpted 3D Child + Refractor Telescope on Tripod standing on the hilltop at (0, 0, 0),
 *   tracking the Moon's exact live Azimuth & Altitude in real time.
 * - Exact unified optical origin O_EYE = (0, 0.96, 0): Telescope optical tube axis, 3D sightline ray,
 *   Altitude elevation wedge top edge, Celestial Hemisphere graticule, Moon position, and
 *   First-Person Center View camera are 100% collinear and mathematically aligned!
 * - Real 3D Moon oriented with the exact Lunar-ME/PA -> Local Horizontal ENU transformation matrix
 *   (exact real Near Side, libration, parallactic tilt, and live solar phase lighting!).
 */

const DOME_RADIUS = 10.0;
const EYE_HEIGHT = 0.96;      // Unified optical origin: telescope pivot = horizon 0° = first-person eye!
const GROUND_RIM_Y = -0.78;   // Gentle convex Earth hilltop curvature dropping smoothly from 0 at center to -0.78 at rim
const DEG2RAD = Math.PI / 180;

function azAltToDomeVec(azDeg, altDeg, radius = DOME_RADIUS, target = new THREE.Vector3()) {
  const az = azDeg * DEG2RAD;
  const alt = altDeg * DEG2RAD;
  const cosAlt = Math.cos(alt);
  return target.set(
    radius * cosAlt * Math.sin(az),
    radius * Math.sin(alt),
    -radius * cosAlt * Math.cos(az)
  );
}

/**
 * Smooth gently curved convex Earth hilltop surface y(x, z):
 *  - Flat smooth hilltop plateau around center (r < 0.95) at y = 0.0 so child's boots & tripod sit flush.
 *  - Smooth convex Earth curvature tapering cleanly to GROUND_RIM_Y (-0.78) at r = DOME_RADIUS.
 *  - Subtle organic rolling meadow relief in the mid-zone (zero distortion at center or outer rim).
 */
function getGroundY(x, z) {
  const r = Math.hypot(x, z);
  const t = THREE.MathUtils.clamp(r / DOME_RADIUS, 0, 1);
  // Smooth plateau near r=0 transitioning smoothly to convex curvature at rim
  const tCurve = THREE.MathUtils.smoothstep(t, 0.06, 1.0);
  const baseCurve = GROUND_RIM_Y * Math.pow(tCurve, 1.68);
  // Gentle natural meadow undulations strictly between r=1.4 and r=9.2
  const midMask = Math.sin(t * Math.PI) * THREE.MathUtils.smoothstep(t, 0.12, 0.32) * (1.0 - THREE.MathUtils.smoothstep(t, 0.80, 0.98));
  const undul =
    (Math.sin(x * 0.42 + 0.6) * Math.cos(z * 0.38 - 0.4) * 0.085 +
      Math.sin((x + z) * 0.68) * 0.04) *
    midMask;
  return baseCurve + undul;
}

function formatCardinal(azDeg, lang) {
  const dirsTr = ['K', 'KD', 'D', 'GD', 'G', 'GB', 'B', 'KB'];
  const dirsEn = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  const norm = ((azDeg % 360) + 360) % 360;
  const idx = Math.round(norm / 45) % 8;
  return (lang === 'tr' ? dirsTr : dirsEn)[idx];
}

function formatLocalHHMM(date) {
  if (!date || Number.isNaN(date.getTime())) return '—';
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function createSoftGlowSpriteTexture(innerRgba, midRgba, outerRgba) {
  const size = 128;
  const mid = size / 2;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(mid, mid, 0, mid, mid, mid);
  g.addColorStop(0.0, innerRgba);
  g.addColorStop(0.32, midRgba);
  g.addColorStop(0.70, outerRgba);
  g.addColorStop(1.0, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// ============================================================================
// CUSTOM GLSL REALISTIC CURVED GRASSY EARTH HILLTOP SHADER
// Procedural multi-octave organic meadow grass + rich dark loamy soil + subtle
// clearing under the tripod, dynamically lit by real-time Moonlight & Sunlight!
// ============================================================================
const TERRAIN_VERT = /* glsl */ `
varying vec3 vWorldPos;
varying vec3 vNormalW;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  vNormalW = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const TERRAIN_FRAG = /* glsl */ `
uniform float uRadius;
uniform vec3 uSunDir;
uniform float uSunAltDeg;
uniform vec3 uMoonDir;
uniform float uMoonIllum;
uniform float uSubHorizonActive;

varying vec3 vWorldPos;
varying vec3 vNormalW;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float noise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  mat2 m = mat2(0.80, 0.60, -0.60, 0.80);
  for (int i = 0; i < 4; i++) {
    v += a * noise2(p);
    p = m * p * 2.03;
    a *= 0.5;
  }
  return v;
}

void main() {
  float r = length(vWorldPos.xz) / uRadius;
  if (r > 1.002) discard;

  vec2 p = vWorldPos.xz;
  float macro = fbm(p * 0.42 + vec2(3.1, 1.7));
  float mid = fbm(p * 1.95 - vec2(1.4, 2.8));
  float micro = noise2(p * 13.5) * 0.65 + noise2(p * 31.0) * 0.35;

  // Natural worn earth / pebble observatory pad right beneath child & tripod (r < 0.088)
  float padMask = 1.0 - smoothstep(0.058, 0.115, r);
  // Organic soil patches scattered subtly across meadow slope
  float soilNoise = smoothstep(0.56, 0.80, macro * 0.72 + mid * 0.28);
  float soilMix = clamp(padMask * 0.86 + soilNoise * 0.46 + smoothstep(0.89, 1.0, r) * 0.38, 0.0, 1.0);

  // Authentic natural meadow greens (never neon!) + rich dark loamy topsoil
  vec3 deepGrass = vec3(0.11, 0.185, 0.095);
  vec3 oliveGrass = vec3(0.18, 0.265, 0.125);
  vec3 dryGrass = vec3(0.24, 0.275, 0.155);
  vec3 grassCol = mix(deepGrass, oliveGrass, mid);
  grassCol = mix(grassCol, dryGrass, smoothstep(0.45, 0.85, macro) * 0.42);
  grassCol *= (0.82 + 0.36 * micro);

  vec3 darkSoil = vec3(0.15, 0.12, 0.092);
  vec3 warmSoil = vec3(0.24, 0.19, 0.142);
  vec3 soilCol = mix(darkSoil, warmSoil, mid * 0.75 + micro * 0.25);

  vec3 albedo = mix(grassCol, soilCol, soilMix);

  // Fine procedural grass/soil bump normal perturbation
  float h0 = mid * 0.55 + micro * 0.45;
  float hx = fbm((p + vec2(0.07, 0.0)) * 1.95 - vec2(1.4, 2.8)) * 0.55 + noise2((p + vec2(0.07, 0.0)) * 13.5) * 0.45;
  float hz = fbm((p + vec2(0.0, 0.07)) * 1.95 - vec2(1.4, 2.8)) * 0.55 + noise2((p + vec2(0.0, 0.07)) * 13.5) * 0.45;
  vec3 N = normalize(vNormalW + vec3((h0 - hx) * 1.45, 0.0, (h0 - hz) * 1.45));

  // Real-time atmospheric & astronomical lighting (Night Moonlit -> Twilight -> Daylight!)
  float dayFactor = smoothstep(-5.0, 14.0, uSunAltDeg);
  float twiFactor = smoothstep(-15.0, 1.0, uSunAltDeg) * (1.0 - smoothstep(1.0, 14.0, uSunAltDeg));

  float ndlSun = max(dot(N, normalize(uSunDir)), 0.0);
  float ndlMoon = max(dot(N, normalize(uMoonDir)), 0.0) * smoothstep(-3.0, 6.0, uMoonDir.y * 90.0);

  vec3 sunLight = vec3(1.05, 0.98, 0.88) * ndlSun * (dayFactor * 1.35 + twiFactor * 0.45);
  vec3 twiLight = vec3(0.42, 0.30, 0.26) * twiFactor * (0.28 + 0.35 * ndlSun);
  vec3 moonLightCol = vec3(0.46, 0.56, 0.74) * ndlMoon * (0.26 + 0.44 * uMoonIllum);
  vec3 nightSkyAmbient = mix(vec3(0.11, 0.14, 0.20), vec3(0.28, 0.34, 0.42), dayFactor);

  // Subtle warm local observatory lantern/rim glow right around the child & telescope at center
  float centerGlow = exp(-r * r * 38.0) * 0.34;
  vec3 warmPadLight = vec3(0.95, 0.82, 0.64) * centerGlow;

  vec3 lit = albedo * (nightSkyAmbient + sunLight + twiLight + moonLightCol + warmPadLight);

  // Subtle translucent cardinal surveyor hairlines (discreet & refined)
  float axX = smoothstep(0.022, 0.004, abs(p.x)) * smoothstep(0.08, 0.14, r);
  float axZ = smoothstep(0.022, 0.004, abs(p.z)) * smoothstep(0.08, 0.14, r);
  lit += vec3(0.68, 0.76, 0.86) * max(axX, axZ) * 0.045;

  // Soft dark earth vignette right at the outer stone bezel seam
  lit *= mix(1.0, 0.72, smoothstep(0.90, 1.0, r));

  // Gently translucent ONLY when Moon is below horizon so user can see sub-horizon trajectory beneath!
  float alpha = mix(1.0, 0.68, uSubHorizonActive);
  gl_FragColor = vec4(lit, alpha);
}
`;

// Custom GLSL Translucent Frosted-Glass Celestial Hemisphere Shell
const DOME_VERT = /* glsl */ `
varying vec3 vNormalW;
varying vec3 vPosW;
varying vec3 vLocalDir;
void main() {
  vLocalDir = normalize(position);
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vPosW = wp.xyz;
  vNormalW = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const DOME_FRAG = /* glsl */ `
uniform vec3 uSunDir;
uniform float uSunAltDeg;
varying vec3 vNormalW;
varying vec3 vPosW;
varying vec3 vLocalDir;

void main() {
  vec3 N = normalize(vNormalW);
  vec3 V = normalize(cameraPosition - vPosW);
  float ndotv = abs(dot(N, V));
  float fresnel = pow(1.0 - ndotv, 2.35);

  float altFrac = clamp(vLocalDir.y, 0.0, 1.0);

  float twilight = smoothstep(-16.0, 2.0, uSunAltDeg) * (1.0 - smoothstep(2.0, 18.0, uSunAltDeg));
  float daylight = smoothstep(-2.0, 18.0, uSunAltDeg);

  vec3 nightTint = mix(vec3(0.07, 0.10, 0.16), vec3(0.02, 0.03, 0.06), pow(altFrac, 0.65));
  vec3 twilightTint = mix(vec3(0.22, 0.18, 0.24), vec3(0.07, 0.12, 0.24), pow(altFrac, 0.55));
  vec3 dayTint = mix(vec3(0.18, 0.28, 0.44), vec3(0.08, 0.16, 0.30), pow(altFrac, 0.55));

  vec3 skyCol = mix(nightTint, twilightTint, twilight * 0.72);
  skyCol = mix(skyCol, dayTint, daylight * 0.52);

  float sunAlign = pow(max(dot(vLocalDir, normalize(uSunDir)), 0.0), 4.0);
  skyCol += vec3(0.45, 0.34, 0.22) * sunAlign * (twilight * 0.32 + daylight * 0.14);

  float horizonBand = pow(1.0 - altFrac, 5.0) * 0.20;
  vec3 rimCol = vec3(0.76, 0.83, 0.95);
  vec3 finalCol = skyCol + rimCol * (fresnel * 0.32 + horizonBand * 0.42);
  float alpha = clamp(0.04 + fresnel * 0.22 + horizonBand * 0.11 + daylight * 0.05, 0.035, 0.32);

  gl_FragColor = vec4(finalCol, alpha);
}
`;

export function createSkyDomeView({
  getLang,
  getPhaseName,
  issTracker,
  onOpenTimeConsole,
  onVisibilityChange,
}) {
  const overlayEl = document.getElementById('sky-dome-overlay');
  const canvasWrapEl = document.getElementById('sky-dome-canvas-wrap');
  const canvasEl = document.getElementById('sky-dome-canvas');
  const labelsLayerEl = document.getElementById('sky-dome-labels');

  const closeBtn = document.getElementById('sky-dome-close');
  const timeBtn = document.getElementById('sky-dome-time-btn');
  const presetBtns = Array.from(document.querySelectorAll('.dome-preset-btn'));
  const hintRailEl = overlayEl ? overlayEl.querySelector('.dome-hint-rail') : null;

  // HUD readout elements
  const targetTitleEl = document.getElementById('dome-target-title');
  const targetMetaEl = document.getElementById('dome-target-meta');
  const observerLocEl = document.getElementById('dome-observer-loc');
  const simTimeEl = document.getElementById('dome-sim-time');
  const statusPillEl = document.getElementById('dome-status-pill');

  const azValEl = document.getElementById('dome-az-val');
  const altValEl = document.getElementById('dome-alt-val');
  const airmassValEl = document.getElementById('dome-airmass-val');
  const sunAltValEl = document.getElementById('dome-sun-alt-val');
  const riseValEl = document.getElementById('dome-rise-val');
  const transitValEl = document.getElementById('dome-transit-val');
  const setValEl = document.getElementById('dome-set-val');

  let isOpen = false;
  let initialized = false;
  let activePreset = '3d';

  let domeScene = null;
  let domeCamera = null;
  let domeRenderer = null;
  let domeControls = null;

  // Dynamic 3D objects
  let terrainMat = null;
  let grassTuftsMesh = null;
  let grassMat = null;
  let celestialVaultGroup = null; // Centered at (0, EYE_HEIGHT, 0) — unified optical origin!
  let domeShellMat = null;
  let subHorizonGroup = null;
  let pulseRingMesh = null;
  let obsCenterGroup = null;
  let childTelescopeRig = null;

  let targetGroup = null;
  let moonOrientGroup = null;
  let moonMesh = null;
  let moonLight = null;
  let targetHaloSprite = null;
  let targetReticleRing = null;
  let sunMarkerGroup = null;

  let sightlineGeom = null;
  let sightlineMat = null;
  let horizonRefRayGeom = null;
  let plumbGeom = null;
  let plumbMat = null;
  let groundRayGeom = null;
  let groundFootRing = null;

  let azSectorMesh = null;
  let azArcLine = null;
  let altWedgeMesh = null;
  let altWedgeMat = null;
  let altArcLine = null;
  let altArcMat = null;

  let trackAboveLine = null;
  let trackBelowLine = null;
  let riseMarkerMesh = null;
  let transitMarkerMesh = null;
  let setMarkerMesh = null;

  const CENTER_EYE = new THREE.Vector3(0, EYE_HEIGHT, 0);
  const EXTERIOR_FOV = 40;
  const CENTER_DEFAULT_FOV = 64;
  let targetCenterFov = CENTER_DEFAULT_FOV;
  let pinchStartDist = 0;
  let pinchStartFov = CENTER_DEFAULT_FOV;

  // Projected DOM labels registry & scratch math objects
  const labels = {};
  const _projV = new THREE.Vector3();
  const _tmpPos = new THREE.Vector3();
  const _tmpWorldPos = new THREE.Vector3();
  const _tmpNorm = new THREE.Vector3();
  const _tmpLook = new THREE.Vector3();
  const _sunVec = new THREE.Vector3(1, 0.2, 0);
  const _moonDirUnit = new THREE.Vector3(0, 1, 0);
  const _southVec = new THREE.Vector3();
  const _basisMat = new THREE.Matrix4();
  const _camAnim = {
    active: false,
    startMs: 0,
    durMs: 650,
    fromPos: new THREE.Vector3(),
    toPos: new THREE.Vector3(),
    fromTarget: new THREE.Vector3(),
    toTarget: new THREE.Vector3(),
    fromFov: EXTERIOR_FOV,
    toFov: EXTERIOR_FOV,
    endPreset: '3d',
  };

  // Cached diurnal track & geometry memoization state (zero per-frame GC!)
  let lastTrackKey = '';
  let cachedTrack = null;
  let lastBuiltAz = NaN;
  let lastBuiltAlt = NaN;
  let lastFrameState = null;
  let lastSimDate = null;
  let lastHudSyncMs = 0;

  function makeLabel(id, className, text = '') {
    if (!labelsLayerEl) return null;
    const el = document.createElement('div');
    el.className = `dome-label ${className}`;
    el.textContent = text;
    labelsLayerEl.appendChild(el);
    const entry = { el, worldPos: new THREE.Vector3(), visible: true };
    labels[id] = entry;
    return entry;
  }

  function createCirclePoints(radius, segments, y = 0) {
    const pts = [];
    for (let i = 0; i <= segments; i++) {
      const a = (i / segments) * Math.PI * 2;
      pts.push(new THREE.Vector3(Math.cos(a) * radius, y, Math.sin(a) * radius));
    }
    return pts;
  }

  function createMeridianPoints(azDeg, radius, segments, minAltDeg = 0, maxAltDeg = 90) {
    const pts = [];
    for (let i = 0; i <= segments; i++) {
      const altDeg = minAltDeg + (i / segments) * (maxAltDeg - minAltDeg);
      pts.push(azAltToDomeVec(azDeg, altDeg, radius));
    }
    return pts;
  }

  /**
   * Builds a high-resolution gently curved convex Earth hilltop terrain geometry
   * + solid dark-soil diorama rim skirt meeting the 360° compass bezel cleanly.
   */
  function createCurvedGrassyTerrain() {
    const group = new THREE.Group();

    const radialSegs = 64;
    const angSegs = 128;
    const positions = [];
    const indices = [];

    // Center vertex
    positions.push(0, getGroundY(0, 0), 0);

    for (let ir = 1; ir <= radialSegs; ir++) {
      const r = (ir / radialSegs) * DOME_RADIUS;
      for (let ia = 0; ia < angSegs; ia++) {
        const a = (ia / angSegs) * Math.PI * 2;
        const x = Math.sin(a) * r;
        const z = -Math.cos(a) * r;
        positions.push(x, getGroundY(x, z), z);
      }
    }

    // Center fan
    for (let ia = 0; ia < angSegs; ia++) {
      const next = (ia + 1) % angSegs;
      indices.push(0, 1 + next, 1 + ia);
    }

    // Concentric rings
    for (let ir = 1; ir < radialSegs; ir++) {
      const ringStart = 1 + (ir - 1) * angSegs;
      const nextStart = 1 + ir * angSegs;
      for (let ia = 0; ia < angSegs; ia++) {
        const next = (ia + 1) % angSegs;
        const a = ringStart + ia;
        const b = ringStart + next;
        const c = nextStart + ia;
        const d = nextStart + next;
        indices.push(a, b, d);
        indices.push(a, d, c);
      }
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geom.setIndex(indices);
    geom.computeVertexNormals();

    terrainMat = new THREE.ShaderMaterial({
      vertexShader: TERRAIN_VERT,
      fragmentShader: TERRAIN_FRAG,
      uniforms: {
        uRadius: { value: DOME_RADIUS },
        uSunDir: { value: new THREE.Vector3(0, -1, 0) },
        uSunAltDeg: { value: -20.0 },
        uMoonDir: { value: new THREE.Vector3(0, 1, 0) },
        uMoonIllum: { value: 0.9 },
        uSubHorizonActive: { value: 0.0 },
      },
      transparent: true,
      side: THREE.DoubleSide,
    });

    const terrainMesh = new THREE.Mesh(geom, terrainMat);
    terrainMesh.renderOrder = 1;
    group.add(terrainMesh);

    // Solid geological dark-earth beveled diorama rim skirt beneath the curved edge
    const skirtGeom = new THREE.CylinderGeometry(DOME_RADIUS, DOME_RADIUS * 0.985, 0.42, 128, 1, true);
    const skirtMat = new THREE.MeshStandardMaterial({
      color: 0x181512,
      roughness: 0.95,
      metalness: 0.05,
      side: THREE.DoubleSide,
    });
    const skirtMesh = new THREE.Mesh(skirtGeom, skirtMat);
    skirtMesh.position.y = GROUND_RIM_Y - 0.21;
    group.add(skirtMesh);

    // Instanced 3D Meadow Grass Blades organically scattered across the curved hilltop (1 draw call!)
    const bladeCount = 950;
    const bladeGeom = new THREE.ConeGeometry(0.022, 0.16, 4);
    bladeGeom.translate(0, 0.08, 0);
    grassMat = new THREE.MeshStandardMaterial({
      color: 0x354f2b,
      roughness: 0.88,
      metalness: 0.0,
    });
    grassTuftsMesh = new THREE.InstancedMesh(bladeGeom, grassMat, bladeCount);

    const dummy = new THREE.Object3D();
    const color = new THREE.Color();
    let seed = 1337;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };

    for (let i = 0; i < bladeCount; i++) {
      // Keep the worn earth pad right beneath the child's boots & tripod clean (r >= 0.88)
      const r = 0.88 + Math.sqrt(rand()) * (DOME_RADIUS - 1.25);
      const a = rand() * Math.PI * 2;
      const x = Math.sin(a) * r;
      const z = -Math.cos(a) * r;
      const y = getGroundY(x, z);

      dummy.position.set(x, y - 0.01, z);
      dummy.rotation.set((rand() - 0.5) * 0.36, rand() * Math.PI * 2, (rand() - 0.5) * 0.36);
      const scY = 0.65 + rand() * 0.95;
      const scXZ = 0.75 + rand() * 0.55;
      dummy.scale.set(scXZ, scY, scXZ);
      dummy.updateMatrix();
      grassTuftsMesh.setMatrixAt(i, dummy.matrix);

      // Subtle natural variation across olive, deep meadow, and dry-tip greens
      const gVar = rand();
      color.setRGB(
        0.16 + gVar * 0.12,
        0.25 + gVar * 0.16,
        0.11 + gVar * 0.06
      );
      grassTuftsMesh.setColorAt(i, color);
    }
    grassTuftsMesh.instanceMatrix.needsUpdate = true;
    if (grassTuftsMesh.instanceColor) grassTuftsMesh.instanceColor.needsUpdate = true;
    group.add(grassTuftsMesh);

    return group;
  }

  /**
   * Sculpted Museum-Grade 3D Miniature: Child Peering Through a Refractor Telescope at (0, 0, 0).
   * Built in local -Z forward space so `root.rotation.y = -azRad` tracks any Azimuth,
   * while `tubePivot` at (0, EYE_HEIGHT, 0) aims at the EXACT altitude angle (`altDeg`) collinear
   * with the 3D Sightline and Altitude Elevation Wedge!
   */
  function createObserverChildTelescopeModel() {
    const root = new THREE.Group();

    const coatMat = new THREE.MeshStandardMaterial({ color: 0x344761, roughness: 0.84, metalness: 0.04 });
    const scarfMat = new THREE.MeshStandardMaterial({ color: 0xdccfc0, roughness: 0.80, metalness: 0.02 });
    const skinMat = new THREE.MeshStandardMaterial({ color: 0xebd7c5, roughness: 0.64, metalness: 0.0 });
    const beanieMat = new THREE.MeshStandardMaterial({ color: 0x8f4e3c, roughness: 0.86, metalness: 0.02 });
    const hairMat = new THREE.MeshStandardMaterial({ color: 0x262024, roughness: 0.84, metalness: 0.0 });
    const pantsMat = new THREE.MeshStandardMaterial({ color: 0x202632, roughness: 0.88, metalness: 0.04 });
    const bootMat = new THREE.MeshStandardMaterial({ color: 0x3b2d24, roughness: 0.72, metalness: 0.06 });
    const tripodMat = new THREE.MeshStandardMaterial({ color: 0x616c7d, roughness: 0.34, metalness: 0.66 });
    const mountDarkMat = new THREE.MeshStandardMaterial({ color: 0x20252e, roughness: 0.45, metalness: 0.55 });
    const otaMat = new THREE.MeshStandardMaterial({ color: 0xf0f4fa, roughness: 0.24, metalness: 0.14 });
    const brassMat = new THREE.MeshStandardMaterial({ color: 0xd9b87c, roughness: 0.28, metalness: 0.78 });
    const lensMat = new THREE.MeshStandardMaterial({
      color: 0x215796,
      emissive: 0x102d54,
      emissiveIntensity: 0.65,
      roughness: 0.08,
      metalness: 0.4,
    });

    const addStrut = (parent, p0, p1, rTop, rBot, mat, segs = 12) => {
      const dir = new THREE.Vector3().subVectors(p1, p0);
      const len = dir.length();
      if (len < 1e-4) return null;
      const mesh = new THREE.Mesh(new THREE.CylinderGeometry(rTop, rBot, len, segs), mat);
      mesh.position.copy(p0).addScaledVector(dir, 0.5);
      mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
      parent.add(mesh);
      return mesh;
    };

    // A. Precision Refractor Telescope on 3-Legged Tripod (pivot at exact (0, EYE_HEIGHT, 0))
    const tripodTop = new THREE.Vector3(0, 0.84, 0);
    const legAngles = [0, (2 * Math.PI) / 3, (4 * Math.PI) / 3];
    const trayY = 0.44;
    const trayCenter = new THREE.Vector3(0, trayY, 0);

    for (let i = 0; i < 3; i++) {
      const a = legAngles[i];
      const fx = Math.sin(a) * 0.43;
      const fz = -Math.cos(a) * 0.43;
      const topOff = new THREE.Vector3(Math.sin(a) * 0.055, 0.83, -Math.cos(a) * 0.055);
      const footPos = new THREE.Vector3(fx, 0.025, fz);
      addStrut(root, topOff, footPos, 0.021, 0.015, tripodMat, 10);

      const pad = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.028, 0.028, 12), mountDarkMat);
      pad.position.set(fx, 0.014, fz);
      root.add(pad);

      const midLeg = topOff.clone().lerp(footPos, 0.50);
      addStrut(root, trayCenter, midLeg, 0.009, 0.009, tripodMat, 8);
    }

    const tray = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.095, 0.018, 24), mountDarkMat);
    tray.position.copy(trayCenter);
    root.add(tray);

    const mountHub = new THREE.Mesh(new THREE.CylinderGeometry(0.072, 0.086, 0.08, 24), mountDarkMat);
    mountHub.position.copy(tripodTop);
    root.add(mountHub);

    const yokeBase = new THREE.Mesh(new THREE.BoxGeometry(0.19, 0.03, 0.075), mountDarkMat);
    yokeBase.position.set(0, 0.895, 0);
    root.add(yokeBase);

    for (const side of [-1, 1]) {
      const arm = new THREE.Mesh(new THREE.BoxGeometry(0.024, 0.12, 0.052), mountDarkMat);
      arm.position.set(side * 0.088, 0.945, 0);
      root.add(arm);
      const knob = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.026, 0.022, 16), brassMat);
      knob.rotation.z = Math.PI / 2;
      knob.position.set(side * 0.106, EYE_HEIGHT, 0);
      root.add(knob);
    }

    const tubePivot = new THREE.Group();
    tubePivot.position.set(0, EYE_HEIGHT, 0);
    root.add(tubePivot);

    const mainOta = new THREE.Mesh(new THREE.CylinderGeometry(0.064, 0.064, 0.86, 28), otaMat);
    mainOta.rotation.x = Math.PI / 2;
    mainOta.position.set(0, 0, -0.18);
    tubePivot.add(mainOta);

    for (const rz of [-0.08, 0.08]) {
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.068, 0.011, 10, 28), brassMat);
      ring.position.set(0, 0, rz);
      tubePivot.add(ring);
    }

    const dewShield = new THREE.Mesh(new THREE.CylinderGeometry(0.080, 0.074, 0.22, 28), otaMat);
    dewShield.rotation.x = Math.PI / 2;
    dewShield.position.set(0, 0, -0.68);
    tubePivot.add(dewShield);

    const frontTrim = new THREE.Mesh(new THREE.TorusGeometry(0.080, 0.008, 10, 28), brassMat);
    frontTrim.position.set(0, 0, -0.785);
    tubePivot.add(frontTrim);

    const objectiveLens = new THREE.Mesh(new THREE.CircleGeometry(0.072, 24), lensMat);
    objectiveLens.rotation.y = Math.PI;
    objectiveLens.position.set(0, 0, -0.76);
    tubePivot.add(objectiveLens);

    const finderTube = new THREE.Mesh(new THREE.CylinderGeometry(0.019, 0.015, 0.30, 16), mountDarkMat);
    finderTube.rotation.x = Math.PI / 2;
    finderTube.position.set(0, 0.125, -0.05);
    tubePivot.add(finderTube);
    for (const fz of [-0.11, 0.03]) {
      const stalk = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.006, 0.062, 8), brassMat);
      stalk.position.set(0, 0.092, fz);
      tubePivot.add(stalk);
    }

    const focuser = new THREE.Mesh(new THREE.CylinderGeometry(0.044, 0.056, 0.14, 20), mountDarkMat);
    focuser.rotation.x = Math.PI / 2;
    focuser.position.set(0, 0, 0.30);
    tubePivot.add(focuser);

    for (const side of [-1, 1]) {
      const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.018, 16), brassMat);
      wheel.rotation.z = Math.PI / 2;
      wheel.position.set(side * 0.064, -0.012, 0.31);
      tubePivot.add(wheel);
    }

    const diagBody = new THREE.Mesh(new THREE.BoxGeometry(0.052, 0.058, 0.062), mountDarkMat);
    diagBody.position.set(0, 0.008, 0.385);
    tubePivot.add(diagBody);

    const eyepieceCup = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.020, 0.082, 18), mountDarkMat);
    eyepieceCup.position.set(0, 0.072, 0.395);
    tubePivot.add(eyepieceCup);

    const eyepieceBrass = new THREE.Mesh(new THREE.TorusGeometry(0.023, 0.005, 8, 20), brassMat);
    eyepieceBrass.rotation.x = Math.PI / 2;
    eyepieceBrass.position.set(0, 0.055, 0.395);
    tubePivot.add(eyepieceBrass);

    const eyepieceGlint = new THREE.Mesh(
      new THREE.CircleGeometry(0.018, 16),
      new THREE.MeshBasicMaterial({ color: 0xe6f2ff })
    );
    eyepieceGlint.rotation.x = -Math.PI / 2;
    eyepieceGlint.position.set(0, 0.114, 0.395);
    tubePivot.add(eyepieceGlint);

    // B. Sculpted Miniature Child Stargazer standing right behind the eyepiece at z = +0.60
    const childGroup = new THREE.Group();
    childGroup.position.set(0, 0, 0.60);
    root.add(childGroup);

    const addBoot = (x, z, yaw) => {
      const bg = new THREE.Group();
      bg.position.set(x, 0, z);
      bg.rotation.y = yaw;
      const sole = new THREE.Mesh(new THREE.CapsuleGeometry(0.044, 0.072, 8, 14), bootMat);
      sole.rotation.x = Math.PI / 2;
      sole.position.set(0, 0.042, -0.025);
      bg.add(sole);
      const ankle = new THREE.Mesh(new THREE.CylinderGeometry(0.039, 0.044, 0.07, 14), bootMat);
      ankle.position.set(0, 0.075, 0.008);
      bg.add(ankle);
      childGroup.add(bg);
    };
    addBoot(-0.105, -0.05, 0.08);
    addBoot(0.105, 0.05, -0.10);

    addStrut(childGroup, new THREE.Vector3(-0.105, 0.09, -0.04), new THREE.Vector3(-0.082, 0.48, 0.0), 0.056, 0.042, pantsMat, 14);
    addStrut(childGroup, new THREE.Vector3(0.105, 0.09, 0.05), new THREE.Vector3(0.082, 0.48, 0.02), 0.056, 0.042, pantsMat, 14);

    const bodyPivot = new THREE.Group();
    bodyPivot.position.set(0, 0.47, 0.01);
    childGroup.add(bodyPivot);

    const coatProfile = [
      new THREE.Vector2(0.001, -0.08),
      new THREE.Vector2(0.165, -0.08),
      new THREE.Vector2(0.155, 0.04),
      new THREE.Vector2(0.132, 0.19),
      new THREE.Vector2(0.148, 0.34),
      new THREE.Vector2(0.115, 0.40),
      new THREE.Vector2(0.068, 0.42),
      new THREE.Vector2(0.001, 0.42),
    ];
    const coatMesh = new THREE.Mesh(new THREE.LatheGeometry(coatProfile, 28), coatMat);
    coatMesh.scale.set(1.06, 1.0, 0.86);
    bodyPivot.add(coatMesh);

    const scarfCollar = new THREE.Mesh(new THREE.TorusGeometry(0.088, 0.032, 12, 24), scarfMat);
    scarfCollar.rotation.x = Math.PI / 2;
    scarfCollar.position.set(0, 0.415, -0.008);
    bodyPivot.add(scarfCollar);

    const scarfTail = new THREE.Mesh(new THREE.CapsuleGeometry(0.025, 0.15, 6, 10), scarfMat);
    scarfTail.position.set(-0.085, 0.31, 0.085);
    scarfTail.rotation.set(0.32, 0.1, 0.24);
    bodyPivot.add(scarfTail);

    const headPivot = new THREE.Group();
    headPivot.position.set(0, 0.44, -0.02);
    bodyPivot.add(headPivot);

    const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.044, 0.052, 0.075, 14), skinMat);
    neck.position.set(0, 0.02, 0);
    headPivot.add(neck);

    const head = new THREE.Mesh(new THREE.SphereGeometry(0.145, 28, 22), skinMat);
    head.position.set(0, 0.145, -0.01);
    head.scale.set(0.96, 1.02, 1.0);
    headPivot.add(head);

    const nose = new THREE.Mesh(new THREE.SphereGeometry(0.022, 12, 10), skinMat);
    nose.position.set(0, 0.135, -0.148);
    headPivot.add(nose);

    const hairBack = new THREE.Mesh(
      new THREE.SphereGeometry(0.148, 22, 16, 0, Math.PI * 2, 0, Math.PI * 0.56),
      hairMat
    );
    hairBack.position.set(0, 0.148, 0.005);
    hairBack.rotation.x = 0.55;
    headPivot.add(hairBack);

    const beanieCap = new THREE.Mesh(
      new THREE.SphereGeometry(0.152, 24, 18, 0, Math.PI * 2, 0, Math.PI * 0.56),
      beanieMat
    );
    beanieCap.position.set(0, 0.162, 0.004);
    beanieCap.rotation.x = 0.22;
    headPivot.add(beanieCap);

    const beanieCuff = new THREE.Mesh(new THREE.TorusGeometry(0.144, 0.024, 10, 28), beanieMat);
    beanieCuff.rotation.x = Math.PI / 2 + 0.22;
    beanieCuff.position.set(0, 0.168, 0.002);
    headPivot.add(beanieCuff);

    const pomPom = new THREE.Mesh(new THREE.SphereGeometry(0.042, 16, 12), scarfMat);
    pomPom.position.set(0, 0.325, 0.048);
    headPivot.add(pomPom);

    const addArm = (shoulderPos, elbowPos, handPos) => {
      addStrut(bodyPivot, shoulderPos, elbowPos, 0.042, 0.036, coatMat, 12);
      addStrut(bodyPivot, elbowPos, handPos, 0.034, 0.028, coatMat, 12);
      const cuff = new THREE.Mesh(new THREE.SphereGeometry(0.030, 12, 10), scarfMat);
      cuff.position.copy(handPos).lerp(elbowPos, 0.12);
      bodyPivot.add(cuff);
      const hand = new THREE.Mesh(new THREE.SphereGeometry(0.030, 14, 12), skinMat);
      hand.position.copy(handPos);
      bodyPivot.add(hand);
    };

    addArm(
      new THREE.Vector3(0.155, 0.34, -0.01),
      new THREE.Vector3(0.21, 0.24, -0.16),
      new THREE.Vector3(0.085, 0.36, -0.30)
    );
    addArm(
      new THREE.Vector3(-0.155, 0.34, -0.01),
      new THREE.Vector3(-0.20, 0.22, -0.15),
      new THREE.Vector3(-0.11, 0.33, -0.28)
    );

    // Localized monument lighting (distance <= 6.2 -> ZERO effect on Moon's exact solar phase at r=10!)
    const figureKeyLight = new THREE.PointLight(0xfff2e0, 2.3, 6.2, 1.8);
    figureKeyLight.position.set(1.2, 2.1, 1.4);
    root.add(figureKeyLight);

    const figureRimLight = new THREE.PointLight(0xaecbff, 1.15, 5.5, 1.8);
    figureRimLight.position.set(-1.3, 1.6, -1.2);
    root.add(figureRimLight);

    function updatePose(azDeg, altDeg) {
      root.rotation.y = -azDeg * DEG2RAD;
      // Exact collinear pitch matching Altitude Wedge & Sightline across full observable sky [-8°, +84°]
      const clampedAltDeg = THREE.MathUtils.clamp(altDeg, -8, 84);
      tubePivot.rotation.x = clampedAltDeg * DEG2RAD;

      const altNorm = THREE.MathUtils.clamp(clampedAltDeg / 84, 0, 1);
      bodyPivot.rotation.x = -(0.10 + altNorm * 0.16);
      headPivot.rotation.x = -0.10 + altNorm * 0.30;
    }

    return { root, updatePose };
  }

  function init3DScene() {
    if (initialized || !canvasEl || !canvasWrapEl) return;
    initialized = true;

    domeScene = new THREE.Scene();

    const w = Math.max(300, canvasWrapEl.clientWidth || window.innerWidth);
    const h = Math.max(240, canvasWrapEl.clientHeight || window.innerHeight);

    domeCamera = new THREE.PerspectiveCamera(EXTERIOR_FOV, w / h, 0.08, 220);
    domeCamera.position.set(14.5, 11.5, 14.5);

    domeRenderer = new THREE.WebGLRenderer({
      canvas: canvasEl,
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance',
    });
    domeRenderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    domeRenderer.setSize(w, h, false);
    domeRenderer.outputColorSpace = THREE.SRGBColorSpace;
    domeRenderer.toneMapping = THREE.ACESFilmicToneMapping;
    domeRenderer.toneMappingExposure = 1.08;

    domeControls = new OrbitControls(domeCamera, canvasEl);
    domeControls.target.set(0, 2.4, 0);
    domeControls.enableDamping = true;
    domeControls.dampingFactor = 0.075;
    domeControls.enablePan = false;
    domeControls.minDistance = 4.2;
    domeControls.maxDistance = 34.0;
    domeControls.minPolarAngle = 0.04;
    domeControls.maxPolarAngle = Math.PI * 0.64;
    domeControls.addEventListener('start', () => {
      if (_camAnim.active) {
        _camAnim.active = false;
        applyControlsForPreset(activePreset);
      }
    });

    canvasEl.addEventListener('dblclick', () => {
      flyToPreset(activePreset === 'center' ? 'center' : '3d');
    });

    canvasEl.addEventListener(
      'wheel',
      (e) => {
        if (activePreset !== 'center') return;
        e.preventDefault();
        const delta = Math.sign(e.deltaY) * Math.min(8, Math.abs(e.deltaY) * 0.045);
        targetCenterFov = THREE.MathUtils.clamp(targetCenterFov + delta, 28, 84);
      },
      { passive: false }
    );

    canvasEl.addEventListener(
      'touchstart',
      (e) => {
        if (activePreset === 'center' && e.touches.length === 2) {
          pinchStartDist = Math.hypot(
            e.touches[0].clientX - e.touches[1].clientX,
            e.touches[0].clientY - e.touches[1].clientY
          );
          pinchStartFov = targetCenterFov;
        }
      },
      { passive: true }
    );

    canvasEl.addEventListener(
      'touchmove',
      (e) => {
        if (activePreset === 'center' && e.touches.length === 2 && pinchStartDist > 10) {
          const d = Math.hypot(
            e.touches[0].clientX - e.touches[1].clientX,
            e.touches[0].clientY - e.touches[1].clientY
          );
          targetCenterFov = THREE.MathUtils.clamp(pinchStartFov * (pinchStartDist / Math.max(10, d)), 28, 84);
        }
      },
      { passive: true }
    );

    // 1. Subtle deep-space ambient starfield surrounding the observatory dome
    const starCount = 520;
    const starPositions = new Float32Array(starCount * 3);
    for (let i = 0; i < starCount; i++) {
      const u = Math.random();
      const v = Math.random();
      const theta = u * Math.PI * 2;
      const phi = Math.acos(2 * v - 1);
      const r = 46 + Math.random() * 24;
      starPositions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      starPositions[i * 3 + 1] = r * Math.cos(phi);
      starPositions[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
    }
    const starGeom = new THREE.BufferGeometry();
    starGeom.setAttribute('position', new THREE.BufferAttribute(starPositions, 3));
    domeScene.add(
      new THREE.Points(
        starGeom,
        new THREE.PointsMaterial({
          color: 0xdce6f7,
          size: 0.16,
          transparent: true,
          opacity: 0.55,
          sizeAttenuation: true,
          depthWrite: false,
        })
      )
    );

    // 2. Gently Curved Grassy Realistic Earth Hilltop + 3D Instanced Meadow Grass Blades
    domeScene.add(createCurvedGrassyTerrain());

    // 3. Precision Engraved 360° Compass Bezel Ring seated flush around the curved Earth rim (y = GROUND_RIM_Y)
    const rimY = GROUND_RIM_Y + 0.015;
    domeScene.add(
      new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(createCirclePoints(DOME_RADIUS, 180, rimY)),
        new THREE.LineBasicMaterial({ color: 0xc5bfb4, transparent: true, opacity: 0.72 })
      )
    );
    domeScene.add(
      new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(createCirclePoints(DOME_RADIUS + 0.62, 180, rimY)),
        new THREE.LineBasicMaterial({ color: 0x97a6bc, transparent: true, opacity: 0.24 })
      )
    );

    const tickPositions = [];
    for (let deg = 0; deg < 360; deg += 2) {
      const a = deg * DEG2RAD;
      const isMajor = deg % 30 === 0;
      const isMed = deg % 10 === 0;
      const r0 = DOME_RADIUS;
      const r1 = DOME_RADIUS + (isMajor ? 0.58 : isMed ? 0.34 : 0.16);
      const sx = Math.sin(a);
      const cz = -Math.cos(a);
      tickPositions.push(sx * r0, rimY, cz * r0, sx * r1, rimY, cz * r1);
    }
    const tickGeom = new THREE.BufferGeometry();
    tickGeom.setAttribute('position', new THREE.Float32BufferAttribute(tickPositions, 3));
    domeScene.add(
      new THREE.LineSegments(
        tickGeom,
        new THREE.LineBasicMaterial({ color: 0xb8c5d8, transparent: true, opacity: 0.44 })
      )
    );

    const northShape = new THREE.Shape();
    northShape.moveTo(0, 0.58);
    northShape.lineTo(-0.26, 0.0);
    northShape.lineTo(0.26, 0.0);
    northShape.closePath();
    const northGeom = new THREE.ShapeGeometry(northShape);
    northGeom.rotateX(-Math.PI / 2);
    const northMesh = new THREE.Mesh(
      northGeom,
      new THREE.MeshBasicMaterial({ color: 0xe6c896, transparent: true, opacity: 0.92, side: THREE.DoubleSide })
    );
    northMesh.position.set(0, rimY + 0.01, -(DOME_RADIUS + 0.12));
    domeScene.add(northMesh);

    // 4. Unified Celestial Vault Group — Centered at EXACT Optical Origin O_EYE = (0, EYE_HEIGHT, 0)!
    //    Everything astronomical (Dome Shell, 0°..90° Graticule, 24h Track, Moon, Sun, Sightline,
    //    Altitude Wedge) shares this exact origin so Telescope Barrel == Sightline == Altitude Wedge!
    celestialVaultGroup = new THREE.Group();
    celestialVaultGroup.position.set(0, EYE_HEIGHT, 0);
    domeScene.add(celestialVaultGroup);

    // Extend the translucent sky-dome shell slightly below y=0 (down to meet the curved Earth rim cleanly!)
    const rimDipRad = Math.asin(THREE.MathUtils.clamp((EYE_HEIGHT - GROUND_RIM_Y) / DOME_RADIUS, 0, 0.4));
    const domeGeom = new THREE.SphereGeometry(DOME_RADIUS, 72, 44, 0, Math.PI * 2, 0, Math.PI * 0.5 + rimDipRad);
    domeShellMat = new THREE.ShaderMaterial({
      vertexShader: DOME_VERT,
      fragmentShader: DOME_FRAG,
      uniforms: {
        uSunDir: { value: _sunVec.clone() },
        uSunAltDeg: { value: -20.0 },
      },
      transparent: true,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const domeShell = new THREE.Mesh(domeGeom, domeShellMat);
    domeShell.renderOrder = 2;
    celestialVaultGroup.add(domeShell);

    // Astronomical 0° Eye-Level Horizon Ring + Almucantars (15°, 30°, 45°, 60°, 75°)
    celestialVaultGroup.add(
      new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(createCirclePoints(DOME_RADIUS, 160, 0)),
        new THREE.LineBasicMaterial({ color: 0xd0d8e6, transparent: true, opacity: 0.34, depthWrite: false })
      )
    );

    const altCircles = [15, 30, 45, 60, 75];
    for (const altDeg of altCircles) {
      const r = DOME_RADIUS * Math.cos(altDeg * DEG2RAD);
      const y = DOME_RADIUS * Math.sin(altDeg * DEG2RAD);
      const isKey = altDeg === 30 || altDeg === 60;
      celestialVaultGroup.add(
        new THREE.Line(
          new THREE.BufferGeometry().setFromPoints(createCirclePoints(r, 128, y)),
          new THREE.LineBasicMaterial({
            color: isKey ? 0xb8c8de : 0x8ea2be,
            transparent: true,
            opacity: isKey ? 0.24 : 0.12,
            depthWrite: false,
          })
        )
      );
    }

    for (let azDeg = 0; azDeg < 360; azDeg += 30) {
      const isPrimary = azDeg % 90 === 0;
      celestialVaultGroup.add(
        new THREE.Line(
          new THREE.BufferGeometry().setFromPoints(createMeridianPoints(azDeg, DOME_RADIUS, 48, 0, 90)),
          new THREE.LineBasicMaterial({
            color: isPrimary ? 0xc8d4e6 : 0x8ea2be,
            transparent: true,
            opacity: isPrimary ? 0.25 : 0.11,
            depthWrite: false,
          })
        )
      );
    }

    celestialVaultGroup.add(
      new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(createCirclePoints(0.32, 36, DOME_RADIUS + 0.02)),
        new THREE.LineBasicMaterial({ color: 0xc5bfb4, transparent: true, opacity: 0.65 })
      )
    );

    // Subtle Sub-Horizon Guide Bowl
    subHorizonGroup = new THREE.Group();
    for (const altDeg of [-15, -30, -45]) {
      const r = DOME_RADIUS * Math.cos(altDeg * DEG2RAD);
      const y = DOME_RADIUS * Math.sin(altDeg * DEG2RAD);
      const l = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(createCirclePoints(r, 96, y)),
        new THREE.LineDashedMaterial({
          color: 0xd8a35a,
          dashSize: 0.35,
          gapSize: 0.35,
          transparent: true,
          opacity: 0.15,
          depthWrite: false,
        })
      );
      l.computeLineDistances();
      subHorizonGroup.add(l);
    }
    for (let azDeg = 0; azDeg < 360; azDeg += 90) {
      const l = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(createMeridianPoints(azDeg, DOME_RADIUS, 24, -60, 0)),
        new THREE.LineDashedMaterial({
          color: 0xd8a35a,
          dashSize: 0.35,
          gapSize: 0.35,
          transparent: true,
          opacity: 0.13,
          depthWrite: false,
        })
      );
      l.computeLineDistances();
      subHorizonGroup.add(l);
    }
    subHorizonGroup.visible = false;
    celestialVaultGroup.add(subHorizonGroup);

    // 5. Observer Center Monument on the Hilltop at (0, 0, 0) — Child + Telescope
    obsCenterGroup = new THREE.Group();
    const obsBaseRing = new THREE.Mesh(
      new THREE.RingGeometry(0.72, 0.80, 64),
      new THREE.MeshBasicMaterial({ color: 0xc5bfb4, transparent: true, opacity: 0.32, side: THREE.DoubleSide })
    );
    obsBaseRing.rotation.x = -Math.PI / 2;
    obsBaseRing.position.y = 0.015;
    obsCenterGroup.add(obsBaseRing);

    childTelescopeRig = createObserverChildTelescopeModel();
    obsCenterGroup.add(childTelescopeRig.root);

    const zenithAxis = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(0, 1.38, 0),
        new THREE.Vector3(0, EYE_HEIGHT + DOME_RADIUS, 0),
      ]),
      new THREE.LineDashedMaterial({
        color: 0x9cb0cc,
        dashSize: 0.25,
        gapSize: 0.35,
        transparent: true,
        opacity: 0.18,
        depthWrite: false,
      })
    );
    zenithAxis.computeLineDistances();
    obsCenterGroup.add(zenithAxis);

    pulseRingMesh = new THREE.Mesh(
      new THREE.RingGeometry(0.92, 1.0, 64),
      new THREE.MeshBasicMaterial({ color: 0xc5bfb4, transparent: true, opacity: 0.24, side: THREE.DoubleSide, depthWrite: false })
    );
    pulseRingMesh.rotation.x = -Math.PI / 2;
    pulseRingMesh.position.y = 0.022;
    obsCenterGroup.add(pulseRingMesh);
    domeScene.add(obsCenterGroup);

    // 6. Real 3D Phase-Lit Moon with EXACT Topocentric Orientation (Near Side + Real Parallactic Tilt!)
    targetGroup = new THREE.Group();
    moonOrientGroup = new THREE.Group();
    targetGroup.add(moonOrientGroup);

    const moonLoader = new THREE.TextureLoader();
    // Crisp high-contrast NASA LRO WAC map with authentic dark lunar maria (same equirectangular UV as main.js!)
    const moonTex = moonLoader.load('/moon_wac_base_4k.webp');
    moonTex.colorSpace = THREE.SRGBColorSpace;
    moonTex.anisotropy = Math.min(8, domeRenderer.capabilities.getMaxAnisotropy());

    const moonMat = new THREE.MeshStandardMaterial({
      map: moonTex,
      roughness: 0.94,
      metalness: 0.0,
      emissive: new THREE.Color(0x161c28),
      emissiveIntensity: 0.22,
    });
    moonMesh = new THREE.Mesh(new THREE.SphereGeometry(0.56, 48, 36), moonMat);
    // Align Three.js SphereGeometry UV prime meridian with Lunar ME/PA +Z Near Side (identical to main.js!)
    moonMesh.rotation.y = -Math.PI / 2;
    moonOrientGroup.add(moonMesh);

    const haloTex = createSoftGlowSpriteTexture(
      'rgba(255, 253, 246, 0.65)',
      'rgba(218, 232, 252, 0.24)',
      'rgba(160, 192, 240, 0.05)'
    );
    targetHaloSprite = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: haloTex,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        opacity: 0.72,
      })
    );
    targetHaloSprite.scale.set(2.35, 2.35, 1);
    targetGroup.add(targetHaloSprite);

    targetReticleRing = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints(createCirclePoints(0.88, 64, 0)),
      new THREE.LineBasicMaterial({ color: 0xe6e8ec, transparent: true, opacity: 0.72, depthWrite: false })
    );
    targetGroup.add(targetReticleRing);
    celestialVaultGroup.add(targetGroup);

    // Real-Time Solar Phase Light illuminating the 3D Moon from the Sun's true local horizontal direction!
    moonLight = new THREE.DirectionalLight(0xfffdf6, 3.6);
    domeScene.add(moonLight);
    domeScene.add(new THREE.AmbientLight(0x88a4cc, 0.24));

    // 7. Live 3D Sun Marker on Celestial Vault
    sunMarkerGroup = new THREE.Group();
    sunMarkerGroup.add(
      new THREE.Mesh(
        new THREE.SphereGeometry(0.24, 24, 18),
        new THREE.MeshBasicMaterial({ color: 0xffe6a8 })
      )
    );
    const sunHalo = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: createSoftGlowSpriteTexture(
          'rgba(255, 242, 200, 0.88)',
          'rgba(255, 205, 128, 0.34)',
          'rgba(255, 175, 92, 0.06)'
        ),
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    sunHalo.scale.set(1.65, 1.65, 1);
    sunMarkerGroup.add(sunHalo);
    celestialVaultGroup.add(sunMarkerGroup);

    // 8. Unified Sightline Beam (100% collinear with Telescope Barrel & Altitude Wedge!),
    //    Horizontal Reference Ray (y = EYE_HEIGHT), Vertical Plumb Line, & Curved Ground Azimuth Ray
    sightlineGeom = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 5, 0)]);
    sightlineMat = new THREE.LineBasicMaterial({ color: 0xeaf2ff, transparent: true, opacity: 0.90 });
    celestialVaultGroup.add(new THREE.Line(sightlineGeom, sightlineMat));

    horizonRefRayGeom = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(),
      new THREE.Vector3(0, 0, -DOME_RADIUS),
    ]);
    celestialVaultGroup.add(
      new THREE.Line(
        horizonRefRayGeom,
        new THREE.LineBasicMaterial({ color: 0xc5bfb4, transparent: true, opacity: 0.42 })
      )
    );

    plumbGeom = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 5, 0)]);
    plumbMat = new THREE.LineDashedMaterial({
      color: 0xc5bfb4,
      dashSize: 0.24,
      gapSize: 0.20,
      transparent: true,
      opacity: 0.62,
    });
    const plumbLine = new THREE.Line(plumbGeom, plumbMat);
    plumbLine.computeLineDistances();
    plumbLine.name = 'PlumbLine';
    domeScene.add(plumbLine);

    groundRayLineMesh = new THREE.Line(
      new THREE.BufferGeometry(),
      new THREE.LineBasicMaterial({ color: 0x9ec0ea, transparent: true, opacity: 0.62 })
    );
    domeScene.add(groundRayLineMesh);

    groundFootRing = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints(createCirclePoints(0.28, 36, 0.03)),
      new THREE.LineBasicMaterial({ color: 0xc5bfb4, transparent: true, opacity: 0.78 })
    );
    domeScene.add(groundFootRing);

    // 9. Swept 3D Azimuth Sector draped smoothly over the curved grassy hillside!
    azSectorMesh = new THREE.Mesh(
      new THREE.BufferGeometry(),
      new THREE.MeshBasicMaterial({
        color: 0x7aaee8,
        transparent: true,
        opacity: 0.16,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    azSectorMesh.renderOrder = 3;
    domeScene.add(azSectorMesh);

    azArcLine = new THREE.Line(
      new THREE.BufferGeometry(),
      new THREE.LineBasicMaterial({ color: 0x9dc6f5, transparent: true, opacity: 0.88 })
    );
    domeScene.add(azArcLine);

    // 10. Swept 3D Altitude Wedge inside celestialVaultGroup (origin = EXACT telescope pivot O_EYE!)
    altWedgeMat = new THREE.MeshBasicMaterial({
      color: 0xd8cfc0,
      transparent: true,
      opacity: 0.16,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    altWedgeMesh = new THREE.Mesh(new THREE.BufferGeometry(), altWedgeMat);
    altWedgeMesh.renderOrder = 4;
    celestialVaultGroup.add(altWedgeMesh);

    altArcMat = new THREE.LineBasicMaterial({ color: 0xe6decb, transparent: true, opacity: 0.92 });
    altArcLine = new THREE.Line(new THREE.BufferGeometry(), altArcMat);
    celestialVaultGroup.add(altArcLine);

    // 11. 24-Hour Curved Sky Trajectory Arc inside celestialVaultGroup
    trackAboveLine = new THREE.Line(
      new THREE.BufferGeometry(),
      new THREE.LineBasicMaterial({ color: 0xe2ecfc, transparent: true, opacity: 0.78 })
    );
    celestialVaultGroup.add(trackAboveLine);

    trackBelowLine = new THREE.Line(
      new THREE.BufferGeometry(),
      new THREE.LineDashedMaterial({
        color: 0xc29356,
        dashSize: 0.28,
        gapSize: 0.26,
        transparent: true,
        opacity: 0.34,
      })
    );
    celestialVaultGroup.add(trackBelowLine);

    const makeEventDot = (hex) => {
      const m = new THREE.Mesh(
        new THREE.SphereGeometry(0.14, 16, 12),
        new THREE.MeshBasicMaterial({ color: hex })
      );
      m.visible = false;
      celestialVaultGroup.add(m);
      return m;
    };
    riseMarkerMesh = makeEventDot(0x7ee0a8);
    transitMarkerMesh = makeEventDot(0xf0e6d2);
    setMarkerMesh = makeEventDot(0xe59c72);

    // 12. Projected HiDPI DOM Labels
    makeLabel('north', 'dome-lbl-cardinal dome-lbl-north');
    makeLabel('east', 'dome-lbl-cardinal');
    makeLabel('south', 'dome-lbl-cardinal');
    makeLabel('west', 'dome-lbl-cardinal');
    makeLabel('ne', 'dome-lbl-inter');
    makeLabel('se', 'dome-lbl-inter');
    makeLabel('sw', 'dome-lbl-inter');
    makeLabel('nw', 'dome-lbl-inter');
    makeLabel('zenith', 'dome-lbl-deg', '90° Z');
    makeLabel('alt30', 'dome-lbl-deg', '30°');
    makeLabel('alt60', 'dome-lbl-deg', '60°');
    makeLabel('observer', 'dome-lbl-observer');
    makeLabel('target', 'dome-lbl-target');
    makeLabel('azAngle', 'dome-lbl-angle dome-lbl-az');
    makeLabel('altAngle', 'dome-lbl-angle dome-lbl-alt');
    makeLabel('sun', 'dome-lbl-sun');
    makeLabel('rise', 'dome-lbl-event dome-lbl-rise');
    makeLabel('transit', 'dome-lbl-event dome-lbl-transit');
    makeLabel('set', 'dome-lbl-event dome-lbl-set');

    labels.north.worldPos.set(0, rimY + 0.28, -(DOME_RADIUS + 1.18));
    labels.east.worldPos.set(DOME_RADIUS + 1.18, rimY + 0.28, 0);
    labels.south.worldPos.set(0, rimY + 0.28, DOME_RADIUS + 1.18);
    labels.west.worldPos.set(-(DOME_RADIUS + 1.18), rimY + 0.28, 0);
    const rInter = (DOME_RADIUS + 1.05) * Math.SQRT1_2;
    labels.ne.worldPos.set(rInter, rimY + 0.20, -rInter);
    labels.se.worldPos.set(rInter, rimY + 0.20, rInter);
    labels.sw.worldPos.set(-rInter, rimY + 0.20, rInter);
    labels.nw.worldPos.set(-rInter, rimY + 0.20, -rInter);
    labels.zenith.worldPos.set(0, EYE_HEIGHT + DOME_RADIUS + 0.55, 0);
    azAltToDomeVec(0, 30, DOME_RADIUS + 0.28, labels.alt30.worldPos);
    labels.alt30.worldPos.y += EYE_HEIGHT;
    azAltToDomeVec(0, 60, DOME_RADIUS + 0.28, labels.alt60.worldPos);
    labels.alt60.worldPos.y += EYE_HEIGHT;
    labels.observer.worldPos.set(0, -0.45, 0);
    labels.observer.el.addEventListener('click', (e) => {
      e.stopPropagation();
      flyToPreset('center');
    });

    refreshLabelTexts();
  }

  function applyControlsForPreset(presetName) {
    if (!domeControls) return;
    if (presetName === 'center') {
      domeControls.minDistance = 0.04;
      domeControls.maxDistance = 0.04;
      domeControls.minPolarAngle = Math.PI * 0.24;
      domeControls.maxPolarAngle = Math.PI * 0.985;
      domeControls.enableZoom = false;
      domeControls.rotateSpeed = -0.55;
    } else {
      domeControls.minDistance = 4.2;
      domeControls.maxDistance = 34.0;
      domeControls.minPolarAngle = 0.04;
      domeControls.maxPolarAngle = Math.PI * 0.64;
      domeControls.enableZoom = true;
      domeControls.rotateSpeed = 0.92;
    }
  }

  function refreshHintRail() {
    if (!hintRailEl) return;
    const lang = getLang();
    if (activePreset === 'center') {
      hintRailEl.textContent =
        lang === 'tr'
          ? 'Sürükle: 360° Etrafa Bak · Tekerlek: Görüş Açısı · Çift Tık: Hedefe Odaklan · ESC: Okülere Dön'
          : 'Drag: Look 360° Around · Wheel: Zoom FOV · Double-Click: Face Target · ESC: Return to Eyepiece';
    } else {
      hintRailEl.textContent =
        lang === 'tr'
          ? 'Sürükle: Kubbeyi Döndür · Tekerlek: Yakınlaş · Çift Tık: Açıyı Sıfırla · ESC: Okülere Dön'
          : 'Drag: Orbit Dome · Wheel: Zoom · Double-Click: Reset Angle · ESC: Return to Eyepiece';
    }
  }

  function refreshLabelTexts() {
    if (!initialized) return;
    const lang = getLang();
    if (labels.north) labels.north.el.textContent = lang === 'tr' ? 'K · 0°' : 'N · 0°';
    if (labels.east) labels.east.el.textContent = lang === 'tr' ? 'D · 90°' : 'E · 90°';
    if (labels.south) labels.south.el.textContent = lang === 'tr' ? 'G · 180°' : 'S · 180°';
    if (labels.west) labels.west.el.textContent = lang === 'tr' ? 'B · 270°' : 'W · 270°';
    if (labels.ne) labels.ne.el.textContent = lang === 'tr' ? 'KD' : 'NE';
    if (labels.se) labels.se.el.textContent = lang === 'tr' ? 'GD' : 'SE';
    if (labels.sw) labels.sw.el.textContent = lang === 'tr' ? 'GB' : 'SW';
    if (labels.nw) labels.nw.el.textContent = lang === 'tr' ? 'KB' : 'NW';
    if (labels.observer) {
      labels.observer.el.textContent = lang === 'tr' ? 'BİZ · MERKEZDEN BAK' : 'YOU · CENTER VIEW';
      labels.observer.el.title = lang === 'tr' ? 'Merkezden Bak' : 'Look from Center';
    }
    if (labels.sun) labels.sun.el.textContent = lang === 'tr' ? 'Güneş' : 'Sun';
    refreshHintRail();
  }

  /**
   * Builds the translucent Azimuth Sector & Ground Azimuth Ray draped smoothly
   * over the curved grassy hilltop surface `getGroundY(x, z) + 0.045`.
   */
  function rebuildAzimuthGeometry(azDeg) {
    const normAz = ((azDeg % 360) + 360) % 360;
    const azRad = normAz * DEG2RAD;
    const rSector = 5.4;
    const angSteps = Math.max(10, Math.ceil(normAz / 3));
    const radSteps = 10;

    const verts = [];
    for (let ir = 0; ir < radSteps; ir++) {
      const r0 = 0.80 + (ir / radSteps) * (rSector - 0.80);
      const r1 = 0.80 + ((ir + 1) / radSteps) * (rSector - 0.80);
      for (let ia = 0; ia < angSteps; ia++) {
        const a0 = (ia / angSteps) * azRad;
        const a1 = ((ia + 1) / angSteps) * azRad;
        const x00 = Math.sin(a0) * r0, z00 = -Math.cos(a0) * r0;
        const x10 = Math.sin(a0) * r1, z10 = -Math.cos(a0) * r1;
        const x01 = Math.sin(a1) * r0, z01 = -Math.cos(a1) * r0;
        const x11 = Math.sin(a1) * r1, z11 = -Math.cos(a1) * r1;
        const y00 = getGroundY(x00, z00) + 0.045;
        const y10 = getGroundY(x10, z10) + 0.045;
        const y01 = getGroundY(x01, z01) + 0.045;
        const y11 = getGroundY(x11, z11) + 0.045;
        verts.push(x00, y00, z00, x10, y10, z10, x11, y11, z11);
        verts.push(x00, y00, z00, x11, y11, z11, x01, y01, z01);
      }
    }

    azSectorMesh.geometry.dispose();
    const sGeom = new THREE.BufferGeometry();
    sGeom.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
    azSectorMesh.geometry = sGeom;

    const arcPts = [];
    for (let i = 0; i <= angSteps; i++) {
      const a = (i / angSteps) * azRad;
      const x = Math.sin(a) * rSector;
      const z = -Math.cos(a) * rSector;
      arcPts.push(new THREE.Vector3(x, getGroundY(x, z) + 0.055, z));
    }
    azArcLine.geometry.dispose();
    azArcLine.geometry = new THREE.BufferGeometry().setFromPoints(arcPts);

    // Ground azimuth line hugging the curved meadow from center out to the compass rim
    if (groundRayLineMesh) {
      const groundRayPts = [];
      const raySegs = 28;
      for (let i = 0; i <= raySegs; i++) {
        const r = 0.80 + (i / raySegs) * (DOME_RADIUS - 0.80);
        const x = Math.sin(azRad) * r;
        const z = -Math.cos(azRad) * r;
        groundRayPts.push(new THREE.Vector3(x, getGroundY(x, z) + 0.055, z));
      }
      groundRayLineMesh.geometry.dispose();
      groundRayLineMesh.geometry = new THREE.BufferGeometry().setFromPoints(groundRayPts);
    }

    if (labels.azAngle) {
      const midA = azRad * 0.5;
      const rLbl = normAz < 18 ? rSector + 0.9 : rSector * 0.72;
      const lx = Math.sin(midA) * rLbl;
      const lz = -Math.cos(midA) * rLbl;
      labels.azAngle.worldPos.set(lx, getGroundY(lx, lz) + 0.30, lz);
    }
  }

  /**
   * Builds the vertical Altitude Elevation Wedge & Curved Arc INSIDE `celestialVaultGroup`
   * (origin = EXACT telescope pivot (0, EYE_HEIGHT, 0)), so its upper edge is 100% collinear
   * with BOTH the Telescope Optical Tube and the White Sightline Beam!
   */
  function rebuildAltitudeGeometry(azDeg, altDeg) {
    const azRad = azDeg * DEG2RAD;
    const altRad = altDeg * DEG2RAD;
    const sinAz = Math.sin(azRad);
    const cosAz = Math.cos(azRad);

    const rWedge = 6.2;
    const absAlt = Math.abs(altDeg);
    const steps = Math.max(6, Math.ceil(absAlt / 2.5));
    const verts = [];
    const arcPts = [];

    for (let i = 0; i <= steps; i++) {
      const a = (i / steps) * altRad;
      const cA = Math.cos(a);
      const sA = Math.sin(a);
      const x = rWedge * cA * sinAz;
      const y = rWedge * sA;
      const z = -rWedge * cA * cosAz;
      arcPts.push(new THREE.Vector3(x, y, z));
      if (i < steps) {
        const aNext = ((i + 1) / steps) * altRad;
        const cN = Math.cos(aNext);
        const sN = Math.sin(aNext);
        verts.push(
          0, 0, 0,
          x, y, z,
          rWedge * cN * sinAz, rWedge * sN, -rWedge * cN * cosAz
        );
      }
    }

    altWedgeMesh.geometry.dispose();
    const wGeom = new THREE.BufferGeometry();
    wGeom.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
    altWedgeMesh.geometry = wGeom;

    altArcLine.geometry.dispose();
    altArcLine.geometry = new THREE.BufferGeometry().setFromPoints(arcPts);

    // Update horizontal eye-level base ray of the Altitude Wedge
    const hrArr = horizonRefRayGeom.attributes.position.array;
    hrArr[0] = 0; hrArr[1] = 0; hrArr[2] = 0;
    hrArr[3] = sinAz * rWedge; hrArr[4] = 0; hrArr[5] = -cosAz * rWedge;
    horizonRefRayGeom.attributes.position.needsUpdate = true;

    const isBelow = altDeg < 0;
    altWedgeMat.color.setHex(isBelow ? 0xd89652 : 0xd8cfc0);
    altWedgeMat.opacity = isBelow ? 0.16 : 0.16;
    altArcMat.color.setHex(isBelow ? 0xe5a45c : 0xece3d0);
    sightlineMat.color.setHex(isBelow ? 0xe5a45c : 0xeaf2ff);

    if (labels.altAngle) {
      const midAlt = altRad * 0.5;
      const rLbl = rWedge + 0.72;
      labels.altAngle.worldPos.set(
        rLbl * Math.cos(midAlt) * sinAz,
        EYE_HEIGHT + rLbl * Math.sin(midAlt) + (absAlt < 8 ? (isBelow ? -0.45 : 0.45) : 0),
        -rLbl * Math.cos(midAlt) * cosAz
      );
      labels.altAngle.el.classList.toggle('below', isBelow);
    }
  }

  function rebuildTrackGeometry(track) {
    if (!track || !track.points || track.points.length < 2) return;

    const abovePts = [];
    const belowPts = [];
    const rTrack = DOME_RADIUS + 0.04;

    const aboveSegs = [];
    const belowSegs = [];
    let curAbove = [];
    let curBelow = [];

    for (let i = 0; i < track.points.length; i++) {
      const pt = track.points[i];
      const v = azAltToDomeVec(pt.azDeg, pt.altDeg, rTrack);
      if (pt.altDeg >= -0.2) {
        if (curBelow.length >= 2) belowSegs.push(curBelow);
        curBelow = [];
        curAbove.push(v);
      } else {
        if (curAbove.length >= 2) aboveSegs.push(curAbove);
        curAbove = [];
        curBelow.push(v);
      }
    }
    if (curAbove.length >= 2) aboveSegs.push(curAbove);
    if (curBelow.length >= 2) belowSegs.push(curBelow);

    const primaryAbove = aboveSegs.sort((a, b) => b.length - a.length)[0] || [];
    for (let i = 0; i < primaryAbove.length; i++) abovePts.push(primaryAbove[i]);

    const primaryBelow = belowSegs.sort((a, b) => b.length - a.length)[0] || [];
    for (let i = 0; i < primaryBelow.length; i++) belowPts.push(primaryBelow[i]);

    trackAboveLine.geometry.dispose();
    trackAboveLine.geometry = new THREE.BufferGeometry().setFromPoints(abovePts);
    trackAboveLine.visible = abovePts.length >= 2;

    trackBelowLine.geometry.dispose();
    trackBelowLine.geometry = new THREE.BufferGeometry().setFromPoints(belowPts);
    if (belowPts.length >= 2) {
      trackBelowLine.computeLineDistances();
      trackBelowLine.visible = true;
    } else {
      trackBelowLine.visible = false;
    }

    const lang = getLang();
    if (track.riseEvent) {
      azAltToDomeVec(track.riseEvent.azDeg, 0.5, DOME_RADIUS + 0.08, riseMarkerMesh.position);
      riseMarkerMesh.visible = true;
      if (labels.rise) {
        labels.rise.worldPos.copy(riseMarkerMesh.position).add(new THREE.Vector3(0, EYE_HEIGHT + 0.52, 0));
        labels.rise.el.textContent = `${lang === 'tr' ? 'DOĞUŞ' : 'RISE'} ${formatLocalHHMM(track.riseEvent.date)}`;
        labels.rise.visible = true;
      }
    } else {
      riseMarkerMesh.visible = false;
      if (labels.rise) labels.rise.visible = false;
    }

    if (track.transitEvent && track.transitEvent.altDeg > 1) {
      azAltToDomeVec(track.transitEvent.azDeg, track.transitEvent.altDeg, DOME_RADIUS + 0.08, transitMarkerMesh.position);
      transitMarkerMesh.visible = true;
      if (labels.transit) {
        labels.transit.worldPos.copy(transitMarkerMesh.position).add(new THREE.Vector3(0, EYE_HEIGHT + 0.55, 0));
        labels.transit.el.textContent = `${lang === 'tr' ? 'TEPE' : 'PEAK'} ${formatLocalHHMM(track.transitEvent.date)} · ${track.transitEvent.altDeg.toFixed(0)}°`;
        labels.transit.visible = true;
      }
    } else {
      transitMarkerMesh.visible = false;
      if (labels.transit) labels.transit.visible = false;
    }

    if (track.setEvent) {
      azAltToDomeVec(track.setEvent.azDeg, 0.5, DOME_RADIUS + 0.08, setMarkerMesh.position);
      setMarkerMesh.visible = true;
      if (labels.set) {
        labels.set.worldPos.copy(setMarkerMesh.position).add(new THREE.Vector3(0, EYE_HEIGHT + 0.52, 0));
        labels.set.el.textContent = `${lang === 'tr' ? 'BATIŞ' : 'SET'} ${formatLocalHHMM(track.setEvent.date)}`;
        labels.set.visible = true;
      }
    } else {
      setMarkerMesh.visible = false;
      if (labels.set) labels.set.visible = false;
    }
  }

  let groundRayLineMesh = null;

  function flyToPreset(presetName, instant = false) {
    if (!initialized || !domeCamera || !domeControls) return;
    activePreset = presetName;
    presetBtns.forEach((b) => b.classList.toggle('active', b.dataset.preset === presetName));
    refreshHintRail();

    const azDeg = lastFrameState?.telemetry ? lastFrameState.telemetry.azimuthDeg : 150;
    const altDeg = lastFrameState?.telemetry ? lastFrameState.telemetry.altitudeDeg : 35;

    const toPos = new THREE.Vector3();
    const toTarget = new THREE.Vector3(0, 2.5, 0);
    let toFov = EXTERIOR_FOV;

    if (presetName === 'center') {
      const lookAlt = THREE.MathUtils.clamp(altDeg, -36, 84);
      azAltToDomeVec(azDeg, lookAlt, 1.0, _tmpLook);
      toTarget.copy(CENTER_EYE);
      toPos.copy(CENTER_EYE).addScaledVector(_tmpLook, -0.04);
      targetCenterFov = CENTER_DEFAULT_FOV;
      toFov = CENTER_DEFAULT_FOV;
    } else if (presetName === 'top') {
      toPos.set(0, 25.5, 0.8);
      toTarget.set(0, 0.4, 0);
    } else if (presetName === 'horizon') {
      const sideAz = (azDeg - 78) * DEG2RAD;
      const dist = 20.5;
      toPos.set(Math.sin(sideAz) * dist, altDeg < 0 ? 2.2 : 4.6, -Math.cos(sideAz) * dist);
      toTarget.set(0, altDeg < 0 ? 1.0 : 3.2, 0);
    } else {
      const camAz = (azDeg - 58) * DEG2RAD;
      const dist = 21.8;
      const elevY = altDeg < -6 ? 7.6 : 11.4;
      toPos.set(Math.sin(camAz) * dist, elevY, -Math.cos(camAz) * dist);
      toTarget.set(0, altDeg < -6 ? 1.2 : 2.6, 0);
    }

    if (instant) {
      _camAnim.active = false;
      applyControlsForPreset(presetName);
      domeCamera.position.copy(toPos);
      domeControls.target.copy(toTarget);
      domeCamera.fov = toFov;
      domeCamera.updateProjectionMatrix();
      domeControls.update();
      return;
    }

    domeControls.minDistance = 0.02;
    domeControls.maxDistance = 42.0;
    domeControls.minPolarAngle = 0.02;
    domeControls.maxPolarAngle = Math.PI * 0.99;

    _camAnim.active = true;
    _camAnim.startMs = performance.now();
    _camAnim.durMs = presetName === 'center' ? 760 : 640;
    _camAnim.fromPos.copy(domeCamera.position);
    _camAnim.toPos.copy(toPos);
    _camAnim.fromTarget.copy(domeControls.target);
    _camAnim.toTarget.copy(toTarget);
    _camAnim.fromFov = domeCamera.fov;
    _camAnim.toFov = toFov;
    _camAnim.endPreset = presetName;
  }

  function projectLabels(w, h) {
    if (!domeCamera) return;
    for (const key in labels) {
      const entry = labels[key];
      if (!entry.visible) {
        entry.el.style.opacity = '0';
        continue;
      }
      _projV.copy(entry.worldPos).project(domeCamera);
      if (_projV.z > 1.0 || _projV.z < -1.0) {
        entry.el.style.opacity = '0';
        continue;
      }
      const x = (_projV.x * 0.5 + 0.5) * w;
      const y = (-_projV.y * 0.5 + 0.5) * h;
      if (x < -80 || x > w + 80 || y < -40 || y > h + 40) {
        entry.el.style.opacity = '0';
        continue;
      }
      entry.el.style.opacity = '1';
      entry.el.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) translate(-50%, -50%)`;
    }
  }

  function syncHudReadouts(frameState, simDate) {
    const topo = frameState.telemetry;
    const spec = frameState.targetSpec;
    const lang = getLang();

    if (targetTitleEl && spec) {
      targetTitleEl.textContent = lang === 'tr' ? spec.nameTr : spec.nameEn;
    }
    if (targetMetaEl && spec) {
      const typeLabel = lang === 'tr' ? spec.typeTr : spec.typeEn;
      const phaseTxt =
        frameState.targetId === 'moon' && topo.phaseKey && getPhaseName
          ? ` · ${getPhaseName(topo.phaseKey)} (${(topo.illumination * 100).toFixed(0)}%)`
          : '';
      targetMetaEl.textContent = `${typeLabel}${phaseTxt}`;
    }
    if (observerLocEl) {
      const ns = lang === 'tr' ? (topo.latDeg >= 0 ? 'K' : 'G') : (topo.latDeg >= 0 ? 'N' : 'S');
      const ew = lang === 'tr' ? (topo.lonDeg >= 0 ? 'D' : 'B') : (topo.lonDeg >= 0 ? 'E' : 'W');
      const coords = `${Math.abs(topo.latDeg).toFixed(2)}°${ns} · ${Math.abs(topo.lonDeg).toFixed(2)}°${ew}`;
      const obsName =
        frameState.siteId === 'gps' && frameState.hasGpsFix
          ? (lang === 'tr' ? 'GPS Konumum' : 'My GPS Location')
          : frameState.observerName;
      observerLocEl.textContent = obsName ? `${obsName} (${coords})` : coords;
    }
    if (simTimeEl && simDate) {
      simTimeEl.textContent = simDate.toLocaleString(lang === 'tr' ? 'tr-TR' : 'en-US', {
        year: 'numeric',
        month: 'short',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
    }
    if (statusPillEl) {
      const above = topo.isAboveHorizon;
      statusPillEl.classList.toggle('above', above);
      statusPillEl.classList.toggle('below', !above);
      statusPillEl.textContent = above
        ? (lang === 'tr' ? 'UFUK ÜSTÜNDE · GÖRÜNÜR' : 'ABOVE HORIZON · VISIBLE')
        : (lang === 'tr' ? 'UFUK ALTINDA' : 'BELOW HORIZON');
    }

    const dir = formatCardinal(topo.azimuthDeg, lang);
    if (azValEl) azValEl.textContent = `${topo.azimuthDeg.toFixed(1)}° ${dir}`;
    if (altValEl) {
      const sign = topo.altitudeDeg >= 0 ? '+' : '';
      altValEl.textContent = `${sign}${topo.altitudeDeg.toFixed(1)}°`;
    }
    if (airmassValEl) {
      airmassValEl.textContent = topo.isAboveHorizon ? `${topo.airmass.toFixed(2)}×` : '—';
    }
    if (sunAltValEl) {
      const sAlt = Number.isFinite(topo.sunAltitudeDeg) ? topo.sunAltitudeDeg : 0;
      const sign = sAlt >= 0 ? '+' : '';
      sunAltValEl.textContent = `${sign}${sAlt.toFixed(1)}°`;
    }
    if (riseValEl) {
      riseValEl.textContent = cachedTrack?.riseEvent
        ? `${formatLocalHHMM(cachedTrack.riseEvent.date)} · ${cachedTrack.riseEvent.azDeg.toFixed(0)}°`
        : '—';
    }
    if (transitValEl) {
      transitValEl.textContent = cachedTrack?.transitEvent
        ? `${formatLocalHHMM(cachedTrack.transitEvent.date)} · +${cachedTrack.transitEvent.altDeg.toFixed(0)}°`
        : '—';
    }
    if (setValEl) {
      setValEl.textContent = cachedTrack?.setEvent
        ? `${formatLocalHHMM(cachedTrack.setEvent.date)} · ${cachedTrack.setEvent.azDeg.toFixed(0)}°`
        : '—';
    }
  }

  function update(frameState, simDate, nowMs) {
    if (!frameState || !frameState.telemetry) return;
    lastFrameState = frameState;
    lastSimDate = simDate || new Date();

    if (!isOpen || !initialized) return;

    const topo = frameState.telemetry;
    const lang = getLang();

    const timeBucket = Math.floor(lastSimDate.getTime() / (5 * 60 * 1000));
    const trackKey = `${frameState.targetId}|${topo.latDeg.toFixed(2)}|${topo.lonDeg.toFixed(2)}|${timeBucket}|${lang}`;
    if (trackKey !== lastTrackKey) {
      lastTrackKey = trackKey;
      cachedTrack = computeDiurnalSkyTrack(
        frameState.targetId,
        lastSimDate,
        topo.latDeg,
        topo.lonDeg,
        topo.elevMeters || 0,
        issTracker
      );
      rebuildTrackGeometry(cachedTrack);
    }

    // 1. Update Sun horizontal vector & sky/terrain illumination
    const sunAz = cachedTrack ? cachedTrack.sunAzDeg : 180;
    const sunAlt = Number.isFinite(topo.sunAltitudeDeg) ? topo.sunAltitudeDeg : -20;
    azAltToDomeVec(sunAz, sunAlt, 1.0, _sunVec);
    domeShellMat.uniforms.uSunDir.value.copy(_sunVec);
    domeShellMat.uniforms.uSunAltDeg.value = sunAlt;

    const showSun = sunAlt > -18;
    sunMarkerGroup.visible = showSun;
    if (showSun) {
      azAltToDomeVec(sunAz, sunAlt, DOME_RADIUS + 0.06, sunMarkerGroup.position);
      sunMarkerGroup.scale.setScalar(sunAlt >= 0 ? 1.0 : 0.72);
      if (labels.sun) {
        labels.sun.worldPos.copy(sunMarkerGroup.position).add(new THREE.Vector3(0, EYE_HEIGHT + 0.56, 0));
        labels.sun.visible = true;
      }
    } else if (labels.sun) {
      labels.sun.visible = false;
    }

    // 2. Position real 3D Moon / Target on the curved hemisphere surface + EXACT astronomical orientation!
    azAltToDomeVec(topo.azimuthDeg, topo.altitudeDeg, DOME_RADIUS, _tmpPos);
    targetGroup.position.copy(_tmpPos);
    _tmpNorm.copy(_tmpPos).normalize();
    _moonDirUnit.copy(_tmpNorm);
    targetReticleRing.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), _tmpNorm);

    const isMoon = frameState.targetId === 'moon';
    if (isMoon && topo.eastTangentScene && topo.zenithScene && topo.northTangentScene) {
      // Exact orthonormal change-of-basis: Lunar ME/PA Scene Frame -> Local Horizontal ENU Dome Frame!
      // Guarantees the Moon displays its EXACT real Near Side, libration, and parallactic rotation angle!
      _southVec.copy(topo.northTangentScene).negate();
      _basisMat.makeBasis(topo.eastTangentScene, topo.zenithScene, _southVec);
      _basisMat.transpose();
      moonOrientGroup.quaternion.setFromRotationMatrix(_basisMat);

      // Transform the real live Sun vector from Lunar Scene Frame into exact Dome coordinates
      if (frameState.ephemeris && frameState.ephemeris.sunDirScene) {
        const exactSunDome = frameState.ephemeris.sunDirScene.clone().applyMatrix4(_basisMat).normalize();
        moonLight.position.copy(exactSunDome).multiplyScalar(32);
      } else {
        moonLight.position.copy(_sunVec).multiplyScalar(32);
      }
    } else {
      moonLight.position.copy(_sunVec).multiplyScalar(32);
      moonOrientGroup.quaternion.identity();
    }

    // Update realistic grassy earth terrain lighting (real moonlight + sunlight!)
    if (terrainMat) {
      terrainMat.uniforms.uSunDir.value.copy(_sunVec);
      terrainMat.uniforms.uSunAltDeg.value = sunAlt;
      terrainMat.uniforms.uMoonDir.value.copy(_moonDirUnit);
      terrainMat.uniforms.uMoonIllum.value = Number.isFinite(topo.illumination) ? topo.illumination : 0.85;
      terrainMat.uniforms.uSubHorizonActive.value = topo.isAboveHorizon ? 0.0 : 1.0;
    }
    if (grassMat) {
      const dayFactor = THREE.MathUtils.smoothstep(sunAlt, -5, 14);
      grassMat.color.setRGB(
        THREE.MathUtils.lerp(0.14, 0.28, dayFactor),
        THREE.MathUtils.lerp(0.22, 0.42, dayFactor),
        THREE.MathUtils.lerp(0.13, 0.18, dayFactor)
      );
    }

    const targetTint =
      isMoon ? 0xffffff :
      frameState.targetId === 'mars' ? 0xe08d6b :
      frameState.targetId === 'jupiter' ? 0xe6cfa8 :
      frameState.targetId === 'saturn' ? 0xecdcb6 :
      frameState.targetId === 'venus' ? 0xfff5dc :
      frameState.targetId === 'uranus' ? 0x9ce2ea :
      frameState.targetId === 'neptune' ? 0x6ea0f5 :
      frameState.targetId === 'iss' ? 0xb5e8ff : 0xd8d6d0;
    moonMesh.material.color.setHex(targetTint);
    moonMesh.scale.setScalar(isMoon ? 1.0 : 0.72);
    targetHaloSprite.material.opacity = topo.isAboveHorizon ? 0.72 : 0.36;

    const isBelow = !topo.isAboveHorizon;
    subHorizonGroup.visible = isBelow;

    // 3. Update Child + Telescope live pose & 100% COLLINEAR Sightline + Altitude Wedge!
    if (childTelescopeRig) {
      childTelescopeRig.updatePose(topo.azimuthDeg, topo.altitudeDeg);
    }

    // Sightline inside celestialVaultGroup: (0,0,0) [= world O_EYE] -> _tmpPos [= Moon center]
    // 100.0% collinear with Telescope Barrel AND top edge of Altitude Wedge!
    const sightArr = sightlineGeom.attributes.position.array;
    sightArr[0] = 0; sightArr[1] = 0; sightArr[2] = 0;
    sightArr[3] = _tmpPos.x; sightArr[4] = _tmpPos.y; sightArr[5] = _tmpPos.z;
    sightlineGeom.attributes.position.needsUpdate = true;

    // Vertical plumb line in world space from Moon down to curved grassy earth surface!
    _tmpWorldPos.set(_tmpPos.x, EYE_HEIGHT + _tmpPos.y, _tmpPos.z);
    const groundFootY = getGroundY(_tmpPos.x, _tmpPos.z);
    const plumbArr = plumbGeom.attributes.position.array;
    plumbArr[0] = _tmpPos.x; plumbArr[1] = groundFootY + 0.03; plumbArr[2] = _tmpPos.z;
    plumbArr[3] = _tmpWorldPos.x; plumbArr[4] = _tmpWorldPos.y; plumbArr[5] = _tmpWorldPos.z;
    plumbGeom.attributes.position.needsUpdate = true;
    const plumbObj = domeScene.getObjectByName('PlumbLine');
    if (plumbObj) plumbObj.computeLineDistances();

    groundFootRing.position.set(_tmpPos.x, groundFootY + 0.03, _tmpPos.z);

    if (
      !Number.isFinite(lastBuiltAz) ||
      Math.abs(topo.azimuthDeg - lastBuiltAz) > 0.015 ||
      Math.abs(topo.altitudeDeg - lastBuiltAlt) > 0.015
    ) {
      lastBuiltAz = topo.azimuthDeg;
      lastBuiltAlt = topo.altitudeDeg;
      rebuildAzimuthGeometry(topo.azimuthDeg);
      rebuildAltitudeGeometry(topo.azimuthDeg, topo.altitudeDeg);
    }

    // 4. Floating 3D target & angle labels (offset cleanly ABOVE the Moon in camera-up space so it never covers craters!)
    if (labels.target && frameState.targetSpec) {
      const tName = lang === 'tr' ? frameState.targetSpec.nameTr : frameState.targetSpec.nameEn;
      _tmpLook.set(0, 1, 0).applyQuaternion(domeCamera.quaternion);
      labels.target.worldPos.copy(_tmpWorldPos).addScaledVector(_tmpLook, 1.08);
      labels.target.el.textContent = `${tName.toUpperCase()} · ${topo.altitudeDeg >= 0 ? '+' : ''}${topo.altitudeDeg.toFixed(1)}°`;
      labels.target.el.classList.toggle('below', isBelow);
    }
    if (labels.azAngle) {
      labels.azAngle.el.textContent = `AZ ${topo.azimuthDeg.toFixed(1)}° ${formatCardinal(topo.azimuthDeg, lang)}`;
    }
    if (labels.altAngle) {
      labels.altAngle.el.textContent = `ALT ${topo.altitudeDeg >= 0 ? '+' : ''}${topo.altitudeDeg.toFixed(1)}°`;
    }

    // 5. Animate subtle ground radar pulse around Observer
    if (pulseRingMesh) {
      const p = (nowMs * 0.00042) % 1;
      const sc = 0.72 + p * 2.0;
      pulseRingMesh.scale.setScalar(sc);
      pulseRingMesh.material.opacity = (1 - p) * (1 - p) * 0.24;
    }

    // 6. Smooth preset camera transition + Center-View FOV & figure visibility management
    if (_camAnim.active) {
      const rawT = THREE.MathUtils.clamp((nowMs - _camAnim.startMs) / _camAnim.durMs, 0, 1);
      const ease = 1 - Math.pow(1 - rawT, 3);
      domeCamera.position.lerpVectors(_camAnim.fromPos, _camAnim.toPos, ease);
      domeControls.target.lerpVectors(_camAnim.fromTarget, _camAnim.toTarget, ease);
      const nextFov = THREE.MathUtils.lerp(_camAnim.fromFov, _camAnim.toFov, ease);
      if (Math.abs(domeCamera.fov - nextFov) > 0.01) {
        domeCamera.fov = nextFov;
        domeCamera.updateProjectionMatrix();
      }
      if (rawT >= 1) {
        _camAnim.active = false;
        applyControlsForPreset(_camAnim.endPreset);
      }
    } else if (activePreset === 'center' && Math.abs(domeCamera.fov - targetCenterFov) > 0.02) {
      domeCamera.fov += (targetCenterFov - domeCamera.fov) * 0.18;
      domeCamera.updateProjectionMatrix();
    }

    const distFromCenter = domeCamera.position.distanceTo(CENTER_EYE);
    const isInsideCenter = distFromCenter < 3.4;
    if (obsCenterGroup) {
      obsCenterGroup.visible = !isInsideCenter;
    }
    if (labels.observer) {
      labels.observer.visible = !isInsideCenter;
    }
    if (sightlineMat) {
      sightlineMat.opacity = isInsideCenter ? 0.26 : 0.90;
    }
    if (azSectorMesh && azSectorMesh.material) {
      azSectorMesh.material.opacity = isInsideCenter ? 0.09 : 0.16;
    }
    if (altWedgeMat) {
      altWedgeMat.opacity = isInsideCenter ? 0.08 : 0.16;
    }

    domeControls.update();
    domeRenderer.render(domeScene, domeCamera);

    const w = canvasWrapEl.clientWidth || window.innerWidth;
    const h = canvasWrapEl.clientHeight || window.innerHeight;
    projectLabels(w, h);

    if (nowMs - lastHudSyncMs > 120) {
      lastHudSyncMs = nowMs;
      syncHudReadouts(frameState, lastSimDate);
    }
  }

  function resize() {
    if (!initialized || !domeRenderer || !domeCamera || !canvasWrapEl) return;
    const w = Math.max(300, canvasWrapEl.clientWidth || window.innerWidth);
    const h = Math.max(240, canvasWrapEl.clientHeight || window.innerHeight);
    domeCamera.aspect = w / h;
    domeCamera.updateProjectionMatrix();
    domeRenderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    domeRenderer.setSize(w, h, false);
  }

  function open() {
    if (isOpen || !overlayEl) return;
    isOpen = true;
    init3DScene();
    overlayEl.classList.add('open');
    overlayEl.setAttribute('aria-hidden', 'false');
    document.body.classList.add('sky-dome-open');
    resize();
    lastTrackKey = '';
    lastBuiltAz = NaN;
    lastBuiltAlt = NaN;
    lastHudSyncMs = 0;
    flyToPreset('3d', true);
    if (lastFrameState) {
      update(lastFrameState, lastSimDate || new Date(), performance.now());
    }
    if (onVisibilityChange) onVisibilityChange(true);
  }

  function close() {
    if (!isOpen || !overlayEl) return;
    isOpen = false;
    overlayEl.classList.remove('open');
    overlayEl.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('sky-dome-open');
    if (onVisibilityChange) onVisibilityChange(false);
  }

  function toggle() {
    if (isOpen) close();
    else open();
  }

  function refreshLang() {
    refreshLabelTexts();
    lastTrackKey = '';
    lastHudSyncMs = 0;
    if (isOpen && lastFrameState) {
      syncHudReadouts(lastFrameState, lastSimDate || new Date());
    }
  }

  closeBtn?.addEventListener('click', close);
  timeBtn?.addEventListener('click', () => {
    if (onOpenTimeConsole) onOpenTimeConsole();
  });
  presetBtns.forEach((btn) => {
    btn.addEventListener('click', () => flyToPreset(btn.dataset.preset || '3d'));
  });

  window.addEventListener('keydown', (e) => {
    if (!isOpen) return;
    const tag = e.target && e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  });

  return {
    open,
    close,
    toggle,
    isOpen: () => isOpen,
    update,
    resize,
    refreshLang,
  };
}
