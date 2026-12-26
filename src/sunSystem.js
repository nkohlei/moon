import * as THREE from 'three';
import { computeRealTimeEphemeris } from './ephemeris.js';

const SUN_DISTANCE = 18500;
const SUN_CORE_RADIUS = 140;

// Pure physical solar photosphere + smooth inner corona (zero baked rigid spikes —
// all view-angle diffraction, perspective edge-bending, chromatic dispersion, and
// off-frame veiling glare are physically simulated in the camera optics engine in lensFlare.js!)
function createPhotosphereGlowTexture() {
  const size = 512;
  const mid = size / 2;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');

  const g = ctx.createRadialGradient(mid, mid, 0, mid, mid, mid);
  g.addColorStop(0.00, 'rgba(255, 255, 255, 1.00)');
  g.addColorStop(0.14, 'rgba(255, 255, 255, 0.96)');
  g.addColorStop(0.24, 'rgba(248, 252, 255, 0.68)');
  g.addColorStop(0.42, 'rgba(222, 238, 255, 0.24)');
  g.addColorStop(0.68, 'rgba(185, 215, 252, 0.055)');
  g.addColorStop(1.00, 'rgba(0, 0, 0, 0.00)');

  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function createSunSystem(scene, initialEphemeris = null) {
  const sunGroup = new THREE.Group();
  sunGroup.name = 'RealTimeAstronomicalSun';

  let currentEphemeris = initialEphemeris || computeRealTimeEphemeris(new Date());

  // 1. Blinding pure-white solar photosphere sphere (depth-tested against Moon limb for true eclipses)
  const coreMesh = new THREE.Mesh(
    new THREE.SphereGeometry(SUN_CORE_RADIUS, 32, 32),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(1.0, 1.0, 1.0), toneMapped: false })
  );
  sunGroup.add(coreMesh);

  // 2. Compact physical inner photosphere aura (clipped cleanly by 3D Moon depth buffer)
  const innerCorona = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: createPhotosphereGlowTexture(),
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    })
  );
  innerCorona.scale.set(1450, 1450, 1);
  sunGroup.add(innerCorona);

  scene.add(sunGroup);

  // 3. True Vacuum Solar Lighting (exact intensity & tint preserved)
  const sunLight = new THREE.DirectionalLight(0xfffdf8, 8.2);
  scene.add(sunLight);

  // 4. Physically Dynamic Real-Time Earthshine (direction = real sub-Earth libration vector,
  // intensity scaled by Earth's real-time sunlit phase as seen from the Moon!)
  const earthshineLight = new THREE.DirectionalLight(0x9cb8d8, 0.045);
  scene.add(earthshineLight);

  // Near-zero ambient in vacuum so unlit lunar night stays genuinely dark
  const ambientLight = new THREE.AmbientLight(0xffffff, 0.01);
  scene.add(ambientLight);

  function applyEphemeris(eph) {
    currentEphemeris = eph;
    sunGroup.position.copy(eph.sunDirScene).multiplyScalar(SUN_DISTANCE);
    sunLight.position.copy(sunGroup.position);

    // Point Earthshine from Earth's exact real-time selenocentric direction
    earthshineLight.position.copy(eph.earthDirScene).multiplyScalar(12000);
    // Earthshine scales physically with Earth's illuminated fraction (stronger during crescent Moon, minimal at Full Moon)
    const distScale = Math.pow(384400 / Math.max(350000, eph.earthMoonDistKm), 2);
    earthshineLight.intensity = (0.0001 * eph.earthIllumination) * distScale;
  }

  applyEphemeris(currentEphemeris);

  const _camToSun = new THREE.Vector3();
  const _camToMoon = new THREE.Vector3();
  let telescopeAnchored = false;

  /**
   * In Earth-surface Moon Telescope Mode, the camera stands on Earth (~1,106 units from origin).
   * Anchoring the Sun to `camera.position + sunFromEarthDirScene * SUN_DISTANCE` eliminates the
   * 3.4° artificial parallax so real Solar Eclipses & 360° sky panning align to 0.000°!
   */
  function syncForTelescopeObserver(camera, sunFromObserverSceneDir, moonRadius = 5) {
    if (!camera || !sunFromObserverSceneDir) return;
    telescopeAnchored = true;
    sunGroup.position
      .copy(camera.position)
      .addScaledVector(sunFromObserverSceneDir, SUN_DISTANCE);
    updateForCamera(camera, moonRadius);
  }

  function restoreSpacePosition() {
    if (!telescopeAnchored) return;
    telescopeAnchored = false;
    if (currentEphemeris) {
      sunGroup.position.copy(currentEphemeris.sunDirScene).multiplyScalar(SUN_DISTANCE);
    }
  }

  // Attenuate 3D inner corona smoothly when the Sun is deeply occluded behind the Moon
  // (prevents oversized corona ring poking around a distant small Moon during total eclipse,
  // while remaining 1.0 when unoccluded and keeping a delicate eclipse corona right at the limb).
  function updateForCamera(camera, moonRadius = 5) {
    if (!camera) return;
    const camPos = camera.position;
    const camDist = camPos.length();
    const sunDist = camPos.distanceTo(sunGroup.position);
    _camToSun.subVectors(sunGroup.position, camPos).normalize();
    _camToMoon.copy(camPos).multiplyScalar(-1 / Math.max(camDist, 1e-5));

    const moonAngR = Math.asin(THREE.MathUtils.clamp(moonRadius / Math.max(camDist, moonRadius + 1e-4), 0, 1));
    const sunAngR = Math.asin(THREE.MathUtils.clamp(SUN_CORE_RADIUS / Math.max(sunDist, SUN_CORE_RADIUS + 1), 0, 1));
    const sepAngle = Math.acos(THREE.MathUtils.clamp(_camToMoon.dot(_camToSun), -1, 1));

    if (sepAngle >= moonAngR + sunAngR) {
      innerCorona.material.opacity = 1.0;
    } else {
      // Smoothly tapers from full brightness at unoccluded contact -> delicate corona right at limb -> 0 deeply behind Moon
      const photosphereEdge = THREE.MathUtils.smoothstep(sepAngle, moonAngR - sunAngR * 1.1, moonAngR + sunAngR);
      const eclipseCorona = THREE.MathUtils.smoothstep(sepAngle, moonAngR - sunAngR * 2.5, moonAngR - sunAngR * 0.2) * 0.24;
      innerCorona.material.opacity = Math.max(photosphereEdge, eclipseCorona);
    }
  }

  function getSunWorldPosition(target = new THREE.Vector3()) {
    return target.copy(sunGroup.position);
  }

  return {
    sunGroup,
    sunLight,
    get phaseInfo() {
      return currentEphemeris;
    },
    getSunWorldPosition,
    update: applyEphemeris,
    updateForCamera,
    syncForTelescopeObserver,
    restoreSpacePosition,
  };
}
