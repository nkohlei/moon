import * as THREE from 'three';

/**
 * Google Earth-Style Spherical Planetary Camera Controller (Desktop + Full Mobile Touch).
 * - Desktop: Cursor-targeted wheel zoom, double-click fly-in, 1:1 weighted drag.
 * - Mobile Touch:
 *     - 1 finger: silky spherical orbit rotation (OrbitControls)
 *     - 2 fingers: native Google Earth pinch-to-zoom anchored to the two-finger midpoint!
 *     - Double-tap: smoothly zooms closer directly toward the tapped lunar crater!
 * - Auto-rotation is OFF permanently.
 * - Physically calibrated ultra-heavy close-up pan sensitivity down to ~700m altitude.
 */
export function createCameraController(camera, controls, domElement, moonRadius = 5) {
  const BASE_FOV = 44;
  let minAlt = 0.002; // Standard ~700m; unlocks to 0.00022 (~76m!) when LROC QuickMap Ultra HD is ON!
  const MAX_ALT = 185.0; // ~64,000 km deep-space pull-back distance

  let activeFlight = null;
  let zoomAnim = null; // { targetDir, targetRadius }

  // Prevent browser scroll/pinch/pull-to-refresh from stealing touch gestures!
  domElement.style.touchAction = 'none';

  // OrbitControls drives smooth 1-finger / mouse rotation;
  // our Google Earth engine drives wheel zoom + 2-finger midpoint pinch zoom!
  controls.autoRotate = false;
  controls.enableZoom = false;
  controls.enablePan = false;
  controls.touches = {
    ONE: THREE.TOUCH.ROTATE,
    TWO: null,
  };

  const isTouchDevice = () =>
    window.matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;

  const _raycaster = new THREE.Raycaster();
  const _ndc = new THREE.Vector2();
  const _moonSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), moonRadius);
  const _hitBefore = new THREE.Vector3();
  const _hitAfter = new THREE.Vector3();
  const _tmpQuat = new THREE.Quaternion();
  const _tmpDir = new THREE.Vector3();
  const _simCam = new THREE.PerspectiveCamera();

  // --- PINCH & DOUBLE-TAP TOUCH STATE ---
  let isPinching = false;
  let lastPinchDist = 0;
  let lastTapTime = 0;
  let lastTapPos = { x: 0, y: 0 };
  let touchStartPos = { x: 0, y: 0 };
  let touchMoved = false;

  // --- SMOOTH KEYBOARD ARROW-KEY ORBIT ANIMATION STATE ---
  const pressedArrows = { left: false, right: false, up: false, down: false };
  let arrowSpeedMultiplier = 1.0; // User-adjustable 0.2x .. 4.0x
  let keyVelAz = 0;
  let keyVelPol = 0;
  let lastUpdateMs = performance.now();
  const _spherical = new THREE.Spherical();
  const _offset = new THREE.Vector3();

  function isArrowKeyBlocked(e) {
    const tag = e.target && e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    const lb = document.getElementById('lroc-lightbox');
    if (lb && lb.classList.contains('open')) return true;
    return false;
  }

  function onKeyDown(e) {
    if (isArrowKeyBlocked(e)) return;
    if (e.key === 'ArrowLeft') { pressedArrows.left = true; e.preventDefault(); }
    else if (e.key === 'ArrowRight') { pressedArrows.right = true; e.preventDefault(); }
    else if (e.key === 'ArrowUp') { pressedArrows.up = true; e.preventDefault(); }
    else if (e.key === 'ArrowDown') { pressedArrows.down = true; e.preventDefault(); }
    else return;

    activeFlight = null;
    zoomAnim = null;
    if (controls.target.lengthSq() > 1e-6) controls.target.set(0, 0, 0);
  }

  function onKeyUp(e) {
    if (e.key === 'ArrowLeft') pressedArrows.left = false;
    else if (e.key === 'ArrowRight') pressedArrows.right = false;
    else if (e.key === 'ArrowUp') pressedArrows.up = false;
    else if (e.key === 'ArrowDown') pressedArrows.down = false;
  }

  function clearArrows() {
    pressedArrows.left = false;
    pressedArrows.right = false;
    pressedArrows.up = false;
    pressedArrows.down = false;
  }

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', clearArrows);

  controls.addEventListener('start', () => {
    if (isPinching) return;
    activeFlight = null;
    zoomAnim = null;
    if (Math.abs(camera.fov - BASE_FOV) > 0.01) {
      camera.fov = BASE_FOV;
      camera.updateProjectionMatrix();
    }
  });

  function easeInOutQuint(t) {
    return t < 0.5 ? 16 * t * t * t * t * t : 1 - Math.pow(-2 * t + 2, 5) / 2;
  }

  function easeOutQuart(t) {
    return 1 - Math.pow(1 - t, 4);
  }

  function raycastMoonSphere(cam, ndcX, ndcY, outPoint) {
    _ndc.set(ndcX, ndcY);
    _raycaster.setFromCamera(_ndc, cam);
    return _raycaster.ray.intersectSphere(_moonSphere, outPoint);
  }

  // Core Google Earth zoom-toward-screen-point helper (shared by Mouse Wheel + 2-Finger Pinch!)
  function applyAnchoredZoom(clientX, clientY, zoomFactor, immediate = false) {
    activeFlight = null;
    if (controls.target.lengthSq() > 1e-6) {
      controls.target.set(0, 0, 0);
    }

    const rect = domElement.getBoundingClientRect();
    const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = -((clientY - rect.top) / rect.height) * 2 + 1;

    const curDir = !immediate && zoomAnim
      ? zoomAnim.targetDir.clone()
      : camera.position.clone().normalize();
    const curRadius = !immediate && zoomAnim ? zoomAnim.targetRadius : camera.position.length();
    const curAlt = Math.max(minAlt, curRadius - moonRadius);

    const newAlt = THREE.MathUtils.clamp(curAlt * zoomFactor, minAlt, MAX_ALT);
    const newRadius = moonRadius + newAlt;

    _simCam.copy(camera);
    _simCam.position.copy(curDir).multiplyScalar(curRadius);
    _simCam.lookAt(0, 0, 0);
    _simCam.updateMatrixWorld(true);

    const hit1 = raycastMoonSphere(_simCam, ndcX, ndcY, _hitBefore);
    let nextDir = curDir.clone();

    if (hit1 && zoomFactor < 1.0) {
      const uBefore = _hitBefore.clone().normalize();
      _simCam.position.copy(curDir).multiplyScalar(newRadius);
      _simCam.lookAt(0, 0, 0);
      _simCam.updateMatrixWorld(true);

      const hit2 = raycastMoonSphere(_simCam, ndcX, ndcY, _hitAfter);
      if (hit2) {
        const uAfter = _hitAfter.clone().normalize();
        _tmpQuat.setFromUnitVectors(uAfter, uBefore);
        nextDir.applyQuaternion(_tmpQuat).normalize();
      } else {
        nextDir.lerp(uBefore, 0.22).normalize();
      }
    }

    if (immediate) {
      zoomAnim = null;
      camera.position.copy(nextDir).multiplyScalar(newRadius);
    } else {
      zoomAnim = {
        targetDir: nextDir,
        targetRadius: newRadius,
      };
    }
  }

  // Desktop Mouse Wheel
  function onWheel(e) {
    e.preventDefault();
    const clampedDelta = THREE.MathUtils.clamp(e.deltaY, -180, 180);
    const zoomFactor = Math.exp(clampedDelta * 0.0022);
    applyAnchoredZoom(e.clientX, e.clientY, zoomFactor, false);
  }

  // Desktop Double-Click
  function onDoubleClick(e) {
    if (e.target !== domElement) return;
    flyCloserAtScreenPoint(e.clientX, e.clientY);
  }

  function flyCloserAtScreenPoint(clientX, clientY) {
    const rect = domElement.getBoundingClientRect();
    const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = -((clientY - rect.top) / rect.height) * 2 + 1;

    const hit = raycastMoonSphere(camera, ndcX, ndcY, _hitBefore);
    if (!hit) return;

    const curAlt = Math.max(minAlt, camera.position.length() - moonRadius);
    const targetAlt = Math.max(minAlt, curAlt * 0.36);
    flyToSurfacePoint(hit, {
      altitude: targetAlt,
      duration: 900,
    });
  }

  // --- NATIVE MOBILE TOUCH GESTURES (2-FINGER PINCH + DOUBLE-TAP) ---
  function getTouchDist(t1, t2) {
    return Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
  }

  function onTouchStart(e) {
    if (e.touches.length === 2) {
      e.preventDefault();
      isPinching = true;
      controls.enableRotate = false; // Prevent single-finger OrbitControls conflict during pinch
      activeFlight = null;
      zoomAnim = null;
      lastPinchDist = Math.max(10, getTouchDist(e.touches[0], e.touches[1]));
    } else if (e.touches.length === 1) {
      isPinching = false;
      controls.enableRotate = true;
      touchMoved = false;
      touchStartPos = { x: e.touches[0].clientX, y: e.touches[0].clientY };
    }
  }

  function onTouchMove(e) {
    if (e.touches.length === 2) {
      e.preventDefault();
      if (!isPinching) {
        isPinching = true;
        controls.enableRotate = false;
        lastPinchDist = Math.max(10, getTouchDist(e.touches[0], e.touches[1]));
        return;
      }
      const dist = Math.max(10, getTouchDist(e.touches[0], e.touches[1]));
      const ratio = lastPinchDist / dist; // < 1 when spreading fingers (zoom in), > 1 when pinching (zoom out)
      lastPinchDist = dist;

      // Ignore micro-jitter & clamp extreme spikes
      const clampedRatio = THREE.MathUtils.clamp(Math.pow(ratio, 1.35), 0.72, 1.38);
      const midX = (e.touches[0].clientX + e.touches[1].clientX) * 0.5;
      const midY = (e.touches[0].clientY + e.touches[1].clientY) * 0.5;
      applyAnchoredZoom(midX, midY, clampedRatio, true);
    } else if (e.touches.length === 1) {
      if (
        Math.hypot(
          e.touches[0].clientX - touchStartPos.x,
          e.touches[0].clientY - touchStartPos.y
        ) > 10
      ) {
        touchMoved = true;
      }
    }
  }

  function onTouchEnd(e) {
    if (isPinching && e.touches.length < 2) {
      isPinching = false;
      lastPinchDist = 0;
      lastTapTime = 0;
      // Re-enable single-finger orbit cleanly on next tick so lifting 1 finger never causes a jump
      setTimeout(() => {
        if (!isPinching) controls.enableRotate = true;
      }, 40);
      return;
    }

    // Detect double-tap on mobile (clean quick tap without drag, when not already flying)
    if (e.touches.length === 0 && !touchMoved && !activeFlight && e.changedTouches.length === 1) {
      const now = performance.now();
      const tx = e.changedTouches[0].clientX;
      const ty = e.changedTouches[0].clientY;
      const dt = now - lastTapTime;
      const dist = Math.hypot(tx - lastTapPos.x, ty - lastTapPos.y);

      if (dt > 40 && dt < 320 && dist < 38) {
        lastTapTime = 0;
        flyCloserAtScreenPoint(tx, ty);
      } else {
        lastTapTime = now;
        lastTapPos = { x: tx, y: ty };
      }
    }
  }

  domElement.addEventListener('wheel', onWheel, { passive: false });
  domElement.addEventListener('dblclick', onDoubleClick);
  domElement.addEventListener('touchstart', onTouchStart, { passive: false });
  domElement.addEventListener('touchmove', onTouchMove, { passive: false });
  domElement.addEventListener('touchend', onTouchEnd, { passive: true });
  domElement.addEventListener('touchcancel', onTouchEnd, { passive: true });

  // One-handed zoom step helper for mobile +/- buttons
  function zoomStep(factor) {
    const rect = domElement.getBoundingClientRect();
    applyAnchoredZoom(rect.left + rect.width * 0.5, rect.top + rect.height * 0.5, factor, false);
  }

  function flyToSurfacePoint(surfacePoint, options = {}) {
    const {
      altitude = 0.65,
      duration = 1500,
    } = options;

    zoomAnim = null;
    controls.autoRotate = false;

    const startPos = camera.position.clone();
    const startTarget = controls.target.clone();
    const startDir = startPos.clone().normalize();
    const startRadius = startPos.length();
    const endDir = surfacePoint.clone().normalize();
    const endRadius = moonRadius + Math.max(minAlt, altitude);

    const dot = THREE.MathUtils.clamp(startDir.dot(endDir), -1, 1);
    const angularDist = Math.acos(dot);

    const baseMaxR = Math.max(startRadius, endRadius);
    const apexBoost = Math.min(4.2, angularDist * 1.75);
    const midApexRadius = Math.max(
      moonRadius + Math.min(2.0, Math.max(altitude * 2, angularDist * 2.5)),
      baseMaxR + apexBoost
    );

    let rotAxis = new THREE.Vector3().crossVectors(startDir, endDir);
    if (rotAxis.lengthSq() < 1e-6) rotAxis.set(0, 1, 0);
    else rotAxis.normalize();

    activeFlight = {
      type: 'orbit',
      startTime: performance.now(),
      duration: Math.max(850, duration + angularDist * 320),
      startDir,
      rotAxis,
      angularDist,
      startRadius,
      endRadius,
      midApexRadius,
      startTarget,
      endTarget: new THREE.Vector3(0, 0, 0),
    };
  }

  function releaseTargetToCenter() {
    zoomAnim = null;
    const curAlt = camera.position.length() - moonRadius;
    if (curAlt < 1.2) {
      const dir = camera.position.clone().normalize();
      zoomAnim = {
        targetDir: dir,
        targetRadius: moonRadius + 2.4,
      };
    }
    controls.target.set(0, 0, 0);
  }

  function resetToGlobalOrbit() {
    zoomAnim = null;
    controls.autoRotate = false;
    const curDir = camera.position.clone().normalize();
    const targetDir = new THREE.Vector3(0.14, 0.08, 0.985).normalize();
    const dot = THREE.MathUtils.clamp(curDir.dot(targetDir), -1, 1);
    const angularDist = Math.acos(dot);
    let rotAxis = new THREE.Vector3().crossVectors(curDir, targetDir);
    if (rotAxis.lengthSq() < 1e-6) rotAxis.set(0, 1, 0);
    else rotAxis.normalize();

    // Slightly further back on narrow portrait mobile screens so the entire Moon fits cleanly
    const isPortraitMobile = window.innerWidth < 640 && window.innerHeight > window.innerWidth;
    const targetR = isPortraitMobile ? 18.2 : 14.5;

    activeFlight = {
      type: 'orbit',
      startTime: performance.now(),
      duration: 1350,
      startDir: curDir,
      rotAxis,
      angularDist,
      startRadius: camera.position.length(),
      endRadius: targetR,
      midApexRadius: Math.max(camera.position.length(), targetR + 0.5),
      startTarget: controls.target.clone(),
      endTarget: new THREE.Vector3(0, 0, 0),
    };
  }

  function update(nowMs) {
    const dt = THREE.MathUtils.clamp((nowMs - lastUpdateMs) / 1000, 0.001, 0.05);
    lastUpdateMs = nowMs;

    if (activeFlight) {
      const f = activeFlight;
      const rawT = Math.min(1, (nowMs - f.startTime) / f.duration);
      const t = easeInOutQuint(rawT);

      _tmpQuat.setFromAxisAngle(f.rotAxis, f.angularDist * t);
      _tmpDir.copy(f.startDir).applyQuaternion(_tmpQuat).normalize();

      const linearR = THREE.MathUtils.lerp(f.startRadius, f.endRadius, easeOutQuart(rawT));
      const arcBump = Math.sin(rawT * Math.PI) * Math.max(0, f.midApexRadius - linearR);
      const currentR = Math.max(moonRadius + minAlt, linearR + arcBump * 0.55);

      camera.position.copy(_tmpDir).multiplyScalar(currentR);
      controls.target.lerpVectors(f.startTarget, f.endTarget, t);

      if (rawT >= 1) {
        activeFlight = null;
      }
    } else if (zoomAnim) {
      const curR = camera.position.length();
      const curDir = camera.position.clone().normalize();
      const nextR = THREE.MathUtils.lerp(curR, zoomAnim.targetRadius, 0.22);
      const nextDir = curDir.lerp(zoomAnim.targetDir, 0.22).normalize();

      camera.position.copy(nextDir).multiplyScalar(Math.max(moonRadius + minAlt, nextR));

      if (
        Math.abs(nextR - zoomAnim.targetRadius) < 0.000015 &&
        nextDir.distanceTo(zoomAnim.targetDir) < 0.000008
      ) {
        camera.position.copy(zoomAnim.targetDir).multiplyScalar(zoomAnim.targetRadius);
        zoomAnim = null;
      }
    }

    const camDistFromCenter = camera.position.length();
    const surfaceAltitude = Math.max(minAlt, camDistFromCenter - moonRadius);

    controls.minDistance = moonRadius + minAlt;
    controls.maxDistance = moonRadius + MAX_ALT;

    // Physically exact 1:1 screen-space angular pan calibration (weighted heavier all the way down to 76m altitude!)
    const closeBlend = THREE.MathUtils.clamp(surfaceAltitude / 1.5, 0, 1);
    const touchBoost = isTouchDevice() ? 1.35 : 1.0;
    const weightFactor = THREE.MathUtils.lerp(0.42, 0.95, closeBlend) * touchBoost;
    const exact1to1Speed = (0.1616 / (Math.PI * 2)) * surfaceAltitude;
    controls.rotateSpeed = THREE.MathUtils.clamp(exact1to1Speed * weightFactor, 0.0000025, 0.68);

    // Smooth inertial Arrow-Key spherical orbit animation (scaled by surface altitude & user speed setting!)
    const inAz = (pressedArrows.right ? 1 : 0) - (pressedArrows.left ? 1 : 0);
    const inPol = (pressedArrows.down ? 1 : 0) - (pressedArrows.up ? 1 : 0);
    const baseKeySpeed = THREE.MathUtils.clamp(surfaceAltitude * 0.145, 0.00012, 1.15);
    const maxKeySpeed = baseKeySpeed * arrowSpeedMultiplier;
    const targetAz = inAz * maxKeySpeed;
    const targetPol = inPol * maxKeySpeed * 0.85;
    const accel = 1 - Math.exp(-dt * (inAz || inPol ? 9.5 : 6.2));
    keyVelAz += (targetAz - keyVelAz) * accel;
    keyVelPol += (targetPol - keyVelPol) * accel;

    if (!activeFlight && (Math.abs(keyVelAz) > 1e-6 || Math.abs(keyVelPol) > 1e-6)) {
      _offset.copy(camera.position).sub(controls.target);
      _spherical.setFromVector3(_offset);
      _spherical.theta += keyVelAz * dt;
      _spherical.phi = THREE.MathUtils.clamp(_spherical.phi + keyVelPol * dt, 0.06, Math.PI - 0.06);
      _offset.setFromSpherical(_spherical);
      camera.position.copy(controls.target).add(_offset);
    }

    controls.dampingFactor = THREE.MathUtils.lerp(0.045, 0.068, closeBlend);

    controls.update();

    const afterLen = camera.position.length();
    const minFloor = moonRadius + minAlt;
    if (afterLen < minFloor) {
      camera.position.multiplyScalar(minFloor / afterLen);
    }

    return {
      surfaceAltitude,
      altitudeKm: Math.max(0.05, (surfaceAltitude / moonRadius) * 1737.4),
      isFlying: Boolean(activeFlight),
    };
  }

  function setArrowInput(dir, active) {
    if (!(dir in pressedArrows)) return;
    pressedArrows[dir] = Boolean(active);
    if (active) {
      activeFlight = null;
      zoomAnim = null;
      if (controls.target.lengthSq() > 1e-6) controls.target.set(0, 0, 0);
    }
  }

  function setArrowSpeedMultiplier(mult) {
    arrowSpeedMultiplier = THREE.MathUtils.clamp(Number(mult) || 1.0, 0.2, 4.0);
  }

  function setUltraZoomEnabled(enabled) {
    minAlt = enabled ? 0.00052 : 0.002; // ~180m altitude (exact 1:1 native LROC NAC sensor limit) vs ~700m standard
  }

  return {
    flyToSurfacePoint,
    releaseTargetToCenter,
    resetToGlobalOrbit,
    zoomStep,
    setArrowInput,
    setArrowSpeedMultiplier,
    setUltraZoomEnabled,
    getArrowSpeedMultiplier: () => arrowSpeedMultiplier,
    update,
    isFlying: () => Boolean(activeFlight),
  };
}
