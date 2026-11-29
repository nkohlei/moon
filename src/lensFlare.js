import * as THREE from 'three';

/**
 * Physically restrained optical camera veiling glare & aperture diffraction.
 * Modeled after multi-coated spaceflight optical lenses (Hasselblad / Orion / LRO):
 * neutral-white central PSF, delicate diffraction spikes, and very subtle
 * low-contrast internal element reflections—with exact Moon-sphere occlusion.
 * Zero neon streaks, zero exaggerated rainbow rings.
 */
export function createLensFlareSystem(canvasElement, moonRadius = 5) {
  const ctx = canvasElement.getContext('2d');
  let width = window.innerWidth;
  let height = window.innerHeight;
  let dpr = Math.min(window.devicePixelRatio || 1, 2);
  let enabled = true;
  let smoothedVis = 0;
  let smoothedLimb = 0;

  const resize = () => {
    width = window.innerWidth;
    height = window.innerHeight;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvasElement.width = Math.floor(width * dpr);
    canvasElement.height = Math.floor(height * dpr);
    canvasElement.style.width = `${width}px`;
    canvasElement.style.height = `${height}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };
  resize();

  const _sunNdc = new THREE.Vector3();
  const _camToSun = new THREE.Vector3();
  const _camForward = new THREE.Vector3();
  const _closestPt = new THREE.Vector3();

  function computeOcclusion(camera, sunWorldPos) {
    const camPos = camera.position;
    _camToSun.subVectors(sunWorldPos, camPos);
    const dist = _camToSun.length();
    const rayDir = _camToSun.clone().divideScalar(dist);

    const tClosest = -camPos.dot(rayDir);
    if (tClosest <= 0) return { visibility: 1.0, limbGlint: 0.0 };

    _closestPt.copy(camPos).addScaledVector(rayDir, tClosest);
    const d = _closestPt.length();

    // True solar angular radius transition across the lunar horizon
    const visibility = THREE.MathUtils.smoothstep(d, moonRadius * 0.996, moonRadius * 1.022);
    const limbDelta = Math.abs(d - moonRadius * 1.006);
    const limbGlint = Math.exp(-Math.pow(limbDelta / (moonRadius * 0.018), 2));
    return { visibility, limbGlint };
  }

  function update(camera, sunWorldPos) {
    ctx.clearRect(0, 0, width, height);
    if (!enabled) return;

    camera.getWorldDirection(_camForward);
    _camToSun.subVectors(sunWorldPos, camera.position).normalize();
    const facingDot = _camForward.dot(_camToSun);

    if (facingDot <= 0.15) {
      smoothedVis *= 0.8;
      smoothedLimb *= 0.8;
      return;
    }

    _sunNdc.copy(sunWorldPos).project(camera);
    const sx = (_sunNdc.x * 0.5 + 0.5) * width;
    const sy = (-_sunNdc.y * 0.5 + 0.5) * height;
    const cx = width * 0.5;
    const cy = height * 0.5;
    const ndcDist = Math.hypot(_sunNdc.x, _sunNdc.y);

    const screenFalloff = THREE.MathUtils.smoothstep(1.38 - ndcDist, 0.0, 0.62);
    const angleFalloff = THREE.MathUtils.smoothstep(facingDot, 0.2, 0.7);
    const { visibility, limbGlint } = computeOcclusion(camera, sunWorldPos);

    const targetVis = screenFalloff * angleFalloff * visibility;
    const targetLimb = screenFalloff * angleFalloff * limbGlint * (0.2 + visibility * 0.8);

    smoothedVis += (targetVis - smoothedVis) * 0.25;
    smoothedLimb += (targetLimb - smoothedLimb) * 0.28;

    const I = Math.min(1.0, smoothedVis + smoothedLimb * 0.25);
    if (I < 0.008) return;

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';

    const axisX = cx - sx;
    const axisY = cy - sy;

    // 1. Neutral Optical Veiling Glare (realistic lens scatter around point light in vacuum)
    const veilR = Math.min(width, height) * (0.16 + smoothedLimb * 0.06);
    const veilGrad = ctx.createRadialGradient(sx, sy, 0, sx, sy, veilR);
    veilGrad.addColorStop(0.0, `rgba(255, 254, 250, ${0.58 * I})`);
    veilGrad.addColorStop(0.14, `rgba(248, 245, 238, ${0.22 * I})`);
    veilGrad.addColorStop(0.45, `rgba(225, 230, 238, ${0.055 * I})`);
    veilGrad.addColorStop(1.0, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = veilGrad;
    ctx.beginPath();
    ctx.arc(sx, sy, veilR, 0, Math.PI * 2);
    ctx.fill();

    // 2. Delicate, Razor-Fine 6-Blade Optical Aperture Diffraction Spikes (neutral white)
    const spikeLen = Math.min(width, height) * (0.13 + smoothedLimb * 0.08);
    ctx.save();
    ctx.translate(sx, sy);
    for (let i = 0; i < 3; i++) {
      ctx.save();
      ctx.rotate((i * Math.PI) / 3 + 0.14);
      const sg = ctx.createLinearGradient(-spikeLen, 0, spikeLen, 0);
      sg.addColorStop(0.0, 'rgba(255,255,255,0)');
      sg.addColorStop(0.42, `rgba(255,253,248,${0.12 * I})`);
      sg.addColorStop(0.5, `rgba(255,255,255,${0.48 * I})`);
      sg.addColorStop(0.58, `rgba(255,253,248,${0.12 * I})`);
      sg.addColorStop(1.0, 'rgba(255,255,255,0)');
      ctx.fillStyle = sg;
      ctx.fillRect(-spikeLen, -0.55, spikeLen * 2, 1.1);
      ctx.restore();
    }
    ctx.restore();

    // 3. Subtle Multi-Coated Internal Lens Reflections (very low contrast, neutral/warm-slate)
    const ghostScale = THREE.MathUtils.clamp(ndcDist * 1.15, 0.0, 1.0);
    if (ghostScale > 0.08) {
      const ghosts = [
        { t: 0.42, r: 16, col: '235, 232, 224', a: 0.032 },
        { t: 0.85, r: 28, col: '210, 218, 226', a: 0.024 },
        { t: 1.32, r: 12, col: '232, 226, 216', a: 0.038 },
        { t: 1.72, r: 44, col: '205, 212, 222', a: 0.018 },
      ];
      for (const g of ghosts) {
        const gx = sx + axisX * g.t;
        const gy = sy + axisY * g.t;
        const a = g.a * I * ghostScale;
        const gg = ctx.createRadialGradient(gx, gy, g.r * 0.1, gx, gy, g.r);
        gg.addColorStop(0.0, `rgba(${g.col}, ${a * 0.8})`);
        gg.addColorStop(0.75, `rgba(${g.col}, ${a * 0.45})`);
        gg.addColorStop(0.92, `rgba(${g.col}, ${a * 0.95})`);
        gg.addColorStop(1.0, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = gg;
        ctx.beginPath();
        ctx.arc(gx, gy, g.r, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.restore();
  }

  function setEnabled(val) {
    enabled = Boolean(val);
    if (!enabled) ctx.clearRect(0, 0, width, height);
  }

  return {
    update,
    resize,
    setEnabled,
    isEnabled: () => enabled,
  };
}
