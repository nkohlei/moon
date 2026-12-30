import * as THREE from 'three';
import {
  createRealStarfieldPoints,
  createRealPlanetsSkyPoints,
  computeCoarsePlanetsEqj,
  computeSinglePlanetTopocentricEqj,
  computeSinglePlanetSelenocentricEqj,
  computePlanet3DDetailsEqj,
} from './starCatalog.js';
import { createSolarSystemPlanetRigs, preloadPlanetTextures } from './planetMeshes.js';
import { createDeepSkyLayer } from './deepSkyLayer.js';
import { createGroundHorizonDome } from './horizonDome.js';

/**
 * Scientific Deep-Space Sky (118,216 Real ESA Hipparcos/Tycho-2 J2000 Stars + Real Milky Way
 * Isophotes + 283 Real Messier/NGC/LMC/SMC Deep-Sky Objects + Live Real-Time Solar System Planets)
 * & True 8K Ultra-HD Atmospheric Earth + Physical 360° Ground Horizon Dome (Ground Telescope Mode):
 * - Pure pitch-black space (#000000) with real Hipparcos stars (Vmag -1.44 Sirius -> +8.0) and real
 *   Ballesteros B-V blackbody colors, rotated by the EXACT `ephemeris.eqjToSceneQuaternion` into the
 *   Lunar IAU ME/PA frame and camera-centered every frame for 0.000° parallax error from 1x to 4000x!
 * - Real-time positions and apparent magnitudes of Mercury, Venus, Mars, Jupiter, Saturn, Uranus, and
 *   Neptune (selenocentric in open space; topocentric when in Earth-surface Moon Telescope mode!).
 * - True 8K (8192x4096) NASA Blue Marble surface + 4K (4096x2048) global cloud cover rendered on ONE
 *   seamless 128x128 sphere.
 */

const EARTH_FAR_DISTANCE = 12200;
const EARTH_FAR_RADIUS = 195;
const EARTH_RADIUS_KM = 6371.0;
const STAR_SKY_RADIUS = 26000;
const PLANET_SKY_RADIUS = 25200;

