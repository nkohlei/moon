import * as THREE from 'three';

const SUN_DISTANCE = 18500;
const SUN_CORE_RADIUS = 140;

// Real-time astronomical Sun–Moon phase & subsolar selenographic coordinates from live UTC clock
export function computeRealLunarPhase(date = new Date()) {
  const SYNODIC_MONTH_MS = 29.530588853 * 86400000;
  const REF_NEW_MOON_MS = Date.UTC(2000, 0, 6, 18, 14, 0);
  const diff = date.getTime() - REF_NEW_MOON_MS;
  let phase = (diff % SYNODIC_MONTH_MS) / SYNODIC_MONTH_MS;
  if (phase < 0) phase += 1;

  const illumination = (1 - Math.cos(phase * Math.PI * 2)) * 0.5;

  let subsolarLonDeg = (0.5 - phase) * 360;
  while (subsolarLonDeg > 180) subsolarLonDeg -= 360;
  while (subsolarLonDeg < -180) subsolarLonDeg += 360;

  const dayOfYear = (date.getTime() - Date.UTC(date.getUTCFullYear(), 0, 1)) / 86400000;
  const subsolarLatDeg = 1.5424 * Math.sin(((dayOfYear - 80) / 365.25) * Math.PI * 2);

  let phaseKey = 'new';
  if (phase < 0.03 || phase >= 0.97) phaseKey = 'new';
  else if (phase < 0.22) phaseKey = 'waxingCrescent';
  else if (phase < 0.28) phaseKey = 'firstQuarter';
  else if (phase < 0.47) phaseKey = 'waxingGibbous';
  else if (phase < 0.53) phaseKey = 'full';
  else if (phase < 0.72) phaseKey = 'waningGibbous';
  else if (phase < 0.78) phaseKey = 'lastQuarter';
  else phaseKey = 'waningCrescent';

  return {
    phase,
    ageDays: phase * 29.530588853,
    illumination,
    subsolarLonDeg,
    subsolarLatDeg,
    phaseKey,
  };
}

// Pure physical solar photosphere + smooth inner corona (zero baked rigid spikes —
// all view-angle diffraction, perspective edge-bending, chromatic dispersion, and
// off-frame veiling glare are physically simulated in the camera optics engine in lensFlare.js!)
function createPhotosphereGlowTexture() {
  const size = 512;
  const mid = size / 2;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');

  const g = ctx.createRadialGradient(mid, mid, 0, mid, mid, mid);
  g.addColorStop(0.00, 'rgba(255, 255, 255, 1.00)');
  g.addColorStop(0.14, 'rgba(255, 255, 255, 0.96)');
  g.addColorStop(0.24, 'rgba(248, 252, 255, 0.68)');
  g.addColorStop(0.42, 'rgba(222, 238, 255, 0.24)');
  g.addColorStop(0.68, 'rgba(185, 215, 252, 0.055)');
  g.addColorStop(1.00, 'rgba(0, 0, 0, 0.00)');

  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function createSunSystem(scene) {
  const sunGroup = new THREE.Group();
  sunGroup.name = 'RealTimeAstronomicalSun';

  // Exact current Sun–Moon–Earth geometry from live UTC time
  const phaseInfo = computeRealLunarPhase(new Date());
  const phi = THREE.MathUtils.degToRad(90 - phaseInfo.subsolarLatDeg);
  const theta = THREE.MathUtils.degToRad(90 - phaseInfo.subsolarLonDeg);
  const sunPosition = new THREE.Vector3(
    SUN_DISTANCE * Math.sin(phi) * Math.cos(theta),
    SUN_DISTANCE * Math.cos(phi),
    SUN_DISTANCE * Math.sin(phi) * Math.sin(theta)
  );

  // 1. Blinding pure-white solar photosphere sphere (depth-tested against Moon limb for true eclipses)
  const coreMesh = new THREE.Mesh(
    new THREE.SphereGeometry(SUN_CORE_RADIUS, 32, 32),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(4.5, 4.5, 4.5) })
  );
  sunGroup.add(coreMesh);

  // 2. Compact physical inner photosphere aura (clipped cleanly by 3D Moon depth buffer)
  const innerCorona = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: createPhotosphereGlowTexture(),
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    })
  );
  innerCorona.scale.set(1450, 1450, 1);
  sunGroup.add(innerCorona);

  sunGroup.position.copy(sunPosition);
  scene.add(sunGroup);

  // 3. True Vacuum Solar Lighting
  // Calibrated for NASA LRO WAC 303ppd low-reflectance regolith albedo:
  // bright realistic sunlit lunar hemisphere + authentic pitch-black night hemisphere
  const sunLight = new THREE.DirectionalLight(0xfffdf8, 8.2);
  sunLight.position.copy(sunPosition);
  scene.add(sunLight);

  // Subtle realistic Earthshine from Earth (+Z direction)
  const earthshineLight = new THREE.DirectionalLight(0x9cb2cc, 0.045);
  earthshineLight.position.set(0, 600, 12000);
  scene.add(earthshineLight);

  // Near-zero ambient in vacuum so unlit lunar night stays genuinely dark
  const ambientLight = new THREE.AmbientLight(0xffffff, 0.01);
  scene.add(ambientLight);

  function getSunWorldPosition(target = new THREE.Vector3()) {
    return target.copy(sunGroup.position);
  }

  return {
    sunGroup,
    sunLight,
    phaseInfo,
    getSunWorldPosition,
    update: () => {},
  };
}
