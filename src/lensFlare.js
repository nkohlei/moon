import * as THREE from 'three';

/**
 * Photorealistic Space-Camera Optical Sun & Off-Axis Lens Glare Engine.
 * Built with pre-rendered Gaussian-blurred photographic optical stamps (zero hard vector lines!)
 * to reproduce authentic ISS / IMAX wide-angle camera & human-eye optical physics:
 *
 * 1. Crisp blazing pure-white photosphere core + smooth inverse-power optical halation.
 * 2. Photographic multi-blade aperture starburst (razor-fine tapered straight needles + subtle
 *    spectral diffraction shimmer that dynamically evolves with camera angle and limb grazing).
 * 3. Subtle wide-angle edge optics: smooth radial coma tail, gentle lateral chromatic bloom
 *    dispersion, and inward/outward lens-hood vignetting as the Sun approaches the frame edge.
 * 4. Silky Off-Frame Veiling Glare: even AFTER the Sun exits the frame (up to ~65° off-axis),
 *    a pure, luminous directional wash of sunlight continues bleeding softly from the exact
 *    exit point on the frame edge—just like real cinema cameras and human vision.
 * 5. Soft Gaussian-blurred coated-glass lens reflections (cat's-eye deformed near edges) and
 *    a delicate out-of-focus curved lens-barrel spectral caustic arc (matching real ISS Sun photos).
 */
