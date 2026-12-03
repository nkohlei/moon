import * as THREE from 'three';

/**
 * Real-Time Astronomical Earth driven by VSOP87/ELP2000 Ephemeris.
 * Preserves the exact original /earth_8k.png MeshStandardMaterial visuals untouched—
 * updating ONLY its true physical scale (6,371 km vs 1,737.4 km Moon), real-time
 * selenocentric distance (~356,500–406,700 km), optical libration coordinates,
 * real 23.44° axial obliquity, and live UTC Greenwich Sidereal Time (GMST) rotation.
 */
export function createEarthSystem(scene, initialEphemeris, renderer) {
  const earthGroup = new THREE.Group();
  earthGroup.name = 'RealTimeAstronomicalEarth';

  const earthRadius = initialEphemeris.earthRadiusUnits; // exact true physical scale (6371 km)
  const maxAniso = renderer ? Math.min(8, renderer.capabilities.getMaxAnisotropy()) : 4;

  new THREE.TextureLoader().load('/earth_8k.png', (tex) => {
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = maxAniso;
    const earthMesh = new THREE.Mesh(
      new THREE.SphereGeometry(earthRadius, 64, 64),
      new THREE.MeshStandardMaterial({
        map: tex,
        roughness: 0.72,
        metalness: 0.02,
      })
    );
    earthGroup.add(earthMesh);
  });

  function applyEphemeris(eph) {
    earthGroup.position.copy(eph.earthPositionScene);
    earthGroup.quaternion.copy(eph.earthQuaternion);
  }

  applyEphemeris(initialEphemeris);
  scene.add(earthGroup);

  return {
    earthGroup,
    update: applyEphemeris,
  };
}
