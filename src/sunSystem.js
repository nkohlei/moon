import * as THREE from 'three';

const SUN_DISTANCE = 18500;
const SUN_CORE_RADIUS = 135;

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

// Photorealistic ISS / Space-Camera Solar Starburst Texture (1024x1024)
// Blazing pure-white solar core + crisp, long radial optical diffraction rays (matching real orbital Sun photos)
function createISSSolarStarburstTexture() {
  const size = 1024;
  const mid = size / 2;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');

  // 1. Intense pure-white optical bloom core with smooth cool-white space halo
  const coreGrad = ctx.createRadialGradient(mid, mid, 0, mid, mid, mid * 0.96);
  coreGrad.addColorStop(0.000, 'rgba(255, 255, 255, 1.00)');
  coreGrad.addColorStop(0.065, 'rgba(255, 255, 255, 0.98)');
  coreGrad.addColorStop(0.110, 'rgba(248, 252, 255, 0.80)');
  coreGrad.addColorStop(0.180, 'rgba(225, 240, 255, 0.42)');
  coreGrad.addColorStop(0.300, 'rgba(195, 222, 252, 0.16)');
  coreGrad.addColorStop(0.480, 'rgba(165, 200, 245, 0.055)');
  coreGrad.addColorStop(0.740, 'rgba(140, 180, 235, 0.012)');
  coreGrad.addColorStop(1.000, 'rgba(0, 0, 0, 0.00)');
  ctx.fillStyle = coreGrad;
  ctx.fillRect(0, 0, size, size);

  // 2. Long, crisp primary camera-aperture diffraction beams (16 main rays reaching far out!)
  ctx.save();
  ctx.translate(mid, mid);
  ctx.globalCompositeOperation = 'lighter';

  const primaryRays = 16;
  for (let i = 0; i < primaryRays; i++) {
    const angle = (i / primaryRays) * Math.PI * 2 + 0.12;
    const isMajor = i % 2 === 0;
    const len = isMajor ? mid * 0.95 : mid * 0.72;
    const baseW = isMajor ? 11 : 6.5;
    const alpha = isMajor ? 0.52 : 0.34;

    ctx.save();
    ctx.rotate(angle);
    const rg = ctx.createLinearGradient(0, 0, len, 0);
    rg.addColorStop(0.00, `rgba(255, 255, 255, ${alpha})`);
    rg.addColorStop(0.18, `rgba(242, 249, 255, ${alpha * 0.72})`);
    rg.addColorStop(0.55, `rgba(205, 228, 255, ${alpha * 0.24})`);
    rg.addColorStop(1.00, 'rgba(180, 210, 255, 0.0)');

    ctx.fillStyle = rg;
    ctx.beginPath();
    ctx.moveTo(0, -baseW * 0.5);
    ctx.lineTo(len, 0);
    ctx.lineTo(0, baseW * 0.5);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  // 3. Fine secondary high-frequency radial needles for authentic camera-lens texture
  const fineRays = 96;
  for (let i = 0; i < fineRays; i++) {
    const angle = (i / fineRays) * Math.PI * 2 + Math.sin(i * 11.3) * 0.025;
    const len = mid * (0.26 + ((i * 29) % 45) / 100);
    const alpha = 0.14 + ((i * 17) % 10) * 0.022;

    ctx.save();
    ctx.rotate(angle);
    const fg = ctx.createLinearGradient(0, 0, len, 0);
    fg.addColorStop(0.0, `rgba(255, 255, 255, ${alpha})`);
    fg.addColorStop(0.4, `rgba(225, 240, 255, ${alpha * 0.42})`);
    fg.addColorStop(1.0, 'rgba(200, 225, 255, 0)');
    ctx.strokeStyle = fg;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(len, 0);
    ctx.stroke();
    ctx.restore();
  }

  // 4. Searing pure-white overexposed circular photosphere center
  const centerDisc = ctx.createRadialGradient(0, 0, 0, 0, 0, 62);
  centerDisc.addColorStop(0.0, 'rgba(255, 255, 255, 1.0)');
  centerDisc.addColorStop(0.55, 'rgba(255, 255, 255, 0.96)');
  centerDisc.addColorStop(1.0, 'rgba(255, 255, 255, 0.0)');
  ctx.fillStyle = centerDisc;
  ctx.beginPath();
  ctx.arc(0, 0, 62, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();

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

  // 1. Pure blinding solar core sphere
  const coreMesh = new THREE.Mesh(
    new THREE.SphereGeometry(SUN_CORE_RADIUS, 32, 32),
    new THREE.MeshBasicMaterial({ color: 0xffffff })
  );
  sunGroup.add(coreMesh);

  // 2. ISS-style blazing radial diffraction starburst sprite
  const starburstSprite = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: createISSSolarStarburstTexture(),
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    })
  );
  starburstSprite.scale.set(9200, 9200, 1);
  sunGroup.add(starburstSprite);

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
