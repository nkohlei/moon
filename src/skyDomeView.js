import * as THREE from 'three';
import * as Astronomy from 'astronomy-engine';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls';
import { computeDiurnalSkyTrack } from './ephemerisService.js';
import { computeTopocentricObservation } from './ephemeris.js';
import {
  REAL_PLANETS,
  createRealStarfieldPoints,
  computeEqjToHorizQuaternion,
  computeCoarsePlanetsEqj,
} from './starCatalog.js';
import { PLANET_TEXTURES, SATURN_RING_TEXTURE } from './planetMeshes.js';

/**
 * Observatory-Grade 3D Celestial Hemisphere Sky-Dome View.
 *
 * - Gently curved lush green grassy hilltop seated FLUSH at y = 0 along the 360° horizon compass rim
 *   (with procedural 2048px natural meadow grass/soil PBR textures + dense fine multi-blade curved
 *   grass clumps — zero cartoon cones!).
 * - Everything astronomical (Horizon 0° ring, Compass bezel, 15°..75° Almucantars, Meridians,
 *   24h Diurnal Track, Rise/Peak/Set, Moon, Sightline, Altitude Wedge) originates cleanly at y = 0.
 * - Sculpted 3D Child + Refractor Telescope stand firmly on the grassy ground and shift smoothly
 *   along the Moon's azimuth so the telescope's optical pivot sits DEAD-ON the exact (0,0,0) -> Moon
 *   sightline ray & Altitude Wedge upper edge (100% collinear telescope & elevation geometry!).
 * - Full real-time Day / Golden-Hour / Twilight / Starry-Night Sky-Dome color & atmospheric lighting!
 * - Real 3D Moon oriented with the exact Lunar-ME/PA -> Local Horizontal ENU transformation matrix.
 */

const DOME_RADIUS = 10.0;
const HILL_PEAK_Y = 0.30;        // Gentle convex meadow hilltop: +0.30 at center, cleanly 0.0 at horizon rim!
const TELESCOPE_PIVOT_H = 0.96;  // Mount optical pivot height above the ground under the tripod
const MAX_HORIZ_OFFSET = 2.65;   // Keeps child & tripod gracefully inside the hilltop clearing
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
 * Smooth gently curved green meadow hilltop seated FLUSH at y = 0 along the r = DOME_RADIUS rim:
 *  - Smooth cosine convex rise to +HILL_PEAK_Y (+0.30) at center (0, 0).
 *  - Guaranteed y = 0.000 at r = DOME_RADIUS so Horizon 0° ring, Compass Bezel & Grassy Earth meet cleanly!
 */
