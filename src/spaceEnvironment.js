import * as THREE from 'three';

// Authentic vacuum space sky: near-black void with an extremely restrained,
// monochrome/low-saturation Milky Way galactic plane (never cartoonish or colorful).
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
    for (int i = 0; i < 4; i++) {
      v += a * noise(p);
      p = p * 2.1 + vec3(4.1, 2.3, 7.5);
      a *= 0.5;
    }
    return v;
  }

  void main() {
    vec3 d = normalize(vWorldDir);

    // Galactic plane inclination (~62° to ecliptic)
    float c1 = cos(1.05), s1 = sin(1.05);
    vec3 g = vec3(d.x, d.y * c1 - d.z * s1, d.y * s1 + d.z * c1);
    float c2 = cos(0.42), s2 = sin(0.42);
    g = vec3(g.x * c2 + g.z * s2, g.y, -g.x * s2 + g.z * c2);

    float band = exp(-pow(g.y * 5.2, 2.0));
    float clouds = fbm(g * 4.8);
    float fine = fbm(g * 13.0 + vec3(clouds));
    float rift = exp(-pow((g.y + (clouds - 0.5) * 0.12) * 15.0, 2.0)) * smoothstep(0.32, 0.68, fbm(g * 8.0 + vec3(9.0)));

    // Very subtle photographic galactic dust luminance (authentic dark-adapted vacuum look)
    float lum = band * (0.25 + 0.75 * clouds) * (0.5 + 0.5 * fine) * (1.0 - rift * 0.78) * 0.055;
    vec3 col = vec3(0.001, 0.001, 0.0015) + vec3(0.84, 0.87, 0.92) * lum;

    gl_FragColor = vec4(col, 1.0);
  }
