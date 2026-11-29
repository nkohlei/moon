import * as THREE from 'three';

/**
 * Authentic Deep-Space Sky Environment:
 * - Real 4K ESO 360° all-sky Milky Way photographic equirectangular map (/space_milkyway_4k.webp)
 *   tilted to the true ~62.6° galactic inclination relative to the ecliptic.
 * - Crisp pinpoint navigational catalog stars overlaid so stars stay razor-sharp at any zoom.
 * - Realistically positioned Earth in the Near-Side sky (since the Moon is tidally locked to Earth).
 */

function createStarDiscTexture() {
  const c = document.createElement('canvas');
  c.width = 32;
  c.height = 32;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(16, 16, 0, 16, 16, 16);
  g.addColorStop(0.0, 'rgba(255, 255, 255, 1.0)');
  g.addColorStop(0.28, 'rgba(255, 255, 255, 0.72)');
  g.addColorStop(0.65, 'rgba(255, 255, 255, 0.14)');
  g.addColorStop(1.0, 'rgba(255, 255, 255, 0.0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 32, 32);
  return new THREE.CanvasTexture(c);
}

export function createSpaceEnvironment(scene, renderer) {
  const loader = new THREE.TextureLoader();

  // 1. Real 4K ESO 360° Milky Way All-Sky Equirectangular Sphere
  const skyGeo = new THREE.SphereGeometry(28000, 64, 48);
  const skyMat = new THREE.MeshBasicMaterial({
    color: 0xb8bcc2, // Calibrated so deep-space black stays truly black while Milky Way & Magellanic Clouds remain natural
    side: THREE.BackSide,
    depthWrite: false,
  });

  loader.load('/space_milkyway_4k.webp', (tex) => {
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    skyMat.map = tex;
    skyMat.needsUpdate = true;
  });

  const skyDome = new THREE.Mesh(skyGeo, skyMat);
  // True ~62.6° inclination of the Milky Way galactic plane relative to the ecliptic
  skyDome.rotation.set(THREE.MathUtils.degToRad(62.6), THREE.MathUtils.degToRad(28), THREE.MathUtils.degToRad(14));
  scene.add(skyDome);

  // 2. Crisp Pinpoint Deep-Sky Stars Layer (keeps stars sharp when zoomed deep into orbit)
  const starCount = 4800;
  const positions = new Float32Array(starCount * 3);
  const colors = new Float32Array(starCount * 3);
  const tints = [
    [0.86, 0.91, 1.00],
    [0.97, 0.98, 1.00],
    [1.00, 0.98, 0.93],
    [1.00, 0.91, 0.80],
  ];

  for (let i = 0; i < starCount; i++) {
    const phi = Math.acos(Math.random() * 2 - 1);
    const theta = Math.random() * Math.PI * 2;
    const r = 22000 + Math.random() * 4500;
    positions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
    positions[i * 3 + 1] = r * Math.cos(phi);
    positions[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);

    const mag = Math.pow(Math.random(), 2.4);
    const lum = 0.22 + mag * 0.78;
    const t = tints[i % tints.length];
    colors[i * 3] = t[0] * lum;
    colors[i * 3 + 1] = t[1] * lum;
    colors[i * 3 + 2] = t[2] * lum;
  }

  const starGeo = new THREE.BufferGeometry();
  starGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  starGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));

  const starPoints = new THREE.Points(
    starGeo,
    new THREE.PointsMaterial({
      size: 2.1,
      sizeAttenuation: false,
      map: createStarDiscTexture(),
      vertexColors: true,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    })
  );
  scene.add(starPoints);

  // 3. Realistic Distant Earth (Moon is tidally locked so Earth hangs above the Near Side +Z)
  const earthGroup = new THREE.Group();
  earthGroup.position.set(-2800, 1400, 11800);
  scene.add(earthGroup);

  let earthMesh = null;
  loader.load('/earth_8k.png', (tex) => {
    tex.colorSpace = THREE.SRGBColorSpace;
    const earthRadius = 195;
    earthMesh = new THREE.Mesh(
      new THREE.SphereGeometry(earthRadius, 64, 64),
      new THREE.MeshStandardMaterial({
        map: tex,
        roughness: 0.72,
        metalness: 0.02,
      })
    );
    earthMesh.rotation.y = Math.PI * 0.85;
    earthMesh.rotation.z = THREE.MathUtils.degToRad(23.4);
    earthGroup.add(earthMesh);
  });

  function update() {
    if (earthMesh) earthMesh.rotation.y += 0.00008;
  }

  return { skyDome, starPoints, earthGroup, update };
}
