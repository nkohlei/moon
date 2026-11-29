import * as THREE from 'three';

/**
 * Clean, Crisp Google Earth-Style Deep-Space Sky:
 * - Pure pitch-black space (#000000) — zero murky/blurry stretched background textures.
 * - Multi-tier razor-sharp pinpoint starfield with natural magnitude hierarchy
 *   and delicate galactic-band density made purely of crisp stars.
 * - Realistic distant Earth on the Near Side (+Z).
 */

function createCrispStarTexture() {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0.00, 'rgba(255, 255, 255, 1.0)');
  g.addColorStop(0.22, 'rgba(255, 255, 255, 0.92)');
  g.addColorStop(0.50, 'rgba(245, 248, 255, 0.28)');
  g.addColorStop(1.00, 'rgba(255, 255, 255, 0.0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
}

function buildStarLayer(count, pointSize, minLum, maxLum, starTex, bandRatio = 0.25) {
  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  const galQuat = new THREE.Quaternion().setFromEuler(new THREE.Euler(1.08, 0.42, 0.2, 'XYZ'));
  const dir = new THREE.Vector3();

  // Subtle realistic astronomical star tints
  const palette = [
    [0.86, 0.92, 1.00], // B/A blue-white
    [0.98, 0.99, 1.00], // F pure white
    [1.00, 0.97, 0.91], // G warm white
    [1.00, 0.90, 0.78], // K pale amber
  ];

  for (let i = 0; i < count; i++) {
    const inBand = i < count * bandRatio;
    const theta = Math.random() * Math.PI * 2;
    let y;
    if (inBand) {
      y = THREE.MathUtils.clamp((Math.random() + Math.random() + Math.random() - 1.5) * 0.24, -0.99, 0.99);
    } else {
      y = Math.random() * 2 - 1;
    }
    const rH = Math.sqrt(Math.max(0, 1 - y * y));
    dir.set(rH * Math.cos(theta), y, rH * Math.sin(theta));
    if (inBand) dir.applyQuaternion(galQuat);

    const dist = 22000 + Math.random() * 6000;
    positions[i * 3] = dir.x * dist;
    positions[i * 3 + 1] = dir.y * dist;
    positions[i * 3 + 2] = dir.z * dist;

    const lum = minLum + Math.pow(Math.random(), 1.8) * (maxLum - minLum);
    const rgb = palette[i % palette.length];
    colors[i * 3] = rgb[0] * lum;
    colors[i * 3 + 1] = rgb[1] * lum;
    colors[i * 3 + 2] = rgb[2] * lum;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));

  const mat = new THREE.PointsMaterial({
    size: pointSize,
    sizeAttenuation: false,
    map: starTex,
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });

  return new THREE.Points(geo, mat);
}

export function createSpaceEnvironment(scene) {
  scene.background = new THREE.Color(0x000000);

  const starTex = createCrispStarTexture();

  // 3 clean, crisp Google Earth-style magnitude tiers (total ~11,800 pinpoint stars)
  const faintStars = buildStarLayer(9200, 1.4, 0.18, 0.52, starTex, 0.32);
  const mediumStars = buildStarLayer(2200, 2.2, 0.45, 0.85, starTex, 0.22);
  const brightStars = buildStarLayer(380, 3.3, 0.78, 1.00, starTex, 0.14);

  scene.add(faintStars);
  scene.add(mediumStars);
  scene.add(brightStars);

  // Realistic distant Earth above the Moon's Near Side (+Z)
  const earthGroup = new THREE.Group();
  earthGroup.position.set(-2800, 1400, 11800);
  scene.add(earthGroup);

  let earthMesh = null;
  new THREE.TextureLoader().load('/earth_8k.png', (tex) => {
    tex.colorSpace = THREE.SRGBColorSpace;
    earthMesh = new THREE.Mesh(
      new THREE.SphereGeometry(195, 64, 64),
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

  return { earthGroup, update };
}