function getGroundY(x, z) {
  const r = Math.hypot(x, z);
  const t = THREE.MathUtils.clamp(r / DOME_RADIUS, 0, 1);
  const hill = HILL_PEAK_Y * 0.5 * (1.0 + Math.cos(t * Math.PI));
  const undulMask = Math.sin(t * Math.PI) * THREE.MathUtils.smoothstep(t, 0.14, 0.32);
  const undul =
    (Math.sin(x * 0.44 + 0.5) * Math.cos(z * 0.39 - 0.3) * 0.042 +
      Math.sin((x - z) * 0.70) * 0.020) *
    undulMask;
  return hill + undul;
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

/**
 * Generates a rich, tactile 1024×1024 seamless procedural Meadow Grass texture
 * painted with thousands of fine layered organic grass blades & natural clover mottling.
 */
function createMeadowGrassTexture(maxAniso = 8) {
  const size = 1024;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');

  // Rich pure lush meadow green base (bright enough to read clearly under both night moonlight and daylight!)
  ctx.fillStyle = '#3b8436';
  ctx.fillRect(0, 0, size, size);

  let seed = 42071;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  // 1. Soft organic mottled meadow & clover green tonal depth (seamless wrap)
  for (let i = 0; i < 420; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const r = 24 + rand() * 88;
    const col = `rgba(${42 + Math.floor(rand() * 54)}, ${112 + Math.floor(rand() * 78)}, ${38 + Math.floor(rand() * 38)}, ${0.18 + rand() * 0.18})`;
    for (const ox of [-size, 0, size]) {
      for (const oy of [-size, 0, size]) {
        if (x + ox + r < 0 || x + ox - r > size || y + oy + r < 0 || y + oy - r > size) continue;
        const g = ctx.createRadialGradient(x + ox, y + oy, 0, x + ox, y + oy, r);
        g.addColorStop(0, col);
        g.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(x + ox, y + oy, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  // 2. Thousands of fine overlapping curved grass micro-fibers in natural lush meadow greens
  const palette = [
    '#2f742c', '#3c8a36', '#4a9e40', '#58b04a', '#296827',
    '#66ba54', '#43943c', '#368032', '#74c45e',
  ];
  ctx.lineCap = 'round';
  for (let i = 0; i < 16000; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const ang = rand() * Math.PI * 2;
    const len = 5 + rand() * 14;
    const bend = (rand() - 0.5) * 4.5;
    const ex = x + Math.cos(ang) * len;
    const ey = y + Math.sin(ang) * len;
    const cx = (x + ex) * 0.5 - Math.sin(ang) * bend;
    const cy = (y + ey) * 0.5 + Math.cos(ang) * bend;

    ctx.strokeStyle = palette[Math.floor(rand() * palette.length)];
    ctx.globalAlpha = 0.34 + rand() * 0.44;
    ctx.lineWidth = 0.8 + rand() * 1.2;

    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.quadraticCurveTo(cx, cy, ex, ey);
    ctx.stroke();
  }
  ctx.globalAlpha = 1.0;

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = Math.min(8, maxAniso);
  tex.needsUpdate = true;
  return tex;
}

// ============================================================================
// CUSTOM GLSL REAL-TIME DAY / GOLDEN-HOUR / TWILIGHT / NIGHT SKY-DOME SHADER
// Physically responsive local sky color based on exact Sun Altitude & Azimuth!
// ============================================================================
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
#include <common>
uniform vec3 uSunDir;
uniform float uSunAltDeg;
varying vec3 vNormalW;
varying vec3 vPosW;
varying vec3 vLocalDir;

void main() {
  vec3 N = normalize(vNormalW);
  vec3 V = normalize(cameraPosition - vPosW);
  float ndotv = abs(dot(N, V));
  float fresnel = pow(1.0 - ndotv, 2.2);

  float altFrac = clamp(vLocalDir.y, 0.0, 1.0);
  vec3 sunD = normalize(uSunDir);
  float sunCos = max(dot(vLocalDir, sunD), 0.0);

  // Four smooth physical solar-elevation sky regimes:
  //   1. Deep Night       (sunAlt < -14°)
  //   2. Blue/Violet Twi  (-14° .. -2°)
  //   3. Golden Hr/Sunset (-4° .. +10°)
  //   4. Clear Blue Day   (+8° .. +90°)
  float twiW = smoothstep(-16.0, -6.0, uSunAltDeg) * (1.0 - smoothstep(-2.0, 8.0, uSunAltDeg));
  float goldW = smoothstep(-5.0, 2.0, uSunAltDeg) * (1.0 - smoothstep(4.0, 16.0, uSunAltDeg));
  float dayW = smoothstep(0.0, 16.0, uSunAltDeg);

  // 1. Night Sky: velvety midnight indigo-navy gradient
  vec3 nightZenith = vec3(0.025, 0.042, 0.095);
  vec3 nightHorizon = vec3(0.068, 0.110, 0.205);
  vec3 nightCol = mix(nightHorizon, nightZenith, pow(altFrac, 0.58));

  // 2. Twilight Sky: royal indigo zenith -> violet-rose & warm copper horizon toward Sun
  vec3 twiZenith = vec3(0.055, 0.115, 0.285);
  vec3 twiHorizon = vec3(0.24, 0.19, 0.34);
  vec3 twiCol = mix(twiHorizon, twiZenith, pow(altFrac, 0.52));
  twiCol += vec3(0.68, 0.32, 0.18) * pow(sunCos, 3.0) * pow(1.0 - altFrac, 1.8) * 0.72;

  // 3. Golden Hour / Sunrise-Sunset: azure zenith -> luminous amber-peach horizon glow
  vec3 goldZenith = vec3(0.11, 0.26, 0.56);
  vec3 goldHorizon = vec3(0.76, 0.48, 0.28);
  vec3 goldCol = mix(goldHorizon, goldZenith, pow(altFrac, 0.46));
  goldCol += vec3(0.95, 0.62, 0.30) * pow(sunCos, 2.6) * pow(1.0 - altFrac, 1.3) * 0.65;

  // 4. Clear Atmospheric Daytime: deep sapphire azure zenith -> bright airy horizon blue
  vec3 dayZenith = vec3(0.11, 0.34, 0.72);
  vec3 dayMid = vec3(0.28, 0.56, 0.88);
  vec3 dayHorizon = vec3(0.62, 0.80, 0.96);
  vec3 dayCol = mix(dayHorizon, dayMid, smoothstep(0.0, 0.36, altFrac));
  dayCol = mix(dayCol, dayZenith, smoothstep(0.30, 0.95, altFrac));
  dayCol += vec3(0.45, 0.44, 0.38) * pow(sunCos, 6.0) * 0.35;

  // Blend smoothly across regimes
  vec3 skyCol = nightCol;
  skyCol = mix(skyCol, twiCol, twiW);
  skyCol = mix(skyCol, goldCol, goldW);
  skyCol = mix(skyCol, dayCol, dayW);

  // Subtle architectural glass rim sheen (stronger at night, airy & natural during day!)
  float horizonGlow = pow(1.0 - altFrac, 4.5);
  vec3 rimTint = mix(vec3(0.68, 0.78, 0.96), vec3(0.86, 0.94, 1.0), dayW);
  vec3 finalCol = skyCol + rimTint * (fresnel * mix(0.28, 0.18, dayW) + horizonGlow * mix(0.10, 0.14, dayW));

  // Clear unmistakable sky fill: translucent glass at night (~14%..34%), vivid atmospheric sky during day (~42%..68%)!
  float baseAlpha = mix(0.13, 0.46, dayW) + twiW * 0.16 + goldW * 0.24;
  float alpha = clamp(baseAlpha + fresnel * mix(0.24, 0.18, dayW) + horizonGlow * 0.12, 0.10, 0.72);

  gl_FragColor = vec4(finalCol, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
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
  let domeStarsGroup = null;
  let domeInnerStars = null;
  let domeOuterStars = null;
  let domePlanetEntries = [];
  let terrainMat = null;
  let grassTuftsMat = null;
  let grassTuftsMesh = null;
  let domeShellMat = null;
  let subHorizonGroup = null;
  let pulseRingMesh = null;
  let obsCenterGroup = null;
  let childTelescopeRig = null;

  let targetGroup = null;
  let moonOrientGroup = null;
  let moonMesh = null;
  let planetTargetMesh = null;
  let planetTargetRingMesh = null;
  let companionMoonGroup = null;
  let companionMoonOrient = null;
  let moonLight = null;
  let hemiSkyLight = null;
  let sceneAmbientLight = null;
  let lastTerrainSubState = false;
  let targetHaloSprite = null;
  let targetReticleRing = null;
  let sunMarkerGroup = null;
  let domePlanetTexCache = {};
  let domeSaturnRingTex = null;
  let activeDomePlanetTexId = null;

  let sightlineGeom = null;
  let sightlineMat = null;
  let plumbGeom = null;
  let plumbMat = null;
  let groundRayLineMesh = null;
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

  const CENTER_EYE = new THREE.Vector3(0, HILL_PEAK_Y + TELESCOPE_PIVOT_H, 0);
  const EXTERIOR_FOV = 40;
  const CENTER_DEFAULT_FOV = 64;
  let targetCenterFov = CENTER_DEFAULT_FOV;
  let pinchStartDist = 0;
  let pinchStartFov = CENTER_DEFAULT_FOV;

  // Projected DOM labels registry & scratch vectors
  const labels = {};
  const _projV = new THREE.Vector3();
  const _tmpPos = new THREE.Vector3();
  const _tmpNorm = new THREE.Vector3();
  const _tmpLook = new THREE.Vector3();
  const _sunVec = new THREE.Vector3(1, 0.2, 0);
  const _moonDirUnit = new THREE.Vector3(0, 1, 0);
  const _southVec = new THREE.Vector3();
  const _basisMat = new THREE.Matrix4();
  const _domeSkyQuat = new THREE.Quaternion();
  const _domePlanetDir = new THREE.Vector3();
  const _domeMoonBasisMat = new THREE.Matrix4();
  const _domeMoonSouth = new THREE.Vector3();
  let lastDomeCoarseMs = NaN;
  let lastDomeMagMs = NaN;
  let domeMagCache = null;
  let cachedDomePlanets = [];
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

  let lastTrackKey = '';
  let cachedTrack = null;
  let lastBuiltAz = NaN;
  let lastBuiltAlt = NaN;
  let lastFrameState = null;
  let lastSimDate = null;
  let lastHudSyncMs = 0;
  let lastBgSunBucket = NaN;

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
   * Builds a fine organic multi-blade curved grass-tuft BufferGeometry (7 delicate tapered,
   * naturally arched grass blades per tuft, vertex-colored dark-root -> soft meadow-tip AO).
   */
  function createNaturalGrassTuftGeometry() {
    const positions = [];
    const normals = [];
    const colors = [];

    const bladeCount = 7;
    for (let b = 0; b < bladeCount; b++) {
      const yaw = (b / bladeCount) * Math.PI * 2 + (b % 2) * 0.35;
      const baseOffR = b === 0 ? 0.0 : 0.012 + (b % 3) * 0.008;
      const bx = Math.cos(yaw) * baseOffR;
      const bz = Math.sin(yaw) * baseOffR;

      const h = 0.068 + ((b * 37) % 10) * 0.0065; // Delicate, child-boot-scale meadow blades (7–13 cm!)
      const lean = 0.025 + ((b * 19) % 7) * 0.006;
      const w0 = 0.0085;
      const w1 = 0.0052;

      const dirX = Math.cos(yaw);
      const dirZ = Math.sin(yaw);
      const perpX = -dirZ;
      const perpZ = dirX;

      // 3-tier curved ribbon blade (base -> mid arch -> pointed tip)
      const p0L = [bx - perpX * w0, 0.0, bz - perpZ * w0];
      const p0R = [bx + perpX * w0, 0.0, bz + perpZ * w0];
      const p1L = [bx + dirX * lean * 0.38 - perpX * w1, h * 0.54, bz + dirZ * lean * 0.38 - perpZ * w1];
      const p1R = [bx + dirX * lean * 0.38 + perpX * w1, h * 0.54, bz + dirZ * lean * 0.38 + perpZ * w1];
      const p2 = [bx + dirX * lean, h, bz + dirZ * lean];

      const nrm = [dirX * 0.35, 0.92, dirZ * 0.35];
      const cRoot = [0.42, 0.48, 0.38];
      const cMid = [0.76, 0.88, 0.68];
      const cTip = [1.0, 1.08, 0.88];

      const pushTri = (a, bPt, cPt, ca, cb, cc) => {
        positions.push(...a, ...bPt, ...cPt);
        normals.push(...nrm, ...nrm, ...nrm);
        colors.push(...ca, ...cb, ...cc);
      };

      pushTri(p0L, p0R, p1R, cRoot, cRoot, cMid);
      pushTri(p0L, p1R, p1L, cRoot, cMid, cMid);
      pushTri(p1L, p1R, p2, cMid, cMid, cTip);
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geom.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geom.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    return geom;
  }

  /**
   * Builds the lush, gently curved grassy meadow hilltop seated FLUSH at y = 0 along r = DOME_RADIUS,
   * complete with procedural 1024px meadow turf texture, beveled dark soil diorama base,
   * and 1,600 fine curved multi-blade grass clumps (1 single InstancedMesh draw call!).
   */
  function createCurvedGrassyTerrain(maxAniso) {
    const group = new THREE.Group();

    const radialSegs = 64;
    const angSegs = 128;
    const positions = [];
    const uvs = [];
    const colors = [];
    const indices = [];

    positions.push(0, getGroundY(0, 0), 0);
    uvs.push(0.5, 0.5);
    colors.push(1.0, 1.05, 0.96);

    for (let ir = 1; ir <= radialSegs; ir++) {
      const t = ir / radialSegs;
      const r = t * DOME_RADIUS;
      // Gentle natural hilltop lighting gradient (slightly brighter crest, softly shaded outer edge)
      const rimShade = 1.0 - 0.22 * t * t;
      for (let ia = 0; ia < angSegs; ia++) {
        const a = (ia / angSegs) * Math.PI * 2;
        const x = Math.sin(a) * r;
        const z = -Math.cos(a) * r;
        positions.push(x, getGroundY(x, z), z);
        uvs.push(x * 0.24 + 0.5, z * 0.24 + 0.5);
        const mod = 0.92 + 0.14 * Math.sin(x * 0.35 + 0.6) * Math.cos(z * 0.32 - 0.4);
        colors.push(rimShade * mod * 0.94, rimShade * mod * 1.06, rimShade * mod * 0.92);
      }
    }

    for (let ia = 0; ia < angSegs; ia++) {
      const next = (ia + 1) % angSegs;
      indices.push(0, 1 + next, 1 + ia);
    }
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
    geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geom.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geom.setIndex(indices);
    geom.computeVertexNormals();

    const grassMap = createMeadowGrassTexture(maxAniso);

    // Bulletproof built-in Three.js PBR material (exact same rendering pipeline as grass tufts & child!)
    // Guarantees lush, continuous, unmistakable green curved meadow in both Moonlit Night and Sunlit Day!
    terrainMat = new THREE.MeshStandardMaterial({
      map: grassMap,
      bumpMap: grassMap,
      bumpScale: 0.06,
      color: new THREE.Color(0x52a84c),
      emissive: new THREE.Color(0x143818),
      emissiveMap: grassMap,
      emissiveIntensity: 0.45,
      vertexColors: true,
      roughness: 0.90,
      metalness: 0.0,
      transparent: false,
      opacity: 1.0,
      side: THREE.DoubleSide,
    });

    const terrainMesh = new THREE.Mesh(geom, terrainMat);
    group.add(terrainMesh);

    // Subtle crisp N-S and E-W cardinal surveyor lines hugging the curved green meadow
    const makeSurveyLine = (isNS) => {
      const pts = [];
      for (let i = -32; i <= 32; i++) {
        const u = (i / 32) * (DOME_RADIUS - 0.15);
        const x = isNS ? 0 : u;
        const z = isNS ? u : 0;
        pts.push(new THREE.Vector3(x, getGroundY(x, z) + 0.025, z));
      }
      return new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(pts),
        new THREE.LineBasicMaterial({ color: 0xd8ead6, transparent: true, opacity: 0.18, depthWrite: false })
      );
    };
    group.add(makeSurveyLine(true));
    group.add(makeSurveyLine(false));

    // Subtle mossy dark-slate beveled rim beneath y = 0 (clean observatory finish, zero brown!)
    const skirtGeom = new THREE.CylinderGeometry(DOME_RADIUS, DOME_RADIUS * 0.986, 0.34, 128, 1, true);
    const skirtMat = new THREE.MeshStandardMaterial({
      color: 0x1b2b1d,
      roughness: 0.90,
      metalness: 0.06,
      side: THREE.DoubleSide,
    });
    const skirtMesh = new THREE.Mesh(skirtGeom, skirtMat);
    skirtMesh.position.y = -0.17;
    group.add(skirtMesh);

    const bottomCap = new THREE.Mesh(
      new THREE.CircleGeometry(DOME_RADIUS * 0.986, 96),
      new THREE.MeshBasicMaterial({ color: 0x0b120c, side: THREE.DoubleSide })
    );
    bottomCap.rotation.x = Math.PI / 2;
    bottomCap.position.y = -0.34;
    group.add(bottomCap);

    // Natural clustered fine curved multi-blade grass tufts (1,600 organic tufts in 1 draw call!)
    const tuftCount = 1600;
    const tuftGeom = createNaturalGrassTuftGeometry();
    grassTuftsMat = new THREE.MeshLambertMaterial({
      color: 0x3b7a38,
      vertexColors: true,
      side: THREE.DoubleSide,
    });
    grassTuftsMesh = new THREE.InstancedMesh(tuftGeom, grassTuftsMat, tuftCount);

    const dummy = new THREE.Object3D();
    const instCol = new THREE.Color();
    let seed = 918273;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };

    // Place organic meadow patches (natural clumping rather than uniform grid!)
    const patchCenters = [];
    for (let p = 0; p < 55; p++) {
      const pr = 1.6 + Math.sqrt(rand()) * (DOME_RADIUS - 2.3);
      const pa = rand() * Math.PI * 2;
      patchCenters.push({ x: Math.sin(pa) * pr, z: -Math.cos(pa) * pr, spread: 0.55 + rand() * 1.15 });
    }

    for (let i = 0; i < tuftCount; i++) {
      let x, z;
      if (rand() < 0.72) {
        const pc = patchCenters[Math.floor(rand() * patchCenters.length)];
        const a = rand() * Math.PI * 2;
        const d = Math.sqrt(rand()) * pc.spread;
        x = pc.x + Math.cos(a) * d;
        z = pc.z + Math.sin(a) * d;
      } else {
        const r = 1.15 + Math.sqrt(rand()) * (DOME_RADIUS - 1.55);
        const a = rand() * Math.PI * 2;
        x = Math.sin(a) * r;
        z = -Math.cos(a) * r;
      }

      const rCur = Math.hypot(x, z);
      if (rCur > DOME_RADIUS - 0.45) {
        const s = (DOME_RADIUS - 0.55) / rCur;
        x *= s;
        z *= s;
      }

      const y = getGroundY(x, z);
      // Align tuft subtly to the curved hill slope normal
      const gx = (getGroundY(x + 0.08, z) - getGroundY(x - 0.08, z)) / 0.16;
      const gz = (getGroundY(x, z + 0.08) - getGroundY(x, z - 0.08)) / 0.16;

      dummy.position.set(x, y - 0.008, z);
      dummy.rotation.set(gz * 0.5 + (rand() - 0.5) * 0.16, rand() * Math.PI * 2, -gx * 0.5 + (rand() - 0.5) * 0.16);
      const scH = 0.72 + rand() * 0.68;
      const scW = 0.80 + rand() * 0.55;
      dummy.scale.set(scW, scH, scW);
      dummy.updateMatrix();
      grassTuftsMesh.setMatrixAt(i, dummy.matrix);

      // Subtle organic olive/meadow/sage variation
      const v = rand();
      instCol.setRGB(
        0.72 + v * 0.28,
        0.82 + v * 0.24,
        0.66 + v * 0.20
      );
      grassTuftsMesh.setColorAt(i, instCol);
    }
    grassTuftsMesh.instanceMatrix.needsUpdate = true;
    if (grassTuftsMesh.instanceColor) grassTuftsMesh.instanceColor.needsUpdate = true;
    group.add(grassTuftsMesh);

    return group;
  }

  /**
   * Sculpted Museum-Grade 3D Miniature: Child Peering Through a Refractor Telescope.
   * Stands cleanly on the grassy hillside; positioned along the Moon's azimuth at horizontal
   * offset `dFwd = yPivot / tan(alt)` so the telescope barrel is 100% COLLINEAR with the
   * exact (0, 0, 0) -> Moon sightline ray and Altitude Elevation Wedge!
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

    const tripodTop = new THREE.Vector3(0, 0.84, 0);
    const legAngles = [0, (2 * Math.PI) / 3, (4 * Math.PI) / 3];
    const trayCenter = new THREE.Vector3(0, 0.44, 0);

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
      knob.position.set(side * 0.106, TELESCOPE_PIVOT_H, 0);
      root.add(knob);
    }

    const tubePivot = new THREE.Group();
    tubePivot.position.set(0, TELESCOPE_PIVOT_H, 0);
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

    // Sculpted Child Stargazer right behind the eyepiece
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

    const figureKeyLight = new THREE.PointLight(0xfff2e0, 2.3, 6.2, 1.8);
    figureKeyLight.position.set(1.2, 2.1, 1.4);
    root.add(figureKeyLight);

    const figureRimLight = new THREE.PointLight(0xaecbff, 1.15, 5.5, 1.8);
    figureRimLight.position.set(-1.3, 1.6, -1.2);
    root.add(figureRimLight);

    /**
     * Positions the Child + Telescope on the curved grassy ground so that the telescope's optical
     * pivot sits DEAD-ON the exact (0, 0, 0) -> Moon sightline ray (`dFwd = yPivot / tan(alt)`),
     * making the Telescope Barrel, Sightline, and Altitude Wedge 100% collinear!
     */
    function updatePose(azDeg, altDeg, moonWorldPos) {
      const azRad = azDeg * DEG2RAD;
      const sinAz = Math.sin(azRad);
      const cosAz = Math.cos(azRad);

      let dFwd = 0;
      if (altDeg > 4.0) {
        const tanAlt = Math.tan(altDeg * DEG2RAD);
        // 2 quick fixed-point iterations solving dFwd = (getGroundY(dFwd) + TELESCOPE_PIVOT_H) / tan(alt)
        let dEst = (HILL_PEAK_Y + TELESCOPE_PIVOT_H) / tanAlt;
        dEst = THREE.MathUtils.clamp(dEst, 0, MAX_HORIZ_OFFSET);
        const y1 = getGroundY(dEst * sinAz, -dEst * cosAz) + TELESCOPE_PIVOT_H;
        dFwd = THREE.MathUtils.clamp(y1 / tanAlt, 0, MAX_HORIZ_OFFSET);
      }

      const ox = dFwd * sinAz;
      const oz = -dFwd * cosAz;
      const oy = getGroundY(ox, oz);

      root.position.set(ox, oy, oz);
      root.rotation.y = -azRad;

      // Exact optical pitch from telescope pivot directly to Moon (identical to altDeg whenever dFwd isn't clamped!)
      let aimDeg = altDeg;
      if (moonWorldPos && altDeg > 0) {
        const pivotY = oy + TELESCOPE_PIVOT_H;
        const horizRem = Math.hypot(moonWorldPos.x - ox, moonWorldPos.z - oz);
        aimDeg = Math.atan2(moonWorldPos.y - pivotY, Math.max(0.01, horizRem)) / DEG2RAD;
      }
      const clampedAim = THREE.MathUtils.clamp(aimDeg, -6, 84);
      tubePivot.rotation.x = clampedAim * DEG2RAD;

      const altNorm = THREE.MathUtils.clamp(clampedAim / 84, 0, 1);
      bodyPivot.rotation.x = -(0.10 + altNorm * 0.16);
      headPivot.rotation.x = -0.10 + altNorm * 0.30;

      return { x: ox, y: oy, z: oz };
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
    domeRenderer.toneMappingExposure = 1.12;

    domeControls = new OrbitControls(domeCamera, canvasEl);
    domeControls.target.set(0, 2.2, 0);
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

    // 1. Authentic Real ESA Hipparcos J2000 Starfield (inner hemisphere dome vault + distant celestial sphere)
    //    Rotated live by exact computeEqjToHorizQuaternion(simDate, lat, lon, elev) -> exact real constellations!
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    domeStarsGroup = new THREE.Group();
    domeStarsGroup.name = 'SkyDomeRealHipparcosStars';

    // Real naked-eye stars (Vmag <= 6.0, 5,044 real Hipparcos stars) projected right onto the celestial vault
    domeInnerStars = createRealStarfieldPoints({
      radius: DOME_RADIUS - 0.10,
      maxStars: 5044,
      minSize: 1.35,
      maxSize: 5.2,
      magLimit: 5.85,
      exposureGain: 1.05,
      opacity: 0.92,
      clipHorizon: true,
      pixelRatio: dpr,
      renderOrder: 1,
    });
    domeStarsGroup.add(domeInnerStars.points);

    // Subtle background deep-space Hipparcos stars visible outside the diorama hemisphere
    domeOuterStars = createRealStarfieldPoints({
      radius: 62.0,
      maxStars: 9000,
      minSize: 1.05,
      maxSize: 3.4,
      magLimit: 5.5,
      exposureGain: 0.72,
      opacity: 0.55,
      clipHorizon: false,
      pixelRatio: dpr,
      renderOrder: -5,
    });
    domeStarsGroup.add(domeOuterStars.points);
    domeScene.add(domeStarsGroup);

    // 1b. Real-Time Live Solar System Planets (Mercury..Neptune) positioned on the 3D Celestial Hemisphere!
    const planetHaloTex = createSoftGlowSpriteTexture(
      'rgba(255, 255, 255, 0.95)',
      'rgba(255, 255, 255, 0.34)',
      'rgba(255, 255, 255, 0.04)'
    );
    domePlanetEntries = REAL_PLANETS.map((p) => {
      const grp = new THREE.Group();
      const dotMesh = new THREE.Mesh(
        new THREE.SphereGeometry(0.11, 14, 10),
        new THREE.MeshBasicMaterial({ color: p.colorHex })
      );
      grp.add(dotMesh);

      const halo = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: planetHaloTex,
          color: p.colorHex,
          transparent: true,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          opacity: 0.72,
        })
      );
      halo.scale.set(0.68, 0.68, 1);
      grp.add(halo);

      grp.visible = false;
      domeScene.add(grp);

      const labelId = `planet_${p.id}`;
      const lbl = makeLabel(labelId, 'dome-lbl-planet', p.nameTr);
      if (lbl) lbl.visible = false;

      return { spec: p, group: grp, dotMesh, halo, label: lbl };
    });

    // 2. Gently Curved Green Grassy Earth Hilltop seated FLUSH at y = 0 + Natural 3D Meadow Grass Clumps
    domeScene.add(createCurvedGrassyTerrain(domeRenderer.capabilities.getMaxAnisotropy()));

    // 3. Precision Engraved 360° Horizon Compass Bezel Ring seated FLUSH at y = 0!
    domeScene.add(
      new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(createCirclePoints(DOME_RADIUS, 180, 0.01)),
        new THREE.LineBasicMaterial({ color: 0xd4cec2, transparent: true, opacity: 0.78 })
      )
    );
    domeScene.add(
      new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(createCirclePoints(DOME_RADIUS + 0.62, 180, 0.01)),
        new THREE.LineBasicMaterial({ color: 0xa2b2c8, transparent: true, opacity: 0.28 })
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
      tickPositions.push(sx * r0, 0.015, cz * r0, sx * r1, 0.015, cz * r1);
    }
    const tickGeom = new THREE.BufferGeometry();
    tickGeom.setAttribute('position', new THREE.Float32BufferAttribute(tickPositions, 3));
    domeScene.add(
      new THREE.LineSegments(
        tickGeom,
        new THREE.LineBasicMaterial({ color: 0xc2cfe0, transparent: true, opacity: 0.48 })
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
      new THREE.MeshBasicMaterial({ color: 0xe6c896, transparent: true, opacity: 0.94, side: THREE.DoubleSide })
    );
    northMesh.position.set(0, 0.025, -(DOME_RADIUS + 0.12));
    domeScene.add(northMesh);

    // 4. Real-Time Day/Twilight/Night Celestial Hemisphere Dome seated FLUSH at y = 0!
    const domeGeom = new THREE.SphereGeometry(DOME_RADIUS, 72, 42, 0, Math.PI * 2, 0, Math.PI * 0.5);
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
      toneMapped: true,
    });
    const domeShell = new THREE.Mesh(domeGeom, domeShellMat);
    domeShell.renderOrder = 2;
    domeScene.add(domeShell);

    // Precision Spherical Graticule (Almucantars 15°..75° + Azimuth Meridians every 30° + Zenith Crown)
    for (const altDeg of [15, 30, 45, 60, 75]) {
      const r = DOME_RADIUS * Math.cos(altDeg * DEG2RAD);
      const y = DOME_RADIUS * Math.sin(altDeg * DEG2RAD);
      const isKey = altDeg === 30 || altDeg === 60;
      domeScene.add(
        new THREE.Line(
          new THREE.BufferGeometry().setFromPoints(createCirclePoints(r, 128, y)),
          new THREE.LineBasicMaterial({
            color: isKey ? 0xc8d8ee : 0x9ab0cc,
            transparent: true,
            opacity: isKey ? 0.26 : 0.13,
            depthWrite: false,
          })
        )
      );
    }

    for (let azDeg = 0; azDeg < 360; azDeg += 30) {
      const isPrimary = azDeg % 90 === 0;
      domeScene.add(
        new THREE.Line(
          new THREE.BufferGeometry().setFromPoints(createMeridianPoints(azDeg, DOME_RADIUS, 48, 0, 90)),
          new THREE.LineBasicMaterial({
            color: isPrimary ? 0xd2dff2 : 0x9ab0cc,
            transparent: true,
            opacity: isPrimary ? 0.26 : 0.12,
            depthWrite: false,
          })
        )
      );
    }

    domeScene.add(
      new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(createCirclePoints(0.32, 36, DOME_RADIUS + 0.02)),
        new THREE.LineBasicMaterial({ color: 0xd4cec2, transparent: true, opacity: 0.72 })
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
    domeScene.add(subHorizonGroup);

    // 5. Observer Monument on the Grassy Hilltop (Child + Telescope shifted cleanly along azimuth onto sightline!)
    obsCenterGroup = new THREE.Group();
    childTelescopeRig = createObserverChildTelescopeModel();
    obsCenterGroup.add(childTelescopeRig.root);

    const zenithAxis = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(0, HILL_PEAK_Y + 0.05, 0),
        new THREE.Vector3(0, DOME_RADIUS, 0),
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
      new THREE.RingGeometry(0.90, 0.98, 64),
      new THREE.MeshBasicMaterial({ color: 0xd8d2c6, transparent: true, opacity: 0.24, side: THREE.DoubleSide, depthWrite: false })
    );
    pulseRingMesh.rotation.x = -Math.PI / 2;
    pulseRingMesh.position.y = HILL_PEAK_Y + 0.025;
    obsCenterGroup.add(pulseRingMesh);
    domeScene.add(obsCenterGroup);

    // 6. Real 3D Phase-Lit Moon with EXACT Topocentric Orientation (Near Side + Parallactic Tilt!)
    targetGroup = new THREE.Group();
    moonOrientGroup = new THREE.Group();
    targetGroup.add(moonOrientGroup);

    const moonLoader = new THREE.TextureLoader();
    const moonTex = moonLoader.load('/moon_wac_base_4k.webp');
    moonTex.colorSpace = THREE.SRGBColorSpace;
    moonTex.anisotropy = Math.min(8, domeRenderer.capabilities.getMaxAnisotropy());

    const moonMat = new THREE.MeshStandardMaterial({
      map: moonTex,
      roughness: 0.92,
      metalness: 0.0,
      emissive: new THREE.Color(0x1b2330),
      emissiveIntensity: 0.30,
    });
    moonMesh = new THREE.Mesh(new THREE.SphereGeometry(0.56, 48, 36), moonMat);
    moonMesh.rotation.y = -Math.PI / 2;
    moonOrientGroup.add(moonMesh);

    // Authentic 2K NASA Planet Target Sphere + Saturn Cassini Ring (shown when selected target is a planet,
    // replacing the cratered Moon texture so Jupiter/Saturn/Mars look like real planets on the 3D dome!)
    const planetTargetMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.85,
      metalness: 0.0,
      emissive: new THREE.Color(0x181c24),
      emissiveIntensity: 0.28,
    });
    planetTargetMesh = new THREE.Mesh(new THREE.SphereGeometry(0.42, 48, 36), planetTargetMat);
    planetTargetMesh.visible = false;
    targetGroup.add(planetTargetMesh);

    domeSaturnRingTex = moonLoader.load(SATURN_RING_TEXTURE);
    domeSaturnRingTex.colorSpace = THREE.SRGBColorSpace;
    const domeRingGeo = new THREE.RingGeometry(0.50, 0.98, 96, 1);
    domeRingGeo.rotateX(-Math.PI / 2);
    planetTargetRingMesh = new THREE.Mesh(
      domeRingGeo,
      new THREE.MeshBasicMaterial({
        map: domeSaturnRingTex,
        transparent: true,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    planetTargetRingMesh.rotation.z = THREE.MathUtils.degToRad(26.7);
    planetTargetRingMesh.visible = false;
    targetGroup.add(planetTargetRingMesh);

    // Always-present Companion Real 3D Moon (visible whenever selected target !== 'moon' so the real
    // Moon NEVER disappears from the 3D Sky-Dome when inspecting Jupiter/Saturn/Mars/ISS!)
    companionMoonGroup = new THREE.Group();
    companionMoonOrient = new THREE.Group();
    const compMoonMesh = new THREE.Mesh(new THREE.SphereGeometry(0.40, 36, 28), moonMat);
    compMoonMesh.rotation.y = -Math.PI / 2;
    companionMoonOrient.add(compMoonMesh);
    companionMoonGroup.add(companionMoonOrient);
    companionMoonGroup.visible = false;
    domeScene.add(companionMoonGroup);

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
      new THREE.LineBasicMaterial({ color: 0xe6e8ec, transparent: true, opacity: 0.74, depthWrite: false })
    );
    targetGroup.add(targetReticleRing);
    domeScene.add(targetGroup);

    moonLight = new THREE.DirectionalLight(0xfffdf6, 4.1);
    domeScene.add(moonLight);
    hemiSkyLight = new THREE.HemisphereLight(0x7ca2d6, 0x2a5c2c, 0.55);
    domeScene.add(hemiSkyLight);
    sceneAmbientLight = new THREE.AmbientLight(0x9cb4d6, 0.34);
    domeScene.add(sceneAmbientLight);

    // 7. Live 3D Sun Marker on Dome
    sunMarkerGroup = new THREE.Group();
    sunMarkerGroup.add(
      new THREE.Mesh(
        new THREE.SphereGeometry(0.28, 24, 18),
        new THREE.MeshBasicMaterial({ color: 0xfff0be })
      )
    );
    const sunHalo = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: createSoftGlowSpriteTexture(
          'rgba(255, 248, 214, 0.94)',
          'rgba(255, 212, 132, 0.40)',
          'rgba(255, 180, 92, 0.08)'
        ),
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    sunHalo.scale.set(2.2, 2.2, 1);
    sunMarkerGroup.add(sunHalo);
    domeScene.add(sunMarkerGroup);

    // 8. Unified (0, 0, 0) -> Moon Sightline Beam (passes straight through the Telescope Barrel!),
    //    Vertical Plumb Line, Ground Azimuth Ray & Ground Foot Ring
    sightlineGeom = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 5, 0)]);
    sightlineMat = new THREE.LineBasicMaterial({ color: 0xeef5ff, transparent: true, opacity: 0.90 });
    domeScene.add(new THREE.Line(sightlineGeom, sightlineMat));

    plumbGeom = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 5, 0)]);
    plumbMat = new THREE.LineDashedMaterial({
      color: 0xd4cec2,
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
      new THREE.LineBasicMaterial({ color: 0x9ec6f5, transparent: true, opacity: 0.68 })
    );
    domeScene.add(groundRayLineMesh);

    groundFootRing = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints(createCirclePoints(0.28, 36, 0.03)),
      new THREE.LineBasicMaterial({ color: 0xd4cec2, transparent: true, opacity: 0.80 })
    );
    domeScene.add(groundFootRing);

    // 9. Swept 3D Azimuth Sector draped smoothly over the gently curved grassy hill!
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
      new THREE.LineBasicMaterial({ color: 0x9dc6f5, transparent: true, opacity: 0.90 })
    );
    domeScene.add(azArcLine);

    // 10. Swept 3D Altitude Wedge originating cleanly at (0, 0, 0) — 100% COINCIDENT with Sightline & Telescope!
    altWedgeMat = new THREE.MeshBasicMaterial({
      color: 0xd8cfc0,
      transparent: true,
      opacity: 0.16,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    altWedgeMesh = new THREE.Mesh(new THREE.BufferGeometry(), altWedgeMat);
    altWedgeMesh.renderOrder = 4;
    domeScene.add(altWedgeMesh);

    altArcMat = new THREE.LineBasicMaterial({ color: 0xeae2d0, transparent: true, opacity: 0.92 });
    altArcLine = new THREE.Line(new THREE.BufferGeometry(), altArcMat);
    domeScene.add(altArcLine);

    // 11. 24-Hour Curved Sky Trajectory Arc seated at y = 0
    trackAboveLine = new THREE.Line(
      new THREE.BufferGeometry(),
      new THREE.LineBasicMaterial({ color: 0xe6effd, transparent: true, opacity: 0.82 })
    );
    domeScene.add(trackAboveLine);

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
    domeScene.add(trackBelowLine);

    const makeEventDot = (hex) => {
      const m = new THREE.Mesh(
        new THREE.SphereGeometry(0.14, 16, 12),
        new THREE.MeshBasicMaterial({ color: hex })
      );
      m.visible = false;
      domeScene.add(m);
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
    makeLabel('companionMoon', 'dome-lbl-planet');
    makeLabel('rise', 'dome-lbl-event dome-lbl-rise');
    makeLabel('transit', 'dome-lbl-event dome-lbl-transit');
    makeLabel('set', 'dome-lbl-event dome-lbl-set');

    labels.north.worldPos.set(0, 0.28, -(DOME_RADIUS + 1.18));
    labels.east.worldPos.set(DOME_RADIUS + 1.18, 0.28, 0);
    labels.south.worldPos.set(0, 0.28, DOME_RADIUS + 1.18);
    labels.west.worldPos.set(-(DOME_RADIUS + 1.18), 0.28, 0);
    const rInter = (DOME_RADIUS + 1.05) * Math.SQRT1_2;
    labels.ne.worldPos.set(rInter, 0.20, -rInter);
    labels.se.worldPos.set(rInter, 0.20, rInter);
    labels.sw.worldPos.set(-rInter, 0.20, rInter);
    labels.nw.worldPos.set(-rInter, 0.20, -rInter);
    labels.zenith.worldPos.set(0, DOME_RADIUS + 0.55, 0);
    azAltToDomeVec(0, 30, DOME_RADIUS + 0.28, labels.alt30.worldPos);
    azAltToDomeVec(0, 60, DOME_RADIUS + 0.28, labels.alt60.worldPos);
    labels.observer.worldPos.set(0, -0.42, 0);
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
    for (let i = 0; i < domePlanetEntries.length; i++) {
      const entry = domePlanetEntries[i];
      if (entry.label) {
        entry.label.el.textContent = lang === 'tr' ? entry.spec.nameTr : entry.spec.nameEn;
      }
    }
    refreshHintRail();
  }

  /**
   * Updates the overlay's ambient atmospheric backdrop smoothly between
   * Starry Midnight -> Violet Twilight -> Golden Sunrise/Sunset -> Blue Sky Day!
   */
  function updateBackdropAtmosphere(sunAltDeg) {
    if (!overlayEl) return;
    const bucket = Math.round(sunAltDeg * 2);
    if (bucket === lastBgSunBucket) return;
    lastBgSunBucket = bucket;

    const twi = THREE.MathUtils.smoothstep(sunAltDeg, -15, -5) * (1 - THREE.MathUtils.smoothstep(sunAltDeg, -2, 8));
    const gold = THREE.MathUtils.smoothstep(sunAltDeg, -5, 2) * (1 - THREE.MathUtils.smoothstep(4, 16, sunAltDeg));
    const day = THREE.MathUtils.smoothstep(sunAltDeg, 0, 16);

    const mixRGB = (a, b, t) => [
      Math.round(a[0] + (b[0] - a[0]) * t),
      Math.round(a[1] + (b[1] - a[1]) * t),
      Math.round(a[2] + (b[2] - a[2]) * t),
    ];

    let inner = [12, 18, 30];
    let outer = [4, 6, 11];
    inner = mixRGB(inner, [26, 26, 54], twi);
    outer = mixRGB(outer, [10, 10, 24], twi);
    inner = mixRGB(inner, [56, 46, 58], gold);
    outer = mixRGB(outer, [18, 17, 28], gold);
    inner = mixRGB(inner, [32, 68, 118], day);
    outer = mixRGB(outer, [11, 24, 48], day);

    overlayEl.style.background =
      `radial-gradient(ellipse at 50% 44%, rgb(${inner[0]}, ${inner[1]}, ${inner[2]}) 0%, rgb(${outer[0]}, ${outer[1]}, ${outer[2]}) 72%, rgb(${Math.max(2, outer[0] - 4)}, ${Math.max(3, outer[1] - 6)}, ${Math.max(5, outer[2] - 10)}) 100%)`;
  }

  function rebuildAzimuthGeometry(azDeg) {
    const normAz = ((azDeg % 360) + 360) % 360;
    const azRad = normAz * DEG2RAD;
    const rSector = 5.4;
    const angSteps = Math.max(10, Math.ceil(normAz / 3));
    const radSteps = 10;

    const verts = [];
    for (let ir = 0; ir < radSteps; ir++) {
      const r0 = 0.35 + (ir / radSteps) * (rSector - 0.35);
      const r1 = 0.35 + ((ir + 1) / radSteps) * (rSector - 0.35);
      for (let ia = 0; ia < angSteps; ia++) {
        const a0 = (ia / angSteps) * azRad;
        const a1 = ((ia + 1) / angSteps) * azRad;
        const x00 = Math.sin(a0) * r0, z00 = -Math.cos(a0) * r0;
        const x10 = Math.sin(a0) * r1, z10 = -Math.cos(a0) * r1;
        const x01 = Math.sin(a1) * r0, z01 = -Math.cos(a1) * r0;
        const x11 = Math.sin(a1) * r1, z11 = -Math.cos(a1) * r1;
        const y00 = getGroundY(x00, z00) + 0.04;
        const y10 = getGroundY(x10, z10) + 0.04;
        const y01 = getGroundY(x01, z01) + 0.04;
        const y11 = getGroundY(x11, z11) + 0.04;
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
      arcPts.push(new THREE.Vector3(x, getGroundY(x, z) + 0.05, z));
    }
    azArcLine.geometry.dispose();
    azArcLine.geometry = new THREE.BufferGeometry().setFromPoints(arcPts);

    if (groundRayLineMesh) {
      const groundRayPts = [];
      const raySegs = 28;
      for (let i = 0; i <= raySegs; i++) {
        const r = (i / raySegs) * DOME_RADIUS;
        const x = Math.sin(azRad) * r;
        const z = -Math.cos(azRad) * r;
        groundRayPts.push(new THREE.Vector3(x, getGroundY(x, z) + 0.05, z));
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

    const isBelow = altDeg < 0;
    altWedgeMat.color.setHex(isBelow ? 0xd89652 : 0xd8cfc0);
    altWedgeMat.opacity = isBelow ? 0.16 : 0.15;
    altArcMat.color.setHex(isBelow ? 0xe5a45c : 0xeae2d0);
    sightlineMat.color.setHex(isBelow ? 0xe5a45c : 0xeef5ff);

    if (labels.altAngle) {
      const midAlt = altRad * 0.5;
      const rLbl = rWedge + 0.72;
      labels.altAngle.worldPos.set(
        rLbl * Math.cos(midAlt) * sinAz,
        rLbl * Math.sin(midAlt) + (absAlt < 8 ? (isBelow ? -0.45 : 0.45) : 0),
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
        labels.rise.worldPos.copy(riseMarkerMesh.position).add(new THREE.Vector3(0, 0.52, 0));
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
        labels.transit.worldPos.copy(transitMarkerMesh.position).add(new THREE.Vector3(0, 0.55, 0));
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
        labels.set.worldPos.copy(setMarkerMesh.position).add(new THREE.Vector3(0, 0.52, 0));
        labels.set.el.textContent = `${lang === 'tr' ? 'BATIŞ' : 'SET'} ${formatLocalHHMM(track.setEvent.date)}`;
        labels.set.visible = true;
      }
    } else {
      setMarkerMesh.visible = false;
      if (labels.set) labels.set.visible = false;
    }
  }

  function flyToPreset(presetName, instant = false) {
    if (!initialized || !domeCamera || !domeControls) return;
    activePreset = presetName;
    presetBtns.forEach((b) => b.classList.toggle('active', b.dataset.preset === presetName));
    refreshHintRail();

    const azDeg = lastFrameState?.telemetry ? lastFrameState.telemetry.azimuthDeg : 150;
    const altDeg = lastFrameState?.telemetry ? lastFrameState.telemetry.altitudeDeg : 35;

    const toPos = new THREE.Vector3();
    const toTarget = new THREE.Vector3(0, 2.2, 0);
    let toFov = EXTERIOR_FOV;

    if (presetName === 'center') {
      const lookAlt = THREE.MathUtils.clamp(altDeg, -36, 84);
      azAltToDomeVec(azDeg, lookAlt, 1.0, _tmpLook);
      toTarget.copy(CENTER_EYE);
      toPos.copy(CENTER_EYE).addScaledVector(_tmpLook, -0.04);
      targetCenterFov = CENTER_DEFAULT_FOV;
      toFov = CENTER_DEFAULT_FOV;
    } else if (presetName === 'top') {
      toPos.set(0, 25.0, 0.8);
      toTarget.set(0, 0, 0);
    } else if (presetName === 'horizon') {
      const sideAz = (azDeg - 78) * DEG2RAD;
      const dist = 20.5;
      toPos.set(Math.sin(sideAz) * dist, altDeg < 0 ? 1.8 : 4.2, -Math.cos(sideAz) * dist);
      toTarget.set(0, altDeg < 0 ? 0.6 : 2.8, 0);
    } else {
      const camAz = (azDeg - 58) * DEG2RAD;
      const dist = 21.8;
      const elevY = altDeg < -6 ? 7.2 : 11.2;
      toPos.set(Math.sin(camAz) * dist, elevY, -Math.cos(camAz) * dist);
      toTarget.set(0, altDeg < -6 ? 0.8 : 2.3, 0);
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

    // 1. Exact Live Per-Frame Sun Horizontal Position (ZERO 5-minute lag!)
    const aNow = Astronomy.MakeTime(lastSimDate);
    const obsNow = new Astronomy.Observer(topo.latDeg, topo.lonDeg, topo.elevMeters || 0);
    const eqSunLive = Astronomy.Equator(Astronomy.Body.Sun, aNow, obsNow, true, true);
    const horSunLive = Astronomy.Horizon(aNow, obsNow, eqSunLive.ra, eqSunLive.dec, 'normal');
    const sunAz = horSunLive.azimuth;
    const sunAlt = horSunLive.altitude;
    azAltToDomeVec(sunAz, sunAlt, 1.0, _sunVec);
    domeShellMat.uniforms.uSunDir.value.copy(_sunVec);
    domeShellMat.uniforms.uSunAltDeg.value = sunAlt;
    updateBackdropAtmosphere(sunAlt);

    const dayFactor = THREE.MathUtils.smoothstep(sunAlt, -4, 14);
    const starNightAlpha = THREE.MathUtils.lerp(1.0, 0.0, THREE.MathUtils.smoothstep(sunAlt, -8, 6));
    computeEqjToHorizQuaternion(
      lastSimDate,
      topo.latDeg,
      topo.lonDeg,
      topo.elevMeters || 0,
      _domeSkyQuat
    );
    if (domeStarsGroup) {
      domeStarsGroup.quaternion.copy(_domeSkyQuat);
    }
    if (domeInnerStars) {
      domeInnerStars.uniforms.uOpacity.value = starNightAlpha * 0.94;
      domeInnerStars.uniforms.uMagLimit.value = THREE.MathUtils.lerp(3.2, 5.95, starNightAlpha);
      domeInnerStars.points.visible = starNightAlpha > 0.02;
    }
    if (domeOuterStars) {
      domeOuterStars.uniforms.uOpacity.value = starNightAlpha * 0.56;
      domeOuterStars.points.visible = starNightAlpha > 0.02;
    }

    // 1b. Real-Time Live Solar System Planets in 60 FPS lockstep with stars (ZERO 60-second lag!)
    const simMs = lastSimDate.getTime();
    if (!Number.isFinite(lastDomeMagMs) || Math.abs(simMs - lastDomeMagMs) > 6 * 3600 * 1000) {
      lastDomeMagMs = simMs;
      domeMagCache = null;
    }
    if (!Number.isFinite(lastDomeCoarseMs) || Math.abs(simMs - lastDomeCoarseMs) > 15000) {
      lastDomeCoarseMs = simMs;
      cachedDomePlanets = computeCoarsePlanetsEqj(lastSimDate, domeMagCache, 'topocentric');
      if (!domeMagCache) {
        domeMagCache = {};
        for (let i = 0; i < cachedDomePlanets.length; i++) {
          domeMagCache[cachedDomePlanets[i].id] = cachedDomePlanets[i].mag;
        }
      }
    }
    for (let i = 0; i < domePlanetEntries.length; i++) {
      const entry = domePlanetEntries[i];
      const st = cachedDomePlanets[i];
      const isCurrentTarget = st && st.id === frameState.targetId;
      if (!st || isCurrentTarget) {
        entry.group.visible = false;
        if (entry.label) entry.label.visible = false;
        continue;
      }
      _domePlanetDir.copy(st.dirEqj).applyQuaternion(_domeSkyQuat).normalize();
      const altDeg = Math.asin(THREE.MathUtils.clamp(_domePlanetDir.y, -1, 1)) * (180 / Math.PI);
      const showOnDome = altDeg > 0.3;
      entry.group.visible = showOnDome;
      if (showOnDome) {
        entry.group.position.copy(_domePlanetDir).multiplyScalar(DOME_RADIUS - 0.02);
        const bright = THREE.MathUtils.clamp((2.6 - st.mag) / 6.5, 0.15, 1.25);
        const dotScale = 0.62 + bright * 0.72;
        entry.dotMesh.scale.setScalar(dotScale);
        const haloScale = 0.42 + bright * 0.78;
        entry.halo.scale.set(haloScale, haloScale, 1);

        const isVenus = entry.spec.id === 'venus';
        entry.halo.material.opacity = isVenus
          ? THREE.MathUtils.lerp(0.92, 0.28, dayFactor)
          : THREE.MathUtils.lerp(0.88, 0.14, dayFactor);

        const isNakedEye = st.mag < 3.6;
        if (entry.label) {
          entry.label.visible = isNakedEye;
          if (isNakedEye) {
            entry.label.worldPos.copy(entry.group.position).add(new THREE.Vector3(0, 0.44, 0));
            const pName = lang === 'tr' ? st.nameTr : st.nameEn;
            entry.label.el.textContent = `${pName} · ${altDeg.toFixed(0)}°`;
          }
        }
      } else if (entry.label) {
        entry.label.visible = false;
      }
    }

    if (sceneAmbientLight) {
      sceneAmbientLight.intensity = THREE.MathUtils.lerp(0.14, 0.62, dayFactor);
    }

    const showSun = sunAlt > -18;
    sunMarkerGroup.visible = showSun;
    if (showSun) {
      azAltToDomeVec(sunAz, sunAlt, DOME_RADIUS + 0.06, sunMarkerGroup.position);
      sunMarkerGroup.scale.setScalar(sunAlt >= 0 ? 1.0 : 0.72);
      if (labels.sun) {
        labels.sun.worldPos.copy(sunMarkerGroup.position).add(new THREE.Vector3(0, 0.58, 0));
        labels.sun.visible = true;
      }
    } else if (labels.sun) {
      labels.sun.visible = false;
    }

    // 2. Real 3D Tracked Target at exact (az, alt) + Always-Present Real Moon + Real Planet Textures!
    azAltToDomeVec(topo.azimuthDeg, topo.altitudeDeg, DOME_RADIUS, _tmpPos);
    targetGroup.position.copy(_tmpPos);
    _tmpNorm.copy(_tmpPos).normalize();
    _moonDirUnit.copy(_tmpNorm);
    targetReticleRing.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), _tmpNorm);

    const isMoon = frameState.targetId === 'moon';
    const isPlanet = Boolean(PLANET_TEXTURES[frameState.targetId]);

    // Real Moon topocentric state (ALWAYS computed so companion Moon & nighttime meadow moonlight are 100% real!)
    const realMoonTopo = isMoon
      ? topo
      : computeTopocentricObservation(
          lastSimDate,
          topo.latDeg,
          topo.lonDeg,
          topo.elevMeters || 0,
          frameState.ephemeris || null,
          5
        );
    const realMoonIllum =
      frameState.ephemeris && Number.isFinite(frameState.ephemeris.illumination)
        ? frameState.ephemeris.illumination
        : (Number.isFinite(realMoonTopo.illumination) ? realMoonTopo.illumination : 0.5);

    if (isMoon && realMoonTopo.eastTangentScene && realMoonTopo.zenithScene && realMoonTopo.northTangentScene) {
      moonOrientGroup.visible = true;
      planetTargetMesh.visible = false;
      planetTargetRingMesh.visible = false;
      if (companionMoonGroup) companionMoonGroup.visible = false;
      if (labels.companionMoon) labels.companionMoon.visible = false;

      _southVec.copy(realMoonTopo.northTangentScene).negate();
      _basisMat.makeBasis(realMoonTopo.eastTangentScene, realMoonTopo.zenithScene, _southVec);
      _basisMat.transpose();
      moonOrientGroup.quaternion.setFromRotationMatrix(_basisMat);

      if (frameState.ephemeris && frameState.ephemeris.sunDirScene) {
        const exactSunDome = frameState.ephemeris.sunDirScene.clone().applyMatrix4(_basisMat).normalize();
        moonLight.position.copy(exactSunDome).multiplyScalar(32);
      } else {
        moonLight.position.copy(_sunVec).multiplyScalar(32);
      }
      moonMesh.material.color.setHex(0xffffff);
      moonMesh.scale.setScalar(1.0);
    } else {
      moonLight.position.copy(_sunVec).multiplyScalar(32);
      if (isPlanet) {
        moonOrientGroup.visible = false;
        planetTargetMesh.visible = true;
        planetTargetRingMesh.visible = frameState.targetId === 'saturn';
        if (activeDomePlanetTexId !== frameState.targetId) {
          activeDomePlanetTexId = frameState.targetId;
          if (!domePlanetTexCache[activeDomePlanetTexId]) {
            const loader = new THREE.TextureLoader();
            const tex = loader.load(PLANET_TEXTURES[activeDomePlanetTexId]);
            tex.colorSpace = THREE.SRGBColorSpace;
            domePlanetTexCache[activeDomePlanetTexId] = tex;
          }
          planetTargetMesh.material.map = domePlanetTexCache[activeDomePlanetTexId];
          planetTargetMesh.material.needsUpdate = true;
        }
      } else {
        // ISS target marker
        moonOrientGroup.visible = false;
        planetTargetMesh.visible = true;
        planetTargetRingMesh.visible = false;
        if (activeDomePlanetTexId !== 'iss') {
          activeDomePlanetTexId = 'iss';
          planetTargetMesh.material.map = null;
          planetTargetMesh.material.color.setHex(0xb5e8ff);
          planetTargetMesh.material.needsUpdate = true;
        }
      }
      if (isPlanet) planetTargetMesh.material.color.setHex(0xffffff);

      // Show the REAL 3D Moon on the dome whenever it is above the horizon!
      if (companionMoonGroup) {
        const showCompMoon = realMoonTopo.altitudeDeg > -1.0;
        companionMoonGroup.visible = showCompMoon;
        if (showCompMoon) {
          azAltToDomeVec(realMoonTopo.azimuthDeg, realMoonTopo.altitudeDeg, DOME_RADIUS - 0.04, companionMoonGroup.position);
          if (realMoonTopo.eastTangentScene && realMoonTopo.zenithScene && realMoonTopo.northTangentScene) {
            _domeMoonSouth.copy(realMoonTopo.northTangentScene).negate();
            _domeMoonBasisMat.makeBasis(realMoonTopo.eastTangentScene, realMoonTopo.zenithScene, _domeMoonSouth).transpose();
            companionMoonOrient.quaternion.setFromRotationMatrix(_domeMoonBasisMat);
          }
          if (labels.companionMoon) {
            labels.companionMoon.visible = true;
            labels.companionMoon.worldPos.copy(companionMoonGroup.position).add(new THREE.Vector3(0, 0.56, 0));
            labels.companionMoon.el.textContent = `${lang === 'tr' ? 'Ay' : 'Moon'} · +${Math.max(0, realMoonTopo.altitudeDeg).toFixed(0)}°`;
          }
        } else if (labels.companionMoon) {
          labels.companionMoon.visible = false;
        }
      }
    }

    targetHaloSprite.material.opacity = topo.isAboveHorizon ? 0.72 : 0.36;

    const isBelow = !topo.isAboveHorizon;
    subHorizonGroup.visible = isBelow;

    // 3. Position Child + Telescope on the curved grassy ground so Telescope Barrel is 100% COLLINEAR
    //    with the (0, 0, 0) -> Target Sightline and Altitude Wedge!
    let obsPos = { x: 0, y: HILL_PEAK_Y, z: 0 };
    if (childTelescopeRig) {
      obsPos = childTelescopeRig.updatePose(topo.azimuthDeg, topo.altitudeDeg, _tmpPos);
    }

    if (terrainMat) {
      // Smooth physical 4-stage Day / Golden-Hour / Twilight / Moonlit-Night brightness curve
      // driven strictly by the REAL Sun and REAL Moon (never by a selected planet!):
      const twiGrass = THREE.MathUtils.smoothstep(sunAlt, -14, -2) * (1 - THREE.MathUtils.smoothstep(sunAlt, -2, 10));
      const goldGrass = THREE.MathUtils.smoothstep(sunAlt, -4, 3) * (1 - THREE.MathUtils.smoothstep(4, 16, sunAlt));
      const moonAltFactor = realMoonTopo.isAboveHorizon ? THREE.MathUtils.smoothstep(realMoonTopo.altitudeDeg, 0, 45) : 0.0;
      const moonNightLift = moonAltFactor * (0.30 + 0.70 * realMoonIllum) * (1 - dayFactor);

      terrainMat.color.setRGB(
        THREE.MathUtils.lerp(0.14, 0.76, dayFactor) + twiGrass * 0.06 + goldGrass * 0.22,
        THREE.MathUtils.lerp(0.30, 1.00, dayFactor) + twiGrass * 0.12 + goldGrass * 0.18 + moonNightLift * 0.14,
        THREE.MathUtils.lerp(0.18, 0.56, dayFactor) + twiGrass * 0.08 + moonNightLift * 0.08
      );
      terrainMat.emissive.setRGB(
        THREE.MathUtils.lerp(0.022, 0.16, dayFactor) + goldGrass * 0.06,
        THREE.MathUtils.lerp(0.085, 0.36, dayFactor) + twiGrass * 0.04 + goldGrass * 0.07 + moonNightLift * 0.055,
        THREE.MathUtils.lerp(0.036, 0.12, dayFactor) + moonNightLift * 0.028
      );
      terrainMat.emissiveIntensity =
        THREE.MathUtils.lerp(0.42, 0.85, dayFactor) + moonNightLift * 0.22 + goldGrass * 0.14;

      if (isBelow !== lastTerrainSubState) {
        lastTerrainSubState = isBelow;
        terrainMat.transparent = isBelow;
        terrainMat.opacity = isBelow ? 0.68 : 1.0;
        terrainMat.needsUpdate = true;
      }
    }
    if (hemiSkyLight) {
      const goldHemi = THREE.MathUtils.smoothstep(sunAlt, -4, 3) * (1 - THREE.MathUtils.smoothstep(4, 16, sunAlt));
      hemiSkyLight.intensity = THREE.MathUtils.lerp(0.24, 1.48, dayFactor) + goldHemi * 0.28;
      hemiSkyLight.color.setRGB(
        THREE.MathUtils.lerp(0.22, 0.78, dayFactor) + goldHemi * 0.35,
        THREE.MathUtils.lerp(0.34, 0.90, dayFactor) + goldHemi * 0.18,
        THREE.MathUtils.lerp(0.58, 1.00, dayFactor)
      );
      hemiSkyLight.groundColor.setRGB(
        THREE.MathUtils.lerp(0.06, 0.28, dayFactor),
        THREE.MathUtils.lerp(0.16, 0.64, dayFactor),
        THREE.MathUtils.lerp(0.08, 0.22, dayFactor)
      );
    }
    if (grassTuftsMat) {
      const twiGrass = THREE.MathUtils.smoothstep(sunAlt, -12, 2) * (1 - THREE.MathUtils.smoothstep(sunAlt, 2, 14));
      const goldGrass = THREE.MathUtils.smoothstep(sunAlt, -4, 3) * (1 - THREE.MathUtils.smoothstep(4, 16, sunAlt));
      grassTuftsMat.color.setRGB(
        THREE.MathUtils.lerp(0.08, 0.48, dayFactor) + goldGrass * 0.14,
        THREE.MathUtils.lerp(0.22, 0.90, dayFactor) + twiGrass * 0.06 + goldGrass * 0.12,
        THREE.MathUtils.lerp(0.11, 0.36, dayFactor)
      );
    }

    // Unified (0, 0, 0) -> Moon Sightline Beam (passes straight through the Telescope Pivot & Barrel!)
    const sightArr = sightlineGeom.attributes.position.array;
    sightArr[0] = 0; sightArr[1] = 0; sightArr[2] = 0;
    sightArr[3] = _tmpPos.x; sightArr[4] = _tmpPos.y; sightArr[5] = _tmpPos.z;
    sightlineGeom.attributes.position.needsUpdate = true;

    // Vertical Plumb Line from Moon straight down to the curved grassy earth
    const groundFootY = getGroundY(_tmpPos.x, _tmpPos.z);
    const plumbArr = plumbGeom.attributes.position.array;
    plumbArr[0] = _tmpPos.x; plumbArr[1] = groundFootY + 0.03; plumbArr[2] = _tmpPos.z;
    plumbArr[3] = _tmpPos.x; plumbArr[4] = _tmpPos.y; plumbArr[5] = _tmpPos.z;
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

    // 4. Floating 3D labels
    if (labels.observer) {
      labels.observer.worldPos.set(obsPos.x, obsPos.y - 0.35, obsPos.z);
    }
    if (labels.target && frameState.targetSpec) {
      const tName = lang === 'tr' ? frameState.targetSpec.nameTr : frameState.targetSpec.nameEn;
      _tmpLook.set(0, 1, 0).applyQuaternion(domeCamera.quaternion);
      labels.target.worldPos.copy(_tmpPos).addScaledVector(_tmpLook, 1.08);
      labels.target.el.textContent = `${tName.toUpperCase()} · ${topo.altitudeDeg >= 0 ? '+' : ''}${topo.altitudeDeg.toFixed(1)}°`;
      labels.target.el.classList.toggle('below', isBelow);
    }
    if (labels.azAngle) {
      labels.azAngle.el.textContent = `AZ ${topo.azimuthDeg.toFixed(1)}° ${formatCardinal(topo.azimuthDeg, lang)}`;
    }
    if (labels.altAngle) {
      labels.altAngle.el.textContent = `ALT ${topo.altitudeDeg >= 0 ? '+' : ''}${topo.altitudeDeg.toFixed(1)}°`;
    }

    // 5. Pulse ring follows observer gently on the hilltop
    if (pulseRingMesh) {
      const p = (nowMs * 0.00042) % 1;
      const sc = 0.68 + p * 1.9;
      pulseRingMesh.position.set(obsPos.x, obsPos.y + 0.03, obsPos.z);
      pulseRingMesh.scale.setScalar(sc);
      pulseRingMesh.material.opacity = (1 - p) * (1 - p) * 0.24;
    }

    // 6. Smooth preset camera transition + Center-View FOV & figure visibility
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
    lastDomeCoarseMs = NaN;
    lastBuiltAz = NaN;
    lastBuiltAlt = NaN;
    lastBgSunBucket = NaN;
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
    lastDomeCoarseMs = NaN;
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
