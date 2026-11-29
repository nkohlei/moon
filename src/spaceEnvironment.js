import * as THREE from 'three';

// Realistic deep-space skybox dome with tilted Milky Way galactic plane,
// dark dust rifts (Great Rift), and restrained NASA-style cosmic blackness.
const skyVertexShader = /* glsl */ `
  varying vec3 vWorldDir;
  void main() {
    vWorldDir = normalize(position);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const skyFragmentShader = /* glsl */ `
  varying vec3 vWorldDir;

  float hash(vec3 p) {
    p = fract(p * 0.3183099 + 0.1);
    p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
  }

  float noise(vec3 x) {
    vec3 i = floor(x);
    vec3 f = fract(x);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(mix(hash(i + vec3(0.0, 0.0, 0.0)), hash(i + vec3(1.0, 0.0, 0.0)), f.x),
          mix(hash(i + vec3(0.0, 1.0, 0.0)), hash(i + vec3(1.0, 1.0, 0.0)), f.x), f.y),
      mix(mix(hash(i + vec3(0.0, 0.0, 1.0)), hash(i + vec3(1.0, 0.0, 1.0)), f.x),
          mix(hash(i + vec3(0.0, 1.0, 1.0)), hash(i + vec3(1.0, 1.0, 1.0)), f.x), f.y), f.z
    );
  }

  float fbm(vec3 p) {
    float v = 0.0;
    float a = 0.5;
    for (int i = 0; i < 5; i++) {
      v += a * noise(p);
      p = p * 2.15 + vec3(5.2, 1.3, 8.7);
      a *= 0.5;
    }
    return v;
  }

  void main() {
    vec3 d = normalize(vWorldDir);

    // Tilt into realistic galactic coordinates (~62 deg to ecliptic)
    float c1 = cos(0.95), s1 = sin(0.95);
    vec3 g = vec3(d.x, d.y * c1 - d.z * s1, d.y * s1 + d.z * c1);
    float c2 = cos(0.45), s2 = sin(0.45);
    g = vec3(g.x * c2 + g.z * s2, g.y, -g.x * s2 + g.z * c2);

    // Galactic band latitude
    float band = exp(-pow(g.y * 4.2, 2.0));
    float wideBand = exp(-pow(g.y * 1.9, 2.0));

    // Galactic core bulge direction
    float core = pow(max(0.0, dot(g, normalize(vec3(-0.6, 0.02, -0.8)))), 5.0);

    // Star clouds & interstellar dark dust lanes (Great Rift)
    float clouds = fbm(g * 4.5);
    float fineCloud = fbm(g * 12.0 + vec3(clouds * 1.4));
    float dustRift = smoothstep(0.36, 0.68, fbm(g * 7.5 + vec3(11.0, 2.0, 4.0)));
    float centralRift = exp(-pow((g.y + (clouds - 0.5) * 0.14) * 14.0, 2.0));

    float mwIntensity = band * (0.25 + 0.75 * clouds) * (0.55 + 0.45 * fineCloud);
    mwIntensity *= (1.0 - centralRift * 0.68 * dustRift);

    // Subtle, physically restrained deep-space palette
    vec3 deepVoid = vec3(0.002, 0.003, 0.006);
    vec3 outerArm = vec3(0.06, 0.085, 0.135) * (wideBand * 0.38 * clouds);
    vec3 starCloudCol = vec3(0.16, 0.17, 0.21) * mwIntensity * 0.52;
    vec3 coreWarm = vec3(0.28, 0.21, 0.14) * core * band * (0.5 + 0.5 * clouds) * (1.0 - centralRift * 0.55) * 0.75;

    // Very faint pinpoint unresolved star dust in the Milky Way band
    float microDust = pow(noise(g * 140.0), 8.0) * band * 0.45;

    vec3 col = deepVoid + outerArm + starCloudCol + coreWarm + vec3(0.85, 0.9, 1.0) * microDust;
    gl_FragColor = vec4(col, 1.0);
  }
