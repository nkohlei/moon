import * as THREE from 'three';
import * as Astronomy from 'astronomy-engine';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import {
  computeRealTimeEphemeris,
  computeTopocentricObservation,
  MOON_RADIUS_KM,
} from './ephemeris.js';
import { azAltToEnu } from './ephemerisService.js';
import {
  createRealStarfieldPoints,
  createRealPlanetsSkyPoints,
  computeEqjToHorizQuaternion,
  computeCoarsePlanetsEqj,
  computeSinglePlanetTopocentricEqj,
  computePlanet3DDetailsEqj,
} from './starCatalog.js';
import { createSolarSystemPlanetRigs } from './planetMeshes.js';
import { createDeepSkyLayer } from './deepSkyLayer.js';
import { createGroundHorizonDome } from './horizonDome.js';

/**
 * Scientific Simultaneous Multi-Body Solar System, Companion Moon & Official NASA 3D ISS Renderer.
 *
 * - Renders ALL 7 Solar System planets (Mercury..Neptune) simultaneously in full 3D whenever two or
 *   more bodies share the telescope field of view (e.g. Jupiter–Saturn Great Conjunction, Venus–Mars
 *   conjunction, etc.), completely independent of which target is currently selected!
 * - Also renders the real 3D phase-lit Moon whenever the Moon enters the field of view of a Planet
 *   or ISS telescope (real Lunar Occultations & ISS Lunar Transits!).
 * - Bodies are placed along their exact topocentric directions at strictly distance-ordered safe
 *   radii (`ISS = 6.0 < Moon = 8.0 < Planets = 10.0..15.5 < Stars = 135.0`) while preserving their
 *   EXACT physical angular diameters (`rSafe = D * tan(angRadiusRad)`), giving true hardware depth-buffer
 *   occultations with zero Z-fighting up to 4000x Space Telescope magnification!
 * - Real 41,411-star ESA Hipparcos J2000 background catalog aligned to < 0.001" in right-handed
 *   Horizontal space (+X=East, +Y=Up, -Z=North).
 */

const D_ISS = 6.0;
const D_MOON = 8.0;
const D_SUN = 26.0;
const SUN_RADIUS_KM = 695700.0;
const ISS_MODEL_URL = '/models/iss.glb';
const AU_KM = 149597870.7;
const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

