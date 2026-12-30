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

  let lastSunGlare = 0;
  let canvasIsClean = true;

  const SUN_CORE_RADIUS = 140; // Matches sunSystem.js physical 3D solar photosphere radius
  const LIMB_SEGMENTS = 96;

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

  // Reusable scratch canvas for exact spectral tinting of solar corona & starburst in Ground Mode
  // (transforms vacuum space-white optics into real sunrise gold / sunset crimson without touching Space Mode!)
  const tintCanvas = document.createElement('canvas');
  tintCanvas.width = 512;
  tintCanvas.height = 512;
  const tintCtx = tintCanvas.getContext('2d');

  function getTintedStamp(srcStamp, r, g, b) {
    tintCtx.clearRect(0, 0, 512, 512);
    tintCtx.globalCompositeOperation = 'source-over';
    tintCtx.drawImage(srcStamp, 0, 0, 512, 512);
    tintCtx.globalCompositeOperation = 'multiply';
    tintCtx.fillStyle = `rgb(${r}, ${g}, ${b})`;
    tintCtx.fillRect(0, 0, 512, 512);
    tintCtx.globalCompositeOperation = 'destination-in';
    tintCtx.drawImage(srcStamp, 0, 0, 512, 512);
    tintCtx.globalCompositeOperation = 'source-over';
    return tintCanvas;
  }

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
    canvasIsClean = true;
  };
  resize();

  const _camToSun = new THREE.Vector3();
  const _camToMoon = new THREE.Vector3();
  const _effSunDir = new THREE.Vector3();
  const _limbContactDir = new THREE.Vector3();
  const _limbOutDir = new THREE.Vector3();
  const _limbTangent = new THREE.Vector3();
  const _localDir = new THREE.Vector3();
  const _effLocalDir = new THREE.Vector3();
  const _limbLocalDir = new THREE.Vector3();
  const _limbOutLocalDir = new THREE.Vector3();
  const _invCamQuat = new THREE.Quaternion();
  const _camRight = new THREE.Vector3();
  const _camUp = new THREE.Vector3();

  // Pre-allocated scratch buffers for zero-GC exact 3D-to-2D Moon limb silhouette projection
  const _moonN = new THREE.Vector3();
  const _moonU = new THREE.Vector3();
  const _moonV = new THREE.Vector3();
  const _moonO = new THREE.Vector3();
  const _tmpW = new THREE.Vector3();
  const _tmpC = new THREE.Vector3();
  const _limbCamX = new Float64Array(LIMB_SEGMENTS);
  const _limbCamY = new Float64Array(LIMB_SEGMENTS);
  const _limbCamZ = new Float64Array(LIMB_SEGMENTS);
  const _clipX = new Float64Array(LIMB_SEGMENTS + 4);
  const _clipY = new Float64Array(LIMB_SEGMENTS + 4);
  const _clipZ = new Float64Array(LIMB_SEGMENTS + 4);
  const _projX = new Float64Array(LIMB_SEGMENTS + 4);
  const _projY = new Float64Array(LIMB_SEGMENTS + 4);

  let drewLastRender = false;

  // Exact physical circle-circle solar photosphere occultation by the Moon sphere
  // (accurate from 64,000 km deep space all the way down to 76 m orbital skimming!)
  function computeAngularOcclusion(camera, sunWorldPos) {
    const camPos = camera.position;
    const camDist = camPos.length();
    const sunDist = camPos.distanceTo(sunWorldPos);
    _camToSun.subVectors(sunWorldPos, camPos).normalize();
    _camToMoon.copy(camPos).multiplyScalar(-1 / Math.max(camDist, 1e-5));

    const moonAngR = Math.asin(THREE.MathUtils.clamp(moonRadius / Math.max(camDist, moonRadius + 1e-4), 0, 1));
    const sunAngR = Math.asin(THREE.MathUtils.clamp(SUN_CORE_RADIUS / Math.max(sunDist, SUN_CORE_RADIUS + 1), 0, 1));
    const moonDotSun = THREE.MathUtils.clamp(_camToMoon.dot(_camToSun), -1, 1);
    const sepAngle = Math.acos(moonDotSun);

    // 1. Exact unoccluded fraction of the circular solar photosphere disk [0..1]
    let diskVis = 1.0;
    if (sepAngle >= moonAngR + sunAngR) {
      diskVis = 1.0;
    } else if (sepAngle <= Math.abs(moonAngR - sunAngR)) {
      diskVis = moonAngR >= sunAngR ? 0.0 : THREE.MathUtils.clamp(1.0 - (moonAngR / sunAngR) * (moonAngR / sunAngR), 0, 1);
    } else {
      const d = sepAngle;
      const r1 = sunAngR;
      const r2 = moonAngR;
      const cosA = THREE.MathUtils.clamp((d * d + r1 * r1 - r2 * r2) / (2 * d * r1), -1, 1);
      const cosB = THREE.MathUtils.clamp((d * d + r2 * r2 - r1 * r1) / (2 * d * r2), -1, 1);
      const a = Math.acos(cosA);
      const b = Math.acos(cosB);
      const quad = Math.max(0, (-d + r1 + r2) * (d + r1 - r2) * (d - r1 + r2) * (d + r1 + r2));
      const overlap = r1 * r1 * a + r2 * r2 * b - 0.5 * Math.sqrt(quad);
      diskVis = THREE.MathUtils.clamp(1.0 - overlap / (Math.PI * r1 * r1), 0, 1);
    }

    // 2. Effective exposed photosphere centroid direction + exact 3D Moon limb contact point
    let hasLimbGeom = false;
    if (sepAngle > 1e-6 && moonDotSun > 0.0) {
      _limbTangent.copy(_camToSun).addScaledVector(_camToMoon, -moonDotSun);
      const tanLenSq = _limbTangent.lengthSq();
      if (tanLenSq > 1e-12) {
        _limbTangent.multiplyScalar(1 / Math.sqrt(tanLenSq));
        // Exact 3D point on the Moon's circular limb closest to the Sun + outward normal reference
        _limbContactDir
          .copy(_camToMoon)
          .multiplyScalar(Math.cos(moonAngR))
          .addScaledVector(_limbTangent, Math.sin(moonAngR))
          .normalize();
        const outAng = Math.min(Math.PI * 0.49, moonAngR + 0.012);
        _limbOutDir
          .copy(_camToMoon)
          .multiplyScalar(Math.cos(outAng))
          .addScaledVector(_limbTangent, Math.sin(outAng))
          .normalize();
        hasLimbGeom = true;
      }
    }

    if (diskVis >= 0.999 || diskVis <= 1e-5 || !hasLimbGeom) {
      _effSunDir.copy(_camToSun);
    } else {
      const exposedOuter = sepAngle + sunAngR;
      const exposedSpan = Math.max(0, exposedOuter - moonAngR);
      const effAngle = moonAngR + 0.52 * exposedSpan;
      _effSunDir
        .copy(_camToMoon)
        .multiplyScalar(Math.cos(effAngle))
        .addScaledVector(_limbTangent, Math.sin(effAngle))
        .normalize();
    }

    // 3. Delicate physical eclipse inner-corona visibility when photosphere is JUST behind the Moon's limb
    //    (strictly behind the Moon mask -> zero glow on Moon's dark center, exact 0 once deeper behind!)
    const coronaPeek =
      diskVis < 0.999
        ? THREE.MathUtils.smoothstep(sepAngle, moonAngR - sunAngR * 2.4, moonAngR - sunAngR * 0.15) * (1.0 - diskVis)
        : 0.0;

    // 4. Physical camera-PSF limb-contact proximity [0..1]:
    //    1.0 while blazing photosphere touches/crosses Moon limb; smoothly 0.0 once clear in open space (Image 1!)
    const limbTouch =
      hasLimbGeom && diskVis > 0.0
        ? 1.0 - THREE.MathUtils.smoothstep(sepAngle, moonAngR + sunAngR * 0.65, moonAngR + sunAngR * 4.2)
        : 0.0;

    return {
      diskVis,
      coronaPeek,
      limbTouch,
      hasLimbGeom,
      moonAngR,
      sunAngR,
      sepAngle,
      moonInFront: moonDotSun > 0.0,
    };
  }

  // Projects the Moon sphere's exact 3D tangent-cone limb circle into 2D viewport coordinates
  // and applies an 'evenodd' exclusion clip so behind-Moon solar photosphere & inner corona
  // are carved with sub-pixel accuracy along the Moon's curved dark limb (even off-center,
  // during 2D Pan/Zoom, 4K UHD cropped capture, or 76m low-orbit horizon grazing!).
  function clipOutsideMoonSilhouette(targetCtx, camera, fullW, fullH, tanHalfX, tanHalfY) {
    const camPos = camera.position;
    const camDist = camPos.length();
    // Tiny 0.08% inset prevents any dark hairline gap against the 160-segment WebGL sphere silhouette
    const rMask = moonRadius * 0.9992;
    if (camDist <= rMask * 1.0001) return false;

    _moonN.copy(camPos).multiplyScalar(1 / camDist);
    const oDist = (rMask * rMask) / camDist;
    const rLimb = rMask * Math.sqrt(Math.max(0, 1 - (rMask * rMask) / (camDist * camDist)));
    _moonO.copy(_moonN).multiplyScalar(oDist);

    // Orthonormal tangent basis on the 3D limb circle plane
    if (Math.abs(_moonN.y) < 0.9) {
      _moonU.set(_moonN.z, 0, -_moonN.x).normalize();
    } else {
      _moonU.set(0, -_moonN.z, _moonN.y).normalize();
    }
    _moonV.crossVectors(_moonN, _moonU);

    const zNear = Math.max(0.001, camDist * 0.0005);
    let anyBehind = false;
    let anyInFront = false;

    for (let i = 0; i < LIMB_SEGMENTS; i++) {
      const phi = (i / LIMB_SEGMENTS) * Math.PI * 2;
      const c = Math.cos(phi) * rLimb;
      const s = Math.sin(phi) * rLimb;
      _tmpW.set(
        _moonO.x + _moonU.x * c + _moonV.x * s - camPos.x,
        _moonO.y + _moonU.y * c + _moonV.y * s - camPos.y,
        _moonO.z + _moonU.z * c + _moonV.z * s - camPos.z
      );
      _tmpC.copy(_tmpW).applyQuaternion(_invCamQuat);
      _limbCamX[i] = _tmpC.x;
      _limbCamY[i] = _tmpC.y;
      _limbCamZ[i] = _tmpC.z;
      if (_tmpC.z <= -zNear) anyInFront = true;
      else anyBehind = true;
    }

    if (!anyInFront) return false;

    // Sutherland-Hodgman single-plane clip against camera near plane z <= -zNear
    let vCount = 0;
    if (!anyBehind) {
      vCount = LIMB_SEGMENTS;
      for (let i = 0; i < LIMB_SEGMENTS; i++) {
        _clipX[i] = _limbCamX[i];
        _clipY[i] = _limbCamY[i];
        _clipZ[i] = _limbCamZ[i];
      }
    } else {
      for (let i = 0; i < LIMB_SEGMENTS; i++) {
        const j = (i + 1) % LIMB_SEGMENTS;
        const az = _limbCamZ[i];
        const bz = _limbCamZ[j];
        const aIn = az <= -zNear;
        const bIn = bz <= -zNear;
        if (aIn) {
          _clipX[vCount] = _limbCamX[i];
          _clipY[vCount] = _limbCamY[i];
          _clipZ[vCount] = az;
          vCount++;
        }
        if (aIn !== bIn) {
          const t = (-zNear - az) / (bz - az);
          _clipX[vCount] = _limbCamX[i] + (_limbCamX[j] - _limbCamX[i]) * t;
          _clipY[vCount] = _limbCamY[i] + (_limbCamY[j] - _limbCamY[i]) * t;
          _clipZ[vCount] = -zNear;
          vCount++;
        }
      }
    }

    if (vCount < 3) return false;

    let minX = 0;
    let maxX = fullW;
    let minY = 0;
    let maxY = fullH;

    for (let i = 0; i < vCount; i++) {
      const invZ = 1 / Math.max(zNear, -_clipZ[i]);
      const px = (((_clipX[i] * invZ) / tanHalfX) * 0.5 + 0.5) * fullW;
      const py = (-((_clipY[i] * invZ) / tanHalfY) * 0.5 + 0.5) * fullH;
      _projX[i] = px;
      _projY[i] = py;
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }

    const pad = Math.max(fullW, fullH) * 2.5;
    targetCtx.beginPath();
    targetCtx.rect(minX - pad, minY - pad, maxX - minX + pad * 2, maxY - minY + pad * 2);
    targetCtx.moveTo(_projX[0], _projY[0]);
    for (let i = 1; i < vCount; i++) {
      targetCtx.lineTo(_projX[i], _projY[i]);
    }
    targetCtx.closePath();
    targetCtx.clip('evenodd');
    return true;
  }

  // Shared optical renderer (draws onto either live viewport ctx or a native 4K crop capture canvas!)
  function renderOptics(targetCtx, targetW, targetH, camera, sunWorldPos, cropRect = null, opts = null) {
    drewLastRender = false;
    const skipMoonMask = Boolean(opts && opts.skipMoonMask);
    const horizonVis = opts && Number.isFinite(opts.horizonVis)
      ? THREE.MathUtils.clamp(opts.horizonVis, 0, 1)
      : 1.0;
    const clipCircleR = opts && Number.isFinite(opts.clipCircleRadiusPx) ? opts.clipCircleRadiusPx : 0;
    const groundAtm = opts && opts.groundAtmosphere ? opts.groundAtmosphere : null;

    if (horizonVis <= 0.001) {
      if (!cropRect || cropRect.isLive) lastSunGlare = 0;
      return 0;
    }

    // -------------------------------------------------------------------------
    // PHYSICAL EARTH ATMOSPHERE SOLAR SPECTROSCOPY (STRICTLY GROUND MODE ONLY!)
    // Models Kasten-Young optical airmass at Erzurum 2040m (P/P0 = 0.785),
    // Rayleigh + Ozone + Mie extinction, Sunrise (clear crisp morning gold) vs.
    // Sunset (aerosol-rich fiery amber-vermilion) asymmetry, & horizon refraction!
    // Main Space Mode (groundAtm === null) remains 100.00% bit-identical!
    // -------------------------------------------------------------------------
    let atmCoreR = 255, atmCoreG = 255, atmCoreB = 255;
    let atmMidR = 240, atmMidG = 248, atmMidB = 255;
    let atmHaloR = 196, atmHaloG = 222, atmHaloB = 252;
    let atmOuterR = 155, atmOuterG = 192, atmOuterB = 240;
    let atmSpikeScale = 1.0;
    let atmHaloRadiusMul = 1.0;
    let atmCoreRadiusMul = 1.0;
    let atmExtinction = 1.0;
    let atmRefractSquashY = 1.0;
    let atmTintActive = false;

    if (groundAtm && Number.isFinite(groundAtm.sunAltDeg)) {
      atmTintActive = true;
      const alt = Math.max(0.0, groundAtm.sunAltDeg);
      const az = ((groundAtm.sunAzDeg || 180) % 360 + 360) % 360;
      // Sunrise (East < 180°): crisp low-dust high-altitude morning air -> bright golden-apricot
      // Sunset (West > 180°): warmer convective boundary-layer aerosols -> deeper fiery orange-crimson
      const isSunset = THREE.MathUtils.smoothstep(az, 155, 205);

      // Kasten-Young (1989) airmass scaled for Erzurum 2040m pressure (0.785 atm)
      const sinAlt = Math.sin(THREE.MathUtils.degToRad(alt));
      const amSea = 1.0 / (sinAlt + 0.50572 * Math.pow(alt + 6.07995, -1.6364));
      const am = Math.min(32.0, amSea * 0.785);

      // Spectral optical depths (Rayleigh + Ozone Chappuis + diurnal Mie aerosol asymmetry)
      const tauR = 0.036 + 0.016 * isSunset;
      const tauG = 0.092 + 0.072 * isSunset;
      const tauB = 0.235 + 0.175 * isSunset;
      const tr = Math.exp(-am * tauR);
      const tg = Math.exp(-am * tauG);
      const tb = Math.exp(-am * tauB);

      // Normalize chromaticity for the overexposed photosphere center (white-hot center -> warm limb!)
      const maxT = Math.max(0.08, tr);
      const nr = 1.0;
      const ng = THREE.MathUtils.clamp(tg / maxT, 0.18, 1.0);
      const nb = THREE.MathUtils.clamp(tb / maxT, 0.03, 1.0);

      // Photosphere center: pure blinding white-yellow at noon, bright golden-champagne at crisp sunrise,
      // and rich glowing molten amber-orange at aerosol-heavy sunset (distinct Sunrise ≠ Sunset!)
      const lowSun = 1.0 - THREE.MathUtils.smoothstep(alt, 0.0, 28.0);
      const veryLow = 1.0 - THREE.MathUtils.smoothstep(alt, 0.0, 10.0);
      atmCoreR = 255;
      atmCoreG = Math.round(255 * THREE.MathUtils.lerp(1.0, Math.pow(ng, 0.45 + 0.50 * isSunset), lowSun));
      atmCoreB = Math.round(255 * THREE.MathUtils.lerp(0.98, Math.pow(nb, 0.55 + 0.55 * isSunset), lowSun));

      // Inner corona / limb ring shows vivid Rayleigh+Mie spectral color (apricot-gold at sunrise vs crimson-orange at sunset!)
      atmMidR = 255;
      atmMidG = Math.round(255 * THREE.MathUtils.lerp(0.95, isSunset > 0.5 ? Math.min(ng, 0.48) : Math.max(ng, 0.62), 0.30 + 0.70 * lowSun));
      atmMidB = Math.round(255 * THREE.MathUtils.lerp(0.86, isSunset > 0.5 ? Math.min(nb, 0.14) : Math.max(nb, 0.28), 0.30 + 0.70 * lowSun));

      // Broad Mie forward-scattering atmospheric aureole (crisp gold-peach at sunrise vs deep vermilion-amber at sunset!)
      atmHaloR = Math.round(THREE.MathUtils.lerp(228, 255, lowSun));
      atmHaloG = Math.round(THREE.MathUtils.lerp(236, isSunset > 0.5 ? 96 : 186, lowSun));
      atmHaloB = Math.round(THREE.MathUtils.lerp(255, isSunset > 0.5 ? 24 : 92, lowSun));

      atmOuterR = Math.round(THREE.MathUtils.lerp(182, 246, lowSun));
      atmOuterG = Math.round(THREE.MathUtils.lerp(208, isSunset > 0.5 ? 64 : 148, lowSun));
      atmOuterB = Math.round(THREE.MathUtils.lerp(248, isSunset > 0.5 ? 18 : 74, lowSun));

      // Atmospheric optical extinction & realistic diurnal radiance progression:
      //   - Horizon Sunset (0°..4° W): dramatically subdued fiery red-orange disc (safe to view, NO blinding glare!)
      //   - Horizon Sunrise (0°..4° E): crisp golden-apricot morning disc, cleaner high-altitude air
      //   - Mid-morning / Afternoon (10°..25°): bright golden-white with compact aureole
      //   - Midday (30°..65°): intense crisp blazing white-yellow photosphere with fine optical rays
      const highSun = THREE.MathUtils.smoothstep(alt, 8.0, 42.0);
      atmExtinction = THREE.MathUtils.clamp(
        (0.30 + 0.70 * Math.pow((tr + tg) * 0.5, 0.55)) * (1.0 - 0.24 * isSunset * veryLow) * (0.72 + 0.34 * highSun),
        0.24,
        1.06
      );
      atmSpikeScale = THREE.MathUtils.clamp(
        THREE.MathUtils.smoothstep(alt, isSunset > 0.5 ? 9.0 : 3.5, 32.0) * (1.0 - 0.28 * isSunset)
          + (1.0 - isSunset) * 0.12 * THREE.MathUtils.smoothstep(alt, 0.5, 7.0),
        isSunset > 0.5 ? 0.0 : 0.06,
        0.72
      );
      // Compact realistic Mie aureole (never washes out half the sky!)
      atmHaloRadiusMul = THREE.MathUtils.lerp(0.54, 0.62 + 0.24 * isSunset, lowSun);
      // Physical vertical refraction flattening right near the horizon (0°..7°)
      atmRefractSquashY = 1.0 - (0.16 + 0.07 * isSunset) * (1.0 - THREE.MathUtils.smoothstep(alt, 0.0, 7.0));
    }

    let diskVis, coronaPeek, limbTouch, hasLimbGeom, moonAngR, sunAngR, sepAngle, moonInFront;
    if (skipMoonMask) {
      _camToSun.subVectors(sunWorldPos, camera.position).normalize();
      _effSunDir.copy(_camToSun);
      diskVis = horizonVis;
      coronaPeek = 0.0;
      limbTouch = 0.0;
      hasLimbGeom = false;
      moonAngR = 0.0;
      sunAngR = THREE.MathUtils.degToRad(0.266);
      sepAngle = Math.PI;
      moonInFront = false;
    } else {
      const occ = computeAngularOcclusion(camera, sunWorldPos);
      diskVis = occ.diskVis * horizonVis;
      coronaPeek = occ.coronaPeek * horizonVis;
      limbTouch = occ.limbTouch * horizonVis;
      hasLimbGeom = occ.hasLimbGeom;
      moonAngR = occ.moonAngR;
      sunAngR = occ.sunAngR;
      sepAngle = occ.sepAngle;
      moonInFront = occ.moonInFront;
    }

    _invCamQuat.copy(camera.quaternion).invert();
    _localDir.copy(_camToSun).applyQuaternion(_invCamQuat);
    _effLocalDir.copy(_effSunDir).applyQuaternion(_invCamQuat);

    const vz = -_localDir.z;
    const vx = _localDir.x;
    const vy = _localDir.y;
    const theta = Math.acos(THREE.MathUtils.clamp(vz, -1, 1));

    const isStaticCapture = Boolean(cropRect && !cropRect.isLive);

    if (theta > 1.30) {
      if (!isStaticCapture) {
        lastSunGlare *= 0.80;
        if (lastSunGlare < 0.0005) lastSunGlare = 0;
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

    // Optical center for camera-space rays, ghosts & scatter = exposed photosphere sliver centroid
    const effVz = -_effLocalDir.z;
    const effVx = _effLocalDir.x;
    const effVy = _effLocalDir.y;
    const effTheta = Math.acos(THREE.MathUtils.clamp(effVz, -1, 1));

    const dirLen = Math.hypot(effVx, effVy);
    const ux = dirLen > 1e-6 ? effVx / dirLen : 0;
    const uy = dirLen > 1e-6 ? -effVy / dirLen : -1;
    const radialAngle = Math.atan2(uy, ux);

    const bx = Math.abs(ux) > 1e-5 ? tanHalfX / Math.abs(ux) : 1e6;
    const by = Math.abs(uy) > 1e-5 ? tanHalfY / Math.abs(uy) : 1e6;
    const tanBorder = Math.min(bx, by);
    const borderTheta = Math.atan(tanBorder);
    const edgeRatio = effTheta / Math.max(borderTheta, 0.05);

    const edgeX = cx + ux * (tanBorder / tanHalfX) * (fullW * 0.5);
    const edgeY = cy + uy * (tanBorder / tanHalfY) * (fullH * 0.5);

    const safeVz = Math.max(0.15, vz);
    const sx = (((vx / safeVz) / tanHalfX) * 0.5 + 0.5) * fullW;
    const sy = (-((vy / safeVz) / tanHalfY) * 0.5 + 0.5) * fullH;

    const safeEffVz = Math.max(0.15, effVz);
    const sxEff = (((effVx / safeEffVz) / tanHalfX) * 0.5 + 0.5) * fullW;
    const syEff = (-((effVy / safeEffVz) / tanHalfY) * 0.5 + 0.5) * fullH;

    // Instantaneous exact physical flux curves (ZERO temporal ghosting lag across the Moon limb!):
    //  - At diskVis === 1.0 (unoccluded): all curves === 1.0 (100% identical to original open-space Sun & optics!)
    //  - At 0 < diskVis < 1.0 (Artemis II partial limb eclipse): physically scaled exposed-sliver flux
    //  - At diskVis === 0.0 (total occlusion behind Moon): exact 0.0 for all camera-side optics!
    const isPartialLimb = diskVis > 0.0 && diskVis < 0.999;
    const flux = diskVis >= 0.999 ? 1.0 : (diskVis <= 0.0 ? 0.0 : Math.pow(diskVis, 0.62));
    const coreFlux = diskVis >= 0.999 ? 1.0 : (diskVis <= 0.0 ? 0.0 : Math.pow(diskVis, 0.42));
    const starFlux = diskVis >= 0.999 ? 1.0 : (diskVis <= 0.0 ? 0.0 : Math.pow(diskVis, 0.85));
    const ghostFlux = diskVis >= 0.999 ? 1.0 : (diskVis <= 0.0 ? 0.0 : Math.pow(diskVis, 0.90));

    const offAxisEnv =
      THREE.MathUtils.smoothstep(2.28 - edgeRatio, 0.0, 1.28) *
      THREE.MathUtils.smoothstep(1.26 - effTheta, 0.0, 0.56);

    const totalI = flux * offAxisEnv;

    if (!isStaticCapture) {
      lastSunGlare = THREE.MathUtils.clamp(
        flux * THREE.MathUtils.smoothstep(1.95 - edgeRatio, 0.0, 1.35),
        0,
        1
      );
    }

    const inFrameMask = THREE.MathUtils.smoothstep(1.32 - edgeRatio, 0.0, 0.38);
    const expSizeMul = THREE.MathUtils.clamp(0.45 + 0.55 * exposureScale, 0.48, 1.85);
    const expAlphaMul = THREE.MathUtils.clamp(exposureScale, 0.34, 1.95);
    const hasCoronaPeek = coronaPeek > 0.01 && inFrameMask > 0.01;

    if (totalI < 0.004 && !hasCoronaPeek) return lastSunGlare;

    const edgeDistort = THREE.MathUtils.smoothstep(edgeRatio, 0.32, 1.08);
    const directI = Math.min(1.55, flux * inFrameMask * expAlphaMul * atmExtinction);
    const directCoreI = Math.min(1.55, coreFlux * inFrameMask * expAlphaMul * (0.55 + 0.45 * atmExtinction));
    const directStarI = Math.min(1.55, starFlux * inFrameMask * expAlphaMul * atmExtinction * atmSpikeScale);

    _camRight.set(1, 0, 0).applyQuaternion(camera.quaternion);
    _camUp.set(0, 1, 0).applyQuaternion(camera.quaternion);
    const camRoll = Math.atan2(_camRight.y, _camUp.y);
    const viewAngle = camRoll * 0.45 + effTheta * 0.85 + Math.atan2(_effSunDir.x, _effSunDir.z) * 0.25;

    // Determine whether the object-space Sun halo / core can physically overlap the Moon's silhouette
    const haloR = minDim * 0.28 * expSizeMul * atmHaloRadiusMul;
    const maxObjAngR = Math.atan((Math.max(haloR, minDim * 0.24 * expSizeMul) / Math.max(1, fullH * 0.5)) * tanHalfY);
    const needsMoonMask = moonInFront && sepAngle < moonAngR + maxObjAngR + 0.06;

    targetCtx.save();
    // Clip cleanly inside the circular telescope eyepiece field stop when zoomed in (>= 10x Ground Mode)
    if (clipCircleR > 1 && !cropRect) {
      targetCtx.beginPath();
      targetCtx.arc(cx, cy, clipCircleR, 0, Math.PI * 2);
      targetCtx.clip();
    }
    // If rendering a 4K cropped sub-window, map full-viewport optical coordinates cleanly to 4K target canvas!
    if (cropRect) {
      targetCtx.scale(targetW / cropRect.rw, targetH / cropRect.rh);
      targetCtx.translate(-cropRect.rx, -cropRect.ry);
    }
    targetCtx.globalCompositeOperation = 'lighter';

    // =========================================================================
    // LAYER 1: SILKY OFF-FRAME VEILING GLARE & EDGE LIGHT SPILL
    // Strictly scaled by unoccluded flux (exact 0 when Sun is behind Moon!)
    // =========================================================================
    const spillStrength = reflectionsEnabled ? 1.0 : 0.62;
    const spillEnv =
      THREE.MathUtils.smoothstep(edgeRatio, 0.84, 1.04) *
      THREE.MathUtils.smoothstep(2.35 - edgeRatio, 0.0, 1.30) *
      THREE.MathUtils.smoothstep(1.28 - effTheta, 0.0, 0.56) *
      flux *
      expAlphaMul *
      spillStrength;

    if (spillEnv > 0.006) {
      drewLastRender = true;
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
      vg.addColorStop(0.00, `rgba(${atmCoreR}, ${atmCoreG}, ${atmCoreB}, ${Math.min(0.95, 0.82 * spillEnv * atmExtinction)})`);
      vg.addColorStop(0.14, `rgba(${atmMidR}, ${atmMidG}, ${atmMidB}, ${0.52 * spillEnv * atmExtinction})`);
      vg.addColorStop(0.36, `rgba(${atmHaloR}, ${atmHaloG}, ${atmHaloB}, ${0.22 * spillEnv * atmExtinction})`);
      vg.addColorStop(0.66, `rgba(${atmOuterR}, ${atmOuterG}, ${atmOuterB}, ${0.06 * spillEnv * atmExtinction})`);
      vg.addColorStop(1.00, 'rgba(0, 0, 0, 0)');
      targetCtx.fillStyle = vg;
      targetCtx.beginPath();
      targetCtx.arc(0, 0, rTangential, 0, Math.PI * 2);
      targetCtx.fill();

      const wr = rTangential * 0.50;
      const wg = targetCtx.createRadialGradient(-minDim * 0.012, 0, 0, -minDim * 0.012, 0, wr);
      wg.addColorStop(0.00, `rgba(255, 236, 208, ${0.38 * spillEnv * atmExtinction})`);
      wg.addColorStop(0.42, `rgba(255, 212, 168, ${0.12 * spillEnv * atmExtinction})`);
      wg.addColorStop(1.00, 'rgba(0, 0, 0, 0)');
      targetCtx.fillStyle = wg;
      targetCtx.beginPath();
      targetCtx.arc(-minDim * 0.012, 0, wr, 0, Math.PI * 2);
      targetCtx.fill();

      targetCtx.restore();

      const broadR = maxDim * 0.65;
      const bg = targetCtx.createRadialGradient(edgeX, edgeY, 0, edgeX, edgeY, broadR);
      bg.addColorStop(0.00, `rgba(${atmHaloR}, ${atmHaloG}, ${atmHaloB}, ${0.11 * spillEnv * atmExtinction})`);
      bg.addColorStop(0.45, `rgba(${atmOuterR}, ${atmOuterG}, ${atmOuterB}, ${0.036 * spillEnv * atmExtinction})`);
      bg.addColorStop(1.00, 'rgba(0, 0, 0, 0)');
      targetCtx.fillStyle = bg;
      targetCtx.fillRect(0, 0, fullW, fullH);
    }

    // =========================================================================
    // LAYER 2A: OBJECT-SPACE SOLAR PHOTOSPHERE & PHYSICAL CORONA (BEHIND MOON)
    // Clipped cleanly by the Moon's exact projected curved silhouette so the
    // dark lunar limb carves a crisp Artemis II bite right through the blazing
    // solar disk, while open space receives 100% of original brightness!
    // =========================================================================
    const comaStretch = 1.0 + edgeDistort * 0.24;
    const comaSquash = 1.0 - edgeDistort * 0.06;
    const comaOffset = -edgeDistort * minDim * 0.028;

    const starStretch = 1.0 + edgeDistort * 0.18;
    const starSquash = 1.0 - edgeDistort * 0.05;
    const breathA = 0.88 + 0.12 * Math.sin(viewAngle * 2.1);
    const breathB = 0.84 + 0.16 * Math.cos(viewAngle * 3.0 + 1.1);
    const rayLenFactor = reflectionsEnabled ? 1.0 : 0.54;
    const rayAlphaFactor = reflectionsEnabled ? 0.92 : 0.34;
    const partialLenMul = isPartialLimb ? (0.56 + 0.44 * Math.pow(diskVis, 0.45)) : 1.0;
    // In Ground Mode, scale the Sun's photosphere disc & corona to TRUE ANGULAR SIZE (0.533° diameter!)
    // dynamically from camera.fov so at 1x (60° FOV) the Sun matches the real Moon's ~0.53° size (~5-11px radius,
    // NEVER a giant 94px beachball!), while Main Space Mode (atmTintActive === false) stays 100% bit-identical!
    const sunPhysPx = (Math.tan(THREE.MathUtils.degToRad(0.2666)) / Math.max(1e-4, tanHalfY)) * (fullH * 0.5);
    const starSize = atmTintActive
      ? Math.max(sunPhysPx * 14.0, minDim * 0.26) * expSizeMul * rayLenFactor * (0.62 + 0.38 * atmExtinction)
      : minDim * 0.68 * expSizeMul * rayLenFactor * partialLenMul;
    const fineSize = starSize * 0.72;
    const coreScale = isPartialLimb ? (0.42 + 0.58 * Math.pow(diskVis, 0.45)) : 1.0;
    const groundDiscPx = Math.max(5.5, sunPhysPx * (1.28 + 0.48 * THREE.MathUtils.smoothstep(groundAtm ? groundAtm.sunAltDeg : 0, 5.0, 40.0)));
    const coreR = atmTintActive
      ? Math.min(minDim * 0.36, groundDiscPx * THREE.MathUtils.clamp(0.75 + 0.25 * exposureScale, 0.72, 1.25))
      : minDim * 0.038 * coreScale * atmCoreRadiusMul * THREE.MathUtils.clamp(0.65 + 0.35 * exposureScale, 0.65, 1.45);

    // Physical optical separation between space-side (behind Moon) and lens-side (in front of Moon):
    //   - Smooth optical lens halation (mistG): 58% behind / 42% in front (soft natural camera veil over dark rim)
    //   - Aperture starburst needles: 76% behind / 24% in front (crisp spikes without a fake white disk inside Moon)
    // Outside the Moon in open space both sum to exact 1.00 -> pixel-identical to original Image 1!
    const mistBehindSplit = needsMoonMask ? 0.58 : 1.0;
    const mistFrontSplit = needsMoonMask ? 0.42 : 0.0;
    const starBehindSplit = needsMoonMask ? 0.76 : 1.0;
    const starFrontSplit = needsMoonMask ? 0.24 : 0.0;

    if (directI > 0.005 || hasCoronaPeek) {
      drewLastRender = true;
      targetCtx.save();
      if (needsMoonMask) {
        clipOutsideMoonSilhouette(targetCtx, camera, fullW, fullH, tanHalfX, tanHalfY);
      }

      // 1. Delicate total-eclipse inner solar corona when photosphere is JUST behind the Moon's limb
      //    (strictly behind the Moon mask -> zero glow on the dark Moon's face!)
      if (hasCoronaPeek) {
        const cI = Math.min(0.42, coronaPeek * coronaPeek * 0.34 * inFrameMask * expAlphaMul);
        if (cI > 0.004) {
          const cR = minDim * 0.145 * expSizeMul;
          const cg = targetCtx.createRadialGradient(sx, sy, 0, sx, sy, cR);
          cg.addColorStop(0.00, `rgba(255, 255, 255, ${cI})`);
          cg.addColorStop(0.26, `rgba(236, 246, 255, ${cI * 0.56})`);
          cg.addColorStop(0.60, `rgba(186, 214, 248, ${cI * 0.16})`);
          cg.addColorStop(1.00, 'rgba(0, 0, 0, 0)');
          targetCtx.fillStyle = cg;
          targetCtx.beginPath();
          targetCtx.arc(sx, sy, cR, 0, Math.PI * 2);
          targetCtx.fill();
        }
      }

      if (directI > 0.005) {
        const spaceMistI = directI * mistBehindSplit;
        const spaceHaloR = isPartialLimb ? haloR * (0.86 + 0.14 * Math.pow(diskVis, 0.45)) : haloR;

        targetCtx.save();
        targetCtx.translate(sx, sy);
        targetCtx.rotate(radialAngle);
        targetCtx.scale(comaStretch, comaSquash);

        const mistSpace = targetCtx.createRadialGradient(comaOffset, 0, 0, comaOffset, 0, spaceHaloR);
        mistSpace.addColorStop(0.00, `rgba(${atmCoreR}, ${atmCoreG}, ${atmCoreB}, ${Math.min(1, 0.78 * spaceMistI)})`);
        mistSpace.addColorStop(0.15, `rgba(${atmMidR}, ${atmMidG}, ${atmMidB}, ${0.42 * spaceMistI})`);
        mistSpace.addColorStop(0.38, `rgba(${atmHaloR}, ${atmHaloG}, ${atmHaloB}, ${0.16 * spaceMistI})`);
        mistSpace.addColorStop(0.70, `rgba(${atmOuterR}, ${atmOuterG}, ${atmOuterB}, ${0.042 * spaceMistI})`);
        mistSpace.addColorStop(1.00, 'rgba(0, 0, 0, 0)');
        targetCtx.fillStyle = mistSpace;
        targetCtx.beginPath();
        targetCtx.arc(comaOffset, 0, spaceHaloR, 0, Math.PI * 2);
        targetCtx.fill();
        targetCtx.restore();

        // Organic blazing irregular solar corona (compact & physically proportioned in Ground Mode!)
        const irregScale = isPartialLimb ? (0.58 + 0.42 * Math.pow(diskVis, 0.40)) : 1.0;
        const irregSize = atmTintActive
          ? Math.max(coreR * 5.2, minDim * 0.14) * expSizeMul * atmHaloRadiusMul
          : minDim * (reflectionsEnabled ? 0.34 : 0.42) * expSizeMul * irregScale * atmHaloRadiusMul;
        const coronaImg = atmTintActive ? getTintedStamp(irregularCoronaStamp, atmMidR, atmMidG, atmMidB) : irregularCoronaStamp;
        targetCtx.save();
        targetCtx.translate(sx, sy);
        targetCtx.rotate(viewAngle * 0.08);
        targetCtx.globalAlpha = Math.min(1, directI * (reflectionsEnabled ? 0.65 : 0.96) * (atmTintActive ? (0.45 + 0.55 * atmSpikeScale) : 1.0));
        targetCtx.drawImage(coronaImg, -irregSize * 0.5, -irregSize * 0.5, irregSize, irregSize);
        targetCtx.restore();

        // Primary space-side starburst rays (attenuated & spectrally tinted in Ground Mode!)
        if (directStarI > 0.005) {
          const starImgA = atmTintActive ? getTintedStamp(starburstA, atmMidR, atmMidG, atmMidB) : starburstA;
          targetCtx.save();
          targetCtx.translate(sxEff, syEff);
          targetCtx.rotate(radialAngle);
          targetCtx.scale(starStretch, starSquash);
          targetCtx.rotate(-radialAngle + viewAngle * 0.14);
          targetCtx.globalAlpha = Math.min(1, directStarI * rayAlphaFactor * breathA * starBehindSplit);
          targetCtx.drawImage(starImgA, -starSize * 0.5, -starSize * 0.5, starSize, starSize);
          targetCtx.restore();

          if (reflectionsEnabled) {
            const starImgB = atmTintActive ? getTintedStamp(starburstB, atmHaloR, atmHaloG, atmHaloB) : starburstB;
            targetCtx.save();
            targetCtx.translate(sxEff, syEff);
            targetCtx.rotate(radialAngle);
            targetCtx.scale(starStretch, starSquash);
            targetCtx.rotate(-radialAngle - viewAngle * 0.09);
            targetCtx.globalAlpha = Math.min(1, directStarI * 0.58 * breathB * starBehindSplit);
            targetCtx.drawImage(starImgB, -fineSize * 0.5, -fineSize * 0.5, fineSize, fineSize);
            targetCtx.restore();
          }
        }

        // Physical solar photosphere core (with oblate horizon atmospheric refraction squashing & true
        // limb-darkened orange-red disc in Ground Mode when low so additive glow never clips to flat white!)
        targetCtx.save();
        targetCtx.translate(sx, sy);
        if (atmRefractSquashY < 0.999) {
          targetCtx.scale(1.0, atmRefractSquashY);
        }
        if (atmTintActive && groundAtm.sunAltDeg < 16.0) {
          // Physical limb-darkened atmospheric solar disc painted softly in 'source-over' right at the photosphere
          const discWeight = (1.0 - THREE.MathUtils.smoothstep(groundAtm.sunAltDeg, 0.0, 16.0)) * Math.min(1, directCoreI);
          targetCtx.globalCompositeOperation = 'source-over';
          const discG = targetCtx.createRadialGradient(0, 0, 0, 0, 0, coreR * 0.92);
          discG.addColorStop(0.00, `rgba(${atmCoreR}, ${atmCoreG}, ${atmCoreB}, ${0.96 * discWeight})`);
          discG.addColorStop(0.58, `rgba(${atmMidR}, ${atmMidG}, ${atmMidB}, ${0.92 * discWeight})`);
          discG.addColorStop(0.84, `rgba(${atmHaloR}, ${atmHaloG}, ${atmHaloB}, ${0.68 * discWeight})`);
          discG.addColorStop(1.00, `rgba(${atmOuterR}, ${atmOuterG}, ${atmOuterB}, 0)`);
          targetCtx.fillStyle = discG;
          targetCtx.beginPath();
          targetCtx.arc(0, 0, coreR * 0.92, 0, Math.PI * 2);
          targetCtx.fill();
          targetCtx.globalCompositeOperation = 'lighter';
        }
        const coreGlowAlpha = atmTintActive && groundAtm.sunAltDeg < 14.0
          ? directCoreI * THREE.MathUtils.lerp(0.35, 1.0, THREE.MathUtils.smoothstep(groundAtm.sunAltDeg, 0.0, 14.0))
          : directCoreI;
        const coreG = targetCtx.createRadialGradient(0, 0, 0, 0, 0, coreR);
        coreG.addColorStop(0.00, `rgba(${atmCoreR}, ${atmCoreG}, ${atmCoreB}, ${Math.min(1, coreGlowAlpha)})`);
        coreG.addColorStop(0.45, `rgba(${atmCoreR}, ${atmCoreG}, ${atmCoreB}, ${Math.min(1, 0.98 * coreGlowAlpha)})`);
        coreG.addColorStop(0.72, `rgba(${atmMidR}, ${atmMidG}, ${atmMidB}, ${0.72 * coreGlowAlpha})`);
        coreG.addColorStop(1.00, `rgba(${atmHaloR}, ${atmHaloG}, ${atmHaloB}, 0)`);
        targetCtx.fillStyle = coreG;
        targetCtx.beginPath();
        targetCtx.arc(0, 0, coreR, 0, Math.PI * 2);
        targetCtx.fill();
        targetCtx.restore();
      }

      targetCtx.restore();
    }

    // =========================================================================
    // LAYER 2B: CAMERA-SPACE OPTICAL PSF LIMB OVERFLOW, VEILING SCATTER & RAYS
    // Formed inside the camera optics & sensor (IN FRONT of the Moon):
    //   1. Real camera PSF irradiation spillover right at the bright lunar limb
    //      contact arc (~5-13px silky luminous bleed across the dark lunar rim,
    //      eliminating any harsh razor-cut CG edge — exact Artemis II physics!).
    //   2. Smooth lens veiling halation (42% of mistG + compact contact veil)
    //      wrapping softly onto the dark Moon while keeping the silhouette crisp.
    //   3. Subtle foreground diffraction needles (24% of starburst).
    // =========================================================================
    const spillEnergy = hasLimbGeom && limbTouch > 0.005 ? Math.pow(diskVis, 0.55) * limbTouch : 0.0;
    if (directI > 0.005 && (mistFrontSplit > 0 || spillEnergy > 0.005 || (reflectionsEnabled && edgeDistort > 0.2))) {
      drewLastRender = true;
      const lensMistI = directI * mistFrontSplit;

      targetCtx.save();
      targetCtx.translate(sxEff, syEff);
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

      if (lensMistI > 0.004) {
        const mistLens = targetCtx.createRadialGradient(comaOffset, 0, 0, comaOffset, 0, haloR);
        mistLens.addColorStop(0.00, `rgba(255, 255, 255, ${Math.min(1, 0.78 * lensMistI)})`);
        mistLens.addColorStop(0.15, `rgba(240, 248, 255, ${0.42 * lensMistI})`);
        mistLens.addColorStop(0.38, `rgba(196, 222, 252, ${0.14 * lensMistI})`);
        mistLens.addColorStop(0.70, `rgba(155, 192, 240, ${0.032 * lensMistI})`);
        mistLens.addColorStop(1.00, 'rgba(0, 0, 0, 0)');
        targetCtx.fillStyle = mistLens;
        targetCtx.beginPath();
        targetCtx.arc(comaOffset, 0, haloR, 0, Math.PI * 2);
        targetCtx.fill();
      }
      targetCtx.restore();

      // Physical Camera PSF Limb Irradiation & Optical Spillover (strictly localized at bright limb contact!)
      if (spillEnergy > 0.005) {
        _limbLocalDir.copy(_limbContactDir).applyQuaternion(_invCamQuat);
        _limbOutLocalDir.copy(_limbOutDir).applyQuaternion(_invCamQuat);
        const lvz = -_limbLocalDir.z;
        const ovz = -_limbOutLocalDir.z;
        if (lvz > 0.05 && ovz > 0.05) {
          const lx = (((_limbLocalDir.x / lvz) / tanHalfX) * 0.5 + 0.5) * fullW;
          const ly = (-((_limbLocalDir.y / lvz) / tanHalfY) * 0.5 + 0.5) * fullH;
          const ox = (((_limbOutLocalDir.x / ovz) / tanHalfX) * 0.5 + 0.5) * fullW;
          const oy = (-((_limbOutLocalDir.y / ovz) / tanHalfY) * 0.5 + 0.5) * fullH;
          const limbAngle = Math.atan2(oy - ly, ox - lx);

          const spillAlpha = Math.min(1.0, spillEnergy * inFrameMask * expAlphaMul);

          // Scale 1: Tight elliptical PSF irradiation bleed aligned to the Moon's tangent at (lx, ly)
          // Local +X points outward into open space; local -X spills gently ~5-13px onto the dark Moon rim!
          const rTan = coreR * 0.94;
          const rNorm = coreR * 0.44;
          const xBias = rNorm * 0.14;

          targetCtx.save();
          targetCtx.translate(lx, ly);
          targetCtx.rotate(limbAngle);
          targetCtx.scale(rNorm / Math.max(1, rTan), 1.0);
          const bleedGrad = targetCtx.createRadialGradient(xBias * (rTan / Math.max(1, rNorm)), 0, 0, xBias * (rTan / Math.max(1, rNorm)), 0, rTan);
          bleedGrad.addColorStop(0.00, `rgba(255, 255, 255, ${Math.min(0.95, 0.86 * spillAlpha)})`);
          bleedGrad.addColorStop(0.28, `rgba(255, 254, 252, ${Math.min(0.85, 0.54 * spillAlpha)})`);
          bleedGrad.addColorStop(0.58, `rgba(238, 245, 255, ${0.19 * spillAlpha})`);
          bleedGrad.addColorStop(0.84, `rgba(212, 228, 248, ${0.045 * spillAlpha})`);
          bleedGrad.addColorStop(1.00, 'rgba(200, 222, 248, 0)');
          targetCtx.fillStyle = bleedGrad;
          targetCtx.beginPath();
          targetCtx.arc(xBias * (rTan / Math.max(1, rNorm)), 0, rTan, 0, Math.PI * 2);
          targetCtx.fill();
          targetCtx.restore();

          // Scale 2: Compact velvety medium-range optical halation veil bridging the limb bleed into the broad haze
          const veilR = minDim * 0.095 * expSizeMul * (0.72 + 0.28 * Math.pow(diskVis, 0.45));
          const veilAlpha = Math.min(0.42, 0.24 * spillAlpha);
          const veilGrad = targetCtx.createRadialGradient(sxEff, syEff, 0, sxEff, syEff, veilR);
          veilGrad.addColorStop(0.00, `rgba(255, 255, 255, ${veilAlpha})`);
          veilGrad.addColorStop(0.32, `rgba(244, 249, 255, ${veilAlpha * 0.52})`);
          veilGrad.addColorStop(0.68, `rgba(210, 228, 250, ${veilAlpha * 0.14})`);
          veilGrad.addColorStop(1.00, 'rgba(190, 215, 248, 0)');
          targetCtx.fillStyle = veilGrad;
          targetCtx.beginPath();
          targetCtx.arc(sxEff, syEff, veilR, 0, Math.PI * 2);
          targetCtx.fill();
        }
      }

      // Subtle camera-lens diffraction rays crossing softly in front of the dark lunar edge
      if (starFrontSplit > 0 && directStarI > 0.005) {
        targetCtx.save();
        targetCtx.translate(sxEff, syEff);
        targetCtx.rotate(radialAngle);
        targetCtx.scale(starStretch, starSquash);
        targetCtx.rotate(-radialAngle + viewAngle * 0.14);
        targetCtx.globalAlpha = Math.min(1, directStarI * rayAlphaFactor * breathA * starFrontSplit);
        targetCtx.drawImage(starburstA, -starSize * 0.5, -starSize * 0.5, starSize, starSize);
        targetCtx.restore();

        if (reflectionsEnabled) {
          targetCtx.save();
          targetCtx.translate(sxEff, syEff);
          targetCtx.rotate(radialAngle);
          targetCtx.scale(starStretch, starSquash);
          targetCtx.rotate(-radialAngle - viewAngle * 0.09);
          targetCtx.globalAlpha = Math.min(1, directStarI * 0.58 * breathB * starFrontSplit);
          targetCtx.drawImage(starburstB, -fineSize * 0.5, -fineSize * 0.5, fineSize, fineSize);
          targetCtx.restore();
        }
      }
    }

    // =========================================================================
    // LAYERS 3 & 4: CAMERA LENS BARREL CAUSTIC ARC & CIRCULAR COATED-GLASS GHOSTS
    // Strictly hidden when Lens Reflections is OFF or when Sun is behind the Moon!
    // =========================================================================
    const ghostTotalI = ghostFlux * offAxisEnv * (atmTintActive ? atmExtinction * atmExtinction : 1.0);
    if (reflectionsEnabled && ghostTotalI > 0.008) {
      const arcEnv =
        THREE.MathUtils.smoothstep(edgeRatio, 0.35, 0.95) *
        THREE.MathUtils.smoothstep(2.15 - edgeRatio, 0.0, 1.05) *
        ghostTotalI;

      if (arcEnv > 0.015) {
        drewLastRender = true;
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
        ghostTotalI;

      if (ghostEnv > 0.012) {
        drewLastRender = true;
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

  function clear() {
    if (!canvasIsClean) {
      ctx.clearRect(0, 0, width, height);
      canvasIsClean = true;
    }
    lastSunGlare = 0;
  }

  function update(camera, sunWorldPos, opts = null) {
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
    const glare = renderOptics(ctx, width, height, camera, sunWorldPos, liveViewRect, opts);
    if (drewLastRender) {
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
    clear,
    renderToContext: renderOptics,
    resize,
    setEnabled,
    setReflectionsEnabled: setEnabled,
    setExposureScale,
    isEnabled: () => reflectionsEnabled,
    getSunGlare: () => lastSunGlare,
  };
}
