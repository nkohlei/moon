import * as THREE from 'three';

/**
 * Ultra-Realistic Physical Orbital Camera Optics & Off-Axis Solar Glare Engine.
 * Simulates authentic wide-angle space-camera (ISS Nikon / Zeiss) and human-eye optical physics:
 *
 * 1. Exact Angular Solar-Disc Occultation against the Moon's horizon (including Diamond Ring limb surge).
 * 2. Perspective Wide-Angle Elongation & Optical Coma: as the Sun moves from optical center toward the
 *    frame border, its corona, bloom, and diffraction beams stretch radially and curve subtly along lens curvature.
 * 3. View-Angle Dynamic Diffraction Starburst: dense ISS-style razor-fine aperture rays & needles whose
 *    orientation, shimmer, and inward/outward asymmetry evolve organically as you rotate the camera.
 * 4. Lateral Chromatic Dispersion near frame edges (subtle warm-outer / cool-inner refractive split).
 * 5. Off-Frame Veiling Glare & Grazing Light Spill: even AFTER the Sun exits the viewport (up to ~70° off-axis),
 *    luminous directional glare, curved grazing shafts, and warm-silver rim haze persist along the exact exit edge!
 * 6. Curved Lens-Barrel Caustic Arcs (hoop rainbow reflections) & Cat's-Eye Vignetted Coated-Glass Iris Ghosts.
 */
