import * as THREE from 'three';

const SUN_DISTANCE = 18500;
const SUN_RADIUS = 195;

// 3D Simplex-like noise in GLSL for live solar photosphere granulation & sunspots
const photosphereVertexShader = /* glsl */ `
  varying vec3 vNormal;
  varying vec3 vPosition;
  varying vec3 vViewDir;

  void main() {
    vNormal = normalize(normalMatrix * normal);
    vPosition = position;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    vViewDir = normalize(-mvPos.xyz);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const photosphereFragmentShader = /* glsl */ `
  uniform float uTime;
  varying vec3 vNormal;
  varying vec3 vPosition;
  varying vec3 vViewDir;

  // Compact 3D value noise for fast 60fps solar convection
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
    float a = 0.52;
    for (int i = 0; i < 5; i++) {
      v += a * noise(p);
      p = p * 2.07 + vec3(13.1, 7.4, 3.9);
      a *= 0.5;
    }
    return v;
  }

  void main() {
    vec3 dir = normalize(vPosition);
    float t = uTime * 0.12;

    // Multi-scale turbulent solar plasma granulation
    vec3 q = dir * 7.5 + vec3(t, -t * 0.6, t * 0.4);
    float n1 = fbm(q);
    float n2 = fbm(dir * 16.0 + vec3(n1 * 2.2 - t * 0.9, n1 * 1.6, -t * 0.5));
    float granules = fbm(dir * 38.0 + vec3(n2 * 1.4, -t * 1.5, n1));

    // Active sunspot groups (localized dark magnetic pockets)
    float spotNoise = fbm(dir * 4.2 + vec3(0.0, t * 0.05, 0.0));
    float sunspot = smoothstep(0.24, 0.34, spotNoise);

    float intensity = mix(0.65, 1.38, n2 * 0.65 + granules * 0.35) * mix(0.32, 1.0, sunspot);

    // Physical limb darkening + fiery chromospheric rim
    float ndotv = clamp(dot(normalize(vNormal), normalize(vViewDir)), 0.0, 1.0);
    float limbDarkening = pow(ndotv, 0.42);
    float chromoRim = pow(1.0 - ndotv, 3.2);

    // Blackbody-inspired solar palette (blinding white-gold center -> deep amber limb)
    vec3 colCore = vec3(1.0, 0.99, 0.94) * 2.2;
    vec3 colMid  = vec3(1.0, 0.78, 0.32) * 1.55;
    vec3 colEdge = vec3(0.98, 0.36, 0.05) * 1.25;
    vec3 colSpot = vec3(0.45, 0.12, 0.02);

    vec3 color = mix(colEdge, colMid, smoothstep(0.0, 0.65, limbDarkening * intensity));
    color = mix(color, colCore, smoothstep(0.55, 1.15, limbDarkening * intensity));
    color = mix(colSpot, color, mix(0.35, 1.0, sunspot));
    color += vec3(1.0, 0.45, 0.08) * chromoRim * (0.7 + 0.6 * n1);

    gl_FragColor = vec4(color, 1.0);
  }
`;

// Volumetric outer corona shell shader (billboarded radially around the photosphere)
const coronaVertexShader = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const coronaFragmentShader = /* glsl */ `
  uniform float uTime;
  varying vec2 vUv;

  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  float noise2(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }

  void main() {
    vec2 p = (vUv - 0.5) * 2.0;
    float r = length(p);
    if (r > 1.0) discard;

    float angle = atan(p.y, p.x);

    // Radial coronal streamers that breathe slowly
    float ray1 = noise2(vec2(angle * 4.5 + uTime * 0.06, r * 3.0 - uTime * 0.2));
    float ray2 = noise2(vec2(angle * 11.0 - uTime * 0.04, r * 5.0 - uTime * 0.35));
    float ray3 = noise2(vec2(angle * 22.0 + uTime * 0.02, r * 2.0));
    float streamers = 0.55 + 0.35 * ray1 + 0.25 * ray2 + 0.15 * ray3;

    // Intense blinding photosphere bloom + long exponential coronal falloff
    float coreBloom = exp(-r * 9.5) * 1.85;
    float innerCorona = exp(-r * 4.2) * 0.95 * streamers;
    float outerCorona = exp(-r * 2.35) * 0.28 * (0.6 + 0.4 * ray1);
    float edgeFade = smoothstep(1.0, 0.55, r);

    float glow = (coreBloom + innerCorona + outerCorona) * edgeFade;

    // Warm white core -> golden inner corona -> faint bluish-amber outer scattering
    vec3 col = mix(vec3(1.0, 0.58, 0.18), vec3(1.0, 0.98, 0.92), smoothstep(0.32, 0.03, r));
    col = mix(vec3(0.55, 0.72, 1.0), col, smoothstep(0.88, 0.22, r));

    gl_FragColor = vec4(col * glow, clamp(glow, 0.0, 1.0));
  }