export function createSpaceEnvironment(scene, initialEphemeris = null, renderer = null) {
  scene.background = new THREE.Color(0x000000);

  const pixelRatio = renderer
    ? renderer.getPixelRatio()
    : Math.min(window.devicePixelRatio || 1, 1.75);

  // Unified J2000 Equatorial Celestial Sky Group (rotated by ephemeris.eqjToSceneQuaternion,
  // centered on camera.position before each render so stars & planets have ZERO artificial parallax!)
  const celestialSkyGroup = new THREE.Group();
  celestialSkyGroup.name = 'RealHipparcosCelestialSky';
  scene.add(celestialSkyGroup);

  const realStars = createRealStarfieldPoints({
    radius: STAR_SKY_RADIUS,
    maxStars: 118216,
    minSize: 1.15,
    maxSize: 5.1,
    magLimit: 5.8,
    exposureGain: 1.0,
    opacity: 1.0,
    pixelRatio,
    renderOrder: -10,
  });
  celestialSkyGroup.add(realStars.points);

  // Real Astronomical Milky Way Galactic Band & 283 Real Messier/NGC/LMC/SMC Deep-Sky Objects (EQJ-locked!)
  const deepSky = createDeepSkyLayer({
    radius: 25600,
    milkyWayIntensity: 0.14,
    dsoIntensity: 0.22,
    magLimit: 5.8,
    fovDeg: 44.0,
    renderOrderBase: -12,
  });
  celestialSkyGroup.add(deepSky.group);

  // Physical 360° Real Erzurum Observatory Panorama & Rayleigh/Mie Atmospheric Sky Dome (Ground Mode ONLY!)
  // Placed at 250 / 265 units around camera (strictly IN FRONT of Moon at 1106, Sun, Planets, Stars!)
  const maxAnisoInit = renderer && renderer.capabilities ? renderer.capabilities.getMaxAnisotropy() : 8;
  const maxTexSizeInit = renderer && renderer.capabilities ? renderer.capabilities.maxTextureSize : 8192;
  const groundHorizon = createGroundHorizonDome({
    groundRadius: 250.0,
    skyRadius: 265.0,
    maxAnisotropy: maxAnisoInit,
    maxTextureSize: maxTexSizeInit,
  });
  scene.add(groundHorizon.group);

  const realPlanets = createRealPlanetsSkyPoints({
    radius: PLANET_SKY_RADIUS,
    magLimit: 5.8,
    exposureGain: 1.0,
    opacity: 1.0,
    pixelRatio,
    renderOrder: -9,
  });
  celestialSkyGroup.add(realPlanets.points);

  // Simultaneous 3D Solar System Planet Rigs inside celestialSkyGroup (Mercury..Neptune + Saturn Rings
  // + Jupiter's 4 Galilean Moons): automatically resolve into crisp 3D planets in Moon Telescope Mode
  // (e.g. Lunar Occultation of Saturn/Jupiter/Mars) or Main Space telephoto zoom!
  const planetRigs3D = createSolarSystemPlanetRigs({
    maxAnisotropy: maxAnisoInit,
    sphereWidthSegs: 112,
    sphereHeightSegs: 84,
    includeCompanionMoon: false,
  });
  celestialSkyGroup.add(planetRigs3D.rootGroup);

  // Physical starfield & planet exposure, solar-glare suppression & Photo Mode visibility toggle
  let smoothedSunGlare = 0;
  let capturePointScale = 1.0;
  let lastEvDelta = 0;
  let lastIsPhotoMode = false;
  let starsEnabled = true;
  let telescopeOpticsOverride = null; // non-null while inside Moon Telescope Mode
  const _horizBasisMat = new THREE.Matrix4();
  const _southSceneVec = new THREE.Vector3();
  const _sunHorizVec = new THREE.Vector3();
  const _moonHorizVec = new THREE.Vector3();
  const _planetFadeMap = new Map();

  let lastCoarseSimMs = NaN;
  let lastCoarseMode = '';
  let lastMagCacheSimMs = NaN;
  let magCache = null;
  let lastPlanetsState = [];
  let lastSimDate = initialEphemeris?.date || new Date();
  let lastPlanetViewOpts = { mode: 'selenocentric', latDeg: 0, lonDeg: 0, elevM: 0 };
  let lastExcludedMask = -1;
  const _projScreenMat = new THREE.Matrix4();
  const _viewFrustum = new THREE.Frustum();
  const _worldSphere = new THREE.Sphere();
  const _pDirEqj = new THREE.Vector3();
  const _pPosEqj = new THREE.Vector3();
  const _pWorldPos = new THREE.Vector3();
  const _pSunWorld = new THREE.Vector3();

  function applySkyMaterials(effEV) {
    if (!starsEnabled) {
      realStars.points.visible = false;
      realPlanets.points.visible = false;
      deepSky.update({ visible: false });
      return;
    }

    const pr = renderer ? renderer.getPixelRatio() : pixelRatio;

    if (telescopeOpticsOverride) {
      const {
        magnification = 50,
        fovDeg = 1.04,
        sunAltDeg = -30,
        spaceMode = false,
        starEv = 0.35,
        zenithScene = null,
        seeingEnabled = true,
        seeingScale = 1.0,
        timeSec = 0,
      } = telescopeOpticsOverride;

      // Exact SAME unified Pogson limiting magnitude curve as targetDetailRenderer.js:
      //   1x dark sky: ~6.35 mag (Uranus +5.7 faint, Neptune +7.8 invisible!)
      //   7x binoculars: ~8.2 mag; 50x-400x: deepens up to 12.5-13.6 mag!
      // DAYTIME REALISM (Ground Mode): ZERO stars & ZERO planets visible in bright daylight sky!
      // Only the Sun and Moon shine in daytime; stars & planets fade out cleanly during twilight!
      const magGain = Math.log2(Math.max(1, magnification)) * 0.65;
      const starDayMask = spaceMode ? 1.0 : (1.0 - THREE.MathUtils.smoothstep(sunAltDeg, -9.5, -2.5));
      const planetDayMask = spaceMode ? 1.0 : (1.0 - THREE.MathUtils.smoothstep(sunAltDeg, -5.5, 0.0));
      const daySkyExt = spaceMode ? 0.0 : THREE.MathUtils.smoothstep(sunAltDeg, -10.0, 2.0);
      const deepNight = spaceMode ? 1.0 : (1.0 - THREE.MathUtils.smoothstep(sunAltDeg, -14.0, -4.5));

      const rawLim = 6.35 + magGain + starEv * 0.90 + (spaceMode ? 1.1 : 0.0) - daySkyExt * 9.5;
      const magLimit = THREE.MathUtils.clamp(rawLim, -2.8, 13.6);
      const captureLumaBoost = capturePointScale > 1.05 ? 1.22 : 1.0;
      const expGain = THREE.MathUtils.clamp(
        (1.05 + starEv * 0.30 + (spaceMode ? 0.15 : 0.0)) * (1.0 - daySkyExt * 0.65) * captureLumaBoost,
        0.15,
        3.1
      );
      const starOp = THREE.MathUtils.clamp((0.92 + starEv * 0.10) * starDayMask, 0.0, 1.0);
      const planetOp = THREE.MathUtils.clamp((0.96 + starEv * 0.06) * planetDayMask, 0.0, 1.0);
      const wideBoost = 1.0 - THREE.MathUtils.smoothstep(magnification, 2.0, 20.0);

      realStars.uniforms.uPixelRatio.value = pr;
      realStars.uniforms.uMagLimit.value = magLimit;
      realStars.uniforms.uExposureGain.value = expGain;
      realStars.uniforms.uOpacity.value = starOp;
      realStars.uniforms.uPointScale.value = capturePointScale;
      if (zenithScene) realStars.uniforms.uZenithWorld.value.copy(zenithScene).normalize();
      realStars.uniforms.uAtmExtinction.value = spaceMode ? 0.0 : 1.0;
      realStars.uniforms.uScintillation.value = !spaceMode && seeingEnabled
        ? (0.75 + wideBoost * 0.25) * THREE.MathUtils.clamp(seeingScale, 0.2, 1.8)
        : 0.0;
      realStars.uniforms.uTime.value = timeSec;
      realStars.points.visible = starOp > 0.008;

      realPlanets.uniforms.uPixelRatio.value = pr;
      realPlanets.uniforms.uMagLimit.value = magLimit;
      realPlanets.uniforms.uExposureGain.value = expGain;
      realPlanets.uniforms.uOpacity.value = planetOp;
      realPlanets.uniforms.uPointScale.value = capturePointScale;
      if (zenithScene) realPlanets.uniforms.uZenithWorld.value.copy(zenithScene).normalize();
      realPlanets.uniforms.uAtmExtinction.value = spaceMode ? 0.0 : 1.0;
      realPlanets.points.visible = planetOp > 0.008;

      // Subtle, realistic Milky Way & DSOs (never loud neon clouds! Faint naked-eye whisper at 1x, emerging gently in telescope)
      const mwStrength = deepNight * (0.052 + wideBoost * 0.032 + (spaceMode ? 0.035 : 0.0)) * THREE.MathUtils.clamp(Math.pow(2, starEv * 0.35), 0.4, 2.0);
      const dsoStrength = deepNight * (0.065 + (1.0 - wideBoost) * 0.13 + (spaceMode ? 0.05 : 0.0)) * THREE.MathUtils.clamp(Math.pow(2, starEv * 0.35), 0.4, 2.0);
      deepSky.update({
        visible: deepNight > 0.02,
        milkyWayStrength: mwStrength,
        dsoStrength,
        magLimit,
        fovDeg,
      });
      return;
    }

    // Main Space View physical limiting magnitude curve (zero atmosphere, zero scintillation!)
    const magLimit = THREE.MathUtils.clamp(5.65 + effEV * 1.15, 0.2, 11.2);
    // Gentle luminance lift during 4K capture so fine pinpoint stars survive 2x-3x viewer downsampling cleanly
    const captureLumaBoost = capturePointScale > 1.05 ? 1.22 : 1.0;
    const expGain = THREE.MathUtils.clamp(Math.pow(2, effEV * 0.34) * captureLumaBoost, 0.28, 3.1);
    const overallOp = THREE.MathUtils.clamp(0.88 + effEV * 0.08, 0.12, 1.0);
    const longExpSize = 1.0 + THREE.MathUtils.clamp((effEV - 1.0) / 5.5, 0, 0.32);

    realStars.uniforms.uPixelRatio.value = pr;
    realStars.uniforms.uMagLimit.value = magLimit;
    realStars.uniforms.uExposureGain.value = expGain;
    realStars.uniforms.uOpacity.value = overallOp;
    realStars.uniforms.uPointScale.value = longExpSize * capturePointScale;
    realStars.uniforms.uAtmExtinction.value = 0.0;
    realStars.uniforms.uScintillation.value = 0.0;
    realStars.points.visible = overallOp > 0.02;

    realPlanets.uniforms.uPixelRatio.value = pr;
    realPlanets.uniforms.uMagLimit.value = magLimit;
    realPlanets.uniforms.uExposureGain.value = expGain;
    realPlanets.uniforms.uOpacity.value = Math.min(1.0, overallOp * 1.08);
    realPlanets.uniforms.uPointScale.value = longExpSize * capturePointScale;
    realPlanets.uniforms.uAtmExtinction.value = 0.0;
    realPlanets.points.visible = overallOp > 0.02;

    // Subtle real Milky Way & DSOs emerge gracefully in dark Main Space & long-exposure Photo Mode
    const mwSpace = THREE.MathUtils.clamp(0.035 + effEV * 0.045, 0.0, 0.22);
    const dsoSpace = THREE.MathUtils.clamp(0.045 + effEV * 0.060, 0.0, 0.28);
    deepSky.update({
      visible: mwSpace > 0.008 || dsoSpace > 0.008,
      milkyWayStrength: mwSpace,
      dsoStrength: dsoSpace,
      magLimit,
      fovDeg: 44.0,
    });
  }

  function setTelescopeSkyOptics(opts = null) {
    telescopeOpticsOverride = opts;
    const glareStops = smoothedSunGlare * (lastIsPhotoMode ? 1.65 : 2.85);
    applySkyMaterials(lastEvDelta - glareStops);
  }

  /**
   * Positions and aligns the Physical 360° Ground Horizon & Atmospheric Sky Dome in Ground Moon Telescope Mode.
   * Pass `null` or `{ visible: false }` to hide cleanly in Space Telescope Mode and Main Space View.
   */
  function updateGroundHorizon(opts = null) {
    if (!opts || !opts.visible || !opts.topo || !opts.camera) {
      groundHorizon.update({ visible: false });
      return;
    }
    const { topo, camera: cam, sunFromEarthDirScene, illumination = 0.5, magnification = 50 } = opts;
    groundHorizon.group.position.copy(cam.position);
    // Right-handed local observer horizontal basis: +X = East, +Y = Zenith/Up, +Z = South (-North)
    _southSceneVec.copy(topo.northTangentScene).negate();
    _horizBasisMat.makeBasis(topo.eastTangentScene, topo.zenithScene, _southSceneVec);
    groundHorizon.group.quaternion.setFromRotationMatrix(_horizBasisMat);

    // Exact apparent refracted solar horizontal vector (+X=East, +Y=Up, -Z=North) matching real Erzurum sky!
    if (Number.isFinite(topo.sunAzimuthDeg) && Number.isFinite(topo.sunAltitudeDeg)) {
      const sAz = THREE.MathUtils.degToRad(topo.sunAzimuthDeg);
      const sAlt = THREE.MathUtils.degToRad(topo.sunAltitudeDeg);
      const cAlt = Math.cos(sAlt);
      _sunHorizVec.set(cAlt * Math.sin(sAz), Math.sin(sAlt), -cAlt * Math.cos(sAz)).normalize();
    } else if (sunFromEarthDirScene) {
      _sunHorizVec
        .set(
          sunFromEarthDirScene.dot(topo.eastTangentScene),
          sunFromEarthDirScene.dot(topo.zenithScene),
          -sunFromEarthDirScene.dot(topo.northTangentScene)
        )
        .normalize();
    } else {
      _sunHorizVec.set(0, -1, 0);
    }

    if (topo.moonDirFromObserver) {
      _moonHorizVec
        .set(
          topo.moonDirFromObserver.dot(topo.eastTangentScene),
          topo.moonDirFromObserver.dot(topo.zenithScene),
          -topo.moonDirFromObserver.dot(topo.northTangentScene)
        )
        .normalize();
    } else {
      _moonHorizVec.set(0, -1, 0);
    }

    // Match Sun & Moon apparent Ground-Mode perceptual scale monotonically (Sun ~1.03x Moon at EVERY zoom 1x..400x!)
    const mNow = Math.max(1.0, magnification);
    const groundPercepScale = mNow < 12.0 ? Math.pow(12.0 / mNow, 0.455) : 1.0;
    const exactSunAngRad = Number.isFinite(topo.sunAngularRadiusRad)
      ? topo.sunAngularRadiusRad
      : THREE.MathUtils.degToRad(0.2666);
    const exactMoonAngRad = Number.isFinite(topo.angularDiameterDeg)
      ? THREE.MathUtils.degToRad(topo.angularDiameterDeg * 0.5)
      : THREE.MathUtils.degToRad(0.259);

    const moonAbove = THREE.MathUtils.smoothstep(topo.altitudeDeg, -2.5, 5.0);
    // Lunar aura ONLY at wide naked-eye views (1x-5x); strictly ZERO in telescope eyepiece (>= 8x -> crystal clear black sky!)
    const lunarGlowScale = 1.0 - THREE.MathUtils.smoothstep(magnification, 2.0, 7.5);

    groundHorizon.update({
      visible: true,
      sunDirHoriz: _sunHorizVec,
      sunAltDeg: topo.sunAltitudeDeg,
      sunAngRad: exactSunAngRad * groundPercepScale,
      moonDirHoriz: _moonHorizVec,
      moonAngRad: exactMoonAngRad * groundPercepScale,
      moonIllum: THREE.MathUtils.clamp(illumination, 0, 1),
      moonAbove,
      lunarGlowScale,
      skyOpacity: 1.0,
      groundOpacity: 1.0,
    });
  }

  function setStarExposure(evDelta = 0, sunGlare = 0, isPhotoMode = false, immediate = false) {
    lastEvDelta = evDelta;
    lastIsPhotoMode = isPhotoMode;
    const targetGlare = THREE.MathUtils.clamp(sunGlare, 0, 1);
    if (immediate) {
      smoothedSunGlare = targetGlare;
    } else {
      smoothedSunGlare += (targetGlare - smoothedSunGlare) * 0.14;
    }

    const glareStops = smoothedSunGlare * (isPhotoMode ? 1.65 : 2.85);
    applySkyMaterials(evDelta - glareStops);
  }

  function setStarsVisible(visible) {
    starsEnabled = Boolean(visible);
    const glareStops = smoothedSunGlare * (lastIsPhotoMode ? 1.65 : 2.85);
    applySkyMaterials(lastEvDelta - glareStops);
  }

  function setCapturePointScale(scale) {
    capturePointScale = THREE.MathUtils.clamp(Number(scale) || 1.0, 1.0, 8.5);
    const glareStops = smoothedSunGlare * (lastIsPhotoMode ? 1.65 : 2.85);
    applySkyMaterials(lastEvDelta - glareStops);
  }

  /**
   * Centers the infinite-distance real Hipparcos star & planet sphere on the active camera position
   * AND evaluates the EXACT camera frustum (supporting off-center Photo Mode crop boxes & 2D Pan/Zoom!)
   * so any planet whose real physical angular diameter spans >= threshold pixels resolves into its
   * authentic 2K-textured 3D shape (with Saturn's rings & Jupiter's 4 Galilean moons) at true scale!
   */
  function syncCameraPosition(cam, outputHeightPx = null, isCapture = false) {
    if (!cam) return [];
    celestialSkyGroup.position.copy(cam.position);
    celestialSkyGroup.updateMatrixWorld(true);

    if (!lastPlanetsState.length) return [];

    // Daytime Ground Mode realism: hide faint background 3D planets in broad daylight at wide naked-eye views!
    if (
      telescopeOpticsOverride &&
      !telescopeOpticsOverride.spaceMode &&
      (telescopeOpticsOverride.sunAltDeg ?? -30) > 0.5 &&
      (telescopeOpticsOverride.magnification ?? 50) < 25
    ) {
      planetRigs3D.hideAll();
      return [];
    }

    cam.updateMatrixWorld();
    _projScreenMat.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    _viewFrustum.setFromProjectionMatrix(_projScreenMat);

    // Exact effective vertical FOV directly from projectionMatrix.m11 (exact for ANY setViewOffset crop!)
    const m11 = Math.abs(cam.projectionMatrix.elements[5]);
    const effFovDeg = m11 > 1e-6
      ? 2 * Math.atan(1.0 / m11) * (180 / Math.PI)
      : cam.fov;
    const viewportH = Math.max(1, outputHeightPx || window.innerHeight);
    const minResolvePx = isCapture ? 1.15 : 1.4;
    const dotHidePx = isCapture ? 1.85 : 2.2;

    _planetFadeMap.clear();
    const visible3DIds = [];

    for (let i = 0; i < lastPlanetsState.length; i++) {
      const p = lastPlanetsState[i];
      const coarseSpan = ((p.angularDiameterDeg * (p.spanMult || 1.0)) / Math.max(0.001, effFovDeg)) * viewportH;

      // Exact frustum test in world space (works for ANY off-center crop rectangle anywhere on screen!)
      const dCoarse = 22000 + THREE.MathUtils.clamp(Math.log10(Math.max(0.2, p.distAU) / 0.2) * 1200, 0, 2600);
      _pWorldPos.copy(p.dirEqj).applyQuaternion(celestialSkyGroup.quaternion).multiplyScalar(dCoarse).add(cam.position);
      const coarsePadR = Math.max(
        dCoarse * Math.tan(THREE.MathUtils.degToRad(Math.max(0.35, p.angularDiameterDeg * (p.spanMult || 1.0)))),
        60.0
      );
      _worldSphere.set(_pWorldPos, coarsePadR);

      if (coarseSpan >= minResolvePx * 0.85 && _viewFrustum.intersectsSphere(_worldSphere)) {
        const exact =
          lastPlanetViewOpts.mode === 'topocentric'
            ? computeSinglePlanetTopocentricEqj(
                p.id,
                lastSimDate,
                lastPlanetViewOpts.latDeg,
                lastPlanetViewOpts.lonDeg,
                lastPlanetViewOpts.elevM,
                _pDirEqj
              )
            : computeSinglePlanetSelenocentricEqj(p.id, lastSimDate, _pDirEqj);

        const dir = exact ? _pDirEqj : p.dirEqj;
        const distAU = exact ? exact.distAU : p.distAU;
        const angDiamDeg = exact ? exact.angularDiameterDeg : p.angularDiameterDeg;
        const pxSpan = ((angDiamDeg * (p.spanMult || 1.0)) / Math.max(0.001, effFovDeg)) * viewportH;

        if (pxSpan >= minResolvePx) {
          const dSky = 22000 + THREE.MathUtils.clamp(Math.log10(Math.max(0.2, distAU) / 0.2) * 1200, 0, 2600);
          const rSky = dSky * Math.sin(THREE.MathUtils.degToRad(Math.max(0.00005, angDiamDeg * 0.5)));
          _pPosEqj.copy(dir).multiplyScalar(dSky);

          const details = computePlanet3DDetailsEqj(p.id, lastSimDate);
          if (details) {
            _pSunWorld.copy(details.sunDirEqj).applyQuaternion(celestialSkyGroup.quaternion).normalize();
            const globePxDiam = (angDiamDeg / Math.max(0.001, effFovDeg)) * viewportH;
            const prNow = isCapture ? 1.0 : (renderer ? renderer.getPixelRatio() : pixelRatio);
            planetRigs3D.updatePlanet(p.id, {
              visible: true,
              position: _pPosEqj,
              radius: rSky,
              sunDir: details.sunDirEqj,
              worldSunDir: _pSunWorld,
              poleDir: details.poleDirEqj,
              spinAngleRad: details.spinAngleRad,
              jupiterMoons: details.jupiterMoonsEqj,
              jupiterPxDiam: globePxDiam,
              pixelRatio: prNow,
            });
            visible3DIds.push(p.id);
            const dotFade = isCapture
              ? (pxSpan >= dotHidePx ? 0.0 : 1.0)
              : (1.0 - THREE.MathUtils.smoothstep(globePxDiam, 2.4, 8.5));
            _planetFadeMap.set(p.id, dotFade);
          }
        } else {
          planetRigs3D.updatePlanet(p.id, null);
          _planetFadeMap.set(p.id, 1.0);
        }
      } else {
        planetRigs3D.updatePlanet(p.id, null);
        _planetFadeMap.set(p.id, 1.0);
      }
    }

    realPlanets.setExcludedIds(_planetFadeMap);
    return visible3DIds;
  }

  /**
   * Prepares sky planets & 8K Earth for a native 4K Photo Mode capture (cropped or full-frame):
   * - Evaluates exact cropped camera frustum at true output height `outH`
   * - Awaits authentic 2K NASA planet textures (and Saturn's Cassini ring map) before rendering
   * - Enables C2 Cubic B-Spline texture filtering on both 3D planets and 8K Earth (zero visible pixels!)
   */
  async function prepareForCapture(cam, outW, outH) {
    earthMat.uniforms.uCaptureQuality.value = 1.0;
    planetRigs3D.setCaptureQuality(true);
    const visible3DIds = syncCameraPosition(cam, outH, true);
    if (visible3DIds.length > 0) {
      await preloadPlanetTextures(visible3DIds, maxAnisoInit, 6000);
      syncCameraPosition(cam, outH, true);
    }
    return { resolvedPlanets: visible3DIds };
  }

  function finishCapture() {
    earthMat.uniforms.uCaptureQuality.value = 0.0;
    planetRigs3D.setCaptureQuality(false);
  }

  // True 8K (8192x4096) Atmospheric Distant Earth (kept at EARTH_FAR_DISTANCE = 12,200 -> ZERO parallax!)
  const earthGroup = new THREE.Group();
  earthGroup.name = 'DistantUltraHD8KEarth';
  earthGroup.position.set(-2800, 1400, 11800);
  scene.add(earthGroup);

  const sunDirUniform = {
    value: initialEphemeris ? initialEphemeris.sunDirScene.clone() : new THREE.Vector3(-1, 0, 0),
  };

  const maxAniso = renderer ? renderer.capabilities.getMaxAnisotropy() : 8;
  const texLoader = new THREE.TextureLoader();

  const configureTex = (tex, isSrgb) => {
    if (isSrgb) tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = maxAniso;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    return tex;
  };

  const dayTex = configureTex(texLoader.load('/earth_day_8k.webp'), true);
  const cloudTex = configureTex(texLoader.load('/earth_clouds_4k.webp'), false);

  // Single seamless 128x128 sphere shader:
  // - True 8K surface + 4K cloud layer composited directly (ZERO detached ring/shell!)
  // - Pale, light atmospheric sky-blue tones & muted non-primary continents (authentic Apollo/DSCOVR look!)
  // - 100% pure #000000 pitch-black night hemisphere
  const earthMat = new THREE.ShaderMaterial({
    uniforms: {
      uDayMap: { value: dayTex },
      uCloudMap: { value: cloudTex },
      uSunDir: sunDirUniform,
      uCaptureQuality: { value: 0.0 },
    },
    vertexShader: /* glsl */ `
      #include <common>
      #include <logdepthbuf_pars_vertex>
      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;
      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
        #include <logdepthbuf_vertex>
      }
    `,
    fragmentShader: /* glsl */ `
      #include <common>
      #include <logdepthbuf_pars_fragment>
      uniform sampler2D uDayMap;
      uniform sampler2D uCloudMap;
      uniform vec3 uSunDir;
      uniform float uCaptureQuality;
      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;

      vec3 sampleCubicRgb(sampler2D tex, vec2 uv, vec2 texSize) {
        vec2 invSize = 1.0 / texSize;
        vec2 tc = uv * texSize - 0.5;
        vec2 f = fract(tc);
        vec2 i = floor(tc);
        vec2 f2 = f * f;
        vec2 f3 = f2 * f;
        vec2 w0 = (1.0 / 6.0) * (1.0 - 3.0 * f + 3.0 * f2 - f3);
        vec2 w1 = (1.0 / 6.0) * (4.0 - 6.0 * f2 + 3.0 * f3);
        vec2 w2 = (1.0 / 6.0) * (1.0 + 3.0 * f + 3.0 * f2 - 3.0 * f3);
        vec2 w3 = (1.0 / 6.0) * f3;
        vec2 s0 = w0 + w1;
        vec2 s1 = w2 + w3;
        vec2 uv0 = (i - 0.5 + (w1 / max(s0, vec2(1e-5)))) * invSize;
        vec2 uv1 = (i + 1.5 + (w3 / max(s1, vec2(1e-5)))) * invSize;
        uv0.y = clamp(uv0.y, 0.5 * invSize.y, 1.0 - 0.5 * invSize.y);
        uv1.y = clamp(uv1.y, 0.5 * invSize.y, 1.0 - 0.5 * invSize.y);
        vec3 c00 = texture2D(tex, vec2(uv0.x, uv0.y)).rgb;
        vec3 c10 = texture2D(tex, vec2(uv1.x, uv0.y)).rgb;
        vec3 c01 = texture2D(tex, vec2(uv0.x, uv1.y)).rgb;
        vec3 c11 = texture2D(tex, vec2(uv1.x, uv1.y)).rgb;
        return mix(mix(c00, c10, s1.x), mix(c01, c11, s1.x), s1.y);
      }

      void main() {
        #include <logdepthbuf_fragment>
        vec3 N = normalize(vWorldNormal);
        vec3 L = normalize(uSunDir);
        vec3 V = normalize(cameraPosition - vWorldPos);

        float NdotL = dot(N, L);
        float NdotV = max(dot(N, V), 0.0);
        // Atmospheric-dome Minnaert/cloud scattering curve: keeps crescent Earth realistically luminous
        // (unlike airless lunar regolith, thick clouds & Rayleigh atmosphere scatter brightly at grazing sun angles!)
        float rawDiff = smoothstep(-0.03, 1.0, NdotL);
        float diffuse = rawDiff > 0.0001 ? pow(max(rawDiff, 0.0001), 0.58) : 0.0;
        float litMask = smoothstep(-0.02, 0.16, NdotL);
        float twilightBand = smoothstep(-0.065, 0.015, NdotL) * (1.0 - smoothstep(0.015, 0.22, NdotL));

        // 1. Sample true 8K surface & 4K global clouds (C2 Cubic B-Spline during 4K capture -> zero pixelation!)
        vec3 rawSurf = uCaptureQuality > 0.5
          ? sampleCubicRgb(uDayMap, vUv, vec2(8192.0, 4096.0))
          : texture2D(uDayMap, vUv).rgb;
        float cloud = uCaptureQuality > 0.5
          ? sampleCubicRgb(uCloudMap, vUv, vec2(4096.0, 2048.0)).r
          : texture2D(uCloudMap, vUv).r;
        float cloudMask = smoothstep(0.09, 0.85, cloud) * 0.88;

        // 2. Desaturate vivid primaries -> pale, natural space-photography continents & oceans
        float luma = dot(rawSurf, vec3(0.2126, 0.7152, 0.0722));
        vec3 mutedSurf = mix(vec3(luma), rawSurf, 0.50);

        // 3. Identify open oceans & lift dark indigo oceans into luminous pale atmospheric sky-slate blue
        float blueExcess = clamp((rawSurf.b - max(rawSurf.r, rawSurf.g)) * 3.5 + 0.35, 0.0, 1.0);
        float darkOcean = clamp(1.0 - luma * 4.2, 0.0, 1.0);
        float oceanMask = darkOcean * blueExcess * (1.0 - cloudMask);
        vec3 paleSurf = mutedSurf + vec3(0.105, 0.185, 0.285) * darkOcean;

        // 4. Composite luminous 4K space clouds (real Earth clouds reflect 55-85% of direct solar irradiance!)
        vec3 cloudCol = vec3(0.94, 0.965, 1.00);
        vec3 combined = mix(paleSurf, cloudCol, cloudMask);

        // 5. Realistic Solar Specular Glint on sunlit open oceans (masked strictly by clear ocean water)
        vec3 H = normalize(L + V);
        float NdotH = max(dot(N, H), 0.0);
        float oceanGlint = NdotH > 0.001
          ? (pow(max(NdotH, 0.001), 42.0) * 0.65 + pow(max(NdotH, 0.001), 10.0) * 0.16) * oceanMask * litMask
          : 0.0;
        vec3 glintCol = vec3(1.0, 0.99, 0.96) * oceanGlint;

        // 6. Real Space Physics: Rayleigh Atmospheric Limb Scattering + Mie Forward Cloud Scattering
        float fresnel = pow(max(1.0 - NdotV, 0.0001), 2.1);
        float rawFwd = max(-dot(V, L), 0.0);
        float forwardPhase = rawFwd > 0.001 ? pow(max(rawFwd, 0.001), 2.3) : 0.0;
        vec3 airlightColor = vec3(0.46, 0.68, 0.96);
        vec3 atmoVeil = airlightColor * (0.28 + fresnel * (2.05 + forwardPhase * 1.75)) * litMask;
        vec3 mieForward = vec3(0.90, 0.95, 1.00) * (forwardPhase * (0.38 + 1.25 * fresnel) * litMask);
        vec3 twilightGlow = vec3(0.38, 0.50, 0.72) * (twilightBand * 0.18);

        // Calibrated HDR Earth radiance (night hemisphere stays pure #000000)
        vec3 col = combined * (diffuse * 4.85) + glintCol + atmoVeil * (0.35 + 0.65 * diffuse) + mieForward + twilightGlow;

        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });

  const earthMesh = new THREE.Mesh(
    new THREE.SphereGeometry(EARTH_FAR_RADIUS, 128, 128),
    earthMat
  );
  earthGroup.add(earthMesh);

  function update(ephemeris, planetOptions = null) {
    if (!ephemeris) return;

    earthGroup.position.copy(ephemeris.earthDirScene).multiplyScalar(EARTH_FAR_DISTANCE);
    earthGroup.quaternion.copy(ephemeris.earthQuaternion);
    // Exact real-time Earth angular diameter from Moon (varies smoothly from 2.05° at perigee to 1.79° at apogee!)
    if (Number.isFinite(ephemeris.earthMoonDistKm) && ephemeris.earthMoonDistKm > 100000) {
      const exactEarthR = EARTH_FAR_DISTANCE * (EARTH_RADIUS_KM / ephemeris.earthMoonDistKm);
      earthMesh.scale.setScalar(exactEarthR / EARTH_FAR_RADIUS);
    }
    sunDirUniform.value.copy(ephemeris.sunDirScene);

    // Rotate the real J2000 Hipparcos starfield & Solar System planets into exact Lunar ME/PA scene frame!
    if (ephemeris.eqjToSceneQuaternion) {
      celestialSkyGroup.quaternion.copy(ephemeris.eqjToSceneQuaternion);
    }

    // Coarse 7-planet EQJ update (only every 15s simulated time -> 0ms/frame overhead;
    // in-FOV 3D planets update exact continuous per-frame positions in syncCameraPosition!)
    const simDate = ephemeris.date || new Date();
    const simMs = simDate.getTime();
    lastSimDate = simDate;
    lastPlanetViewOpts =
      planetOptions?.mode === 'topocentric'
        ? {
            mode: 'topocentric',
            latDeg: planetOptions.latDeg || 0,
            lonDeg: planetOptions.lonDeg || 0,
            elevM: planetOptions.elevM || 0,
          }
        : { mode: 'selenocentric', latDeg: 0, lonDeg: 0, elevM: 0 };

    if (!Number.isFinite(lastMagCacheSimMs) || Math.abs(simMs - lastMagCacheSimMs) > 6 * 3600 * 1000) {
      lastMagCacheSimMs = simMs;
      magCache = null;
    }
    if (
      lastCoarseMode !== lastPlanetViewOpts.mode ||
      !Number.isFinite(lastCoarseSimMs) ||
      Math.abs(simMs - lastCoarseSimMs) > 15000
    ) {
      lastCoarseMode = lastPlanetViewOpts.mode;
      lastCoarseSimMs = simMs;
      lastPlanetsState = computeCoarsePlanetsEqj(simDate, magCache, lastPlanetViewOpts.mode);
      if (!magCache) {
        magCache = {};
        for (let i = 0; i < lastPlanetsState.length; i++) {
          magCache[lastPlanetsState[i].id] = lastPlanetsState[i].mag;
        }
      }
      realPlanets.updatePlanets(lastPlanetsState, _planetFadeMap);
    }
  }

  if (initialEphemeris) update(initialEphemeris);

  return {
    earthGroup,
    celestialSkyGroup,
    update,
    syncCameraPosition,
    prepareForCapture,
    finishCapture,
    setStarExposure,
    setTelescopeSkyOptics,
    updateGroundHorizon,
    setStarsVisible,
    setCapturePointScale,
  };
}
