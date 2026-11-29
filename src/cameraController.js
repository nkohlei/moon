import * as THREE from 'three';

/**
 * Smooth Spherical Orbital Camera Controller.
 * - Flies along great-circle orbital arcs (never clips through the Moon).
 * - Cleanly releases controls.target back to Moon center (0,0,0) when a site is deselected,
 *   allowing free normal globe rotation from the current camera angle!
 */
export function createCameraController(camera, controls, moonRadius = 5) {
  const BASE_FOV = 44;
  let activeFlight = null;

  controls.addEventListener('start', () => {
    if (activeFlight) {
      activeFlight = null;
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

  function flyToSurfacePoint(surfacePoint, options = {}) {
    const {
      altitude = 1.05,
      obliqueAngle = 0.18,
      duration = 1750,
      lookAtSurface = true,
    } = options;

    controls.autoRotate = false;

    const startPos = camera.position.clone();
    const startTarget = controls.target.clone();
    const startDir = startPos.clone().normalize();
    const startRadius = startPos.length();
    const siteNormal = surfacePoint.clone().normalize();

    const upRef = Math.abs(siteNormal.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
    const tangent = new THREE.Vector3().crossVectors(upRef, siteNormal).normalize();
    const bitangent = new THREE.Vector3().crossVectors(siteNormal, tangent).normalize();
    const obliqueDir = siteNormal
      .clone()
      .multiplyScalar(Math.cos(obliqueAngle))
      .addScaledVector(tangent, Math.sin(obliqueAngle) * 0.72)
      .addScaledVector(bitangent, Math.sin(obliqueAngle) * 0.69)
      .normalize();

    const endTarget = lookAtSurface
      ? surfacePoint.clone().addScaledVector(siteNormal, 0.01)
      : new THREE.Vector3(0, 0, 0);

    const endPos = lookAtSurface
      ? endTarget.clone().addScaledVector(obliqueDir, altitude)
      : siteNormal.clone().multiplyScalar(moonRadius + altitude);

    const endDir = endPos.clone().normalize();
    const endRadius = endPos.length();

    const dot = THREE.MathUtils.clamp(startDir.dot(endDir), -1, 1);
    const angularDist = Math.acos(dot);

    const baseMaxR = Math.max(startRadius, endRadius);
    const apexBoost = Math.min(4.8, angularDist * 1.9);
    const midApexRadius = Math.max(moonRadius + 2.2, baseMaxR + apexBoost);

    let rotAxis = new THREE.Vector3().crossVectors(startDir, endDir);
    if (rotAxis.lengthSq() < 1e-6) rotAxis.set(0, 1, 0);
    else rotAxis.normalize();

    activeFlight = {
      type: 'orbit',
      startTime: performance.now(),
      duration: Math.max(1050, duration + angularDist * 380),
      startDir,
      rotAxis,
      angularDist,
      startRadius,
      endRadius,
      midApexRadius,
      startTarget,
      endTarget,
    };
  }

  // Smoothly release surface focus back to Moon center (0,0,0) WITHOUT jarring camera jump,
  // pulling back slightly if camera was super close so the user can rotate the Moon normally!
  function releaseTargetToCenter() {
    const startTarget = controls.target.clone();
    if (startTarget.lengthSq() < 0.0001) return;

    const startPos = camera.position.clone();
    const dir = startPos.clone().normalize();
    const currentR = startPos.length();
    const endR = Math.max(currentR, moonRadius + 2.6);
    const endPos = dir.multiplyScalar(endR);

    activeFlight = {
      type: 'release',
      startTime: performance.now(),
      duration: 650,
      startPos,
      endPos,
      startTarget,
      endTarget: new THREE.Vector3(0, 0, 0),
    };
  }

  function resetToGlobalOrbit() {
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
      duration: 1500,
      startDir: curDir,
      rotAxis,
      angularDist,
      startRadius: camera.position.length(),
      endRadius: 14.5,
      midApexRadius: Math.max(camera.position.length(), 15.0),
      startTarget: controls.target.clone(),
      endTarget: new THREE.Vector3(0, 0, 0),
      resumeAutoRotate: true,
    };
  }

  const _tmpQuat = new THREE.Quaternion();
  const _tmpDir = new THREE.Vector3();

  function update(nowMs) {
    if (activeFlight) {
      const f = activeFlight;
      const rawT = Math.min(1, (nowMs - f.startTime) / f.duration);

      if (f.type === 'release') {
        const t = easeOutQuart(rawT);
        camera.position.lerpVectors(f.startPos, f.endPos, t);
        controls.target.lerpVectors(f.startTarget, f.endTarget, t);
        if (rawT >= 1) activeFlight = null;
      } else {
        const t = easeInOutQuint(rawT);
        _tmpQuat.setFromAxisAngle(f.rotAxis, f.angularDist * t);
        _tmpDir.copy(f.startDir).applyQuaternion(_tmpQuat).normalize();

        const linearR = THREE.MathUtils.lerp(f.startRadius, f.endRadius, easeOutQuart(rawT));
        const arcBump = Math.sin(rawT * Math.PI) * Math.max(0, f.midApexRadius - linearR);
        const currentR = Math.max(moonRadius + 0.14, linearR + arcBump * 0.6);

        camera.position.copy(_tmpDir).multiplyScalar(currentR);
        controls.target.lerpVectors(f.startTarget, f.endTarget, t);

        if (rawT >= 1) {
          camera.fov = BASE_FOV;
          camera.updateProjectionMatrix();
          if (f.resumeAutoRotate) controls.autoRotate = true;
          activeFlight = null;
        }
      }
    }

    const camDistFromCenter = camera.position.length();
    const surfaceAltitude = Math.max(0.06, camDistFromCenter - moonRadius);
    const isTargetingSurface = controls.target.length() > 0.5;

    controls.minDistance = isTargetingSurface ? 0.20 : moonRadius + 0.22;
    controls.maxDistance = 42;

    const normAlt = THREE.MathUtils.clamp((surfaceAltitude - 0.18) / 14.0, 0, 1);
    controls.rotateSpeed = 0.14 + normAlt * 0.46;
    controls.zoomSpeed = 0.72 + normAlt * 0.55;

    controls.update();

    const afterLen = camera.position.length();
    const minFloor = moonRadius + 0.11;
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