`;

// Crisp sub-pixel astronomical pinpoint stars (zero exaggerated glowing orbs, zero cartoon twinkle)
const starVertexShader = /* glsl */ `
  attribute float aSize;
  varying vec3 vColor;
  void main() {
    vColor = color;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = clamp(aSize, 1.0, 3.4);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const starFragmentShader = /* glsl */ `
  varying vec3 vColor;
  void main() {
    vec2 uv = gl_PointCoord - 0.5;
    float d = length(uv) * 2.0;
    if (d > 1.0) discard;
    float psf = exp(-d * d * 7.5);
    gl_FragColor = vec4(vColor * psf, psf);
  }
`;

// Subtle physical Earth atmospheric limb (understated, realistic, non-glowing)
const earthAtmosVertex = /* glsl */ `
  varying vec3 vNormal;
  varying vec3 vWorldPos;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    vNormal = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const earthAtmosFragment = /* glsl */ `
  uniform vec3 uSunDir;
  varying vec3 vNormal;
  varying vec3 vWorldPos;
  void main() {
    vec3 viewDir = normalize(cameraPosition - vWorldPos);
    vec3 n = normalize(vNormal);
    float rim = pow(1.0 - max(0.0, dot(n, viewDir)), 4.5);
    float lit = smoothstep(-0.15, 0.5, dot(n, normalize(uSunDir)));
    gl_FragColor = vec4(vec3(0.45, 0.64, 0.88), rim * lit * 0.42);
  }
`;

export function createSpaceEnvironment(scene) {
  // 1. Deep-space vacuum sky dome
  const skyDome = new THREE.Mesh(
    new THREE.SphereGeometry(26000, 48, 32),
    new THREE.ShaderMaterial({
      vertexShader: skyVertexShader,
      fragmentShader: skyFragmentShader,
      side: THREE.BackSide,
      depthWrite: false,
    })
  );
  scene.add(skyDome);

  // 2. Restrained Astronomical Pinpoint Starfield (real magnitude distribution & muted B-V tints)
  const starCount = 22000;
  const positions = new Float32Array(starCount * 3);
  const colors = new Float32Array(starCount * 3);
  const sizes = new Float32Array(starCount);

  // Desaturated realistic photographic stellar tints
  const bvTints = [
    [0.84, 0.90, 1.00], // B/A pale blue-white
    [0.95, 0.96, 1.00], // A/F white
    [1.00, 0.99, 0.96], // G neutral white
    [1.00, 0.94, 0.85], // K pale warm
    [0.98, 0.87, 0.76], // M muted amber
  ];

  const galQuat = new THREE.Quaternion().setFromEuler(new THREE.Euler(-1.05, -0.42, 0, 'XYZ'));
  const tmpDir = new THREE.Vector3();

  for (let i = 0; i < starCount; i++) {
    const inPlane = i < starCount * 0.34;
    const theta = Math.random() * Math.PI * 2;
    let y;
    if (inPlane) {
      const g = (Math.random() + Math.random() + Math.random() - 1.5) * 0.22;
      y = THREE.MathUtils.clamp(g, -0.99, 0.99);
    } else {
      y = Math.random() * 2 - 1;
    }
    const rH = Math.sqrt(Math.max(0, 1 - y * y));
    tmpDir.set(rH * Math.cos(theta), y, rH * Math.sin(theta));
    if (inPlane) tmpDir.applyQuaternion(galQuat);

    const dist = 16000 + Math.random() * 8000;
    positions[i * 3] = tmpDir.x * dist;
    positions[i * 3 + 1] = tmpDir.y * dist;
    positions[i * 3 + 2] = tmpDir.z * dist;

    // Realistic visual magnitude power law (mostly very faint pinpoint stars)
    const m = Math.random();
    let brightness, size;
    if (m > 0.996) {
      brightness = 0.92;
      size = 2.8;
    } else if (m > 0.95) {
      brightness = 0.45 + Math.random() * 0.32;
      size = 1.9;
    } else {
      brightness = 0.08 + Math.pow(Math.random(), 2.8) * 0.32;
      size = 1.2;
    }

    const tint = bvTints[Math.floor(Math.random() * bvTints.length)];
    colors[i * 3] = tint[0] * brightness;
    colors[i * 3 + 1] = tint[1] * brightness;
    colors[i * 3 + 2] = tint[2] * brightness;
    sizes[i] = size;
  }

  const starGeo = new THREE.BufferGeometry();
  starGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  starGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  starGeo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));

  const starPoints = new THREE.Points(
    starGeo,
    new THREE.ShaderMaterial({
      vertexShader: starVertexShader,
      fragmentShader: starFragmentShader,
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    })
  );
  scene.add(starPoints);

  // 3. Distant Realistic Earth (~1.9° angular diameter from Moon — authentic lunar orbit scale)
  const earthGroup = new THREE.Group();
  earthGroup.position.set(-7600, 1300, 7800);
  scene.add(earthGroup);

  let earthMesh = null;
  const atmosMat = new THREE.ShaderMaterial({
    vertexShader: earthAtmosVertex,
    fragmentShader: earthAtmosFragment,
    uniforms: { uSunDir: { value: new THREE.Vector3(1, 0.2, 1).normalize() } },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });

  new THREE.TextureLoader().load('/earth_8k.png', (tex) => {
    tex.colorSpace = THREE.SRGBColorSpace;
    const r = 165;
    earthMesh = new THREE.Mesh(
      new THREE.SphereGeometry(r, 64, 64),
      new THREE.MeshStandardMaterial({
        map: tex,
        roughness: 0.72,
        metalness: 0.02,
      })
    );
    earthMesh.rotation.y = Math.PI * 0.82;
    earthMesh.rotation.z = THREE.MathUtils.degToRad(23.4);
    earthGroup.add(earthMesh);

    const atmos = new THREE.Mesh(new THREE.SphereGeometry(r * 1.022, 48, 48), atmosMat);
    earthGroup.add(atmos);
  });

  function update(_elapsedTime, sunWorldPos) {
    if (earthMesh) earthMesh.rotation.y += 0.0001;
    if (sunWorldPos) atmosMat.uniforms.uSunDir.value.copy(sunWorldPos).normalize();
  }

  return { skyDome, starPoints, earthGroup, update };
}