export function createLensFlareSystem(canvasElement, moonRadius = 5) {
  const ctx = canvasElement.getContext('2d');
  let width = window.innerWidth;
  let height = window.innerHeight;
  let dpr = Math.min(window.devicePixelRatio || 1, 2);
  let reflectionsEnabled = true; // Toggles camera glass bokeh ghosts, caustic arc, and long sharp aperture spikes
  let exposureScale = 1.0;

  let smoothedOcc = 0;
  let smoothedLimb = 0;
  let lastSunGlare = 0;
  let canvasIsClean = true;

  // =========================================================================
  // PRE-RENDERED PHOTOGRAPHIC OPTICAL STAMPS (Built once at startup!)
  // Zero hard vector strokes per frame -> silky photographic realism at 60fps
  // =========================================================================

  // Stamp A: Primary Photographic Aperture Starburst (1024x1024)
  // Razor-fine straight tapered needles (real multi-blade camera diaphragm diffraction)
  function buildStarburstStamp(rayCount, fineCount, seedOffset) {
    const size = 1024;
    const mid = size / 2;
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const g = c.getContext('2d');

    g.save();
    g.translate(mid, mid);
    g.globalCompositeOperation = 'lighter';

    // Ultra-smooth velvety radial base glow (inverse-power optical scatter)
    const baseG = g.createRadialGradient(0, 0, 0, 0, 0, mid * 0.92);
    baseG.addColorStop(0.000, 'rgba(255, 255, 255, 0.92)');
    baseG.addColorStop(0.055, 'rgba(252, 254, 255, 0.68)');
    baseG.addColorStop(0.130, 'rgba(226, 240, 255, 0.28)');
    baseG.addColorStop(0.280, 'rgba(186, 214, 248, 0.085)');
    baseG.addColorStop(0.540, 'rgba(150, 188, 238, 0.022)');
    baseG.addColorStop(1.000, 'rgba(0, 0, 0, 0.000)');
    g.fillStyle = baseG;
    g.beginPath();
    g.arc(0, 0, mid * 0.92, 0, Math.PI * 2);
    g.fill();

    // Helper to paint one razor-tapered photographic diffraction needle (filled wedge, NOT uniform stroke!)
    const drawTaperedRay = (angle, length, baseWidth, alpha, tint) => {
      g.save();
      g.rotate(angle);
      const rg = g.createLinearGradient(0, 0, length, 0);
      rg.addColorStop(0.00, `rgba(255, 255, 255, ${alpha})`);
      rg.addColorStop(0.14, `rgba(${tint}, ${alpha * 0.72})`);
      rg.addColorStop(0.42, `rgba(${tint}, ${alpha * 0.22})`);
      rg.addColorStop(0.75, `rgba(${tint}, ${alpha * 0.045})`);
      rg.addColorStop(1.00, `rgba(${tint}, 0)`);

      g.fillStyle = rg;
      g.beginPath();
      g.moveTo(0, -baseWidth * 0.5);
      g.lineTo(length, 0);
      g.lineTo(0, baseWidth * 0.5);
      g.closePath();
      g.fill();
      g.restore();
    };

    // Primary multi-blade aperture spikes (crisp symmetrical pairs with gentle variation)
    for (let i = 0; i < rayCount; i++) {
      const a = (i / rayCount) * Math.PI * 2 + seedOffset;
      const isMajor = i % 2 === 0;
      const len = mid * (isMajor ? 0.94 : 0.64) * (0.9 + 0.1 * Math.sin(i * 4.7));
      const bw = isMajor ? 8.5 : 5.2;
      const al = isMajor ? 0.42 : 0.24;
      // Soft outer glow wedge + razor inner core wedge
      drawTaperedRay(a, len, bw * 1.9, al * 0.36, '200, 226, 255');
      drawTaperedRay(a, len * 0.96, bw * 0.72, al * 0.95, '246, 250, 255');
    }

    // Dense feathery photographic micro-needles (exact ISS photo corona texture!)
    for (let i = 0; i < fineCount; i++) {
      const jitter = Math.sin(i * 19.3 + seedOffset * 10) * 0.022;
      const a = (i / fineCount) * Math.PI * 2 + jitter;
      const h = ((Math.sin(i * 12.9898 + seedOffset * 78.233) * 43758.5453) % 1 + 1) % 1;
      const len = mid * (0.18 + h * 0.48);
      const bw = 2.0 + h * 2.8;
      const al = 0.08 + h * 0.14;
      drawTaperedRay(a, len, bw, al, '228, 240, 255');
    }

    g.restore();
    return c;
  }

  // Stamp B: Delicate Curved Lens-Barrel Spectral Caustic Arc (512x512, softly blurred!)
  // Slender, graceful warm-to-spectral glass reflection matching Image 3's bottom lens arc
  function buildCausticArcStamp() {
    const size = 512;
    const mid = size / 2;
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const g = c.getContext('2d');

    g.save();
    g.filter = 'blur(3.5px)';
    g.globalCompositeOperation = 'lighter';

    const rBase = mid * 0.84;
    const bands = [
      { dr: 4.5,  col: '255, 142, 72',  w: 4.2, a: 0.34 },
      { dr: 0.0,  col: '255, 224, 156', w: 3.0, a: 0.20 },
      { dr: -4.2, col: '142, 186, 255', w: 3.4, a: 0.16 },
    ];

    const span = 0.48; // graceful slender arc centered at angle 0 (+X)
    for (const b of bands) {
      const r = rBase + b.dr;
      const p0y = mid - Math.sin(span) * r;
      const p1y = mid + Math.sin(span) * r;
      const ag = g.createLinearGradient(mid, p0y, mid, p1y);
      ag.addColorStop(0.00, `rgba(${b.col}, 0)`);
      ag.addColorStop(0.24, `rgba(${b.col}, ${b.a * 0.50})`);
      ag.addColorStop(0.50, `rgba(${b.col}, ${b.a})`);
      ag.addColorStop(0.76, `rgba(${b.col}, ${b.a * 0.50})`);
      ag.addColorStop(1.00, `rgba(${b.col}, 0)`);

      g.strokeStyle = ag;
      g.lineWidth = b.w;
      g.lineCap = 'round';
      g.beginPath();
      g.arc(mid, mid, r, -span, span);
      g.stroke();
    }

    g.restore();
    return c;
  }

  // Stamp C: Soft Feathered Optical Bokeh Ring (256x256, pre-blurred for genuine camera iris optics)
  function buildSoftIrisStamp(rgb, isRing) {
    const size = 256;
    const mid = size / 2;
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const g = c.getContext('2d');

    g.save();
    g.filter = isRing ? 'blur(7px)' : 'blur(4px)';
    const r = mid * 0.72;
    const grad = g.createRadialGradient(mid, mid, 0, mid, mid, r);
    if (isRing) {
      grad.addColorStop(0.00, `rgba(${rgb}, 0.16)`);
      grad.addColorStop(0.55, `rgba(${rgb}, 0.22)`);
      grad.addColorStop(0.84, `rgba(${rgb}, 0.62)`);
      grad.addColorStop(0.95, `rgba(${rgb}, 0.35)`);
      grad.addColorStop(1.00, `rgba(${rgb}, 0.00)`);
    } else {
      grad.addColorStop(0.00, `rgba(255, 255, 255, 0.85)`);
      grad.addColorStop(0.30, `rgba(${rgb}, 0.70)`);
      grad.addColorStop(0.75, `rgba(${rgb}, 0.22)`);
      grad.addColorStop(1.00, `rgba(${rgb}, 0.00)`);
    }
    g.fillStyle = grad;
    g.beginPath();
    g.arc(mid, mid, r, 0, Math.PI * 2);
    g.fill();
    g.restore();
    return c;
  }

  // Stamp D: Organic Blazing Irregular Solar Corona (512x512, pre-blurred!)
  // Used especially when Camera Lens Reflections are OFF: preserves an extraordinarily bright,
  // slightly irregular pure-white blazing center with soft shortened feathered corona wisps (no hard circular lens ghosts!)
  function buildIrregularCoronaStamp() {
    const size = 512;
    const mid = size / 2;
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const g = c.getContext('2d');

    g.save();
    g.translate(mid, mid);
    g.globalCompositeOperation = 'lighter';

    // 1. Soft broad irregular radial mist
    g.filter = 'blur(8px)';
    const lobeCount = 26;
    for (let i = 0; i < lobeCount; i++) {
      const a = (i / lobeCount) * Math.PI * 2 + Math.sin(i * 5.1) * 0.09;
      const h = ((Math.sin(i * 17.31 + 1.9) * 43758.5453) % 1 + 1) % 1;
      const len = mid * (0.36 + h * 0.34);
      const bw = 20 + h * 24;
      const al = 0.14 + h * 0.14;

      g.save();
      g.rotate(a);
      const rg = g.createLinearGradient(0, 0, len, 0);
      rg.addColorStop(0.00, `rgba(255, 255, 255, ${al * 1.4})`);
      rg.addColorStop(0.28, `rgba(242, 249, 255, ${al * 0.8})`);
      rg.addColorStop(0.68, `rgba(202, 224, 252, ${al * 0.22})`);
      rg.addColorStop(1.00, 'rgba(180, 210, 248, 0)');
      g.fillStyle = rg;
      g.beginPath();
      g.moveTo(0, -bw * 0.5);
      g.lineTo(len, 0);
      g.lineTo(0, bw * 0.5);
      g.closePath();
      g.fill();
      g.restore();
    }

    // 2. Blazing slightly irregular pure-white overexposed core cloud
    g.filter = 'blur(5px)';
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const ox = Math.cos(a) * (4 + (i % 3) * 3.5);
      const oy = Math.sin(a) * (4 + ((i + 1) % 3) * 3.5);
      const r = mid * (0.21 + (i % 2) * 0.035);
      const cg = g.createRadialGradient(ox, oy, 0, ox, oy, r);
      cg.addColorStop(0.00, 'rgba(255, 255, 255, 0.58)');
      cg.addColorStop(0.45, 'rgba(250, 253, 255, 0.30)');
      cg.addColorStop(1.00, 'rgba(215, 236, 255, 0.00)');
      g.fillStyle = cg;
      g.beginPath();
      g.arc(ox, oy, r, 0, Math.PI * 2);
      g.fill();
    }

    // 3. Soft shortened feathered wisps (much softer & shorter than full camera starburst spikes)
    g.filter = 'blur(2.5px)';
    for (let i = 0; i < 36; i++) {
      const a = (i / 36) * Math.PI * 2 + Math.sin(i * 9.7) * 0.05;
      const h = ((Math.sin(i * 31.17 + 0.7) * 43758.5453) % 1 + 1) % 1;
      const len = mid * (0.42 + h * 0.44);
      const bw = 6 + h * 7;
      const al = 0.07 + h * 0.09;
      g.save();
      g.rotate(a);
      const wg = g.createLinearGradient(0, 0, len, 0);
      wg.addColorStop(0.00, `rgba(255, 255, 255, ${al * 1.4})`);
      wg.addColorStop(0.32, `rgba(232, 244, 255, ${al * 0.55})`);
      wg.addColorStop(1.00, 'rgba(195, 222, 252, 0)');
      g.fillStyle = wg;
      g.beginPath();
      g.moveTo(0, -bw * 0.5);
      g.lineTo(len, 0);
      g.lineTo(0, bw * 0.5);
      g.closePath();
      g.fill();
      g.restore();
    }

    g.restore();
    return c;
  }

  const starburstA = buildStarburstStamp(16, 96, 0.11);
  const starburstB = buildStarburstStamp(12, 64, 0.42);
  const irregularCoronaStamp = buildIrregularCoronaStamp();
  const causticArcStamp = buildCausticArcStamp();

  // Authentic ISS multi-coated lens reflection chain (pre-blurred soft bokeh stamps)
  const GHOST_ELEMENTS = [
    { t: 0.20, size: 22,  a: 0.32, stamp: buildSoftIrisStamp('125, 232, 170', false) }, // crisp emerald reflection
    { t: 0.40, size: 62,  a: 0.16, stamp: buildSoftIrisStamp('182, 210, 224', true)  }, // soft translucent iris disc
    { t: 0.72, size: 24,  a: 0.28, stamp: buildSoftIrisStamp('198, 136, 255', false) }, // signature violet coating spot
    { t: 0.86, size: 78,  a: 0.12, stamp: buildSoftIrisStamp('145, 212, 188', true)  }, // faint emerald-cyan bokeh
    { t: 1.22, size: 42,  a: 0.14, stamp: buildSoftIrisStamp('255, 202, 148', false) }, // warm amber optical spot
    { t: 1.54, size: 112, a: 0.09, stamp: buildSoftIrisStamp('160, 198, 235', true)  }, // large soft peripheral halo
  ];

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

  const _camToSun = new THREE.Vector3();
  const _camToMoon = new THREE.Vector3();
  const _localDir = new THREE.Vector3();
  const _invCamQuat = new THREE.Quaternion();
  const _camRight = new THREE.Vector3();
  const _camUp = new THREE.Vector3();

  // Exact angular solar-disc occultation by the Moon sphere (works from 40,000 km down to 700 m)
  function computeAngularOcclusion(camera, sunWorldPos) {
    const camPos = camera.position;
    const camDist = camPos.length();
    _camToSun.subVectors(sunWorldPos, camPos).normalize();
    _camToMoon.copy(camPos).multiplyScalar(-1 / Math.max(camDist, 1e-5));

    const moonAngR = Math.asin(THREE.MathUtils.clamp(moonRadius / Math.max(camDist, moonRadius + 0.0001), 0, 1));
    const sepAngle = Math.acos(THREE.MathUtils.clamp(_camToMoon.dot(_camToSun), -1, 1));
    const sunAngR = 0.0085;

    const visibility = THREE.MathUtils.smoothstep(sepAngle, moonAngR - sunAngR * 0.55, moonAngR + sunAngR * 1.55);
    const limbDelta = sepAngle - (moonAngR + sunAngR * 0.10);
    const limbGlint = Math.exp(-Math.pow(limbDelta / (sunAngR * 1.5), 2));
    return { visibility, limbGlint };
  }

  // Shared optical renderer (draws onto either live viewport ctx or a native 4K crop capture canvas!)
  function renderOptics(targetCtx, targetW, targetH, camera, sunWorldPos, cropRect = null) {
    const { visibility: rawOcc, limbGlint: rawLimb } = computeAngularOcclusion(camera, sunWorldPos);

    _invCamQuat.copy(camera.quaternion).invert();
    _localDir.copy(_camToSun).applyQuaternion(_invCamQuat);

    const vz = -_localDir.z;
    const vx = _localDir.x;
    const vy = _localDir.y;
    const theta = Math.acos(THREE.MathUtils.clamp(vz, -1, 1));

    if (theta > 1.30) {
      if (!cropRect) {
        smoothedOcc *= 0.80;
        smoothedLimb *= 0.80;
        lastSunGlare *= 0.80;
      }
      return lastSunGlare;
    }

    const fullW = cropRect ? cropRect.fullW : targetW;
    const fullH = cropRect ? cropRect.fullH : targetH;
    const cx = fullW * 0.5;
    const cy = fullH * 0.5;
    const minDim = Math.min(fullW, fullH);
    const maxDim = Math.max(fullW, fullH);

    const tanHalfY = Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5));
    const tanHalfX = tanHalfY * (fullW / Math.max(1, fullH));

    const dirLen = Math.hypot(vx, vy);
    const ux = dirLen > 1e-6 ? vx / dirLen : 0;
    const uy = dirLen > 1e-6 ? -vy / dirLen : -1;
    const radialAngle = Math.atan2(uy, ux);

    const bx = Math.abs(ux) > 1e-5 ? tanHalfX / Math.abs(ux) : 1e6;
    const by = Math.abs(uy) > 1e-5 ? tanHalfY / Math.abs(uy) : 1e6;
    const tanBorder = Math.min(bx, by);
    const borderTheta = Math.atan(tanBorder);
    const edgeRatio = theta / Math.max(borderTheta, 0.05);

    const edgeX = cx + ux * (tanBorder / tanHalfX) * (fullW * 0.5);
    const edgeY = cy + uy * (tanBorder / tanHalfY) * (fullH * 0.5);

    const safeVz = Math.max(0.15, vz);
    const sx = (((vx / safeVz) / tanHalfX) * 0.5 + 0.5) * fullW;
    const sy = (-((vy / safeVz) / tanHalfY) * 0.5 + 0.5) * fullH;

    const isStaticCapture = Boolean(cropRect && !cropRect.isLive);
    let occ = smoothedOcc;
    let limb = smoothedLimb;
    if (!isStaticCapture) {
      smoothedOcc += (rawOcc - smoothedOcc) * 0.28;
      const targetLimb = rawLimb * (0.25 + rawOcc * 0.75);
      smoothedLimb += (targetLimb - smoothedLimb) * 0.30;
      occ = smoothedOcc;
      limb = smoothedLimb;
    } else {
      occ = rawOcc;
      limb = rawLimb * (0.25 + rawOcc * 0.75);
    }

    const offAxisEnv =
      THREE.MathUtils.smoothstep(2.28 - edgeRatio, 0.0, 1.28) *
      THREE.MathUtils.smoothstep(1.26 - theta, 0.0, 0.56);

    const occBoost = Math.min(1.22, occ + limb * 0.42);
    const totalI = occBoost * offAxisEnv;

    if (!isStaticCapture) {
      lastSunGlare = THREE.MathUtils.clamp(
        occ * THREE.MathUtils.smoothstep(1.95 - edgeRatio, 0.0, 1.35),
        0,
        1
      );
    }

    if (totalI < 0.005) return lastSunGlare;

    const expSizeMul = THREE.MathUtils.clamp(0.45 + 0.55 * exposureScale, 0.48, 1.85);
    const expAlphaMul = THREE.MathUtils.clamp(exposureScale, 0.34, 1.95);

    const edgeDistort = THREE.MathUtils.smoothstep(edgeRatio, 0.32, 1.08);
    const inFrameMask = THREE.MathUtils.smoothstep(1.32 - edgeRatio, 0.0, 0.38);
    const directI = Math.min(1.55, occBoost * inFrameMask * expAlphaMul);

    _camRight.set(1, 0, 0).applyQuaternion(camera.quaternion);
    _camUp.set(0, 1, 0).applyQuaternion(camera.quaternion);
    const camRoll = Math.atan2(_camRight.y, _camUp.y);
    const viewAngle = camRoll * 0.45 + theta * 0.85 + Math.atan2(_camToSun.x, _camToSun.z) * 0.25;

    targetCtx.save();
    // If rendering a 4K cropped sub-window, map full-viewport optical coordinates cleanly to 4K target canvas!
    if (cropRect) {
      targetCtx.scale(targetW / cropRect.rw, targetH / cropRect.rh);
      targetCtx.translate(-cropRect.rx, -cropRect.ry);
    }
    targetCtx.globalCompositeOperation = 'lighter';

    // =========================================================================
    // LAYER 1: SILKY OFF-FRAME VEILING GLARE & EDGE LIGHT SPILL
    // Slightly gentler when camera reflections are OFF, full strength when ON
    // =========================================================================
    const spillStrength = reflectionsEnabled ? 1.0 : 0.62;
    const spillEnv =
      THREE.MathUtils.smoothstep(edgeRatio, 0.84, 1.04) *
      THREE.MathUtils.smoothstep(2.35 - edgeRatio, 0.0, 1.30) *
      THREE.MathUtils.smoothstep(1.28 - theta, 0.0, 0.56) *
      occBoost *
      expAlphaMul *
      spillStrength;

    if (spillEnv > 0.006) {
      const extraOff = Math.max(0, edgeRatio - 1.0);
      const anchorX = edgeX + ux * (extraOff * minDim * 0.14);
      const anchorY = edgeY + uy * (extraOff * minDim * 0.14);
      const rTangential = maxDim * (0.36 + extraOff * 0.18);
      const rInward = minDim * (0.27 + extraOff * 0.08);

      targetCtx.save();
      targetCtx.translate(anchorX, anchorY);
      targetCtx.rotate(radialAngle);
      targetCtx.scale(rInward / rTangential, 1.0);

      const vg = targetCtx.createRadialGradient(0, 0, 0, 0, 0, rTangential);
      vg.addColorStop(0.00, `rgba(255, 254, 250, ${Math.min(0.95, 0.82 * spillEnv)})`);
      vg.addColorStop(0.14, `rgba(246, 250, 255, ${0.52 * spillEnv})`);
      vg.addColorStop(0.36, `rgba(206, 226, 252, ${0.22 * spillEnv})`);
      vg.addColorStop(0.66, `rgba(160, 194, 240, ${0.06 * spillEnv})`);
      vg.addColorStop(1.00, 'rgba(0, 0, 0, 0)');
      targetCtx.fillStyle = vg;
      targetCtx.beginPath();
      targetCtx.arc(0, 0, rTangential, 0, Math.PI * 2);
      targetCtx.fill();

      const wr = rTangential * 0.50;
      const wg = targetCtx.createRadialGradient(-minDim * 0.012, 0, 0, -minDim * 0.012, 0, wr);
      wg.addColorStop(0.00, `rgba(255, 236, 208, ${0.38 * spillEnv})`);
      wg.addColorStop(0.42, `rgba(255, 212, 168, ${0.12 * spillEnv})`);
      wg.addColorStop(1.00, 'rgba(0, 0, 0, 0)');
      targetCtx.fillStyle = wg;
      targetCtx.beginPath();
      targetCtx.arc(-minDim * 0.012, 0, wr, 0, Math.PI * 2);
      targetCtx.fill();

      targetCtx.restore();

      const broadR = maxDim * 0.65;
      const bg = targetCtx.createRadialGradient(edgeX, edgeY, 0, edgeX, edgeY, broadR);
      bg.addColorStop(0.00, `rgba(225, 238, 255, ${0.11 * spillEnv})`);
      bg.addColorStop(0.45, `rgba(178, 206, 245, ${0.036 * spillEnv})`);
      bg.addColorStop(1.00, 'rgba(0, 0, 0, 0)');
      targetCtx.fillStyle = bg;
      targetCtx.fillRect(0, 0, fullW, fullH);
    }

    // =========================================================================
    // LAYER 2: SOLAR PHOTOSPHERE CORE, IRREGULAR CORONA & DIFFRACTION RAYS
    // - Reflections ON: full ISS crisp aperture diffraction spikes + irregular core
    // - Reflections OFF: NO circular lens ghosts, shortened/softened rays, blazing
    //   organic irregular white-blue core & corona preserved!
    // =========================================================================
    if (directI > 0.006) {
      const haloR = minDim * (0.28 + limb * 0.10) * expSizeMul;
      const comaStretch = 1.0 + edgeDistort * 0.24;
      const comaSquash = 1.0 - edgeDistort * 0.06;
      const comaOffset = -edgeDistort * minDim * 0.028;

      targetCtx.save();
      targetCtx.translate(sx, sy);
      targetCtx.rotate(radialAngle);
      targetCtx.scale(comaStretch, comaSquash);

      if (reflectionsEnabled && edgeDistort > 0.2) {
        const ca = edgeDistort * 0.14 * directI;
        const shift = edgeDistort * 5.5;

        const wHalo = targetCtx.createRadialGradient(shift, 0, 0, shift, 0, haloR * 0.68);
        wHalo.addColorStop(0.00, `rgba(255, 224, 188, ${ca})`);
        wHalo.addColorStop(0.40, `rgba(255, 195, 142, ${ca * 0.32})`);
        wHalo.addColorStop(1.00, 'rgba(0, 0, 0, 0)');
        targetCtx.fillStyle = wHalo;
        targetCtx.beginPath();
        targetCtx.arc(shift, 0, haloR * 0.68, 0, Math.PI * 2);
        targetCtx.fill();

        const cHalo = targetCtx.createRadialGradient(-shift, 0, 0, -shift, 0, haloR * 0.72);
        cHalo.addColorStop(0.00, `rgba(178, 222, 255, ${ca})`);
        cHalo.addColorStop(0.42, `rgba(135, 190, 252, ${ca * 0.30})`);
        cHalo.addColorStop(1.00, 'rgba(0, 0, 0, 0)');
        targetCtx.fillStyle = cHalo;
        targetCtx.beginPath();
        targetCtx.arc(-shift, 0, haloR * 0.72, 0, Math.PI * 2);
        targetCtx.fill();
      }

      const mistG = targetCtx.createRadialGradient(comaOffset, 0, 0, comaOffset, 0, haloR);
      mistG.addColorStop(0.00, `rgba(255, 255, 255, ${Math.min(1, 0.78 * directI)})`);
      mistG.addColorStop(0.15, `rgba(240, 248, 255, ${0.42 * directI})`);
      mistG.addColorStop(0.38, `rgba(196, 222, 252, ${0.14 * directI})`);
      mistG.addColorStop(0.70, `rgba(155, 192, 240, ${0.032 * directI})`);
      mistG.addColorStop(1.00, 'rgba(0, 0, 0, 0)');
      targetCtx.fillStyle = mistG;
      targetCtx.beginPath();
      targetCtx.arc(comaOffset, 0, haloR, 0, Math.PI * 2);
      targetCtx.fill();
      targetCtx.restore();

      // Organic blazing irregular solar corona (ALWAYS active — stronger base when reflections are OFF!)
      const irregSize = minDim * (reflectionsEnabled ? 0.34 : 0.42) * expSizeMul;
      targetCtx.save();
      targetCtx.translate(sx, sy);
      targetCtx.rotate(viewAngle * 0.08);
      targetCtx.globalAlpha = Math.min(1, directI * (reflectionsEnabled ? 0.65 : 0.96));
      targetCtx.drawImage(irregularCoronaStamp, -irregSize * 0.5, -irregSize * 0.5, irregSize, irregSize);
      targetCtx.restore();

      // Multi-blade aperture starburst rays:
      // - Reflections ON: full-length crisp ISS needles
      // - Reflections OFF: noticeably shortened (~54% length) & softer faded solar wisps (never zero!)
      const starStretch = 1.0 + edgeDistort * 0.18;
      const starSquash = 1.0 - edgeDistort * 0.05;
      const breathA = 0.88 + 0.12 * Math.sin(viewAngle * 2.1);
      const breathB = 0.84 + 0.16 * Math.cos(viewAngle * 3.0 + 1.1);

      const rayLenFactor = reflectionsEnabled ? 1.0 : 0.54;
      const rayAlphaFactor = reflectionsEnabled ? 0.92 : 0.34;
      const starSize = minDim * (0.68 + limb * 0.28) * expSizeMul * rayLenFactor;

      targetCtx.save();
      targetCtx.translate(sx, sy);
      targetCtx.rotate(radialAngle);
      targetCtx.scale(starStretch, starSquash);
      targetCtx.rotate(-radialAngle + viewAngle * 0.14);
      targetCtx.globalAlpha = Math.min(1, directI * rayAlphaFactor * breathA);
      targetCtx.drawImage(starburstA, -starSize * 0.5, -starSize * 0.5, starSize, starSize);
      targetCtx.restore();

      if (reflectionsEnabled) {
        const fineSize = starSize * 0.74;
        targetCtx.save();
        targetCtx.translate(sx, sy);
        targetCtx.rotate(radialAngle);
        targetCtx.scale(starStretch, starSquash);
        targetCtx.rotate(-radialAngle - viewAngle * 0.09);
        targetCtx.globalAlpha = Math.min(1, directI * 0.58 * breathB);
        targetCtx.drawImage(starburstB, -fineSize * 0.5, -fineSize * 0.5, fineSize, fineSize);
        targetCtx.restore();
      }

      // Blinding crisp pure-white solar photosphere center
      const coreR = minDim * (0.038 + limb * 0.012) * THREE.MathUtils.clamp(0.65 + 0.35 * exposureScale, 0.65, 1.45);
      const coreG = targetCtx.createRadialGradient(sx, sy, 0, sx, sy, coreR);
      coreG.addColorStop(0.00, `rgba(255, 255, 255, ${Math.min(1, directI)})`);
      coreG.addColorStop(0.45, `rgba(255, 255, 255, ${Math.min(1, 0.98 * directI)})`);
      coreG.addColorStop(0.72, `rgba(244, 250, 255, ${0.65 * directI})`);
      coreG.addColorStop(1.00, 'rgba(215, 236, 255, 0)');
      targetCtx.fillStyle = coreG;
      targetCtx.beginPath();
      targetCtx.arc(sx, sy, coreR, 0, Math.PI * 2);
      targetCtx.fill();
    }

    // =========================================================================
    // LAYERS 3 & 4: CAMERA LENS BARREL CAUSTIC ARC & CIRCULAR COATED-GLASS GHOSTS
    // Strictly hidden when Objektif Yansımaları (Lens Reflections) is OFF!
    // =========================================================================
    if (reflectionsEnabled) {
      const arcEnv =
        THREE.MathUtils.smoothstep(edgeRatio, 0.35, 0.95) *
        THREE.MathUtils.smoothstep(2.15 - edgeRatio, 0.0, 1.05) *
        totalI;

      if (arcEnv > 0.015) {
        const hoopDiameter = minDim * (1.10 + Math.min(1.2, edgeRatio) * 0.16);
        const offsetDist = minDim * 0.09 * Math.min(1.3, edgeRatio);
        const hx = cx + ux * offsetDist;
        const hy = cy + uy * offsetDist;

        targetCtx.save();
        targetCtx.translate(hx, hy);
        targetCtx.rotate(radialAngle + Math.PI);
        targetCtx.globalAlpha = Math.min(0.55, arcEnv * 0.44);
        targetCtx.drawImage(causticArcStamp, -hoopDiameter * 0.5, -hoopDiameter * 0.5, hoopDiameter, hoopDiameter);
        targetCtx.restore();
      }

      const ghostEnv =
        THREE.MathUtils.smoothstep(edgeRatio, 0.08, 0.36) *
        THREE.MathUtils.smoothstep(1.95 - edgeRatio, 0.0, 0.95) *
        totalI;

      if (ghostEnv > 0.012) {
        const borderDist = Math.hypot(edgeX - cx, edgeY - cy);
        const effSpan = Math.min(edgeRatio, 1.20) * borderDist;
        const vsx = cx + ux * effSpan;
        const vsy = cy + uy * effSpan;
        const axisX = cx - vsx;
        const axisY = cy - vsy;

        const catRadial = 1.0 - edgeDistort * 0.28;
        const catTangent = 1.0 + edgeDistort * 0.08;

        for (let i = 0; i < GHOST_ELEMENTS.length; i++) {
          const el = GHOST_ELEMENTS[i];
          const gx = vsx + axisX * el.t;
          const gy = vsy + axisY * el.t;
          const sz = el.size * (minDim / 800) * (0.9 + Math.min(1.1, edgeRatio) * 0.22);

          targetCtx.save();
          targetCtx.translate(gx, gy);
          targetCtx.rotate(radialAngle);
          targetCtx.scale(catRadial, catTangent);
          targetCtx.globalAlpha = Math.min(0.75, el.a * ghostEnv);
          targetCtx.drawImage(el.stamp, -sz * 0.5, -sz * 0.5, sz, sz);
          targetCtx.restore();
        }
      }
    }

    targetCtx.restore();
    return lastSunGlare;
  }

  function update(camera, sunWorldPos) {
    if (!canvasIsClean) {
      ctx.clearRect(0, 0, width, height);
      canvasIsClean = true;
    }
    const liveViewRect =
      camera.view && camera.view.enabled
        ? {
            fullW: camera.view.fullWidth,
            fullH: camera.view.fullHeight,
            rx: camera.view.offsetX,
            ry: camera.view.offsetY,
            rw: camera.view.width,
            rh: camera.view.height,
            isLive: true,
          }
        : null;
    const glare = renderOptics(ctx, width, height, camera, sunWorldPos, liveViewRect);
    if (glare > 0.0005 || smoothedOcc > 0.001) {
      canvasIsClean = false;
    }
    return glare;
  }

  function setEnabled(val) {
    reflectionsEnabled = Boolean(val);
  }

  function setExposureScale(scale) {
    exposureScale = THREE.MathUtils.clamp(Number(scale) || 1.0, 0.30, 2.40);
  }

  return {
    update,
    renderToContext: renderOptics,
    resize,
    setEnabled,
    setReflectionsEnabled: setEnabled,
    setExposureScale,
    isEnabled: () => reflectionsEnabled,
    getSunGlare: () => lastSunGlare,
  };
}
