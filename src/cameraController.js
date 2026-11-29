import * as THREE from 'three';

/**
 * Google Earth-Style Spherical Planetary Camera Controller.
 * - Cursor-Targeted Wheel Zoom: scrolling IN locks the exact lunar crater/point under
 *   the mouse cursor while gliding closer—all the way from 10,000 km down to ~700 meters!
 * - Double-Click Fly-In: double-clicking anywhere on the Moon zooms smoothly toward that point.
 * - Auto-rotation is OFF permanently.
 * - Ultra-fine altitude-proportional drag sensitivity down to sub-kilometer NAC inspection.
 */
export function createCameraController(camera, controls, domElement, moonRadius = 5) {
  const BASE_FOV = 44;
  const MIN_ALT = 0.002; // ~0.7 km altitude (enables deep 0.5 m/px Apollo LROC NAC inspection!)
  const MAX_ALT = 37.0;

  let activeFlight = null;
  let zoomAnim = null; // { targetDir, targetRadius, startTime }

  // Disable OrbitControls' dumb center-only wheel zoom so our Google Earth cursor-zoom drives wheel!
  // Keep OrbitControls rotation + touch pinch intact!
  controls.autoRotate = false;
  controls.enableZoom = false;
  controls.enablePan = false;

  const _raycaster = new THREE.Raycaster();
  const _ndc = new THREE.Vector2();
  const _moonSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), moonRadius);
  const _hitBefore = new THREE.Vector3();
  const _hitAfter = new THREE.Vector3();
  const _tmpQuat = new THREE.Quaternion();
  const _tmpDir = new THREE.Vector3();
  const _simCam = new THREE.PerspectiveCamera();

  // Cancel any scripted flight or zoom glide when user manually drags
  controls.addEventListener('start', () => {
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

  // Exact ray-sphere intersection from a camera state through screen NDC coordinates
  function raycastMoonSphere(cam, ndcX, ndcY, outPoint) {
    _ndc.set(ndcX, ndcY);
    _raycaster.setFromCamera(_ndc, cam);
    return _raycaster.ray.intersectSphere(_moonSphere, outPoint);
  }

  // Google Earth Cursor-Targeted Wheel Zoom!
  function onWheel(e) {
    e.preventDefault();
    activeFlight = null;

    // If controls.target was slightly offset, pull target cleanly to (0,0,0) for pure globe zoom
    if (controls.target.lengthSq() > 1e-6) {
      controls.target.set(0, 0, 0);
    }

    const rect = domElement.getBoundingClientRect();
    const ndcX = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = -((e.clientY - rect.top) / rect.height) * 2 + 1;

    // Use pending zoom target if user is scrolling rapidly, else current camera state
    const curDir = zoomAnim
      ? zoomAnim.targetDir.clone()
      : camera.position.clone().normalize();
    const curRadius = zoomAnim ? zoomAnim.targetRadius : camera.position.length();
    const curAlt = Math.max(MIN_ALT, curRadius - moonRadius);

    // Normalize wheel delta smoothly across mouse wheels & trackpads
    const clampedDelta = THREE.MathUtils.clamp(e.deltaY, -180, 180);
    const zoomFactor = Math.exp(clampedDelta * 0.0022); // ~0.80 in, ~1.25 out per notch
    const newAlt = THREE.MathUtils.clamp(curAlt * zoomFactor, MIN_ALT, MAX_ALT);
    const newRadius = moonRadius + newAlt;

    // Simulate camera at current target to find exact surface point under cursor
    _simCam.copy(camera);
    _simCam.position.copy(curDir).multiplyScalar(curRadius);
    _simCam.lookAt(0, 0, 0);
    _simCam.updateMatrixWorld(true);

    const hit1 = raycastMoonSphere(_simCam, ndcX, ndcY, _hitBefore);
    let nextDir = curDir.clone();

    if (hit1 && e.deltaY < 0) {
      // Zooming IN over the Moon: lock exact crater point under cursor!
      const uBefore = _hitBefore.clone().normalize();

      // Test where the same cursor pixel lands after stepping radially closer
      _simCam.position.copy(curDir).multiplyScalar(newRadius);
      _simCam.lookAt(0, 0, 0);
      _simCam.updateMatrixWorld(true);

      const hit2 = raycastMoonSphere(_simCam, ndcX, ndcY, _hitAfter);
      if (hit2) {
        const uAfter = _hitAfter.clone().normalize();
        // Exact spherical rotation that keeps uBefore anchored right under the cursor pixel!
        _tmpQuat.setFromUnitVectors(uAfter, uBefore);
        nextDir.applyQuaternion(_tmpQuat).normalize();
      } else {
        // Cursor was right near the limb: smoothly steer toward the pointed surface feature
        nextDir.lerp(uBefore, 0.22).normalize();
      }
    }

    zoomAnim = {
      targetDir: nextDir,
      targetRadius: newRadius,
    };
  }

  // Google Earth Double-Click anywhere on the Moon to glide 55% closer to that exact point!
  function onDoubleClick(e) {
    if (e.target !== domElement) return;
    const rect = domElement.getBoundingClientRect();
    const ndcX = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = -((e.clientY - rect.top) / rect.height) * 2 + 1;

    const hit = raycastMoonSphere(camera, ndcX, ndcY, _hitBefore);
    if (!hit) return;

    const curAlt = Math.max(MIN_ALT, camera.position.length() - moonRadius);
    const targetAlt = Math.max(MIN_ALT, curAlt * 0.36);
    flyToSurfacePoint(hit, {
      altitude: targetAlt,
      duration: 950,
    });
  }

  domElement.addEventListener('wheel', onWheel, { passive: false });
  domElement.addEventListener('dblclick', onDoubleClick);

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
    const endRadius = moonRadius + Math.max(MIN_ALT, altitude);

    const dot = THREE.MathUtils.clamp(startDir.dot(endDir), -1, 1);
    const angularDist = Math.acos(dot);

    const baseMaxR = Math.max(startRadius, endRadius);
    const apexBoost = Math.min(4.2, angularDist * 1.75);
    const midApexRadius = Math.max(moonRadius + Math.min(2.0, Math.max(altitude * 2, angularDist * 2.5)), baseMaxR + apexBoost);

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
      endTarget: new THREE.Vector3(0, 0, 0), // Keep globe center target -> pure Google Earth drag always!
    };
  }

  function releaseTargetToCenter() {
    zoomAnim = null;
    const curAlt = camera.position.length() - moonRadius;
    if (curAlt < 1.2) {
      // Gently pull back slightly so user gets comfortable orbital view when closing a site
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

    activeFlight = {
      type: 'orbit',
      startTime: performance.now(),
      duration: 1350,
      startDir: curDir,
      rotAxis,
      angularDist,
      startRadius: camera.position.length(),
      endRadius: 14.5,
      midApexRadius: Math.max(camera.position.length(), 15.0),
      startTarget: controls.target.clone(),
      endTarget: new THREE.Vector3(0, 0, 0),
    };
  }

  function update(nowMs) {
    if (activeFlight) {
      const f = activeFlight;
      const rawT = Math.min(1, (nowMs - f.startTime) / f.duration);
      const t = easeInOutQuint(rawT);

      _tmpQuat.setFromAxisAngle(f.rotAxis, f.angularDist * t);
      _tmpDir.copy(f.startDir).applyQuaternion(_tmpQuat).normalize();

      const linearR = THREE.MathUtils.lerp(f.startRadius, f.endRadius, easeOutQuart(rawT));
      const arcBump = Math.sin(rawT * Math.PI) * Math.max(0, f.midApexRadius - linearR);
      const currentR = Math.max(moonRadius + MIN_ALT, linearR + arcBump * 0.55);

      camera.position.copy(_tmpDir).multiplyScalar(currentR);
      controls.target.lerpVectors(f.startTarget, f.endTarget, t);

      if (rawT >= 1) {
        activeFlight = null;
      }
    } else if (zoomAnim) {
      // Silky damped Google Earth cursor-zoom glide
      const curR = camera.position.length();
      const curDir = camera.position.clone().normalize();
      const nextR = THREE.MathUtils.lerp(curR, zoomAnim.targetRadius, 0.22);
      const nextDir = curDir.lerp(zoomAnim.targetDir, 0.22).normalize();

      camera.position.copy(nextDir).multiplyScalar(Math.max(moonRadius + MIN_ALT, nextR));

      if (
        Math.abs(nextR - zoomAnim.targetRadius) < 0.00015 &&
        nextDir.distanceTo(zoomAnim.targetDir) < 0.00005
      ) {
        camera.position.copy(zoomAnim.targetDir).multiplyScalar(zoomAnim.targetRadius);
        zoomAnim = null;
      }
    }

    const camDistFromCenter = camera.position.length();
    const surfaceAltitude = Math.max(MIN_ALT, camDistFromCenter - moonRadius);

    controls.minDistance = moonRadius + MIN_ALT;
    controls.maxDistance = moonRadius + MAX_ALT;

    // Physically exact 1:1 screen-space angular pan calibration (weighted heavier at close zoom!):
    // Full-screen OrbitControls drag rotates by 2*PI*rotateSpeed rad;
    // visible lunar surface angle at altitude h is ~(2 * h * tan(fov/2)) / R ≈ 0.1616 * h.
    // Weight factor scales from 0.42 (heavy, surgical micro-pan at 700m) up to 0.95 in high orbit.
    const closeBlend = THREE.MathUtils.clamp(surfaceAltitude / 1.5, 0, 1);
    const weightFactor = THREE.MathUtils.lerp(0.42, 0.95, closeBlend);
    const exact1to1Speed = (0.1616 / (Math.PI * 2)) * surfaceAltitude;
    controls.rotateSpeed = THREE.MathUtils.clamp(exact1to1Speed * weightFactor, 0.000018, 0.48);

    // Slightly heavier damping inertia at ultra-close zoom for calm, controlled gliding
    controls.dampingFactor = THREE.MathUtils.lerp(0.045, 0.065, closeBlend);

    controls.update();

    const afterLen = camera.position.length();
    const minFloor = moonRadius + MIN_ALT;
    if (afterLen < minFloor) {
      camera.position.multiplyScalar(minFloor / afterLen);
    }

    return {
      surfaceAltitude,
      altitudeKm: Math.max(0.5, (surfaceAltitude / moonRadius) * 1737.4),
      isFlying: Boolean(activeFlight),
    };
  }

  return {
    flyToSurfacePoint,
    releaseTargetToCenter,
    resetToGlobalOrbit,
    update,
    isFlying: () => Boolean(activeFlight),
  };
}
