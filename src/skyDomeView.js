import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls';
import { computeDiurnalSkyTrack } from './ephemerisService.js';

/**
 * Observatory-Grade 3D Celestial Hemisphere Sky-Dome View.
 *
 * Models the observer's exact local horizontal vault as an interactive 3D hemisphere:
 *   - Observer ("BİZ / OBSERVER") stands at the exact center (0, 0, 0) of a precision 360° horizon compass.
 *   - Coordinate basis (Right-Handed Astronomical Horizontal ENU):
 *       -Z = North (0°), +X = East (90°), +Z = South (180°), -X = West (270°), +Y = Zenith (+90°).
 *   - Real textured, real-time phase-lit 3D Moon positioned directly on the inclined hemisphere dome
 *     at its exact topocentric (Azimuth, Altitude), lit by the real live Sun horizontal direction.
 *   - Live 24-hour curved diurnal sky trajectory across the dome (above-horizon luminous curve,
 *     below-horizon dashed arc, Rise / Culmination / Set 3D markers & local times).
 *   - Live 3D geometric sightline, swept ground Azimuth sector (North -> Az), and vertical
 *     Altitude elevation wedge (Horizon -> Alt) with crisp native HiDPI projected telemetry labels.
 */

const DOME_RADIUS = 10.0;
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

// Custom GLSL Obsidian-Glass Ground Horizon Disc with subtle radial altitude rings & cardinal axes
const HORIZON_VERT = /* glsl */ `
varying vec3 vPos;
void main() {
  vPos = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const HORIZON_FRAG = /* glsl */ `
uniform float uRadius;
uniform float uSubHorizonActive;
varying vec3 vPos;