`;

// Earth atmospheric Fresnel limb scatter shader
const atmosphereVertexShader = /* glsl */ `
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const atmosphereFragmentShader = /* glsl */ `
  uniform vec3 uSunDir;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;

  void main() {
    vec3 viewDir = normalize(cameraPosition - vWorldPos);
    vec3 n = normalize(vWorldNormal);
    float fresnel = pow(1.0 - max(0.0, dot(n, viewDir)), 3.2);
    float sunLit = smoothstep(-0.22, 0.45, dot(n, normalize(uSunDir)));
    vec3 atmosColor = mix(vec3(0.18, 0.48, 1.0), vec3(0.55, 0.82, 1.0), fresnel);
    float alpha = fresnel * sunLit * 0.95;
    gl_FragColor = vec4(atmosColor * 1.4, alpha);
  }
`;

// Multi-spectral star vertex/fragment shader for crisp pinpoint Airy-disc stars with variable sizes
const starVertexShader = /* glsl */ `
  attribute float aSize;
  attribute float aPhase;
  varying vec3 vColor;
  varying float vPhase;

  void main() {
    vColor = color;
    vPhase = aPhase;
    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = aSize * (10000.0 / max(1.0, -mvPosition.z));
    gl_PointSize = clamp(gl_PointSize, 1.0, 9.5);
    gl_Position = projectionMatrix * mvPosition;
  }
`;

const starFragmentShader = /* glsl */ `
  uniform float uTime;
  varying vec3 vColor;
  varying float vPhase;

  void main() {
    vec2 uv = gl_PointCoord - 0.5;
    float d = length(uv) * 2.0;
    if (d > 1.0) discard;

    // Crisp optical Airy disc profile (sharp white core + delicate spectral halo)
    float core = exp(-d * d * 18.0);
    float halo = exp(-d * 3.8) * 0.35;
    float shimmer = 0.94 + 0.06 * sin(uTime * 1.4 + vPhase);

    vec3 col = mix(vColor, vec3(1.0), core * 0.72) * (core + halo) * shimmer;
    float alpha = clamp((core + halo) * 1.15, 0.0, 1.0);
    gl_FragColor = vec4(col, alpha);
  }
`;

