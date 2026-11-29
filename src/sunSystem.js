import * as THREE from 'three';

const SUN_DISTANCE = 18500;
const SUN_CORE_RADIUS = 108;

// Compute real astronomical Sun–Moon selenographic geometry for current UTC time
export function computeRealLunarPhase(date = new Date()) {
  // Known New Moon epoch: 2000-01-06 18:14:00 UTC (JD 2451550.25972)
  const SYNODIC_MONTH_MS = 29.530588853 * 86400000;
  const REF_NEW_MOON_MS = Date.UTC(2000, 0, 6, 18, 14, 0);
  const diff = date.getTime() - REF_NEW_MOON_MS;
  let phase = (diff % SYNODIC_MONTH_MS) / SYNODIC_MONTH_MS;
  if (phase < 0) phase += 1;

  // Illumination fraction: 0 at New Moon, 1 at Full Moon
  const illumination = (1 - Math.cos(phase * Math.PI * 2)) * 0.5;

  // Subsolar selenographic longitude:
  // phase=0.0 (New) -> 180° (-Z, Far Side lit), phase=0.25 (First Q) -> +90° (+X, East lit),
  // phase=0.5 (Full) -> 0° (+Z, Near Side lit), phase=0.75 (Last Q) -> -90° (-X, West lit)
  let subsolarLonDeg = (0.5 - phase) * 360;
  while (subsolarLonDeg > 180) subsolarLonDeg -= 360;
  while (subsolarLonDeg < -180) subsolarLonDeg += 360;

  // Moon's true axial obliquity to the ecliptic is 1.5424°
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

// Create high-dynamic-range photographic solar corona & optical glow texture (1024x1024)
function createSolarGlowTexture() {
  const size = 1024;
  const mid = size / 2;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');

  // 1. Multi-stop physical inverse-square optical glow (blinding white core -> delicate warm-white halo)
  const g = ctx.createRadialGradient(mid, mid, 0, mid, mid, mid);
  g.addColorStop(0.000, 'rgba(255, 255, 255, 1.00)');
  g.addColorStop(0.025, 'rgba(255, 254, 248, 0.96)');
  g.addColorStop(0.060, 'rgba(255, 248, 232, 0.72)');
  g.addColorStop(0.115, 'rgba(255, 238, 208, 0.40)');
  g.addColorStop(0.200, 'rgba(255, 226, 188, 0.17)');
  g.addColorStop(0.340, 'rgba(240, 224, 205, 0.065)');
  g.addColorStop(0.550, 'rgba(210, 218, 232, 0.020)');
  g.addColorStop(0.800, 'rgba(180, 198, 225, 0.005)');
  g.addColorStop(1.000, 'rgba(0, 0, 0, 0.00)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);

  // 2. Subtle fine photographic diffraction micro-rays around the core (realistic camera optics in vacuum)
  ctx.save();
  ctx.translate(mid, mid);
  const rayCount = 72;
  for (let i = 0; i < rayCount; i++) {
    const a = (i / rayCount) * Math.PI * 2 + (Math.sin(i * 19.7) * 0.03);
    const len = 55 + ((i * 37) % 115);
    const alpha = 0.045 + ((i * 13) % 10) * 0.011;
    ctx.save();
    ctx.rotate(a);
    const lg = ctx.createLinearGradient(0, 0, len, 0);
    lg.addColorStop(0.0, `rgba(255, 253, 246, ${alpha})`);
    lg.addColorStop(0.45, `rgba(255, 245, 225, ${alpha * 0.35})`);
    lg.addColorStop(1.0, 'rgba(255, 245, 225, 0)');
    ctx.strokeStyle = lg;
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(len, 0);
    ctx.stroke();
    ctx.restore();
  }
  ctx.restore();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createWideScatterTexture() {
  const size = 256;
  const mid = size / 2;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(mid, mid, 0, mid, mid, mid);
  g.addColorStop(0.0, 'rgba(255, 250, 238, 0.22)');
  g.addColorStop(0.28, 'rgba(230, 234, 244, 0.075)');
  g.addColorStop(0.65, 'rgba(195, 210, 235, 0.018)');
  g.addColorStop(1.0, 'rgba(0, 0, 0, 0.0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function createSunSystem(scene) {
  const sunGroup = new THREE.Group();
  sunGroup.name = 'RealTimeAstronomicalSun';

  // Compute exact current Sun–Moon–Earth geometry from live UTC clock
  const phaseInfo = computeRealLunarPhase(new Date());
  const phi = THREE.MathUtils.degToRad(90 - phaseInfo.subsolarLatDeg);
  const theta = THREE.MathUtils.degToRad(90 - phaseInfo.subsolarLonDeg);
  const sunPosition = new THREE.Vector3(
    SUN_DISTANCE * Math.sin(phi) * Math.cos(theta),
    SUN_DISTANCE * Math.cos(phi),
    SUN_DISTANCE * Math.sin(phi) * Math.sin(theta)
  );

  // 1. Blinding pure-white solar photosphere core
  const coreMesh = new THREE.Mesh(
    new THREE.SphereGeometry(SUN_CORE_RADIUS, 32, 32),
    new THREE.MeshBasicMaterial({ color: 0xffffff })
  );
  sunGroup.add(coreMesh);

  // 2. Photographic HDR solar corona & optical glow sprite
  const glowSprite = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: createSolarGlowTexture(),
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    })
  );
  glowSprite.scale.set(5800, 5800, 1);
  sunGroup.add(glowSprite);

  // 3. Soft outer vacuum scatter veil
  const scatterSprite = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: createWideScatterTexture(),
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    })
  );
  scatterSprite.scale.set(11500, 11500, 1);
  sunGroup.add(scatterSprite);

  sunGroup.position.copy(sunPosition);
  scene.add(sunGroup);

  // 4. Authentic Vacuum Solar Lighting (true bright day hemisphere + genuine dark night hemisphere!)
  const sunLight = new THREE.DirectionalLight(0xfffdf8, 3.85);
  sunLight.position.copy(sunPosition);
  scene.add(sunLight);

  // Earth always sits roughly toward +Z (Near Side of the tidally locked Moon)
  // Very subtle Earthshine (~1% of solar lux) so dark lunar night stays genuinely dark & realistic
  const earthshineLight = new THREE.DirectionalLight(0x98aec9, 0.035);
  earthshineLight.position.set(0, 600, 12000);
  scene.add(earthshineLight);

  // Virtually zero ambient light in vacuum -> true astronomical dark side of the Moon
  const ambientLight = new THREE.AmbientLight(0xffffff, 0.008);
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