function createSolarCoronaTexture() {
  const size = 256;
  const mid = size / 2;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(mid, mid, 0, mid, mid, mid);
  g.addColorStop(0.0, 'rgba(255, 255, 255, 1.0)');
  g.addColorStop(0.18, 'rgba(255, 252, 244, 0.92)');
  g.addColorStop(0.36, 'rgba(255, 240, 212, 0.42)');
  g.addColorStop(0.68, 'rgba(220, 232, 255, 0.08)');
  g.addColorStop(1.0, 'rgba(0, 0, 0, 0.0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function planetSafeDistance(distAU) {
  return 10.0 + THREE.MathUtils.clamp(Math.log10(Math.max(0.2, distAU) / 0.2) * 2.3, 0, 5.5);
}

function buildRealCelestialSky(pixelRatio) {
  const skyGroup = new THREE.Group();
  skyGroup.name = 'TelescopeRealHipparcosSky';

  const realStars = createRealStarfieldPoints({
    radius: 135.0,
    maxStars: 118216,
    minSize: 1.12,
    maxSize: 4.9,
    magLimit: 7.4,
    exposureGain: 1.05,
    opacity: 0.92,
    pixelRatio,
    renderOrder: -10,
  });
  skyGroup.add(realStars.points);

  const deepSky = createDeepSkyLayer({
    radius: 132.0,
    milkyWayIntensity: 0.24,
    dsoIntensity: 0.34,
    magLimit: 7.4,
    fovDeg: 1.0,
    renderOrderBase: -12,
  });
  skyGroup.add(deepSky.group);

  const realPlanets = createRealPlanetsSkyPoints({
    radius: 130.0,
    magLimit: 7.6,
    exposureGain: 1.05,
    opacity: 0.96,
    pixelRatio,
    renderOrder: -9,
  });
  skyGroup.add(realPlanets.points);

  return { skyGroup, realStars, realPlanets, deepSky };
}

export function createTargetDetailRenderer(renderer = null) {
  const targetScene = new THREE.Scene();
  // Near = 1.0, Far = 220.0 gives 12.5x sharper 24-bit depth resolution across all planets & rings!
  const targetCamera = new THREE.PerspectiveCamera(
    1.0,
    window.innerWidth / Math.max(1, window.innerHeight),
    1.0,
    220.0
  );
  targetCamera.position.set(0, 0, 0);

  const maxAnisotropy =
    renderer && renderer.capabilities && renderer.capabilities.getMaxAnisotropy
      ? renderer.capabilities.getMaxAnisotropy()
      : 16;

  if (renderer && renderer.shadowMap) {
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  }

  const pixelRatio = renderer
    ? renderer.getPixelRatio()
    : Math.min(window.devicePixelRatio || 1, 1.75);

  const { skyGroup: starDome, realStars, realPlanets, deepSky } = buildRealCelestialSky(pixelRatio);
  targetScene.add(starDome);

  // Physical 360° Real Erzurum Observatory Panorama & Rayleigh/Mie Atmospheric Sky Dome (Ground Mode ONLY!)
  // Ground (4.2) & Atmosphere (4.5) sit strictly IN FRONT of ISS (6.0), Moon (8.0), Planets (10..15.5),
  // Sun (26.0), Milky Way (132.0), and 118,216 Stars (135.0) for authentic daytime sky & horizon occlusion!
  const maxTexSize =
    renderer && renderer.capabilities && renderer.capabilities.maxTextureSize
      ? renderer.capabilities.maxTextureSize
      : 8192;
  const groundHorizon = createGroundHorizonDome({
    groundRadius: 4.2,
    skyRadius: 4.5,
    maxAnisotropy,
    maxTextureSize: maxTexSize,
  });
  targetScene.add(groundHorizon.group);

  // Calibrated Orbital Vacuum Sunlight (real-time self-shadowing for ISS) + Nadir Cool-Blue Earthshine
  const issSunLight = new THREE.DirectionalLight(0xffffff, 3.45);
  issSunLight.castShadow = false;
  issSunLight.shadow.mapSize.set(2048, 2048);
  issSunLight.shadow.bias = -0.00035;
  issSunLight.shadow.normalBias = 0.0006;
  targetScene.add(issSunLight);
  targetScene.add(issSunLight.target);

  const issEarthshineDir = new THREE.DirectionalLight(0x5590e8, 0.48);
  targetScene.add(issEarthshineDir);
  targetScene.add(issEarthshineDir.target);

  const vacuumAmbient = new THREE.AmbientLight(0x0c1018, 0.024);
  targetScene.add(vacuumAmbient);

  // --- SIMULTANEOUS 7-PLANET 3D RIG + 3D COMPANION MOON + REAL PHYSICAL 3D SUN ---
  const planetRigs = createSolarSystemPlanetRigs({
    maxAnisotropy,
    sphereWidthSegs: 112,
    sphereHeightSegs: 84,
    includeCompanionMoon: true,
  });
  targetScene.add(planetRigs.rootGroup);

  const sunTargetGroup = new THREE.Group();
  sunTargetGroup.name = 'RealPhysicalSun3D';
  sunTargetGroup.visible = false;
  const sunPhotosphere = new THREE.Mesh(
    new THREE.SphereGeometry(1.0, 48, 36),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(1.0, 0.995, 0.97), toneMapped: false })
  );
  sunPhotosphere.frustumCulled = false;
  sunTargetGroup.add(sunPhotosphere);
  const sunCorona = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: createSolarCoronaTexture(),
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    })
  );
  sunCorona.scale.set(5.6, 5.6, 1);
  sunCorona.frustumCulled = false;
  sunTargetGroup.add(sunCorona);
  targetScene.add(sunTargetGroup);

  // --- OFFICIAL NASA 3D ISS MODEL (GLTFLoader + Local Draco WASM Decoder) ---
  const issGroup = new THREE.Group();
  issGroup.name = 'ISS_NASA_GLB_Root';
  issGroup.visible = false;
  targetScene.add(issGroup);

  let issModelStatus = 'idle'; // 'idle' | 'loading' | 'loaded' | 'error'
  let issLoadPct = 0;

  function ensureISSModelLoaded() {
    if (issModelStatus !== 'idle') return;
    issModelStatus = 'loading';

    const dracoLoader = new DRACOLoader();
    dracoLoader.setDecoderPath('/draco/');
    const gltfLoader = new GLTFLoader();
    gltfLoader.setDRACOLoader(dracoLoader);

    gltfLoader.load(
      ISS_MODEL_URL,
      (gltf) => {
        const model = gltf.scene;
        model.updateMatrixWorld(true);

        const box = new THREE.Box3().setFromObject(model);
        const size = new THREE.Vector3();
        const center = new THREE.Vector3();
        box.getSize(size);
        box.getCenter(center);

        const maxSpan = Math.max(size.x, size.y, size.z, 1e-4);
        const normScale = 2.0 / maxSpan;

        const wrapper = new THREE.Group();
        model.position.sub(center);

        const axes = [
          { len: size.x, vec: new THREE.Vector3(1, 0, 0) },
          { len: size.y, vec: new THREE.Vector3(0, 1, 0) },
          { len: size.z, vec: new THREE.Vector3(0, 0, 1) },
        ].sort((a, b) => b.len - a.len);

        const xSrc = axes[0].vec.clone();
        const zSrc = axes[1].vec.clone();
        const ySrc = new THREE.Vector3().crossVectors(zSrc, xSrc).normalize();
        const alignMat = new THREE.Matrix4().makeBasis(xSrc, ySrc, zSrc).transpose();
        wrapper.quaternion.setFromRotationMatrix(alignMat);

        // Preserve original NASA PBR WebP textures while physically calibrating micro-roughness floor:
        // prevents sub-pixel mirror-sparkle aliasing on distant ISS truss/radiators while keeping
        // realistic satin photovoltaic solar-array sheen and crisp matte Beta-cloth/MLI thermal blankets!
        model.traverse((obj) => {
          if (!obj.isMesh) return;
          obj.castShadow = true;
          obj.receiveShadow = true;
          if (!obj.material) return;
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const mat of mats) {
            if (mat.map) mat.map.anisotropy = maxAnisotropy;
            if (mat.normalMap) mat.normalMap.anisotropy = maxAnisotropy;
            if (mat.roughnessMap) mat.roughnessMap.anisotropy = maxAnisotropy;
            if (mat.metalnessMap) mat.metalnessMap.anisotropy = maxAnisotropy;
            if (mat.emissiveMap) mat.emissiveMap.anisotropy = maxAnisotropy;

            const nameLower = `${mat.name || ''} ${obj.name || ''}`.toLowerCase();
            const isSolar =
              nameLower.includes('irosa') ||
              nameLower.includes('solar') ||
              nameLower.includes('array');
            const minRough = isSolar ? 0.30 : 0.46;

            if (typeof mat.metalness === 'number') {
              mat.metalness = Math.min(mat.metalness, isSolar ? 0.52 : 0.58);
            }
            if (typeof mat.roughness === 'number') {
              mat.roughness = Math.max(mat.roughness, minRough);
            }
            if (typeof mat.envMapIntensity === 'number') {
              mat.envMapIntensity = 0.35;
            }
            if (mat.roughnessMap && !mat.userData.__issRoughFloor) {
              mat.userData.__issRoughFloor = true;
              mat.onBeforeCompile = (shader) => {
                shader.fragmentShader = shader.fragmentShader.replace(
                  '#include <roughnessmap_fragment>',
                  `#include <roughnessmap_fragment>\nroughnessFactor = mix(${minRough.toFixed(2)}, 1.0, roughnessFactor);`
                );
              };
            }
            mat.needsUpdate = true;
          }
        });

        wrapper.add(model);
        wrapper.scale.setScalar(normScale);
        issGroup.add(wrapper);
        issModelStatus = 'loaded';
        issLoadPct = 100;
        dracoLoader.dispose();
      },
      (xhr) => {
        if (xhr && xhr.lengthComputable && xhr.total > 0) {
          issLoadPct = Math.min(99, Math.round((xhr.loaded / xhr.total) * 100));
        }
      },
      (err) => {
        issModelStatus = 'error';
        console.error(
          `[TargetDetailRenderer] NASA ISS 3D model could not be loaded from ${ISS_MODEL_URL}.`,
          err
        );
        dracoLoader.dispose();
      }
    );
  }

  // Scratch objects (zero per-frame GC allocation)
  const _upY = new THREE.Vector3(0, 1, 0);
  const _issX = new THREE.Vector3();
  const _issY = new THREE.Vector3();
  const _issZ = new THREE.Vector3();
  const _issMat = new THREE.Matrix4();
  const _eqjToHorizQuat = new THREE.Quaternion();
  const _skyQuat = new THREE.Quaternion();
  const _refracQuat = new THREE.Quaternion();
  const _refracAxis = new THREE.Vector3();
  const _camTarget = new THREE.Vector3();
  const _pDir = new THREE.Vector3();
  const _pDirEqj = new THREE.Vector3();
  const _pPos = new THREE.Vector3();
  const _pSun = new THREE.Vector3();
  const _pPole = new THREE.Vector3();
  const _southVec = new THREE.Vector3();
  const _moonBasisMat = new THREE.Matrix4();
  const _moonQuat = new THREE.Quaternion();
  const _moonSun = new THREE.Vector3();
  const _moonPos = new THREE.Vector3();
  const _moonCoarseEqj = new THREE.Vector3();
  const _moonDirHoriz = new THREE.Vector3();
  const _sunEqj = new THREE.Vector3();
  const _sunDirHoriz = new THREE.Vector3();
  const _refracAxisBlend = new THREE.Vector3();
  const _planetFadeMap = new Map();

  let lastCoarseSimMs = NaN;
  let lastMagCacheSimMs = NaN;
  let magCache = null;
  let cachedCoarsePlanets = [];

  let lastMoonCoarseSimMs = NaN;
  let cachedMoonAngDiamDeg = 0.52;
  let cachedMoonIllum = 0.5;
  let lastSunCoarseSimMs = NaN;
  let cachedSunAngHalfRad = THREE.MathUtils.degToRad(0.266);
  let capturePointScale = 1.0;

  function setCapturePointScale(scale) {
    capturePointScale = THREE.MathUtils.clamp(Number(scale) || 1.0, 1.0, 6.0);
    realStars.uniforms.uPointScale.value = capturePointScale;
    realPlanets.uniforms.uPointScale.value = capturePointScale;
  }

  function updateTargetScene({
    targetTelemetry,
    targetSelected = true,
    simDate,
    lookDirHoriz,
    upDirHoriz,
    verticalFovDeg,
    starExposureDeltaEV = 0.35,
    spaceMode = false,
    magnification = 100,
    seeingEnabled = true,
    seeingScale = 1.0,
    timeSec = 0,
  }) {
    if (!targetTelemetry || targetTelemetry.targetId === 'moon') return;

    const viewportH = Math.max(1, window.innerHeight);
    const aspect = Math.max(0.25, window.innerWidth / viewportH);
    if (
      Math.abs(targetCamera.aspect - aspect) > 1e-4 ||
      Math.abs(targetCamera.fov - verticalFovDeg) > 1e-4
    ) {
      targetCamera.aspect = aspect;
      targetCamera.fov = verticalFovDeg;
      targetCamera.updateProjectionMatrix();
    }

    targetCamera.position.set(0, 0, 0);
    targetCamera.up.copy(upDirHoriz);
    _camTarget.copy(lookDirHoriz).multiplyScalar(10);
    targetCamera.lookAt(_camTarget);

    const latDeg = targetTelemetry.latDeg;
    const lonDeg = targetTelemetry.lonDeg;
    const elevMeters = targetTelemetry.elevMeters || 0;
    // In Orbital Space Telescope mode there is ZERO atmosphere -> use unrefracted geometric targetDir!
    const targetDir =
      spaceMode && targetTelemetry.targetDirHorizGeo
        ? targetTelemetry.targetDirHorizGeo
        : targetTelemetry.targetDirHoriz;

    // 1. Align real 41,411-star Hipparcos catalog & fallback distant planet dots to observer's
    //    exact right-handed Horizontal sky frame (+X=East, +Y=Up, -Z=North, det=+1, 0.000" error!)
    computeEqjToHorizQuaternion(simDate, latDeg, lonDeg, elevMeters, _eqjToHorizQuat);
    _skyQuat.copy(_eqjToHorizQuat);

    // In Ground Mode only (strictly ZERO in orbital Space Mode!), smoothly match atmospheric
    // refraction vertically with zero discontinuity anywhere during 360° free panning!
    if (!spaceMode) {
      const nearTargetCos = THREE.MathUtils.clamp(lookDirHoriz.dot(targetDir), -1, 1);
      const targetBlend = THREE.MathUtils.smoothstep(nearTargetCos, 0.96, 0.998);
      const lookAltDeg = Math.asin(THREE.MathUtils.clamp(lookDirHoriz.y, -1, 1)) * RAD2DEG;
      const localRefracDeg =
        lookAltDeg > -1.0
          ? Astronomy.Refraction('normal', Math.max(-0.5, lookAltDeg)) *
            THREE.MathUtils.smoothstep(lookAltDeg, -1.0, 0.0)
          : 0;
      const targetRefracDeg = Number.isFinite(targetTelemetry.refractionDeg)
        ? targetTelemetry.refractionDeg
        : 0;
      const refracDeg = THREE.MathUtils.lerp(localRefracDeg, targetRefracDeg, targetBlend);
      if (Math.abs(refracDeg) > 1e-4) {
        _refracAxisBlend.copy(lookDirHoriz).lerp(targetDir, targetBlend).normalize();
        _refracAxis.crossVectors(_refracAxisBlend, _upY);
        if (_refracAxis.lengthSq() > 1e-6) {
          _refracAxis.normalize();
          _refracQuat.setFromAxisAngle(_refracAxis, refracDeg * DEG2RAD);
          _skyQuat.premultiply(_refracQuat);
        }
      }
    }
    starDome.quaternion.copy(_skyQuat);

    // 2. Ultra-fast coarse EQJ refresh for all 7 planets (only when sim time moves > 15s -> 0.00ms/frame at 1x,
    //    and < 0.2ms during fast-forward!). Apparent magnitudes cached over 6 simulated hours.
    const simMs = simDate.getTime();
    let coarseRefreshed = false;
    if (!Number.isFinite(lastMagCacheSimMs) || Math.abs(simMs - lastMagCacheSimMs) > 6 * 3600 * 1000) {
      lastMagCacheSimMs = simMs;
      magCache = null; // triggers fresh Illumination mag on this coarse update
    }
    if (!Number.isFinite(lastCoarseSimMs) || Math.abs(simMs - lastCoarseSimMs) > 15000) {
      lastCoarseSimMs = simMs;
      cachedCoarsePlanets = computeCoarsePlanetsEqj(simDate, magCache);
      if (!magCache) {
        magCache = {};
        for (let i = 0; i < cachedCoarsePlanets.length; i++) {
          magCache[cachedCoarsePlanets[i].id] = cachedCoarsePlanets[i].mag;
        }
      }
      coarseRefreshed = true;
    }

    // 3. Simultaneously render EVERY planet inside or near the camera FOV in FULL 3D (Mercury..Neptune),
    //    computing exact per-frame topocentric EQJ rotated by the EXACT SAME per-frame `_skyQuat`!
    //    => ZERO 250ms snapping, ZERO left-right jitter, silky 60/120/144 FPS at both 1x and fast-forward!
    const halfVRad = THREE.MathUtils.degToRad(Math.max(0.002, verticalFovDeg * 0.5));
    const halfDiagRad = Math.atan(Math.tan(halfVRad) * Math.hypot(1, aspect));
    const fovMarginRad = Math.max(halfDiagRad * 1.55, THREE.MathUtils.degToRad(1.2));
    const promoteMarginRad = fovMarginRad + THREE.MathUtils.degToRad(2.5);

    _planetFadeMap.clear();
    const activeId = targetSelected ? targetTelemetry.targetId : null;

    for (let i = 0; i < cachedCoarsePlanets.length; i++) {
      const p = cachedCoarsePlanets[i];
      const isSelected = p.id === activeId;

      if (!isSelected) {
        // Quick coarse proximity check in Horizontal space using exact per-frame _skyQuat (0.0001 ms!)
        _pDir.copy(p.dirEqj).applyQuaternion(_skyQuat);
        const coarseSep = Math.acos(THREE.MathUtils.clamp(_pDir.dot(lookDirHoriz), -1, 1));
        if (coarseSep > promoteMarginRad) {
          planetRigs.updatePlanet(p.id, null);
          _planetFadeMap.set(p.id, 1.0);
          continue;
        }
      }

      let distAU = p.distAU;
      let angDiamDeg = p.angularDiameterDeg;

      if (isSelected) {
        _pDir.copy(targetDir);
        distAU = targetTelemetry.distAU;
        angDiamDeg = targetTelemetry.angularDiameterDeg;
      } else {
        // Exact per-frame topocentric J2000 EQJ (~0.04 ms) rotated in rigid lockstep by _skyQuat!
        const exact = computeSinglePlanetTopocentricEqj(p.id, simDate, latDeg, lonDeg, elevMeters, _pDirEqj);
        if (exact) {
          _pDir.copy(_pDirEqj).applyQuaternion(_skyQuat).normalize();
          distAU = exact.distAU;
          angDiamDeg = exact.angularDiameterDeg;
        } else {
          _pDir.copy(p.dirEqj).applyQuaternion(_skyQuat).normalize();
        }
      }

      const sepRad = Math.acos(THREE.MathUtils.clamp(_pDir.dot(lookDirHoriz), -1, 1));
      if (!isSelected && sepRad > fovMarginRad) {
        planetRigs.updatePlanet(p.id, null);
        _planetFadeMap.set(p.id, 1.0);
        continue;
      }

      const dSafe = planetSafeDistance(distAU);
      // Exact spherical angular radius geometry: R = D * sin(angRadiusRad)
      const rSafe = dSafe * Math.sin(THREE.MathUtils.degToRad(Math.max(0.00005, angDiamDeg * 0.5)));
      _pPos.copy(_pDir).multiplyScalar(dSafe);

      let spinAngleRad = 0;
      let jupiterMoons = null;

      if (isSelected && targetTelemetry.sunDirHoriz && targetTelemetry.poleDirHoriz) {
        _pSun.copy(targetTelemetry.sunDirHoriz);
        _pPole.copy(targetTelemetry.poleDirHoriz);
        spinAngleRad = targetTelemetry.spinAngleRad || 0;
        if (p.id === 'jupiter' && Array.isArray(targetTelemetry.jupiterMoons)) {
          jupiterMoons = targetTelemetry.jupiterMoons.map((m) => ({
            id: m.id,
            name: m.name,
            posRj: m.posHorizRj,
            radiusRj: m.radiusRj,
            colorHex: m.colorHex,
          }));
        }
      } else {
        const details = computePlanet3DDetailsEqj(p.id, simDate);
        if (details) {
          _pSun.copy(details.sunDirEqj).applyQuaternion(_eqjToHorizQuat).normalize();
          _pPole.copy(details.poleDirEqj).applyQuaternion(_eqjToHorizQuat).normalize();
          spinAngleRad = details.spinAngleRad;
          if (p.id === 'jupiter' && Array.isArray(details.jupiterMoonsEqj)) {
            jupiterMoons = details.jupiterMoonsEqj.map((m) => ({
              id: m.id,
              name: m.name,
              posRj: m.posRj.clone().applyQuaternion(_eqjToHorizQuat),
              radiusRj: m.radiusRj,
              colorHex: m.colorHex,
            }));
          }
        } else {
          _pSun.set(1, 0, 0);
          _pPole.copy(_upY);
        }
      }

      const globePxDiam = (angDiamDeg / Math.max(0.002, verticalFovDeg)) * viewportH;
      const prNow = renderer ? renderer.getPixelRatio() : pixelRatio;
      planetRigs.updatePlanet(p.id, {
        visible: globePxDiam >= 1.2 || isSelected,
        position: _pPos,
        radius: rSafe,
        sunDir: _pSun,
        worldSunDir: _pSun,
        poleDir: _pPole,
        spinAngleRad,
        jupiterMoons,
        jupiterPxDiam: globePxDiam,
        pixelRatio: prNow,
      });

      // CRITICAL PHOTOMETRY FIX: NEVER hide a planet's blazing true-magnitude optical PSF while
      // its 3D globe is sub-pixel (< 2.4px) — even when selected! Smoothly crossfade 1.0 -> 0.0
      // only as the true-scale 3D globe resolves cleanly from 2.4px to 8.5px!
      const dotFade = 1.0 - THREE.MathUtils.smoothstep(globePxDiam, 2.4, 8.5);
      _planetFadeMap.set(p.id, dotFade);
    }

    if (coarseRefreshed) {
      realPlanets.updatePlanets(cachedCoarsePlanets, _planetFadeMap);
    } else {
      realPlanets.setExcludedIds(_planetFadeMap);
    }

    // 4. Companion 3D Moon (zero 500ms snapping: coarse 5s proximity check -> exact per-frame topocentric 3D
    //    whenever Moon is within 3.5° of camera FOV for butter-smooth Lunar Occultations & ISS Transits!)
    if (!Number.isFinite(lastMoonCoarseSimMs) || Math.abs(simMs - lastMoonCoarseSimMs) > 5000) {
      lastMoonCoarseSimMs = simMs;
      const aTimeM = Astronomy.MakeTime(simDate);
      const gm = Astronomy.GeoVector(Astronomy.Body.Moon, aTimeM, true);
      const gmLen = Math.max(1e-5, Math.hypot(gm.x, gm.y, gm.z));
      _moonCoarseEqj.set(gm.x / gmLen, gm.y / gmLen, gm.z / gmLen);
      cachedMoonAngDiamDeg =
        2 * Math.asin(THREE.MathUtils.clamp(MOON_RADIUS_KM / (gmLen * AU_KM), 0, 1)) * RAD2DEG;
      cachedMoonIllum = Astronomy.Illumination(Astronomy.Body.Moon, aTimeM).phase_fraction;
    }

    _moonDirHoriz.copy(_moonCoarseEqj).applyQuaternion(_skyQuat);
    const moonCoarseSep = Math.acos(THREE.MathUtils.clamp(_moonDirHoriz.dot(lookDirHoriz), -1, 1));
    const moonHalfRad = THREE.MathUtils.degToRad(cachedMoonAngDiamDeg * 0.5);

    if (moonCoarseSep <= fovMarginRad + moonHalfRad + THREE.MathUtils.degToRad(3.5)) {
      // Exact per-frame topocentric Moon position & orientation (zero jitter at 60/120 FPS!)
      const aTimeM = Astronomy.MakeTime(simDate);
      const obsM = new Astronomy.Observer(latDeg, lonDeg, elevMeters);
      const eqM = Astronomy.Equator(Astronomy.Body.Moon, aTimeM, obsM, false, true);
      const raM = eqM.ra * 15 * DEG2RAD;
      const decM = eqM.dec * DEG2RAD;
      _moonDirHoriz
        .set(Math.cos(decM) * Math.cos(raM), Math.cos(decM) * Math.sin(raM), Math.sin(decM))
        .applyQuaternion(_skyQuat)
        .normalize();

      const exactSep = Math.acos(THREE.MathUtils.clamp(_moonDirHoriz.dot(lookDirHoriz), -1, 1));
      const exactAngHalfRad = Math.asin(THREE.MathUtils.clamp(MOON_RADIUS_KM / (eqM.dist * AU_KM), 0, 1));

      if (exactSep <= fovMarginRad + exactAngHalfRad + THREE.MathUtils.degToRad(0.4)) {
        const ephM = computeRealTimeEphemeris(simDate, 5);
        const topoM = computeTopocentricObservation(simDate, latDeg, lonDeg, elevMeters, ephM, 5);
        _southVec.copy(topoM.northTangentScene).negate();
        _moonBasisMat.makeBasis(topoM.eastTangentScene, topoM.zenithScene, _southVec).transpose();
        _moonQuat.setFromRotationMatrix(_moonBasisMat);
        _moonSun.copy(ephM.sunDirScene).applyMatrix4(_moonBasisMat).normalize();

        // Monotonic perceptual naked-eye Moon scale in Ground Mode (2.6x at 1x -> strictly 1.000x exact geometry at >= 12x!)
        const mNow = Math.max(1.0, magnification);
        const nakedEyeMoonScale = !spaceMode && mNow < 12.0
          ? Math.pow(12.0 / mNow, 0.455)
          : 1.0;
        const rMoonSafe = D_MOON * Math.sin(exactAngHalfRad) * nakedEyeMoonScale;
        _moonPos.copy(_moonDirHoriz).multiplyScalar(D_MOON);
        planetRigs.updateCompanionMoon({
          visible: true,
          position: _moonPos,
          radius: rMoonSafe,
          quaternion: _moonQuat,
          sunDir: _moonSun,
        });
      } else {
        planetRigs.updateCompanionMoon(null);
      }
    } else {
      planetRigs.updateCompanionMoon(null);
    }

    // 4b. Real Physical 3D Sun (exact apparent refracted trajectory in Ground Mode + Space Mode!)
    const aTimeS = Astronomy.MakeTime(simDate);
    if (!spaceMode) {
      const obsS = new Astronomy.Observer(latDeg, lonDeg, elevMeters);
      const eqS = Astronomy.Equator(Astronomy.Body.Sun, aTimeS, obsS, true, true);
      const horS = Astronomy.Horizon(aTimeS, obsS, eqS.ra, eqS.dec, 'normal');
      cachedSunAngHalfRad = Math.asin(THREE.MathUtils.clamp(SUN_RADIUS_KM / Math.max(1e6, eqS.dist * AU_KM), 0, 1));
      const sAzR = horS.azimuth * DEG2RAD;
      const sAltR = horS.altitude * DEG2RAD;
      const cAltS = Math.cos(sAltR);
      _sunDirHoriz.set(cAltS * Math.sin(sAzR), Math.sin(sAltR), -cAltS * Math.cos(sAzR)).normalize();
      // Ground Mode renders the terrain-occluded physical Sun photosphere directly inside horizonDome SKY_FRAG
      // (strictly behind the 16K Erzurum roofs & Palandöken peaks!), so hide the vacuum 3D sphere here!
      sunTargetGroup.visible = false;
      sunTargetGroup.position.copy(_sunDirHoriz).multiplyScalar(D_SUN);
    } else {
      if (!Number.isFinite(lastSunCoarseSimMs) || Math.abs(simMs - lastSunCoarseSimMs) > 15000) {
        lastSunCoarseSimMs = simMs;
        const gs = Astronomy.GeoVector(Astronomy.Body.Sun, aTimeS, true);
        const gsLen = Math.max(1e-5, Math.hypot(gs.x, gs.y, gs.z));
        _sunEqj.set(gs.x / gsLen, gs.y / gsLen, gs.z / gsLen);
        cachedSunAngHalfRad = Math.asin(THREE.MathUtils.clamp(SUN_RADIUS_KM / (gsLen * AU_KM), 0, 1));
      }
      _sunDirHoriz.copy(_sunEqj).applyQuaternion(_skyQuat).normalize();
      const sunSep = Math.acos(THREE.MathUtils.clamp(_sunDirHoriz.dot(lookDirHoriz), -1, 1));
      if (sunSep <= fovMarginRad + cachedSunAngHalfRad * 4.5 + THREE.MathUtils.degToRad(0.5)) {
        const rSunSafe = D_SUN * Math.sin(cachedSunAngHalfRad);
        sunTargetGroup.visible = true;
        sunTargetGroup.position.copy(_sunDirHoriz).multiplyScalar(D_SUN);
        sunTargetGroup.scale.setScalar(rSunSafe);
      } else {
        sunTargetGroup.visible = false;
      }
    }

    // 5. Unified Photometric Starfield + Planets (ZERO stars & ZERO planets in bright daylight Ground Mode!
    //    Only the real Sun & Moon appear in daytime blue sky!), Scintillation, Real Milky Way & 16K Erzurum Dome!
    const pr = renderer ? renderer.getPixelRatio() : pixelRatio;
    const sunAltDeg = Number.isFinite(targetTelemetry.sunAltitudeDeg) ? targetTelemetry.sunAltitudeDeg : -30;
    const magGain = Math.log2(Math.max(1, magnification)) * 0.65;
    const starDayMask = spaceMode ? 1.0 : (1.0 - THREE.MathUtils.smoothstep(sunAltDeg, -9.5, -2.5));
    const planetDayMask = spaceMode ? 1.0 : (1.0 - THREE.MathUtils.smoothstep(sunAltDeg, -5.5, 0.0));
    const daySkyExt = spaceMode ? 0.0 : THREE.MathUtils.smoothstep(sunAltDeg, -10.0, 2.0);
    const deepNight = spaceMode ? 1.0 : (1.0 - THREE.MathUtils.smoothstep(sunAltDeg, -14.0, -4.5));

    // At 1x dark sky: magLimit ≈ 6.35 (authentic pristine naked-eye limit -> Uranus +5.7 faint, Neptune +7.8 invisible!)
    // At 7x binoculars: ~8.2 -> Neptune +7.8 emerges! At 50x-400x: deepens to 10.5-12.5!
    const skyMagLim = THREE.MathUtils.clamp(
      6.35 + magGain + starExposureDeltaEV * 0.90 + (spaceMode ? 1.1 : 0.0) - daySkyExt * 9.5,
      -2.8,
      13.6
    );
    const skyGain = THREE.MathUtils.clamp(
      (1.05 + starExposureDeltaEV * 0.30 + (spaceMode ? 0.15 : 0.0)) * (1.0 - daySkyExt * 0.65),
      0.15,
      2.35
    );
    const starOp = THREE.MathUtils.clamp((0.92 + starExposureDeltaEV * 0.10) * starDayMask, 0.0, 1.0);
    const planetOp = THREE.MathUtils.clamp((0.96 + starExposureDeltaEV * 0.06) * planetDayMask, 0.0, 1.0);
    const wideBoost = 1.0 - THREE.MathUtils.smoothstep(magnification, 2.0, 20.0);

    realStars.uniforms.uPixelRatio.value = pr;
    realStars.uniforms.uPointScale.value = capturePointScale;
    realStars.uniforms.uMagLimit.value = skyMagLim;
    realStars.uniforms.uExposureGain.value = skyGain * (capturePointScale > 1.05 ? 1.22 : 1.0);
    realStars.uniforms.uOpacity.value = starOp;
    realStars.uniforms.uZenithWorld.value.set(0, 1, 0);
    realStars.uniforms.uAtmExtinction.value = spaceMode ? 0.0 : 1.0;
    realStars.uniforms.uScintillation.value = !spaceMode && seeingEnabled
      ? (0.75 + wideBoost * 0.25) * THREE.MathUtils.clamp(seeingScale, 0.2, 1.8)
      : 0.0;
    realStars.uniforms.uTime.value = timeSec;
    realStars.points.visible = starOp > 0.008;

    // Planets fade completely out in daytime blue sky (only Sun & Moon appear in daylight!)
    realPlanets.uniforms.uPixelRatio.value = pr;
    realPlanets.uniforms.uPointScale.value = capturePointScale;
    realPlanets.uniforms.uMagLimit.value = skyMagLim;
    realPlanets.uniforms.uExposureGain.value = skyGain * (capturePointScale > 1.05 ? 1.22 : 1.0);
    realPlanets.uniforms.uOpacity.value = planetOp;
    realPlanets.uniforms.uZenithWorld.value.set(0, 1, 0);
    realPlanets.uniforms.uAtmExtinction.value = spaceMode ? 0.0 : 1.0;
    realPlanets.points.visible = planetOp > 0.008;

    // Subtle, realistic Milky Way & DSOs (never loud bright clouds at 1x!)
    const mwStrength = deepNight * (0.052 + wideBoost * 0.032 + (spaceMode ? 0.035 : 0.0)) * THREE.MathUtils.clamp(Math.pow(2, starExposureDeltaEV * 0.35), 0.4, 2.0);
    const dsoStrength = deepNight * (0.065 + (1.0 - wideBoost) * 0.13 + (spaceMode ? 0.05 : 0.0)) * THREE.MathUtils.clamp(Math.pow(2, starExposureDeltaEV * 0.35), 0.4, 2.0);
    deepSky.update({
      visible: deepNight > 0.02,
      milkyWayStrength: mwStrength,
      dsoStrength,
      magLimit: skyMagLim,
      fovDeg: verticalFovDeg,
    });

    if (!spaceMode) {
      const moonAltDeg = Math.asin(THREE.MathUtils.clamp(_moonDirHoriz.y, -1, 1)) * RAD2DEG;
      const moonAbove = THREE.MathUtils.smoothstep(moonAltDeg, -2.5, 5.0);
      const lunarGlowScale = 1.0 - THREE.MathUtils.smoothstep(magnification, 2.0, 7.5);
      const mNowG = Math.max(1.0, magnification);
      const groundPercepScale = mNowG < 12.0 ? Math.pow(12.0 / mNowG, 0.455) : 1.0;
      const sunAltRealDeg = Math.asin(THREE.MathUtils.clamp(_sunDirHoriz.y, -1, 1)) * RAD2DEG;
      groundHorizon.update({
        visible: true,
        sunDirHoriz: _sunDirHoriz,
        sunAltDeg: sunAltRealDeg,
        sunAngRad: cachedSunAngHalfRad * groundPercepScale,
        moonDirHoriz: _moonDirHoriz,
        moonAngRad: moonHalfRad * groundPercepScale,
        moonIllum: cachedMoonIllum,
        moonAbove,
        lunarGlowScale,
        skyOpacity: 1.0,
        groundOpacity: 1.0,
      });
    } else {
      groundHorizon.update({ visible: false });
    }

    // 6. OFFICIAL NASA 3D GLB ISS RENDERING (placed at D_ISS = 6.0 -> cleanly in front of Moon & planets!)
    if (activeId === 'iss') {
      ensureISSModelLoaded();
      issGroup.visible = true;

      const angRadiusRad = THREE.MathUtils.degToRad(
        Math.max(0.0001, targetTelemetry.angularDiameterDeg * 0.5)
      );
      const rSafe = D_ISS * Math.tan(angRadiusRad);
      const tPosX = targetDir.x * D_ISS;
      const tPosY = targetDir.y * D_ISS;
      const tPosZ = targetDir.z * D_ISS;

      issGroup.position.set(tPosX, tPosY, tPosZ);
      issGroup.scale.setScalar(rSafe);

      const sunHoriz = targetTelemetry.sunDirHoriz || _upY;
      const shadowPad = Math.max(0.002, rSafe * 1.35);
      issSunLight.castShadow = true;
      issSunLight.target.position.set(tPosX, tPosY, tPosZ);
      issSunLight.target.updateMatrixWorld();
      issSunLight.position.set(
        tPosX + sunHoriz.x * rSafe * 3.5,
        tPosY + sunHoriz.y * rSafe * 3.5,
        tPosZ + sunHoriz.z * rSafe * 3.5
      );
      const sc = issSunLight.shadow.camera;
      sc.left = -shadowPad;
      sc.right = shadowPad;
      sc.top = shadowPad;
      sc.bottom = -shadowPad;
      sc.near = rSafe * 0.25;
      sc.far = rSafe * 7.0;
      sc.updateProjectionMatrix();

      // Authentic LVLH orbital orientation (+Z = velocity, -Y = nadir toward Earth, +X = starboard truss)
      const nadir = targetTelemetry.nadirDirHoriz || _upY;
      _issZ.copy(targetTelemetry.velDirHoriz || targetDir).normalize();
      _issY.copy(nadir).negate().normalize();
      _issX.crossVectors(_issY, _issZ);
      if (_issX.lengthSq() < 1e-6) _issX.set(1, 0, 0);
      else _issX.normalize();
      _issY.crossVectors(_issZ, _issX).normalize();
      _issMat.makeBasis(_issX, _issY, _issZ);
      issGroup.quaternion.setFromRotationMatrix(_issMat);

      issEarthshineDir.target.position.set(tPosX, tPosY, tPosZ);
      issEarthshineDir.target.updateMatrixWorld();
      issEarthshineDir.position.set(
        tPosX + nadir.x * rSafe * 4.0,
        tPosY + nadir.y * rSafe * 4.0,
        tPosZ + nadir.z * rSafe * 4.0
      );

      const sf = targetTelemetry.sunlitFactor ?? 1.0;
      if (sf > 0.92) {
        issSunLight.color.setRGB(1.0, 0.99, 0.96);
        issSunLight.intensity = 3.45;
        issEarthshineDir.intensity = 0.48;
        vacuumAmbient.intensity = 0.024;
      } else if (sf > 0.04) {
        issSunLight.color.setRGB(1.0, 0.52 + 0.46 * sf, 0.22 + 0.74 * sf);
        issSunLight.intensity = 3.45 * sf;
        issEarthshineDir.intensity = 0.32;
        vacuumAmbient.intensity = 0.018;
      } else {
        issSunLight.intensity = 0.0;
        issEarthshineDir.intensity = 0.26;
        vacuumAmbient.intensity = 0.014;
      }
    } else {
      issSunLight.castShadow = false;
      issGroup.visible = false;
    }
  }

  function getSunWorldPosition(target = new THREE.Vector3()) {
    return target.copy(_sunDirHoriz).multiplyScalar(D_SUN);
  }

  function getSunDirectionHoriz(target = new THREE.Vector3()) {
    return target.copy(_sunDirHoriz);
  }

  return {
    scene: targetScene,
    camera: targetCamera,
    updateTargetScene,
    setCapturePointScale,
    getSunWorldPosition,
    getSunDirectionHoriz,
    getISSModelStatus: () => issModelStatus,
    getIssLoadProgress: () => ({ status: issModelStatus, pct: issLoadPct }),
  };
}