export function createLensFlareSystem(canvasElement, moonRadius = 5) {
  const ctx = canvasElement.getContext('2d');
  let width = window.innerWidth;
  let height = window.innerHeight;
  let dpr = Math.min(window.devicePixelRatio || 1, 2);
  let enabled = true;

  let smoothedOcc = 0;
  let smoothedLimb = 0;
  let smoothedEdgeSpill = 0;

  // Deterministic aperture ray tables (18 primary aperture diffraction rays + 72 micro-needles)
  const PRIMARY_RAYS = [];
  for (let i = 0; i < 18; i++) {
    const baseAngle = (i / 18) * Math.PI * 2 + 0.08;
    const isMajor = i % 3 === 0;
    const isMid = i % 3 === 1;
    PRIMARY_RAYS.push({
      angle: baseAngle,
      lenMul: isMajor ? 1.0 : isMid ? 0.68 : 0.46,
      width: isMajor ? 2.4 : isMid ? 1.5 : 1.0,
      alpha: isMajor ? 0.56 : isMid ? 0.34 : 0.22,
      phase: i * 1.73 + 0.4,
    });
  }

  const FINE_NEEDLES = [];
  for (let i = 0; i < 72; i++) {
    const jitter = Math.sin(i * 13.7) * 0.028;
    FINE_NEEDLES.push({
      angle: (i / 72) * Math.PI * 2 + jitter,
      lenMul: 0.22 + ((i * 37) % 58) / 100,
      alpha: 0.09 + ((i * 19) % 14) * 0.015,
      phase: i * 2.31,
    });
  }

  // Coated-glass optical axis lens ghost elements (calibrated from real ISS Sun photography)
  const GHOST_ELEMENTS = [
    { t: 0.22, r: 6.5,  col: '140, 235, 175', a: 0.28, ring: false, chroma: 0.2 }, // tiny crisp emerald spot
    { t: 0.41, r: 22.0, col: '185, 215, 225', a: 0.14, ring: true,  chroma: 0.5 }, // translucent iris ring
    { t: 0.64, r: 9.0,  col: '255, 226, 170', a: 0.22, ring: false, chroma: 0.3 }, // warm amber spot
    { t: 0.84, r: 7.5,  col: '205, 145, 255', a: 0.26, ring: false, chroma: 0.4 }, // signature violet coating glint
    { t: 0.92, r: 26.0, col: '155, 220, 195', a: 0.12, ring: true,  chroma: 0.7 }, // soft emerald-cyan halo
    { t: 1.24, r: 14.0, col: '255, 198, 138', a: 0.16, ring: false, chroma: 0.4 }, // secondary warm disc
    { t: 1.56, r: 34.0, col: '165, 205, 240', a: 0.085, ring: true, chroma: 0.6 }, // broad cool aperture ring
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

  // Pre-allocated scratch vectors/quaternions (zero GC pressure per frame)
  const _camToSun = new THREE.Vector3();
  const _camToMoon = new THREE.Vector3();
  const _localDir = new THREE.Vector3();
  const _invCamQuat = new THREE.Quaternion();
  const _camRight = new THREE.Vector3();
  const _camUp = new THREE.Vector3();

  // Exact angular solar-disc occultation by the Moon sphere (accurate from 40,000 km down to 700 m!)
  function computeAngularOcclusion(camera, sunWorldPos) {
    const camPos = camera.position;
    const camDist = camPos.length();
    _camToSun.subVectors(sunWorldPos, camPos).normalize();
    _camToMoon.copy(camPos).multiplyScalar(-1 / Math.max(camDist, 1e-5));

    const moonAngR = Math.asin(THREE.MathUtils.clamp(moonRadius / Math.max(camDist, moonRadius + 0.0001), 0, 1));
    const sepAngle = Math.acos(THREE.MathUtils.clamp(_camToMoon.dot(_camToSun), -1, 1));
    const sunAngR = 0.009; // physical solar disc + immediate inner photosphere edge

    const visibility = THREE.MathUtils.smoothstep(sepAngle, moonAngR - sunAngR * 0.55, moonAngR + sunAngR * 1.65);
    const limbDelta = sepAngle - (moonAngR + sunAngR * 0.12);
    const limbGlint = Math.exp(-Math.pow(limbDelta / (sunAngR * 1.65), 2));
    return { visibility, limbGlint };
  }

  function update(camera, sunWorldPos) {
    ctx.clearRect(0, 0, width, height);
    if (!enabled) return;

    const { visibility: rawOcc, limbGlint: rawLimb } = computeAngularOcclusion(camera, sunWorldPos);

    // Transform Sun direction into camera local optical coordinates (camera looks down -Z, +X right, +Y up)
    _invCamQuat.copy(camera.quaternion).invert();
    _localDir.copy(_camToSun).applyQuaternion(_invCamQuat);

    const vz = -_localDir.z; // exact cos(theta) from optical axis
    const vx = _localDir.x;
    const vy = _localDir.y;

    // Off-axis optical angle theta in [0, PI]
    const theta = Math.acos(THREE.MathUtils.clamp(vz, -1, 1));

    // Once Sun is beyond ~78 degrees off-axis, stray light no longer enters the front element
    if (theta > 1.38) {
      smoothedOcc *= 0.82;
      smoothedLimb *= 0.82;
      smoothedEdgeSpill *= 0.82;
      return;
    }

    const cx = width * 0.5;
    const cy = height * 0.5;
    const minDim = Math.min(width, height);
    const maxDim = Math.max(width, height);

    // Camera optical half-FOV tangents
    const tanHalfY = Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5));
    const tanHalfX = tanHalfY * (width / Math.max(1, height));

    // Exact screen-space unit direction vector from center (cx, cy) toward the Sun (always finite!)
    const dirLen = Math.hypot(vx, vy);
    const ux = dirLen > 1e-6 ? vx / dirLen : 0;
    const uy = dirLen > 1e-6 ? -vy / dirLen : -1; // screen Y points down
    const radialAngle = Math.atan2(uy, ux);

    // Exact angle from optical center to viewport border along direction (ux, uy)
    const bx = Math.abs(ux) > 1e-5 ? tanHalfX / Math.abs(ux) : 1e6;
    const by = Math.abs(uy) > 1e-5 ? tanHalfY / Math.abs(uy) : 1e6;
    const tanBorder = Math.min(bx, by);
    const borderTheta = Math.atan(tanBorder);

    // edgeRatio: 0 = center, 1.0 = exactly on screen border, >1.0 = outside frame!
    const edgeRatio = theta / Math.max(borderTheta, 0.05);

    // Exact pixel on the screen border closest to the Sun (for off-frame edge veiling glare!)
    const edgeX = cx + ux * (tanBorder / tanHalfX) * (width * 0.5);
    const edgeY = cy + uy * (tanBorder / tanHalfY) * (height * 0.5);

    // True projected screen position (clamped safely when near 90° so grazing rays remain rock-stable)
    const safeVz = Math.max(0.12, vz);
    const ndcX = (vx / safeVz) / tanHalfX;
    const ndcY = (vy / safeVz) / tanHalfY;
    const sx = (ndcX * 0.5 + 0.5) * width;
    const sy = (-ndcY * 0.5 + 0.5) * height;

    // Smooth temporal response (mimics camera auto-iris / human eye persistence)
    smoothedOcc += (rawOcc - smoothedOcc) * 0.28;
    const targetLimb = rawLimb * (0.28 + rawOcc * 0.72);
    smoothedLimb += (targetLimb - smoothedLimb) * 0.30;

    // Wide off-frame persistence envelope (lingers smoothly from edgeRatio 1.0 out to ~2.55!)
    const offFrameFade =
      THREE.MathUtils.smoothstep(2.55 - edgeRatio, 0.0, 1.55) *
      THREE.MathUtils.smoothstep(1.34 - theta, 0.0, 0.62);
    const targetSpill = offFrameFade * (smoothedOcc + smoothedLimb * 0.35);
    smoothedEdgeSpill += (targetSpill - smoothedEdgeSpill) * 0.24;

    if (smoothedEdgeSpill < 0.004 && smoothedOcc < 0.004) return;

    // Wide-angle edge distortion factor: 0 near center -> 1.0 at border -> 1.35 just outside
    const distort = THREE.MathUtils.smoothstep(edgeRatio, 0.22, 1.18);
    const inFrameMask = THREE.MathUtils.smoothstep(1.36 - edgeRatio, 0.0, 0.44);

    // View-angle camera orientation phase (makes diffraction rays shimmer & rotate organically as camera orbits!)
    _camRight.set(1, 0, 0).applyQuaternion(camera.quaternion);
    _camUp.set(0, 1, 0).applyQuaternion(camera.quaternion);
    const rollAngle = Math.atan2(_camRight.y, _camUp.y);
    const viewPhase = rollAngle * 0.55 + Math.atan2(_camToSun.x, _camToSun.z) * 0.35 + theta * 1.4;

    const I = Math.min(1.25, (smoothedOcc + smoothedLimb * 0.48) * offFrameFade);
    const directI = Math.min(1.28, (smoothedOcc + smoothedLimb * 0.55) * inFrameMask);

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';

    // =========================================================================
    // LAYER 1: SUBTLE GLOBAL SENSOR / CORNEAL VEILING HAZE (When looking near Sun)
    // =========================================================================
    if (I > 0.02) {
      const veilX = edgeRatio <= 1.0 ? sx : edgeX;
      const veilY = edgeRatio <= 1.0 ? sy : edgeY;
      const veilR = maxDim * (0.68 + distort * 0.25);
      const veilAlpha = 0.042 * I * THREE.MathUtils.smoothstep(1.9 - edgeRatio, 0, 1.2);
      if (veilAlpha > 0.002) {
        const vg = ctx.createRadialGradient(veilX, veilY, 0, veilX, veilY, veilR);
        vg.addColorStop(0.0, `rgba(225, 238, 255, ${veilAlpha})`);
        vg.addColorStop(0.45, `rgba(180, 206, 240, ${veilAlpha * 0.38})`);
        vg.addColorStop(1.0, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = vg;
        ctx.fillRect(0, 0, width, height);
      }
    }

    // =========================================================================
    // LAYER 2: OFF-FRAME EDGE VEILING GLARE & GRAZING BORDER SPILL
    // Persists clearly on the exact frame border even after the Sun leaves view!
    // =========================================================================
    const edgeProximity =
      THREE.MathUtils.smoothstep(edgeRatio, 0.58, 1.04) *
      THREE.MathUtils.smoothstep(2.48 - edgeRatio, 0.0, 1.42) *
      THREE.MathUtils.smoothstep(1.32 - theta, 0.0, 0.58);
    const spillIntensity = edgeProximity * (smoothedOcc + smoothedLimb * 0.42);

    if (spillIntensity > 0.008) {
      // Push anchor slightly beyond the border as the Sun travels farther off-screen
      const extraOff = Math.max(0, edgeRatio - 1.0);
      const spillPush = extraOff * minDim * 0.14;
      const anchorX = edgeX + ux * spillPush;
      const anchorY = edgeY + uy * spillPush;

      // Tangent elongation along the screen edge (mimics curved glass rim scatter & eye-lid/corneal spill)
      const spreadTangential = minDim * (0.34 + extraOff * 0.22);
      const spreadInward = minDim * (0.19 + extraOff * 0.06);

      ctx.save();
      ctx.translate(anchorX, anchorY);
      ctx.rotate(radialAngle);
      ctx.scale(spreadInward / spreadTangential, 1.0);

      // Primary pure-white to cool-silver edge light spill
      const eg = ctx.createRadialGradient(0, 0, 0, 0, 0, spreadTangential);
      eg.addColorStop(0.00, `rgba(255, 252, 246, ${Math.min(0.92, 0.62 * spillIntensity)})`);
      eg.addColorStop(0.18, `rgba(242, 246, 255, ${0.38 * spillIntensity})`);
      eg.addColorStop(0.46, `rgba(195, 218, 248, ${0.15 * spillIntensity})`);
      eg.addColorStop(0.78, `rgba(150, 184, 232, ${0.04 * spillIntensity})`);
      eg.addColorStop(1.00, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = eg;
      ctx.beginPath();
      ctx.arc(0, 0, spreadTangential, 0, Math.PI * 2);
      ctx.fill();

      // Subtle warm spectral edge refraction right along the rim (glass barrel scatter)
      const warmOffset = -minDim * 0.035;
      const wg = ctx.createRadialGradient(warmOffset, 0, 0, warmOffset, 0, spreadTangential * 0.62);
      wg.addColorStop(0.00, `rgba(255, 215, 168, ${0.22 * spillIntensity})`);
      wg.addColorStop(0.45, `rgba(255, 190, 130, ${0.07 * spillIntensity})`);
      wg.addColorStop(1.00, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = wg;
      ctx.beginPath();
      ctx.arc(warmOffset, 0, spreadTangential * 0.62, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // Grazing Curved Stray Beams sweeping inward across the dark frame from the off-screen Sun!
      const beamCount = 9;
      const inwardBaseAngle = radialAngle + Math.PI; // pointing from Sun back into frame center
      const beamReach = minDim * (0.42 + (1.0 - Math.min(1, extraOff)) * 0.24);
      for (let b = 0; b < beamCount; b++) {
        const norm = (b / (beamCount - 1)) * 2 - 1; // -1 .. +1
        const fanAngle = inwardBaseAngle + norm * 0.68 + Math.sin(viewPhase + b * 1.4) * 0.04;
        const bLen = beamReach * (0.62 + 0.38 * Math.cos(norm * Math.PI * 0.5)) * (0.85 + 0.15 * Math.sin(viewPhase * 1.6 + b));
        const endX = edgeX + Math.cos(fanAngle) * bLen;
        const endY = edgeY + Math.sin(fanAngle) * bLen;

        // Subtle optical curvature bending rays gently inward
        const bend = norm * bLen * 0.14;
        const ctrlX = (edgeX + endX) * 0.5 - Math.sin(fanAngle) * bend;
        const ctrlY = (edgeY + endY) * 0.5 + Math.cos(fanAngle) * bend;

        const bAlpha = (0.13 + (1 - Math.abs(norm)) * 0.14) * spillIntensity;
        const bg = ctx.createLinearGradient(edgeX, edgeY, endX, endY);
        bg.addColorStop(0.00, `rgba(255, 252, 248, ${bAlpha})`);
        bg.addColorStop(0.35, `rgba(218, 234, 255, ${bAlpha * 0.45})`);
        bg.addColorStop(1.00, 'rgba(180, 210, 250, 0)');

        ctx.strokeStyle = bg;
        ctx.lineWidth = 1.6 + (1 - Math.abs(norm)) * 2.4;
        ctx.beginPath();
        ctx.moveTo(edgeX + ux * 8, edgeY + uy * 8);
        ctx.quadraticCurveTo(ctrlX, ctrlY, endX, endY);
        ctx.stroke();
      }
    }

    // =========================================================================
    // LAYER 3: DIRECT PERSPECTIVE-DISTORTED SOLAR CORONA & OPTICAL COMA
    // Circular at center; radially stretched with chromatic edge split near borders!
    // =========================================================================
    if (directI > 0.008) {
      const baseBloomR = minDim * (0.165 + smoothedLimb * 0.085);
      // Real wide-angle rectilinear elongation + comatic stretch toward frame edge
      const stretchR = 1.0 + distort * distort * 0.52;
      const squashT = 1.0 - distort * 0.13;
      const comaShift = distort * distort * minDim * 0.022;

      ctx.save();
      ctx.translate(sx, sy);
      ctx.rotate(radialAngle);

      // Lateral Chromatic Aberration (subtle edge prism split: warm outer, cool inner)
      if (distort > 0.18) {
        const caShift = distort * 7.5;
        const caAlpha = distort * 0.24 * directI;

        // Warm outer fringe
        ctx.save();
        ctx.scale(stretchR * 1.06, squashT);
        const warmG = ctx.createRadialGradient(caShift, 0, 0, caShift, 0, baseBloomR * 0.82);
        warmG.addColorStop(0.00, `rgba(255, 224, 182, ${caAlpha})`);
        warmG.addColorStop(0.35, `rgba(255, 190, 128, ${caAlpha * 0.42})`);
        warmG.addColorStop(1.00, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = warmG;
        ctx.beginPath();
        ctx.arc(caShift, 0, baseBloomR * 0.82, 0, Math.PI * 2);
        ctx.fill();

        // Cool cyan-blue inner fringe
        const coolG = ctx.createRadialGradient(-caShift, 0, 0, -caShift, 0, baseBloomR * 0.88);
        coolG.addColorStop(0.00, `rgba(182, 226, 255, ${caAlpha * 0.95})`);
        coolG.addColorStop(0.38, `rgba(135, 192, 255, ${caAlpha * 0.36})`);
        coolG.addColorStop(1.00, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = coolG;
        ctx.beginPath();
        ctx.arc(-caShift, 0, baseBloomR * 0.88, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // Main perspective-stretched optical halation corona
      ctx.save();
      ctx.scale(stretchR, squashT);
      const outerG = ctx.createRadialGradient(-comaShift * 0.35, 0, 0, -comaShift * 0.35, 0, baseBloomR * 1.45);
      outerG.addColorStop(0.00, `rgba(255, 255, 255, ${Math.min(1, 0.88 * directI)})`);
      outerG.addColorStop(0.11, `rgba(252, 254, 255, ${0.70 * directI})`);
      outerG.addColorStop(0.24, `rgba(224, 240, 255, ${0.30 * directI})`);
      outerG.addColorStop(0.50, `rgba(176, 210, 252, ${0.095 * directI})`);
      outerG.addColorStop(0.80, `rgba(140, 180, 238, ${0.022 * directI})`);
      outerG.addColorStop(1.00, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = outerG;
      ctx.beginPath();
      ctx.arc(-comaShift * 0.35, 0, baseBloomR * 1.45, 0, Math.PI * 2);
      ctx.fill();

      // Blinding overexposed photosphere center (Image 3 crisp white disc)
      const discR = minDim * (0.046 + smoothedLimb * 0.016);
      const coreG = ctx.createRadialGradient(0, 0, 0, 0, 0, discR);
      coreG.addColorStop(0.00, `rgba(255, 255, 255, ${Math.min(1, 1.0 * directI)})`);
      coreG.addColorStop(0.48, `rgba(255, 255, 255, ${Math.min(1, 0.96 * directI)})`);
      coreG.addColorStop(0.76, `rgba(242, 249, 255, ${0.55 * directI})`);
      coreG.addColorStop(1.00, 'rgba(220, 238, 255, 0)');
      ctx.fillStyle = coreG;
      ctx.beginPath();
      ctx.arc(0, 0, discR, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      ctx.restore();

      // =======================================================================
      // LAYER 4: DYNAMIC BENDING ISS APERTURE DIFFRACTION STARBURST (Image 3!)
      // Razor-fine rays that shimmer with view angle and bow subtly near edges!
      // =======================================================================
      const baseRayLen = minDim * (0.28 + smoothedLimb * 0.16);
      const apertureTwist = viewPhase * 0.16;

      // 4a. Primary aperture blade diffraction rays (curved Bézier deflection near edges)
      for (let i = 0; i < PRIMARY_RAYS.length; i++) {
        const ray = PRIMARY_RAYS[i];
        const a = ray.angle + apertureTwist;
        const relAngle = a - radialAngle;

        // Rays pointing inward toward lens center lengthen near border; outward rays clip against hood
        const inwardBoost = 1.0 - Math.cos(relAngle) * distort * 0.38;
        // Organic angle-dependent shimmer (no frozen sticker look!)
        const shimmer = 0.78 + 0.22 * Math.sin(viewPhase * 2.2 + ray.phase);
        const len = baseRayLen * ray.lenMul * inwardBoost * shimmer;

        const ex = sx + Math.cos(a) * len;
        const ey = sy + Math.sin(a) * len;

        // Coma/pincushion deflection: zero at optical center, bows smoothly toward frame center at edges!
        const deflect = Math.sin(relAngle) * distort * distort * len * 0.16;
        const mx = (sx + ex) * 0.5 - Math.sin(a) * deflect;
        const my = (sy + ey) * 0.5 + Math.cos(a) * deflect;

        const alpha = ray.alpha * directI * (0.72 + 0.28 * shimmer);
        const rg = ctx.createLinearGradient(sx, sy, ex, ey);
        rg.addColorStop(0.00, `rgba(255, 255, 255, ${Math.min(1, alpha * 1.25)})`);
        rg.addColorStop(0.22, `rgba(240, 248, 255, ${alpha * 0.72})`);
        rg.addColorStop(0.58, `rgba(196, 224, 255, ${alpha * 0.22})`);
        rg.addColorStop(1.00, 'rgba(170, 205, 250, 0)');

        ctx.strokeStyle = rg;
        ctx.lineWidth = ray.width * (0.9 + smoothedLimb * 0.35);
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.quadraticCurveTo(mx, my, ex, ey);
        ctx.stroke();
      }

      // 4b. Dense ultra-fine radial optical needles (signature crisp ISS starburst halo from Image 3)
      for (let i = 0; i < FINE_NEEDLES.length; i++) {
        const n = FINE_NEEDLES[i];
        const a = n.angle + apertureTwist * 0.65;
        const relAngle = a - radialAngle;
        const inwardBoost = 1.0 - Math.cos(relAngle) * distort * 0.32;
        const shimmer = 0.68 + 0.32 * Math.sin(viewPhase * 3.1 + n.phase);
        const len = baseRayLen * 0.82 * n.lenMul * inwardBoost * shimmer;

        const ex = sx + Math.cos(a) * len;
        const ey = sy + Math.sin(a) * len;
        const deflect = Math.sin(relAngle) * distort * distort * len * 0.13;
        const mx = (sx + ex) * 0.5 - Math.sin(a) * deflect;
        const my = (sy + ey) * 0.5 + Math.cos(a) * deflect;

        const alpha = n.alpha * directI * shimmer;
        const ng = ctx.createLinearGradient(sx, sy, ex, ey);
        ng.addColorStop(0.00, `rgba(255, 255, 255, ${alpha})`);
        ng.addColorStop(0.45, `rgba(218, 236, 255, ${alpha * 0.38})`);
        ng.addColorStop(1.00, 'rgba(180, 212, 250, 0)');

        ctx.strokeStyle = ng;
        ctx.lineWidth = 0.85;
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.quadraticCurveTo(mx, my, ex, ey);
        ctx.stroke();
      }
    }

    // =========================================================================
    // LAYER 5: CURVED LENS-BARREL CAUSTIC ARCS (Image 3 Bottom Spectral Hoop!)
    // Appears & bends across the frame as the Sun nears and exits the viewport!
    // =========================================================================
    const arcEnv =
      THREE.MathUtils.smoothstep(edgeRatio, 0.25, 0.92) *
      THREE.MathUtils.smoothstep(2.30 - edgeRatio, 0.0, 1.15) *
      I;

    if (arcEnv > 0.012) {
      // Opposite side of the optical center, bowed like a curved front-lens internal barrel reflection
      const hoopRadius = minDim * (0.44 + Math.min(1.4, edgeRatio) * 0.14);
      const hoopCenterX = cx + ux * (minDim * 0.12 * Math.min(1.4, edgeRatio));
      const hoopCenterY = cy + uy * (minDim * 0.12 * Math.min(1.4, edgeRatio));
      const oppAngle = radialAngle + Math.PI;
      const arcSpan = 0.42 + distort * 0.24;

      const bands = [
        { dr: 5.5,  col: '255, 152, 84',  w: 3.4, a: 0.16 }, // warm outer amber/copper caustic (Image 3!)
        { dr: 0.0,  col: '240, 236, 200', w: 2.2, a: 0.11 }, // pale gold middle dispersion
        { dr: -5.0, col: '155, 185, 255', w: 2.6, a: 0.10 }, // faint cool spectral inner rim
      ];

      for (const band of bands) {
        const r = hoopRadius + band.dr;
        // Fade smoothly toward arc tips using a linear gradient across the chord
        const a0 = oppAngle - arcSpan;
        const a1 = oppAngle + arcSpan;
        const p0x = hoopCenterX + Math.cos(a0) * r;
        const p0y = hoopCenterY + Math.sin(a0) * r;
        const p1x = hoopCenterX + Math.cos(a1) * r;
        const p1y = hoopCenterY + Math.sin(a1) * r;

        const ag = ctx.createLinearGradient(p0x, p0y, p1x, p1y);
        ag.addColorStop(0.00, `rgba(${band.col}, 0)`);
        ag.addColorStop(0.28, `rgba(${band.col}, ${band.a * arcEnv * 0.65})`);
        ag.addColorStop(0.50, `rgba(${band.col}, ${band.a * arcEnv})`);
        ag.addColorStop(0.72, `rgba(${band.col}, ${band.a * arcEnv * 0.65})`);
        ag.addColorStop(1.00, `rgba(${band.col}, 0)`);

        ctx.strokeStyle = ag;
        ctx.lineWidth = band.w;
        ctx.beginPath();
        ctx.arc(hoopCenterX, hoopCenterY, r, a0, a1);
        ctx.stroke();
      }
    }

    // =========================================================================
    // LAYER 6: CAT'S-EYE VIGNETTED COATED-GLASS IRIS GHOSTS (Image 3 Axis Chain!)
    // Deforms from circular bokeh into almond/cat's-eye ellipses near frame edges,
    // and lingers delicately across the opposite frame even while Sun is off-screen!
    // =========================================================================
    const ghostEnv =
      THREE.MathUtils.smoothstep(edgeRatio, 0.05, 0.32) *
      THREE.MathUtils.smoothstep(2.15 - edgeRatio, 0.0, 1.15) *
      I;

    if (ghostEnv > 0.012) {
      // Anchor axis smoothly (clamped smoothly beyond edgeRatio=1.2 so ghosts drift realistically!)
      const effectiveSpan = Math.min(edgeRatio, 1.28) * Math.hypot(edgeX - cx, edgeY - cy);
      const virtualSx = cx + ux * effectiveSpan;
      const virtualSy = cy + uy * effectiveSpan;
      const axisX = cx - virtualSx;
      const axisY = cy - virtualSy;

      // Mechanical aperture vignetting ("cat's-eye bokeh" compression along radial axis)
      const catEyeRadial = 1.0 - distort * 0.42;
      const catEyeTangent = 1.0 + distort * 0.16;

      for (const el of GHOST_ELEMENTS) {
        const gx = virtualSx + axisX * el.t;
        const gy = virtualSy + axisY * el.t;
        const a = el.a * ghostEnv;
        const radius = el.r * (0.85 + Math.min(1.2, edgeRatio) * 0.35);

        ctx.save();
        ctx.translate(gx, gy);
        ctx.rotate(radialAngle);
        ctx.scale(catEyeRadial, catEyeTangent);

        const g = ctx.createRadialGradient(0, 0, 0, 0, 0, radius);
        if (el.ring) {
          g.addColorStop(0.00, `rgba(${el.col}, ${a * 0.25})`);
          g.addColorStop(0.62, `rgba(${el.col}, ${a * 0.42})`);
          g.addColorStop(0.86, `rgba(${el.col}, ${a * 0.92})`);
          g.addColorStop(1.00, 'rgba(0, 0, 0, 0)');
        } else {
          g.addColorStop(0.00, `rgba(255, 255, 255, ${a * 0.95})`);
          g.addColorStop(0.42, `rgba(${el.col}, ${a * 0.82})`);
          g.addColorStop(1.00, 'rgba(0, 0, 0, 0)');
        }

        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(0, 0, radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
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