`;

export function createSunSystem(scene) {
  const sunGroup = new THREE.Group();
  sunGroup.name = 'RealisticSunSystem';

  // Initial solar azimuth & elevation (classic dramatic waxing gibbous lunar terminator)
  let solarAzimuthDeg = 34;
  let solarElevationDeg = 13;

  const computeSunPosition = (azDeg, elDeg) => {
    const az = THREE.MathUtils.degToRad(azDeg);
    const el = THREE.MathUtils.degToRad(elDeg);
    return new THREE.Vector3(
      SUN_DISTANCE * Math.cos(el) * Math.sin(az),
      SUN_DISTANCE * Math.sin(el),
      SUN_DISTANCE * Math.cos(el) * Math.cos(az)
    );
  };

  const sunPosition = computeSunPosition(solarAzimuthDeg, solarElevationDeg);

  // 1. 3D Animated Photosphere Mesh
  const photoMat = new THREE.ShaderMaterial({
    vertexShader: photosphereVertexShader,
    fragmentShader: photosphereFragmentShader,
    uniforms: {
      uTime: { value: 0 },
    },
    depthWrite: true,
  });
  const sunMesh = new THREE.Mesh(new THREE.SphereGeometry(SUN_RADIUS, 64, 64), photoMat);
  sunGroup.add(sunMesh);

  // 2. Volumetric Solar Corona Billboard (always faces camera in update())
  const coronaMat = new THREE.ShaderMaterial({
    vertexShader: coronaVertexShader,
    fragmentShader: coronaFragmentShader,
    uniforms: {
      uTime: { value: 0 },
    },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });
  const coronaPlane = new THREE.Mesh(new THREE.PlaneGeometry(SUN_RADIUS * 17, SUN_RADIUS * 17), coronaMat);
  sunGroup.add(coronaPlane);

  // 3. Outer Soft Solar Atmosphere Halo
  const outerGlowCanvas = document.createElement('canvas');
  outerGlowCanvas.width = 256;
  outerGlowCanvas.height = 256;
  const gCtx = outerGlowCanvas.getContext('2d');
  const radGrad = gCtx.createRadialGradient(128, 128, 0, 128, 128, 128);
  radGrad.addColorStop(0.0, 'rgba(255, 250, 232, 0.55)');
  radGrad.addColorStop(0.18, 'rgba(255, 210, 130, 0.22)');
  radGrad.addColorStop(0.48, 'rgba(185, 210, 255, 0.06)');
  radGrad.addColorStop(1.0, 'rgba(120, 165, 255, 0.0)');
  gCtx.fillStyle = radGrad;
  gCtx.fillRect(0, 0, 256, 256);

  const outerGlowSprite = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: new THREE.CanvasTexture(outerGlowCanvas),
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    })
  );
  outerGlowSprite.scale.set(SUN_RADIUS * 42, SUN_RADIUS * 42, 1);
  sunGroup.add(outerGlowSprite);

  sunGroup.position.copy(sunPosition);
  scene.add(sunGroup);

  // 4. Physically-Calibrated Solar Lighting Rig
  // Harsh zero-atmosphere solar beam (5778K slightly warm white)
  const sunLight = new THREE.DirectionalLight(0xfff8ec, 4.6);
  sunLight.position.copy(sunPosition);
  scene.add(sunLight);

  // Subtle cool-blue Earthshine fill on the dark hemisphere (realistic lunar night illumination)
  const earthshineLight = new THREE.DirectionalLight(0x6d9bff, 0.16);
  earthshineLight.position.set(-8000, 1500, 8000);
  scene.add(earthshineLight);

  // Ultra-subtle ambient floor so deep craters remain legible without washing out terminator
  const ambientLight = new THREE.AmbientLight(0x9ab4d8, 0.045);
  scene.add(ambientLight);

  function setSolarAngle(azDeg, elDeg = solarElevationDeg) {
    solarAzimuthDeg = azDeg;
    solarElevationDeg = elDeg;
    const pos = computeSunPosition(solarAzimuthDeg, solarElevationDeg);
    sunGroup.position.copy(pos);
    sunLight.position.copy(pos);
  }

  function update(elapsedTime, camera) {
    photoMat.uniforms.uTime.value = elapsedTime;
    coronaMat.uniforms.uTime.value = elapsedTime;
    sunMesh.rotation.y = elapsedTime * 0.018;
    // Billboard corona directly toward camera
    coronaPlane.quaternion.copy(camera.quaternion);
  }

  function getSunWorldPosition(target = new THREE.Vector3()) {
    return target.copy(sunGroup.position);
  }

  function getSolarAzimuth() {
    return solarAzimuthDeg;
  }

  return {
    sunGroup,
    sunLight,
    earthshineLight,
    setSolarAngle,
    getSolarAzimuth,
    getSunWorldPosition,
    update,
  };
}