void main() {
  float r = length(vPos.xz) / uRadius;
  if (r > 1.0) discard;

  // Deep obsidian-glass radial tone
  vec3 baseCol = mix(vec3(0.042, 0.048, 0.060), vec3(0.016, 0.020, 0.028), pow(r, 0.72));

  // Subtle concentric rings at cos(15°), cos(30°), cos(45°), cos(60°), cos(75°)
  float ringGlow = 0.0;
  float rings[5];
  rings[0] = 0.2588; // 75 deg
  rings[1] = 0.5000; // 60 deg
  rings[2] = 0.7071; // 45 deg
  rings[3] = 0.8660; // 30 deg
  rings[4] = 0.9659; // 15 deg
  for (int i = 0; i < 5; i++) {
    float d = abs(r - rings[i]);
    ringGlow += smoothstep(0.0055, 0.0008, d) * 0.065;
  }

  // Crisp cardinal N-S and E-W axes
  float axX = smoothstep(0.026, 0.005, abs(vPos.x)) * smoothstep(0.03, 0.09, r);
  float axZ = smoothstep(0.026, 0.005, abs(vPos.z)) * smoothstep(0.03, 0.09, r);
  float cardinalGlow = max(axX, axZ) * 0.075;

  // Soft outer rim sheen
  float rim = smoothstep(0.955, 0.998, r) * 0.16;

  vec3 col = baseCol + vec3(0.78, 0.84, 0.94) * (ringGlow + cardinalGlow) + vec3(0.84, 0.82, 0.78) * rim;
  float alpha = mix(0.76, 0.54, uSubHorizonActive) * (0.90 + 0.10 * smoothstep(0.92, 1.0, r));
  gl_FragColor = vec4(col, alpha);
}
`;

// Custom GLSL Translucent Frosted-Glass Celestial Hemisphere Shell
const DOME_VERT = /* glsl */ `
varying vec3 vNormalW;
varying vec3 vPosW;
void main() {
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

void main() {
  vec3 N = normalize(vNormalW);
  vec3 V = normalize(cameraPosition - vPosW);
  float ndotv = abs(dot(N, V));
  float fresnel = pow(1.0 - ndotv, 2.35);

  float altFrac = clamp(normalize(vPosW).y, 0.0, 1.0);

  // Restrained, real-time local sky tint driven by Sun altitude
  float twilight = smoothstep(-16.0, 2.0, uSunAltDeg) * (1.0 - smoothstep(2.0, 18.0, uSunAltDeg));
  float daylight = smoothstep(-2.0, 18.0, uSunAltDeg);

  vec3 nightTint = mix(vec3(0.07, 0.10, 0.16), vec3(0.02, 0.03, 0.06), pow(altFrac, 0.65));
  vec3 twilightTint = mix(vec3(0.22, 0.18, 0.24), vec3(0.07, 0.12, 0.24), pow(altFrac, 0.55));
  vec3 dayTint = mix(vec3(0.18, 0.28, 0.44), vec3(0.08, 0.16, 0.30), pow(altFrac, 0.55));

  vec3 skyCol = mix(nightTint, twilightTint, twilight * 0.72);
  skyCol = mix(skyCol, dayTint, daylight * 0.52);

  // Subtle directional glow toward Sun's azimuth during twilight / daylight
  float sunAlign = pow(max(dot(normalize(vPosW), normalize(uSunDir)), 0.0), 4.0);
  skyCol += vec3(0.45, 0.34, 0.22) * sunAlign * (twilight * 0.32 + daylight * 0.14);

  // Crisp Fresnel architectural glass rim + subtle horizon base band
  float horizonBand = pow(1.0 - altFrac, 5.0) * 0.22;
  vec3 rimCol = vec3(0.76, 0.83, 0.95);
  vec3 finalCol = skyCol + rimCol * (fresnel * 0.34 + horizonBand * 0.45);
  float alpha = clamp(0.045 + fresnel * 0.23 + horizonBand * 0.12 + daylight * 0.05, 0.04, 0.34);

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
  let horizonMat = null;
  let domeShellMat = null;
  let subHorizonGroup = null;
  let pulseRingMesh = null;
  let obsCenterGroup = null;
  let childTelescopeRig = null;

  let targetGroup = null;
  let moonMesh = null;
  let moonLight = null;
  let targetHaloSprite = null;
  let targetReticleRing = null;
  let sunMarkerGroup = null;

  let sightlineGeom = null;
  let sightlineMat = null;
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

  const CENTER_EYE = new THREE.Vector3(0, 0.96, 0);
  const EXTERIOR_FOV = 40;
  const CENTER_DEFAULT_FOV = 64;
  let targetCenterFov = CENTER_DEFAULT_FOV;
  let pinchStartDist = 0;
  let pinchStartFov = CENTER_DEFAULT_FOV;

  // Projected DOM labels registry
  const labels = {};
  const _projV = new THREE.Vector3();
  const _tmpPos = new THREE.Vector3();
  const _tmpNorm = new THREE.Vector3();
  const _tmpLook = new THREE.Vector3();
  const _sunVec = new THREE.Vector3(1, 0.2, 0);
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
   * Sculpted Museum-Grade 3D Miniature: Child Peering Through a Refractor Telescope at (0, 0, 0).
   * Built in local -Z forward space so `root.rotation.y = -azRad` tracks any Azimuth,
   * while `tubePivot.rotation.x = clampedAltRad` aims the telescope & child's gaze at live Altitude!
   */
  function createObserverChildTelescopeModel() {
    const root = new THREE.Group();

    // Refined architectural planetarium material palette (matte wool/porcelain + pearl OTA + satin brass)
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

    // Helper: orient a slender cylinder cleanly between two 3D points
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

    // =========================================================================
    // A. PRECISION REFRACTOR TELESCOPE ON 3-LEGGED TRIPOD (centered on x=0, z=0)
    // =========================================================================
    const tripodTop = new THREE.Vector3(0, 0.84, 0);
    const legAngles = [0, (2 * Math.PI) / 3, (4 * Math.PI) / 3]; // 1 leg forward (-Z), 2 splayed back-left/right
    const trayY = 0.44;
    const trayCenter = new THREE.Vector3(0, trayY, 0);

    for (let i = 0; i < 3; i++) {
      const a = legAngles[i];
      const fx = Math.sin(a) * 0.43;
      const fz = -Math.cos(a) * 0.43;
      const topOff = new THREE.Vector3(Math.sin(a) * 0.055, 0.83, -Math.cos(a) * 0.055);
      const footPos = new THREE.Vector3(fx, 0.025, fz);
      addStrut(root, topOff, footPos, 0.021, 0.015, tripodMat, 10);

      // Rubberized footpad
      const pad = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.028, 0.028, 12), mountDarkMat);
      pad.position.set(fx, 0.014, fz);
      root.add(pad);

      // Spreader strut to central eyepiece tray
      const midLeg = topOff.clone().lerp(footPos, 0.50);
      addStrut(root, trayCenter, midLeg, 0.009, 0.009, tripodMat, 8);
    }

    // Central accessory tray + mount hub
    const tray = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.095, 0.018, 24), mountDarkMat);
    tray.position.copy(trayCenter);
    root.add(tray);

    const mountHub = new THREE.Mesh(new THREE.CylinderGeometry(0.072, 0.086, 0.08, 24), mountDarkMat);
    mountHub.position.copy(tripodTop);
    root.add(mountHub);

    // Alt-Az U-Fork Yoke holding the optical tube at (0, 0.96, 0)
    const yokeBase = new THREE.Mesh(new THREE.BoxGeometry(0.19, 0.03, 0.075), mountDarkMat);
    yokeBase.position.set(0, 0.895, 0);
    root.add(yokeBase);

    for (const side of [-1, 1]) {
      const arm = new THREE.Mesh(new THREE.BoxGeometry(0.024, 0.12, 0.052), mountDarkMat);
      arm.position.set(side * 0.088, 0.945, 0);
      root.add(arm);
      const knob = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.026, 0.022, 16), brassMat);
      knob.rotation.z = Math.PI / 2;
      knob.position.set(side * 0.106, 0.96, 0);
      root.add(knob);
    }

    // Articulated Optical Tube Assembly (pivots around +X at (0, 0.96, 0))
    const tubePivot = new THREE.Group();
    tubePivot.position.set(0, 0.96, 0);
    root.add(tubePivot);

    // Main pearl-white refractor tube (aligned along Z: front = -Z, rear = +Z)
    const mainOta = new THREE.Mesh(new THREE.CylinderGeometry(0.064, 0.064, 0.86, 28), otaMat);
    mainOta.rotation.x = Math.PI / 2;
    mainOta.position.set(0, 0, -0.18);
    tubePivot.add(mainOta);

    // Satin brass decorative cradle rings
    for (const rz of [-0.08, 0.08]) {
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.068, 0.011, 10, 28), brassMat);
      ring.position.set(0, 0, rz);
      tubePivot.add(ring);
    }

    // Flared dew shield + recessed sapphire-coated objective lens at front (-Z)
    const dewShield = new THREE.Mesh(new THREE.CylinderGeometry(0.080, 0.074, 0.22, 28), otaMat);
    dewShield.rotation.x = Math.PI / 2;
    dewShield.position.set(0, 0, -0.68);
    tubePivot.add(dewShield);

    const frontTrim = new THREE.Mesh(new THREE.TorusGeometry(0.080, 0.008, 10, 28), brassMat);
    frontTrim.position.set(0, 0, -0.785);
    tubePivot.add(frontTrim);

    const objectiveLens = new THREE.Mesh(new THREE.CircleGeometry(0.072, 24), lensMat);
    objectiveLens.rotation.y = Math.PI; // Faces -Z (outward toward Moon)
    objectiveLens.position.set(0, 0, -0.76);
    tubePivot.add(objectiveLens);

    // Miniature optical finder scope mounted parallel on top of the OTA
    const finderTube = new THREE.Mesh(new THREE.CylinderGeometry(0.019, 0.015, 0.30, 16), mountDarkMat);
    finderTube.rotation.x = Math.PI / 2;
    finderTube.position.set(0, 0.125, -0.05);
    tubePivot.add(finderTube);
    for (const fz of [-0.11, 0.03]) {
      const stalk = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.006, 0.062, 8), brassMat);
      stalk.position.set(0, 0.092, fz);
      tubePivot.add(stalk);
    }

    // Focuser drawtube + dual brass focuser wheels at rear (+Z)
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

    // 90° Star Diagonal + Eyepiece Cup (angled gently upward for natural child viewing!)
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

    // =========================================================================
    // B. SCULPTED MINIATURE CHILD STARGAZER (standing right behind at z = +0.58)
    // =========================================================================
    const childGroup = new THREE.Group();
    childGroup.position.set(0, 0, 0.60);
    root.add(childGroup);

    // Boots & natural curious stance (left foot slightly forward toward tripod)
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

    // Legs (smooth tapered trousers from ankles to hips)
    addStrut(childGroup, new THREE.Vector3(-0.105, 0.09, -0.04), new THREE.Vector3(-0.082, 0.48, 0.0), 0.056, 0.042, pantsMat, 14);
    addStrut(childGroup, new THREE.Vector3(0.105, 0.09, 0.05), new THREE.Vector3(0.082, 0.48, 0.02), 0.056, 0.042, pantsMat, 14);

    // Articulated Upper Body Pivot (leans gently forward toward the telescope eyepiece!)
    const bodyPivot = new THREE.Group();
    bodyPivot.position.set(0, 0.47, 0.01);
    childGroup.add(bodyPivot);

    // Sculpted flared winter stargazing coat using smooth LatheGeometry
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

    // Cozy knitted scarf around collar + draped tail over back-left shoulder
    const scarfCollar = new THREE.Mesh(new THREE.TorusGeometry(0.088, 0.032, 12, 24), scarfMat);
    scarfCollar.rotation.x = Math.PI / 2;
    scarfCollar.position.set(0, 0.415, -0.008);
    bodyPivot.add(scarfCollar);

    const scarfTail = new THREE.Mesh(new THREE.CapsuleGeometry(0.025, 0.15, 6, 10), scarfMat);
    scarfTail.position.set(-0.085, 0.31, 0.085);
    scarfTail.rotation.set(0.32, 0.1, 0.24);
    bodyPivot.add(scarfTail);

    // Articulated Child Head + Cozy Knit Stargazer Beanie (tilts cleanly into eyepiece!)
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

    // Subtle nose profile facing -Z so child's gaze direction reads unmistakably
    const nose = new THREE.Mesh(new THREE.SphereGeometry(0.022, 12, 10), skinMat);
    nose.position.set(0, 0.135, -0.148);
    headPivot.add(nose);

    // Soft hair nape under beanie
    const hairBack = new THREE.Mesh(
      new THREE.SphereGeometry(0.148, 22, 16, 0, Math.PI * 2, 0, Math.PI * 0.56),
      hairMat
    );
    hairBack.position.set(0, 0.148, 0.005);
    hairBack.rotation.x = 0.55;
    headPivot.add(hairBack);

    // Iconic cozy knit stargazer beanie (dome + turned cuff + soft pom-pom)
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

    // Articulated Arms & Hands (right hand gently tuning the brass focuser, left hand steadying tube)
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

    // Right arm reaching up-forward to the right brass focuser wheel
    addArm(
      new THREE.Vector3(0.155, 0.34, -0.01),
      new THREE.Vector3(0.21, 0.24, -0.16),
      new THREE.Vector3(0.085, 0.36, -0.30)
    );
    // Left arm gently poised near the mount/tube
    addArm(
      new THREE.Vector3(-0.155, 0.34, -0.01),
      new THREE.Vector3(-0.20, 0.22, -0.15),
      new THREE.Vector3(-0.11, 0.33, -0.28)
    );

    // Dedicated soft localized monument key light (distance=6.2 -> zero effect on Moon at r=10!)
    const figureKeyLight = new THREE.PointLight(0xfff2e0, 2.2, 6.2, 1.8);
    figureKeyLight.position.set(1.2, 2.1, 1.4);
    root.add(figureKeyLight);

    const figureRimLight = new THREE.PointLight(0xaecbff, 1.1, 5.5, 1.8);
    figureRimLight.position.set(-1.3, 1.6, -1.2);
    root.add(figureRimLight);

    function updatePose(azDeg, altDeg) {
      const azRad = azDeg * DEG2RAD;
      root.rotation.y = -azRad;

      // Clamp telescope tube pitch realistically (-6° horizon search up to +76° near-zenith)
      const clampedAltDeg = THREE.MathUtils.clamp(altDeg, -6, 76);
      const clampedAltRad = clampedAltDeg * DEG2RAD;
      tubePivot.rotation.x = clampedAltRad;

      // Natural child body lean & head tilt following the eyepiece smoothly!
      const altNorm = THREE.MathUtils.clamp(clampedAltDeg / 76, 0, 1);
      bodyPivot.rotation.x = -(0.11 + altNorm * 0.15);
      headPivot.rotation.x = -0.10 + altNorm * 0.28;
    }

    return { root, updatePose };
  }

  function init3DScene() {
    if (initialized || !canvasEl || !canvasWrapEl) return;
    initialized = true;

    domeScene = new THREE.Scene();

    const w = Math.max(300, canvasWrapEl.clientWidth || window.innerWidth);
    const h = Math.max(240, canvasWrapEl.clientHeight || window.innerHeight);

    domeCamera = new THREE.PerspectiveCamera(40, w / h, 0.1, 200);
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
    domeControls.target.set(0, 2.2, 0);
    domeControls.enableDamping = true;
    domeControls.dampingFactor = 0.075;
    domeControls.enablePan = false;
    domeControls.minDistance = 4.2;
    domeControls.maxDistance = 34.0;
    domeControls.minPolarAngle = 0.04;
    domeControls.maxPolarAngle = Math.PI * 0.64; // Allow peeking cleanly beneath the horizon plane!
    domeControls.addEventListener('start', () => {
      if (_camAnim.active) {
        _camAnim.active = false;
        applyControlsForPreset(activePreset);
      }
    });

    canvasEl.addEventListener('dblclick', () => {
      flyToPreset(activePreset === 'center' ? 'center' : '3d');
    });

    // Smooth optical FOV zoom (28°..84°) when standing inside Center View ("Merkezden Bak")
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
    const starCount = 480;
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
    const starMat = new THREE.PointsMaterial({
      color: 0xdce6f7,
      size: 0.16,
      transparent: true,
      opacity: 0.55,
      sizeAttenuation: true,
      depthWrite: false,
    });
    domeScene.add(new THREE.Points(starGeom, starMat));

    // 2. Obsidian-Glass Ground Horizon Disc (y = 0)
    const horizonGeom = new THREE.CircleGeometry(DOME_RADIUS, 128);
    horizonGeom.rotateX(-Math.PI / 2);
    horizonMat = new THREE.ShaderMaterial({
      vertexShader: HORIZON_VERT,
      fragmentShader: HORIZON_FRAG,
      uniforms: {
        uRadius: { value: DOME_RADIUS },
        uSubHorizonActive: { value: 0.0 },
      },
      transparent: true,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const horizonDisc = new THREE.Mesh(horizonGeom, horizonMat);
    horizonDisc.renderOrder = 1;
    domeScene.add(horizonDisc);

    // 3. Precision Engraved 360° Compass Bezel Ring + Fine Vernier Ticks (every 2° / 10° / 30°)
    const outerRimLine = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints(createCirclePoints(DOME_RADIUS, 180, 0.01)),
      new THREE.LineBasicMaterial({ color: 0xc5bfb4, transparent: true, opacity: 0.68 })
    );
    domeScene.add(outerRimLine);

    const outerBezelLine = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints(createCirclePoints(DOME_RADIUS + 0.62, 180, 0.01)),
      new THREE.LineBasicMaterial({ color: 0x97a6bc, transparent: true, opacity: 0.22 })
    );
    domeScene.add(outerBezelLine);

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
        new THREE.LineBasicMaterial({ color: 0xb8c5d8, transparent: true, opacity: 0.42 })
      )
    );

    // Glowing North (0°) Chevron Pointer on Bezel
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
    northMesh.position.set(0, 0.025, -(DOME_RADIUS + 0.12));
    domeScene.add(northMesh);

    // 4. Translucent Frosted-Glass 3D Celestial Hemisphere Shell (y >= 0)
    const domeGeom = new THREE.SphereGeometry(DOME_RADIUS, 72, 40, 0, Math.PI * 2, 0, Math.PI * 0.5);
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
    domeScene.add(domeShell);

    // 5. Precision Spherical Coordinate Graticule (Almucantars + Azimuth Meridians + Zenith Crown)
    const altCircles = [15, 30, 45, 60, 75];
    for (const altDeg of altCircles) {
      const r = DOME_RADIUS * Math.cos(altDeg * DEG2RAD);
      const y = DOME_RADIUS * Math.sin(altDeg * DEG2RAD);
      const isKey = altDeg === 30 || altDeg === 60;
      const line = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(createCirclePoints(r, 128, y)),
        new THREE.LineBasicMaterial({
          color: isKey ? 0xb8c8de : 0x8ea2be,
          transparent: true,
          opacity: isKey ? 0.24 : 0.12,
          depthWrite: false,
        })
      );
      domeScene.add(line);
    }

    for (let azDeg = 0; azDeg < 360; azDeg += 30) {
      const isPrimary = azDeg % 90 === 0;
      const line = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(createMeridianPoints(azDeg, DOME_RADIUS, 48, 0, 90)),
        new THREE.LineBasicMaterial({
          color: isPrimary ? 0xc8d4e6 : 0x8ea2be,
          transparent: true,
          opacity: isPrimary ? 0.25 : 0.11,
          depthWrite: false,
        })
      );
      domeScene.add(line);
    }

    // Zenith Crown Reticle at (0, R, 0)
    const zenithRing = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints(createCirclePoints(0.32, 36, DOME_RADIUS + 0.02)),
      new THREE.LineBasicMaterial({ color: 0xc5bfb4, transparent: true, opacity: 0.65 })
    );
    domeScene.add(zenithRing);

    // Subtle Sub-Horizon Wireframe Bowl (becomes gently visible when target is below horizon!)
    subHorizonGroup = new THREE.Group();
    const subAlts = [-15, -30, -45];
    for (const altDeg of subAlts) {
      const r = DOME_RADIUS * Math.cos(altDeg * DEG2RAD);
      const y = DOME_RADIUS * Math.sin(altDeg * DEG2RAD);
      const g = new THREE.BufferGeometry().setFromPoints(createCirclePoints(r, 96, y));
      const l = new THREE.Line(
        g,
        new THREE.LineDashedMaterial({
          color: 0xd8a35a,
          dashSize: 0.35,
          gapSize: 0.35,
          transparent: true,
          opacity: 0.14,
          depthWrite: false,
        })
      );
      l.computeLineDistances();
      subHorizonGroup.add(l);
    }
    for (let azDeg = 0; azDeg < 360; azDeg += 90) {
      const g = new THREE.BufferGeometry().setFromPoints(createMeridianPoints(azDeg, DOME_RADIUS, 24, -60, 0));
      const l = new THREE.Line(
        g,
        new THREE.LineDashedMaterial({
          color: 0xd8a35a,
          dashSize: 0.35,
          gapSize: 0.35,
          transparent: true,
          opacity: 0.12,
          depthWrite: false,
        })
      );
      l.computeLineDistances();
      subHorizonGroup.add(l);
    }
    subHorizonGroup.visible = false;
    domeScene.add(subHorizonGroup);

    // 6. Observer Center Monument ("BİZ / OBSERVER") — Sculpted Child with Refractor Telescope at (0, 0, 0)
    obsCenterGroup = new THREE.Group();
    const obsBaseRing = new THREE.Mesh(
      new THREE.RingGeometry(0.68, 0.78, 64),
      new THREE.MeshBasicMaterial({ color: 0xc5bfb4, transparent: true, opacity: 0.42, side: THREE.DoubleSide })
    );
    obsBaseRing.rotation.x = -Math.PI / 2;
    obsBaseRing.position.y = 0.022;
    obsCenterGroup.add(obsBaseRing);

    const obsInnerDisc = new THREE.Mesh(
      new THREE.CircleGeometry(0.68, 64),
      new THREE.MeshBasicMaterial({ color: 0x0b0f17, transparent: true, opacity: 0.65, side: THREE.DoubleSide })
    );
    obsInnerDisc.rotation.x = -Math.PI / 2;
    obsInnerDisc.position.y = 0.018;
    obsCenterGroup.add(obsInnerDisc);

    // Sculpted 3D Child + Refractor Telescope on Tripod tracking the Moon in real time!
    childTelescopeRig = createObserverChildTelescopeModel();
    obsCenterGroup.add(childTelescopeRig.root);

    // Faint vertical Zenith axis ray rising from above the telescope mount to Zenith crown
    const zenithAxis = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 1.35, 0), new THREE.Vector3(0, DOME_RADIUS, 0)]),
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

    // Animated subtle pulsing ground radar wave around Observer
    pulseRingMesh = new THREE.Mesh(
      new THREE.RingGeometry(0.92, 1.0, 64),
      new THREE.MeshBasicMaterial({ color: 0xc5bfb4, transparent: true, opacity: 0.28, side: THREE.DoubleSide, depthWrite: false })
    );
    pulseRingMesh.rotation.x = -Math.PI / 2;
    pulseRingMesh.position.y = 0.025;
    obsCenterGroup.add(pulseRingMesh);
    domeScene.add(obsCenterGroup);

    // 7. Real 3D Phase-Lit Moon Positioned on the Inclined Hemisphere Surface!
    targetGroup = new THREE.Group();
    const moonLoader = new THREE.TextureLoader();
    const moonTex = moonLoader.load('/moon_1k.jpg');
    moonTex.colorSpace = THREE.SRGBColorSpace;
    moonTex.anisotropy = Math.min(8, domeRenderer.capabilities.getMaxAnisotropy());

    const moonMat = new THREE.MeshStandardMaterial({
      map: moonTex,
      roughness: 0.94,
      metalness: 0.0,
      emissive: new THREE.Color(0x1b2230),
      emissiveIntensity: 0.28, // Subtle realistic dark-side visibility on the dome
    });
    moonMesh = new THREE.Mesh(new THREE.SphereGeometry(0.52, 48, 36), moonMat);
    targetGroup.add(moonMesh);

    // Soft luminous halo behind Moon
    const haloTex = createSoftGlowSpriteTexture(
      'rgba(255, 253, 246, 0.72)',
      'rgba(218, 232, 252, 0.28)',
      'rgba(160, 192, 240, 0.06)'
    );
    targetHaloSprite = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: haloTex,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        opacity: 0.78,
      })
    );
    targetHaloSprite.scale.set(2.35, 2.35, 1);
    targetGroup.add(targetHaloSprite);

    // Tangent circular reticle ring hugging the dome surface right around the Moon
    targetReticleRing = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints(createCirclePoints(0.86, 64, 0)),
      new THREE.LineBasicMaterial({ color: 0xe6e8ec, transparent: true, opacity: 0.72, depthWrite: false })
    );
    targetReticleRing.rotation.x = Math.PI / 2;
    targetGroup.add(targetReticleRing);
    domeScene.add(targetGroup);

    // Real-Time Solar Phase Light illuminating the 3D Moon from the Sun's true local Az/Alt!
    moonLight = new THREE.DirectionalLight(0xfffdf6, 3.4);
    domeScene.add(moonLight);
    domeScene.add(new THREE.AmbientLight(0x88a4cc, 0.26));

    // 8. Live 3D Sun Marker on Dome
    sunMarkerGroup = new THREE.Group();
    const sunDot = new THREE.Mesh(
      new THREE.SphereGeometry(0.24, 24, 18),
      new THREE.MeshBasicMaterial({ color: 0xffe6a8 })
    );
    sunMarkerGroup.add(sunDot);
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
    domeScene.add(sunMarkerGroup);

    // 9. Geometric Sightline Beam, Ground Projection Foot & Plumb Line
    sightlineGeom = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 5, 0)]);
    sightlineMat = new THREE.LineBasicMaterial({ color: 0xeaf2ff, transparent: true, opacity: 0.88 });
    domeScene.add(new THREE.Line(sightlineGeom, sightlineMat));

    plumbGeom = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 5, 0)]);
    plumbMat = new THREE.LineDashedMaterial({
      color: 0xc5bfb4,
      dashSize: 0.24,
      gapSize: 0.20,
      transparent: true,
      opacity: 0.65,
    });
    const plumbLine = new THREE.Line(plumbGeom, plumbMat);
    plumbLine.computeLineDistances();
    plumbLine.name = 'PlumbLine';
    domeScene.add(plumbLine);

    groundRayGeom = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 0.03, -DOME_RADIUS)]);
    domeScene.add(
      new THREE.Line(
        groundRayGeom,
        new THREE.LineBasicMaterial({ color: 0x9ec0ea, transparent: true, opacity: 0.58 })
      )
    );

    groundFootRing = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints(createCirclePoints(0.28, 36, 0.03)),
      new THREE.LineBasicMaterial({ color: 0xc5bfb4, transparent: true, opacity: 0.78 })
    );
    domeScene.add(groundFootRing);

    // 10. Swept 3D Azimuth Sector (Ground Plane, 0° North clockwise to Azimuth)
    azSectorMesh = new THREE.Mesh(
      new THREE.BufferGeometry(),
      new THREE.MeshBasicMaterial({
        color: 0x7aaee8,
        transparent: true,
        opacity: 0.14,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    azSectorMesh.renderOrder = 3;
    domeScene.add(azSectorMesh);

    azArcLine = new THREE.Line(
      new THREE.BufferGeometry(),
      new THREE.LineBasicMaterial({ color: 0x9dc6f5, transparent: true, opacity: 0.86 })
    );
    domeScene.add(azArcLine);

    // 11. Swept 3D Altitude Wedge (Vertical Plane at Azimuth, 0° Horizon to Altitude)
    altWedgeMat = new THREE.MeshBasicMaterial({
      color: 0xd8cfc0,
      transparent: true,
      opacity: 0.15,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    altWedgeMesh = new THREE.Mesh(new THREE.BufferGeometry(), altWedgeMat);
    altWedgeMesh.renderOrder = 4;
    domeScene.add(altWedgeMesh);

    altArcMat = new THREE.LineBasicMaterial({ color: 0xe6decb, transparent: true, opacity: 0.90 });
    altArcLine = new THREE.Line(new THREE.BufferGeometry(), altArcMat);
    domeScene.add(altArcLine);

    // 12. 24-Hour Curved Sky Trajectory Arc (Above Horizon + Below Horizon + Rise/Transit/Set Markers)
    trackAboveLine = new THREE.Line(
      new THREE.BufferGeometry(),
      new THREE.LineBasicMaterial({ color: 0xe2ecfc, transparent: true, opacity: 0.78 })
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

    // 13. Projected HiDPI DOM Labels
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

    // Static positions for compass & altitude markers
    labels.north.worldPos.set(0, 0.22, -(DOME_RADIUS + 1.18));
    labels.east.worldPos.set(DOME_RADIUS + 1.18, 0.22, 0);
    labels.south.worldPos.set(0, 0.22, DOME_RADIUS + 1.18);
    labels.west.worldPos.set(-(DOME_RADIUS + 1.18), 0.22, 0);
    const rInter = (DOME_RADIUS + 1.05) * Math.SQRT1_2;
    labels.ne.worldPos.set(rInter, 0.16, -rInter);
    labels.se.worldPos.set(rInter, 0.16, rInter);
    labels.sw.worldPos.set(-rInter, 0.16, rInter);
    labels.nw.worldPos.set(-rInter, 0.16, -rInter);
    labels.zenith.worldPos.set(0, DOME_RADIUS + 0.55, 0);
    azAltToDomeVec(0, 30, DOME_RADIUS + 0.28, labels.alt30.worldPos);
    azAltToDomeVec(0, 60, DOME_RADIUS + 0.28, labels.alt60.worldPos);
    labels.observer.worldPos.set(0, -0.52, 0);
    labels.observer.el.title = 'Merkezden Bak';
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

  function rebuildAzimuthGeometry(azDeg) {
    const normAz = ((azDeg % 360) + 360) % 360;
    const azRad = normAz * DEG2RAD;
    const rSector = 5.4;
    const steps = Math.max(8, Math.ceil(normAz / 3));

    const verts = [];
    const arcPts = [];
    const y = 0.032;

    for (let i = 0; i <= steps; i++) {
      const a = (i / steps) * azRad;
      const x = Math.sin(a) * rSector;
      const z = -Math.cos(a) * rSector;
      arcPts.push(new THREE.Vector3(x, y + 0.008, z));
      if (i < steps) {
        const aNext = ((i + 1) / steps) * azRad;
        verts.push(
          0, y, 0,
          x, y, z,
          Math.sin(aNext) * rSector, y, -Math.cos(aNext) * rSector
        );
      }
    }

    azSectorMesh.geometry.dispose();
    const sGeom = new THREE.BufferGeometry();
    sGeom.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
    azSectorMesh.geometry = sGeom;

    azArcLine.geometry.dispose();
    azArcLine.geometry = new THREE.BufferGeometry().setFromPoints(arcPts);

    if (labels.azAngle) {
      const midA = azRad * 0.5;
      const rLbl = normAz < 18 ? rSector + 0.9 : rSector * 0.72;
      labels.azAngle.worldPos.set(Math.sin(midA) * rLbl, 0.25, -Math.cos(midA) * rLbl);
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
    altArcMat.color.setHex(isBelow ? 0xe5a45c : 0xece3d0);
    sightlineMat.color.setHex(isBelow ? 0xe5a45c : 0xeaf2ff);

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

    // Split into clean above-horizon and below-horizon polyline segments without cutting chords across the dome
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

    // Pick longest continuous above-horizon arc (or join cleanly) for smooth crisp rendering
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

    // Orient camera gracefully relative to the current Moon/Target azimuth so it is ALWAYS hero-framed!
    const azDeg = lastFrameState?.telemetry ? lastFrameState.telemetry.azimuthDeg : 150;
    const altDeg = lastFrameState?.telemetry ? lastFrameState.telemetry.altitudeDeg : 35;

    const toPos = new THREE.Vector3();
    const toTarget = new THREE.Vector3(0, 2.2, 0);
    let toFov = EXTERIOR_FOV;

    if (presetName === 'center') {
      // First-Person Observer View from the exact center (0, 0.96, 0) looking straight toward the Moon/Target!
      const lookAlt = THREE.MathUtils.clamp(altDeg, -36, 84);
      azAltToDomeVec(azDeg, lookAlt, 1.0, _tmpLook);
      toTarget.copy(CENTER_EYE);
      toPos.copy(CENTER_EYE).addScaledVector(_tmpLook, -0.04);
      targetCenterFov = CENTER_DEFAULT_FOV;
      toFov = CENTER_DEFAULT_FOV;
    } else if (presetName === 'top') {
      // Top-down Zenith star-chart perspective (North at top!)
      toPos.set(0, 24.5, 0.8);
      toTarget.set(0, 0, 0);
    } else if (presetName === 'horizon') {
      // Low side-elevation view perpendicular to the target's azimuth plane (showcases the Altitude wedge!)
      const sideAz = (azDeg - 78) * DEG2RAD;
      const dist = 20.5;
      toPos.set(Math.sin(sideAz) * dist, altDeg < 0 ? 1.8 : 4.2, -Math.cos(sideAz) * dist);
      toTarget.set(0, altDeg < 0 ? 0.5 : 3.0, 0);
    } else {
      // Hero 3/4 observatory perspective (~58° off the target azimuth so both Azimuth arc & Altitude wedge pop!)
      const camAz = (azDeg - 58) * DEG2RAD;
      const dist = 21.8;
      const elevY = altDeg < -6 ? 7.2 : 11.2;
      toPos.set(Math.sin(camAz) * dist, elevY, -Math.cos(camAz) * dist);
      toTarget.set(0, altDeg < -6 ? 0.8 : 2.4, 0);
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

    // Temporarily unlock OrbitControls distance & polar bounds during smooth fly-in/out!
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

    // Refresh 24-hour diurnal trajectory when target, location, or time shifts noticeably (> 5 min)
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

    // 1. Update Sun horizontal direction & dome sky shading
    const sunAz = cachedTrack ? cachedTrack.sunAzDeg : 180;
    const sunAlt = Number.isFinite(topo.sunAltitudeDeg) ? topo.sunAltitudeDeg : -20;
    azAltToDomeVec(sunAz, sunAlt, 1.0, _sunVec);
    domeShellMat.uniforms.uSunDir.value.copy(_sunVec);
    domeShellMat.uniforms.uSunAltDeg.value = sunAlt;
    moonLight.position.copy(_sunVec).multiplyScalar(30);

    // Position live Sun marker on dome (visible whenever Sun is above -18° twilight!)
    const showSun = sunAlt > -18;
    sunMarkerGroup.visible = showSun;
    if (showSun) {
      azAltToDomeVec(sunAz, sunAlt, DOME_RADIUS + 0.06, sunMarkerGroup.position);
      sunMarkerGroup.scale.setScalar(sunAlt >= 0 ? 1.0 : 0.72);
      if (labels.sun) {
        labels.sun.worldPos.copy(sunMarkerGroup.position).add(new THREE.Vector3(0, 0.56, 0));
        labels.sun.visible = true;
      }
    } else if (labels.sun) {
      labels.sun.visible = false;
    }

    // 2. Position real 3D Moon / Target directly on the curved hemisphere surface!
    azAltToDomeVec(topo.azimuthDeg, topo.altitudeDeg, DOME_RADIUS, _tmpPos);
    targetGroup.position.copy(_tmpPos);
    _tmpNorm.copy(_tmpPos).normalize();
    targetReticleRing.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), _tmpNorm);

    // Distinct subtle styling if observing non-Moon target while keeping real textured Moon for Moon!
    const isMoon = frameState.targetId === 'moon';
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
    targetHaloSprite.material.opacity = topo.isAboveHorizon ? 0.82 : 0.42;

    // Show sub-horizon guide bowl smoothly when target dips beneath horizon
    const isBelow = !topo.isAboveHorizon;
    subHorizonGroup.visible = isBelow;
    horizonMat.uniforms.uSubHorizonActive.value = isBelow ? 1.0 : 0.0;

    // 3. Update Child + Telescope live tracking pose, Sightline, Ground Projection & Angle Wedges
    if (childTelescopeRig) {
      childTelescopeRig.updatePose(topo.azimuthDeg, topo.altitudeDeg);
    }

    const sightArr = sightlineGeom.attributes.position.array;
    sightArr[0] = 0; sightArr[1] = 0.96; sightArr[2] = 0;
    sightArr[3] = _tmpPos.x; sightArr[4] = _tmpPos.y; sightArr[5] = _tmpPos.z;
    sightlineGeom.attributes.position.needsUpdate = true;

    const plumbArr = plumbGeom.attributes.position.array;
    plumbArr[0] = _tmpPos.x; plumbArr[1] = 0.03; plumbArr[2] = _tmpPos.z;
    plumbArr[3] = _tmpPos.x; plumbArr[4] = _tmpPos.y; plumbArr[5] = _tmpPos.z;
    plumbGeom.attributes.position.needsUpdate = true;
    const plumbObj = domeScene.getObjectByName('PlumbLine');
    if (plumbObj) plumbObj.computeLineDistances();

    groundFootRing.position.set(_tmpPos.x, 0.0, _tmpPos.z);

    const azRad = topo.azimuthDeg * DEG2RAD;
    const grArr = groundRayGeom.attributes.position.array;
    grArr[0] = 0; grArr[1] = 0.035; grArr[2] = 0;
    grArr[3] = Math.sin(azRad) * DOME_RADIUS;
    grArr[4] = 0.035;
    grArr[5] = -Math.cos(azRad) * DOME_RADIUS;
    groundRayGeom.attributes.position.needsUpdate = true;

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

    // 4. Update live floating 3D target & angle tags
    if (labels.target && frameState.targetSpec) {
      const tName = lang === 'tr' ? frameState.targetSpec.nameTr : frameState.targetSpec.nameEn;
      labels.target.worldPos.copy(_tmpPos).addScaledVector(_tmpNorm, 0.92).add(new THREE.Vector3(0, 0.36, 0));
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
      const sc = 0.35 + p * 2.15;
      pulseRingMesh.scale.setScalar(sc);
      pulseRingMesh.material.opacity = (1 - p) * (1 - p) * 0.32;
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

    // Hide center child/telescope monument & soften center sightline when camera is inside the dome!
    const distFromCenter = domeCamera.position.distanceTo(CENTER_EYE);
    const isInsideCenter = distFromCenter < 3.4;
    if (obsCenterGroup) {
      obsCenterGroup.visible = !isInsideCenter;
    }
    if (labels.observer) {
      labels.observer.visible = !isInsideCenter;
    }
    if (sightlineMat) {
      sightlineMat.opacity = isInsideCenter ? 0.28 : 0.88;
    }
    if (azSectorMesh && azSectorMesh.material) {
      azSectorMesh.material.opacity = isInsideCenter ? 0.08 : 0.14;
    }
    if (altWedgeMat) {
      altWedgeMat.opacity = isInsideCenter ? 0.08 : (isBelow ? 0.16 : 0.15);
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

  // Wire controls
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
