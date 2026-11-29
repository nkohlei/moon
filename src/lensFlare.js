import * as THREE from 'three';

/**
 * Real Orbital Space-Camera Lens Flare & Diffraction System (ISS / Zeiss camera optics).
 * Projects the real 3D Sun to screen space with exact analytical Moon-sphere occlusion.
 * Renders a crisp diagonal optical-axis chain of coated-glass lens reflections
 * (soft circular/hex iris ghosts + tiny warm/cool coated-glass spots + subtle starburst boost)
 * matching authentic spaceflight photography of the Sun.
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

    const visibility = THREE.MathUtils.smoothstep(d, moonRadius * 0.994, moonRadius * 1.028);
    const limbDelta = Math.abs(d - moonRadius * 1.008);
    const limbGlint = Math.exp(-Math.pow(limbDelta / (moonRadius * 0.022), 2));
    return { visibility, limbGlint };
  }

  function update(camera, sunWorldPos) {
    ctx.clearRect(0, 0, width, height);
    if (!enabled) return;

    camera.getWorldDirection(_camForward);
    _camToSun.subVectors(sunWorldPos, camera.position).normalize();
    const facingDot = _camForward.dot(_camToSun);

    if (facingDot <= 0.1) {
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

    const screenFalloff = THREE.MathUtils.smoothstep(1.55 - ndcDist, 0.0, 0.72);
    const angleFalloff = THREE.MathUtils.smoothstep(facingDot, 0.15, 0.65);
    const { visibility, limbGlint } = computeOcclusion(camera, sunWorldPos);

    const targetVis = screenFalloff * angleFalloff * visibility;
    const targetLimb = screenFalloff * angleFalloff * limbGlint * (0.25 + visibility * 0.75);

    smoothedVis += (targetVis - smoothedVis) * 0.24;
    smoothedLimb += (targetLimb - smoothedLimb) * 0.28;

    const I = Math.min(1.15, smoothedVis + smoothedLimb * 0.4);
    if (I < 0.008) return;

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';

    const axisX = cx - sx;
    const axisY = cy - sy;

    // 1. Intense Optical Bloom & Limb-Grazing Starburst Boost around Sun
    const bloomR = Math.min(width, height) * (0.22 + smoothedLimb * 0.12);
    const bloomGrad = ctx.createRadialGradient(sx, sy, 0, sx, sy, bloomR);
    bloomGrad.addColorStop(0.00, `rgba(255, 255, 255, ${Math.min(1, 0.72 * I)})`);
    bloomGrad.addColorStop(0.16, `rgba(232, 244, 255, ${0.32 * I})`);
    bloomGrad.addColorStop(0.45, `rgba(180, 212, 248, ${0.09 * I})`);
    bloomGrad.addColorStop(1.00, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = bloomGrad;
    ctx.beginPath();
    ctx.arc(sx, sy, bloomR, 0, Math.PI * 2);
    ctx.fill();

    // 2. Crisp Optical Camera Starburst Spikes (extends cleanly when Sun peeks over Moon limb)
    const spikeLen = Math.min(width, height) * (0.26 + smoothedLimb * 0.16);
    ctx.save();
    ctx.translate(sx, sy);
    for (let i = 0; i < 6; i++) {
      ctx.save();
      ctx.rotate((i * Math.PI) / 6 + 0.18);
      const sg = ctx.createLinearGradient(-spikeLen, 0, spikeLen, 0);
      sg.addColorStop(0.00, 'rgba(210, 232, 255, 0)');
      sg.addColorStop(0.35, `rgba(220, 238, 255, ${0.09 * I})`);
      sg.addColorStop(0.48, `rgba(255, 255, 255, ${0.36 * I})`);
      sg.addColorStop(0.50, `rgba(255, 255, 255, ${0.65 * I})`);
      sg.addColorStop(0.52, `rgba(255, 255, 255, ${0.36 * I})`);
      sg.addColorStop(0.65, `rgba(220, 238, 255, ${0.09 * I})`);
      sg.addColorStop(1.00, 'rgba(210, 232, 255, 0)');
      ctx.fillStyle = sg;
      ctx.fillRect(-spikeLen, -1.0, spikeLen * 2, 2.0);
      ctx.restore();
    }
    ctx.restore();

    // 3. Authentic ISS Multi-Element Optical Axis Lens Reflections (small crisp bokeh spots along Sun->Center line)
    const axisFactor = THREE.MathUtils.clamp(ndcDist * 1.25 + 0.1, 0.12, 1.0);
    const elements = [
      { t: 0.34, r: 9,  col: '195, 232, 220', a: 0.24, soft: false },
      { t: 0.48, r: 22, col: '180, 205, 220', a: 0.14, soft: true  },
      { t: 0.68, r: 7,  col: '255, 232, 165', a: 0.32, soft: false },
      { t: 0.82, r: 12, col: '215, 238, 190', a: 0.20, soft: false },
      { t: 0.96, r: 8,  col: '255, 195, 125', a: 0.26, soft: false },
      { t: 1.18, r: 16, col: '175, 215, 240', a: 0.14, soft: true  },
      { t: 1.44, r: 10, col: '205, 235, 210', a: 0.18, soft: false },
      { t: 1.72, r: 28, col: '165, 200, 225', a: 0.09, soft: true  },
    ];

    for (const el of elements) {
      const gx = sx + axisX * el.t;
      const gy = sy + axisY * el.t;
      const a = el.a * I * axisFactor;
      const g = ctx.createRadialGradient(gx, gy, 0, gx, gy, el.r);
      if (el.soft) {
        g.addColorStop(0.0, `rgba(${el.col}, ${a * 0.65})`);
        g.addColorStop(0.65, `rgba(${el.col}, ${a * 0.45})`);
        g.addColorStop(0.88, `rgba(${el.col}, ${a * 0.85})`);
        g.addColorStop(1.0, 'rgba(0, 0, 0, 0)');
      } else {
        g.addColorStop(0.0, `rgba(255, 255, 255, ${a})`);
        g.addColorStop(0.45, `rgba(${el.col}, ${a * 0.85})`);
        g.addColorStop(1.0, 'rgba(0, 0, 0, 0)');
      }
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(gx, gy, el.r, 0, Math.PI * 2);
      ctx.fill();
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