export function createSpaceEnvironment(scene) {
  // 1. Galactic Deep-Space Dome
  const skyDome = new THREE.Mesh(
    new THREE.SphereGeometry(24000, 48, 32),
    new THREE.ShaderMaterial({
      vertexShader: skyVertexShader,
      fragmentShader: skyFragmentShader,
      side: THREE.BackSide,
      depthWrite: false,
    })
  );
  scene.add(skyDome);

  // 2. Multi-Spectral Realistic Star Catalog Field (O, B, A, F, G, K, M classes + Milky Way concentration)
  const starCount = 42000;
  const positions = new Float32Array(starCount * 3);
  const colors = new Float32Array(starCount * 3);
  const sizes = new Float32Array(starCount);
  const phases = new Float32Array(starCount);

  // Realistic stellar spectral classes (RGB weights)
  const spectralPalette = [
    [0.62, 0.76, 1.00], // O/B blue-white giant
    [0.80, 0.88, 1.00], // A white-blue
    [0.98, 0.98, 1.00], // F pure white
    [1.00, 0.95, 0.84], // G solar yellow-white
    [1.00, 0.84, 0.62], // K warm amber
    [1.00, 0.68, 0.45], // M orange-red
  ];

  // Galactic tilt matrix matching the sky dome
  const galQuat = new THREE.Quaternion()
    .setFromEuler(new THREE.Euler(-0.95, -0.45, 0, 'XYZ'));
  const tmpDir = new THREE.Vector3();

  for (let i = 0; i < starCount; i++) {
    // 38% concentrated near the Milky Way plane, 62% isotropic deep sky
    const inBand = i < starCount * 0.38;
    const u = Math.random();
    const theta = Math.random() * Math.PI * 2;
    let y;
    if (inBand) {
      // Gaussian concentration around galactic equator
      const g1 = (Math.random() + Math.random() + Math.random() - 1.5) * 0.24;
      y = THREE.MathUtils.clamp(g1, -0.99, 0.99);
    } else {
      y = u * 2 - 1;
    }
    const rHoriz = Math.sqrt(Math.max(0, 1 - y * y));
    tmpDir.set(rHoriz * Math.cos(theta), y, rHoriz * Math.sin(theta));
    if (inBand) tmpDir.applyQuaternion(galQuat);

    const dist = 14000 + Math.random() * 8000;
    positions[i * 3] = tmpDir.x * dist;
    positions[i * 3 + 1] = tmpDir.y * dist;
    positions[i * 3 + 2] = tmpDir.z * dist;

    // Power-law magnitude distribution (many faint pinpoint stars, few bright navigational stars)
    const magRand = Math.random();
    let brightness, size;
    if (magRand > 0.994) {
      // Bright 1st-magnitude navigational stars
      brightness = 1.0;
      size = 5.5 + Math.random() * 3.5;
    } else if (magRand > 0.94) {
      brightness = 0.68 + Math.random() * 0.32;
      size = 2.8 + Math.random() * 2.0;
    } else {
      brightness = 0.16 + Math.pow(Math.random(), 2.2) * 0.52;
      size = 1.2 + Math.random() * 1.5;
    }

    const specIdx = Math.floor(Math.pow(Math.random(), 1.15) * spectralPalette.length);
    const rgb = spectralPalette[Math.min(specIdx, spectralPalette.length - 1)];

    colors[i * 3] = rgb[0] * brightness;
    colors[i * 3 + 1] = rgb[1] * brightness;
    colors[i * 3 + 2] = rgb[2] * brightness;

    sizes[i] = size;
    phases[i] = Math.random() * Math.PI * 2;
  }

  const starGeo = new THREE.BufferGeometry();
  starGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  starGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  starGeo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
  starGeo.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));

  const starMat = new THREE.ShaderMaterial({
    vertexShader: starVertexShader,
    fragmentShader: starFragmentShader,
    uniforms: {
      uTime: { value: 0 },
    },
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });

  const starPoints = new THREE.Points(starGeo, starMat);
  scene.add(starPoints);

  // 3. Upgraded Realistic Distant Earth with Fresnel Rayleigh Atmosphere
  const earthGroup = new THREE.Group();
  earthGroup.position.set(-7200, 1450, 7400);
  scene.add(earthGroup);

  let earthMesh = null;
  const atmosMat = new THREE.ShaderMaterial({
    vertexShader: atmosphereVertexShader,
    fragmentShader: atmosphereFragmentShader,
    uniforms: {
      uSunDir: { value: new THREE.Vector3(1, 0.3, 1).normalize() },
    },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });

  const textureLoader = new THREE.TextureLoader();
  textureLoader.load('/earth_8k.png', (texture) => {
    texture.colorSpace = THREE.SRGBColorSpace;
    const earthRadius = 172;
    const earthGeo = new THREE.SphereGeometry(earthRadius, 64, 64);
    const earthMat = new THREE.MeshStandardMaterial({
      map: texture,
      roughness: 0.58,
      metalness: 0.06,
    });
    earthMesh = new THREE.Mesh(earthGeo, earthMat);
    earthMesh.rotation.y = Math.PI * 0.82;
    earthMesh.rotation.z = THREE.MathUtils.degToRad(23.4);
    earthGroup.add(earthMesh);

    const atmosMesh = new THREE.Mesh(
      new THREE.SphereGeometry(earthRadius * 1.035, 48, 48),
      atmosMat
    );
    earthGroup.add(atmosMesh);
  });

  function update(elapsedTime, sunWorldPos) {
    starMat.uniforms.uTime.value = elapsedTime;
    if (earthMesh) {
      earthMesh.rotation.y += 0.00018;
    }
    if (sunWorldPos) {
      atmosMat.uniforms.uSunDir.value.copy(sunWorldPos).normalize();
    }
  }

  return {
    skyDome,
    starPoints,
    earthGroup,
    update,
  };
}
