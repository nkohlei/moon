import * as THREE from 'three';

/**
 * Cinema-grade dynamic Optical Camera Lens Flare engine.
 * Projects the 3D Sun into screen space, checks exact Moon-sphere occlusion
 * (including limb-grazing "diamond ring" diffraction flash!), and draws
 * anamorphic streaks, rotating aperture diffraction spikes, hexagonal ghosts,
 * and chromatic dispersion rings on a dedicated high-DPI overlay canvas.
 */
export function createLensFlareSystem(canvasElement, moonRadius = 5) {
  const ctx = canvasElement.getContext('2d');
  let width = window.innerWidth;
  let height = window.innerHeight;
  let dpr = Math.min(window.devicePixelRatio || 1, 2);
  let enabled = true;
  let smoothedIntensity = 0;
  let smoothedLimbBoost = 0;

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

  // Compute exact analytical ray-sphere visibility of Sun past the Moon at (0,0,0)
  function computeOcclusionFactor(camera, sunWorldPos) {
    const camPos = camera.position;
    _camToSun.subVectors(sunWorldPos, camPos);
    const distToSun = _camToSun.length();
    const rayDir = _camToSun.clone().divideScalar(distToSun);

    // Closest point on ray(camPos + t * rayDir) to Moon center (0,0,0)
    const tClosest = -camPos.dot(rayDir);
    if (tClosest <= 0) {
      // Moon is behind camera relative to sun ray -> fully unobstructed
      return { visibility: 1.0, limbFlash: 0.0 };
    }

    _closestPt.copy(camPos).addScaledVector(rayDir, tClosest);
    const closestDist = _closestPt.length();

    // Soft transition across lunar limb for realistic solar angular diameter & diamond ring!
    const innerR = moonRadius * 0.992;
    const outerR = moonRadius * 1.045;
    const visibility = THREE.MathUtils.smoothstep(closestDist, innerR, outerR);

    // Limb-grazing diffraction flash peaks right at the lunar horizon edge
    const limbDelta = Math.abs(closestDist - moonRadius * 1.012);
    const limbFlash = Math.exp(-Math.pow(limbDelta / (moonRadius * 0.032), 2));

    return { visibility, limbFlash };
  }

  function drawPolygon(cx, cy, radius, sides, rotation) {
    ctx.beginPath();
    for (let i = 0; i <= sides; i++) {
      const a = rotation + (i / sides) * Math.PI * 2;
      const x = cx + Math.cos(a) * radius;
      const y = cy + Math.sin(a) * radius;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
  }

  function drawAnamorphicStreak(sx, sy, intensity, length, thickness, tint) {
    ctx.save();
    ctx.translate(sx, sy);

    const grad = ctx.createLinearGradient(-length, 0, length, 0);
    grad.addColorStop(0.0, 'rgba(0,0,0,0)');
    grad.addColorStop(0.28, `rgba(${tint}, ${0.08 * intensity})`);
    grad.addColorStop(0.45, `rgba(${tint}, ${0.32 * intensity})`);
    grad.addColorStop(0.5, `rgba(255, 252, 245, ${0.78 * intensity})`);
    grad.addColorStop(0.55, `rgba(${tint}, ${0.32 * intensity})`);
    grad.addColorStop(0.72, `rgba(${tint}, ${0.08 * intensity})`);
    grad.addColorStop(1.0, 'rgba(0,0,0,0)');

    ctx.fillStyle = grad;
    ctx.fillRect(-length, -thickness * 0.5, length * 2, thickness);
    ctx.restore();
  }

  function drawDiffractionStarburst(sx, sy, intensity, time, rotOffset) {
    ctx.save();
    ctx.translate(sx, sy);

    // 6 primary optical aperture blades + 6 secondary finer spikes
    const spikes = 6;
    const baseLen = Math.min(width, height) * (0.24 + intensity * 0.22);

    for (let i = 0; i < spikes; i++) {
      const angle = rotOffset + (i / spikes) * Math.PI + Math.sin(time * 0.5 + i) * 0.008;
      ctx.save();
      ctx.rotate(angle);

      const grad = ctx.createLinearGradient(-baseLen, 0, baseLen, 0);
      grad.addColorStop(0.0, 'rgba(255, 215, 160, 0)');
      grad.addColorStop(0.35, `rgba(255, 228, 185, ${0.14 * intensity})`);
      grad.addColorStop(0.48, `rgba(255, 252, 240, ${0.58 * intensity})`);
      grad.addColorStop(0.5, `rgba(255, 255, 255, ${0.95 * intensity})`);
      grad.addColorStop(0.52, `rgba(255, 252, 240, ${0.58 * intensity})`);
      grad.addColorStop(0.65, `rgba(255, 228, 185, ${0.14 * intensity})`);
      grad.addColorStop(1.0, 'rgba(255, 215, 160, 0)');

      ctx.fillStyle = grad;
      ctx.fillRect(-baseLen, -1.1, baseLen * 2, 2.2);
      ctx.restore();
    }

    // Subtle secondary diagonal spikes
    for (let i = 0; i < spikes; i++) {
      const angle = rotOffset + ((i + 0.5) / spikes) * Math.PI;
      ctx.save();
      ctx.rotate(angle);
      const subLen = baseLen * 0.58;
      const grad = ctx.createLinearGradient(-subLen, 0, subLen, 0);
      grad.addColorStop(0, 'rgba(180,220,255,0)');
      grad.addColorStop(0.5, `rgba(200,230,255,${0.25 * intensity})`);
      grad.addColorStop(1, 'rgba(180,220,255,0)');
      ctx.fillStyle = grad;
      ctx.fillRect(-subLen, -0.7, subLen * 2, 1.4);
      ctx.restore();
    }

    ctx.restore();
  }

  function update(camera, sunWorldPos, elapsedTime) {
    ctx.clearRect(0, 0, width, height);
    if (!enabled) return;

    camera.getWorldDirection(_camForward);
    _camToSun.subVectors(sunWorldPos, camera.position).normalize();
    const facingDot = _camForward.dot(_camToSun);

    // Only active when Sun is in front hemisphere of lens
    if (facingDot <= 0.05) {
      smoothedIntensity *= 0.82;
      smoothedLimbBoost *= 0.82;
      return;
    }

    // Project Sun to screen pixels
    _sunNdc.copy(sunWorldPos).project(camera);
    const sx = (_sunNdc.x * 0.5 + 0.5) * width;
    const sy = (-_sunNdc.y * 0.5 + 0.5) * height;

    // Distance from viewport center (normalized)
    const cx = width * 0.5;
    const cy = height * 0.5;
    const ndcDist = Math.hypot(_sunNdc.x, _sunNdc.y);

    // Smooth falloff when Sun moves slightly off-frame (real lenses still ghost when just off-edge!)
    const screenFalloff = THREE.MathUtils.smoothstep(1.65 - ndcDist, 0.0, 0.85);
    const angleFalloff = THREE.MathUtils.smoothstep(facingDot, 0.12, 0.65);

    const { visibility, limbFlash } = computeOcclusionFactor(camera, sunWorldPos);
    const targetIntensity = screenFalloff * angleFalloff * visibility;
    const targetLimb = screenFalloff * angleFalloff * limbFlash * (0.25 + visibility * 0.75);

    // Smooth temporal response (aperture exposure adaptation feel)
    smoothedIntensity += (targetIntensity - smoothedIntensity) * 0.24;
    smoothedLimbBoost += (targetLimb - smoothedLimbBoost) * 0.28;

    const I = Math.min(1.35, smoothedIntensity + smoothedLimbBoost * 0.55);
    if (I < 0.008) return;

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';

    // Optical axis vector from Sun through lens center to opposite side
    const axisX = cx - sx;
    const axisY = cy - sy;
    const axisAngle = Math.atan2(axisY, axisX);

    // 1. Central Solar Optical Bloom & Chromatic Halation
    const bloomRadius = Math.min(width, height) * (0.24 + smoothedLimbBoost * 0.14);
    const bloomGrad = ctx.createRadialGradient(sx, sy, 0, sx, sy, bloomRadius);
    bloomGrad.addColorStop(0.0, `rgba(255, 253, 245, ${Math.min(1, 0.85 * I)})`);
    bloomGrad.addColorStop(0.12, `rgba(255, 224, 165, ${0.42 * I})`);
    bloomGrad.addColorStop(0.38, `rgba(255, 165, 90, ${0.12 * I})`);
    bloomGrad.addColorStop(0.7, `rgba(110, 175, 255, ${0.04 * I})`);
    bloomGrad.addColorStop(1.0, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = bloomGrad;
    ctx.beginPath();
    ctx.arc(sx, sy, bloomRadius, 0, Math.PI * 2);
    ctx.fill();

    // 2. Cinema Anamorphic Horizontal Lens Reflections (Cold Cyan + Warm Amber)
    const streakLen = width * (0.48 + smoothedLimbBoost * 0.22);
    drawAnamorphicStreak(sx, sy, I * 0.92, streakLen, 3.5 + smoothedLimbBoost * 3.0, '105, 195, 255');
    drawAnamorphicStreak(sx, sy, I * 0.45, streakLen * 0.62, 11.0, '255, 190, 115');
    drawAnamorphicStreak(sx, sy, I * 0.24, streakLen * 1.15, 22.0, '75, 155, 255');

    // 3. Rotating 6-Blade Optical Diffraction Starburst
    const subtleRot = axisAngle * 0.18 + Math.PI / 12;
    drawDiffractionStarburst(sx, sy, I, elapsedTime, subtleRot);

    // 4. Multi-Element Optical Aperture Ghosts (Hexagons, Iris Rings, Chromatic Aberration Discs)
    const ghosts = [
      { t: -0.28, r: 22, sides: 6, color: 'rgba(255, 195, 120,', alpha: 0.11, ring: false },
      { t: 0.36,  r: 36, sides: 6, color: 'rgba(115, 195, 255,', alpha: 0.10, ring: true },
      { t: 0.58,  r: 18, sides: 0, color: 'rgba(255, 140, 85,',  alpha: 0.16, ring: false },
      { t: 0.88,  r: 54, sides: 6, color: 'rgba(130, 215, 255,', alpha: 0.08, ring: false },
      { t: 1.18,  r: 26, sides: 6, color: 'rgba(255, 215, 140,', alpha: 0.11, ring: true },
      { t: 1.48,  r: 72, sides: 0, color: 'rgba(100, 170, 255,', alpha: 0.065, ring: true },
      { t: 1.76,  r: 42, sides: 6, color: 'rgba(255, 125, 70,',  alpha: 0.09, ring: false },
      { t: 2.08,  r: 96, sides: 0, color: 'rgba(95, 210, 255,',  alpha: 0.055, ring: true },
    ];

    // Fade ghosts smoothly when Sun is dead-center so they bloom organically as camera pans
    const ghostAxisFactor = THREE.MathUtils.clamp(ndcDist * 1.35 + 0.18, 0.2, 1.0);

    for (const g of ghosts) {
      const gx = sx + axisX * g.t;
      const gy = sy + axisY * g.t;
      const rad = g.r * (0.85 + 0.35 * Math.min(width, height) / 900);
      const a = g.alpha * I * ghostAxisFactor;

      if (g.sides > 0) {
        // Chromatic RGB split polygonal iris ghost
        const shift = 2.2 * Math.min(ndcDist, 1.2);
        const ux = Math.cos(axisAngle);
        const uy = Math.sin(axisAngle);

        ctx.fillStyle = `${g.color} ${a})`;
        drawPolygon(gx, gy, rad, g.sides, axisAngle + 0.3);
        ctx.fill();

        if (g.ring) {
          ctx.lineWidth = 1.6;
          ctx.strokeStyle = `rgba(255, 110, 80, ${a * 0.9})`;
          drawPolygon(gx - ux * shift, gy - uy * shift, rad * 1.02, g.sides, axisAngle + 0.3);
          ctx.stroke();

          ctx.strokeStyle = `rgba(90, 200, 255, ${a * 0.9})`;
          drawPolygon(gx + ux * shift, gy + uy * shift, rad * 1.02, g.sides, axisAngle + 0.3);
          ctx.stroke();
        }
      } else {
        // Soft chromatic circular iris / caustic ring
        const grad = ctx.createRadialGradient(gx, gy, rad * 0.1, gx, gy, rad);
        if (g.ring) {
          grad.addColorStop(0.0, 'rgba(0,0,0,0)');
          grad.addColorStop(0.72, `${g.color} ${a * 0.25})`);
          grad.addColorStop(0.88, `rgba(255, 180, 110, ${a * 1.15})`);
          grad.addColorStop(0.95, `rgba(110, 210, 255, ${a * 1.2})`);
          grad.addColorStop(1.0, 'rgba(0,0,0,0)');
        } else {
          grad.addColorStop(0.0, `${g.color} ${a * 1.4})`);
          grad.addColorStop(0.55, `${g.color} ${a * 0.5})`);
          grad.addColorStop(1.0, 'rgba(0,0,0,0)');
        }
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(gx, gy, rad, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 5. Large Chromatic Lens Ring Halo (subtle rainbow caustic opposite the sun)
    if (ndcDist > 0.25) {
      const haloX = sx + axisX * 1.55;
      const haloY = sy + axisY * 1.55;
      const haloR = Math.min(width, height) * 0.26;
      const haloGrad = ctx.createRadialGradient(haloX, haloY, haloR * 0.84, haloX, haloY, haloR);
      haloGrad.addColorStop(0.0, 'rgba(0,0,0,0)');
      haloGrad.addColorStop(0.35, `rgba(255, 100, 60, ${0.032 * I})`);
      haloGrad.addColorStop(0.58, `rgba(255, 220, 120, ${0.036 * I})`);
      haloGrad.addColorStop(0.82, `rgba(95, 190, 255, ${0.038 * I})`);
      haloGrad.addColorStop(1.0, 'rgba(0,0,0,0)');
      ctx.fillStyle = haloGrad;
      ctx.beginPath();
      ctx.arc(haloX, haloY, haloR, 0, Math.PI * 2);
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
