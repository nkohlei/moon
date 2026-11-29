import * as THREE from 'three';

/**
 * Cinematic Spherical Orbital Camera Controller.
 * Performs great-circle SLERP transit arcs around the Moon (never clipping through the globe!),
 * smooth altitude bell curves, subtle FOV speed-breathing, and altitude-adaptive OrbitControls damping.
 */
export function createCameraController(camera, controls, moonRadius = 5) {
  const BASE_FOV = 46;
  let activeFlight = null;

  // Cancel automatic flight immediately if the user manually grabs the camera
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

  /**
   * Smoothly fly along a great-circle orbital arc around the Moon to a target surface normal.
   * @param {THREE.Vector3} surfacePoint - World position on the Moon surface
   * @param {Object} options - { altitude, obliqueAngle, duration, lookAtSurface }
   */
  function flyToSurfacePoint(surfacePoint, options = {}) {
    const {
      altitude = 0.72,
      obliqueAngle = 0.42, // radians off-zenith so 3D lander silhouette & shadows pop!
      duration = 2100,
      lookAtSurface = true,
    } = options;

    controls.autoRotate = false;

    const startPos = camera.position.clone();
    const startTarget = controls.target.clone();
    const startDir = startPos.clone().normalize();
    const startRadius = startPos.length();

    const siteNormal = surfacePoint.clone().normalize();

    // Build an oblique tangent vector (preferring slightly sunward/sideways cinematic angle)
    const upRef = Math.abs(siteNormal.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
    const tangent = new THREE.Vector3().crossVectors(upRef, siteNormal).normalize();
    const bitangent = new THREE.Vector3().crossVectors(siteNormal, tangent).normalize();
    const obliqueDir = siteNormal
      .clone()
      .multiplyScalar(Math.cos(obliqueAngle))
      .addScaledVector(tangent, Math.sin(obliqueAngle) * 0.75)
      .addScaledVector(bitangent, Math.sin(obliqueAngle) * 0.66)
      .normalize();

    const endTarget = lookAtSurface
      ? surfacePoint.clone().addScaledVector(siteNormal, 0.015)
      : new THREE.Vector3(0, 0, 0);

    const endPos = lookAtSurface
      ? endTarget.clone().addScaledVector(obliqueDir, altitude)
      : siteNormal.clone().multiplyScalar(moonRadius + altitude);

    const endDir = endPos.clone().normalize();
    const endRadius = endPos.length();

    // Great-circle angular separation determines mid-transit orbital climb height
    const dot = THREE.MathUtils.clamp(startDir.dot(endDir), -1, 1);
    const angularDist = Math.acos(dot);

    // Safe orbital apex prevents clipping and gives an awesome planetary sweep
    const baseMaxR = Math.max(startRadius, endRadius);
    const apexBoost = Math.min(5.2, angularDist * 2.15);
    const midApexRadius = Math.max(moonRadius + 2.4, baseMaxR + apexBoost);

    // Quaternion that rotates startDir -> endDir cleanly (handles 180-deg antipodal safely)
    let rotAxis = new THREE.Vector3().crossVectors(startDir, endDir);
    if (rotAxis.lengthSq() < 1e-6) {
      rotAxis = new THREE.Vector3(0, 1, 0);
    } else {
      rotAxis.normalize();
    }

    activeFlight = {
      startTime: performance.now(),
      duration: Math.max(1200, duration + angularDist * 420),
      startDir,
      rotAxis,
      angularDist,
      startRadius,
      endRadius,
      midApexRadius,
      startTarget,
      endTarget,
      lookAtSurface,
    };
  }

  function resetToGlobalOrbit() {
    controls.autoRotate = false;
    const curDir = camera.position.clone().normalize();
    // Glide out to a dramatic sunlit 3/4 view of the Moon + Sun rim
    const targetDir = new THREE.Vector3(0.22, 0.14, 0.96).normalize();
    const dot = THREE.MathUtils.clamp(curDir.dot(targetDir), -1, 1);
    const angularDist = Math.acos(dot);
    let rotAxis = new THREE.Vector3().crossVectors(curDir, targetDir);
    if (rotAxis.lengthSq() < 1e-6) rotAxis.set(0, 1, 0);
    else rotAxis.normalize();

    activeFlight = {
      startTime: performance.now(),
      duration: 1650,
      startDir: curDir,
      rotAxis,
      angularDist,
      startRadius: camera.position.length(),
      endRadius: 14.5,
      midApexRadius: Math.max(camera.position.length(), 15.2),
      startTarget: controls.target.clone(),
      endTarget: new THREE.Vector3(0, 0, 0),
      lookAtSurface: false,
      resumeAutoRotate: true,
    };
  }

  const _tmpQuat = new THREE.Quaternion();
  const _tmpDir = new THREE.Vector3();

  function update(nowMs) {
    if (activeFlight) {
      const f = activeFlight;
      const rawT = Math.min(1, (nowMs - f.startTime) / f.duration);
      const t = easeInOutQuint(rawT);

      // 1. Great-circle orbital angle interpolation
      _tmpQuat.setFromAxisAngle(f.rotAxis, f.angularDist * t);
      _tmpDir.copy(f.startDir).applyQuaternion(_tmpQuat).normalize();

      // 2. Smooth orbital altitude bell curve (climbs during transit, descends smoothly on approach)
      const linearR = THREE.MathUtils.lerp(f.startRadius, f.endRadius, easeOutQuart(rawT));
      const arcBump = Math.sin(rawT * Math.PI) * Math.max(0, f.midApexRadius - linearR);
      const currentR = Math.max(moonRadius + 0.12, linearR + arcBump * 0.65);

      camera.position.copy(_tmpDir).multiplyScalar(currentR);
      controls.target.lerpVectors(f.startTarget, f.endTarget, t);

      // 3. Subtle cinematic FOV breathing during fast orbital slews
      const speedWave = Math.sin(rawT * Math.PI);
      const targetFov = BASE_FOV + speedWave * Math.min(6.5, f.angularDist * 2.8);
      if (Math.abs(camera.fov - targetFov) > 0.02) {
        camera.fov = targetFov;
        camera.updateProjectionMatrix();
      }

      if (rawT >= 1) {
        camera.fov = BASE_FOV;
        camera.updateProjectionMatrix();
        if (f.resumeAutoRotate) {
          controls.autoRotate = true;
        }
        activeFlight = null;
      }
    }

    // Dynamic precision controls: ultra-fine movement near surface, effortless sweeps in high orbit
    const camDistFromCenter = camera.position.length();
    const surfaceAltitude = Math.max(0.05, camDistFromCenter - moonRadius);
    const isTargetingSurface = controls.target.length() > 0.5;

    controls.minDistance = isTargetingSurface ? 0.14 : moonRadius + 0.16;
    controls.maxDistance = 42;

    const normAlt = THREE.MathUtils.clamp((surfaceAltitude - 0.12) / 14.0, 0, 1);
    controls.rotateSpeed = 0.12 + normAlt * 0.48;
    controls.zoomSpeed = 0.65 + normAlt * 0.55;

    controls.update();

    // Strict lunar surface collision floor (never let user clip underground when orbiting a site!)
    const afterLen = camera.position.length();
    const minFloor = moonRadius + 0.095;
    if (afterLen < minFloor) {
      camera.position.multiplyScalar(minFloor / afterLen);
    }

    return {
      surfaceAltitude,
      altitudeKm: Math.max(0.4, (surfaceAltitude / moonRadius) * 1737.4),
      isFlying: Boolean(activeFlight),
    };
  }

  function flyToSolarEclipseView(sunWorldPos) {
    controls.autoRotate = false;
    const curDir = camera.position.clone().normalize();
    // Position camera opposite the Sun, slightly offset so the realistic 3D Sun peeks cleanly
    // right over the lunar horizon limb, triggering the cinema diamond-ring optical lens flare!
    const sunDir = sunWorldPos.clone().normalize();
    const up = new THREE.Vector3(0, 1, 0);
    const side = new THREE.Vector3().crossVectors(up, sunDir).normalize();
    const targetDir = sunDir
      .clone()
      .negate()
      .addScaledVector(side, 0.42)
      .addScaledVector(up, -0.14)
      .normalize();

    const dot = THREE.MathUtils.clamp(curDir.dot(targetDir), -1, 1);
    const angularDist = Math.acos(dot);
    let rotAxis = new THREE.Vector3().crossVectors(curDir, targetDir);
    if (rotAxis.lengthSq() < 1e-6) rotAxis.set(0, 1, 0);
    else rotAxis.normalize();

    activeFlight = {
      startTime: performance.now(),
      duration: Math.max(1500, 1300 + angularDist * 380),
      startDir: curDir,
      rotAxis,
      angularDist,
      startRadius: camera.position.length(),
      endRadius: 13.8,
      midApexRadius: Math.max(camera.position.length(), 15.6),
      startTarget: controls.target.clone(),
      endTarget: new THREE.Vector3(0, 0, 0),
      lookAtSurface: false,
      resumeAutoRotate: false,
    };
  }

  return {
    flyToSurfacePoint,
    resetToGlobalOrbit,
    flyToSolarEclipseView,
    update,
    isFlying: () => Boolean(activeFlight),
  };
}
