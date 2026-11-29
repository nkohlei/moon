import * as THREE from 'three';

// Physically proportioned Sun as seen from the Earth–Moon system (~0.533° angular diameter)
const SUN_DISTANCE = 19500;
const SUN_RADIUS = 92; // 2 * atan(92 / 19500) ≈ 0.54°

// Subtle physical limb darkening on a blinding 5778K solar photosphere
const solarDiscVertexShader = /* glsl */ `
  varying vec3 vNormal;
  varying vec3 vViewDir;
  void main() {
    vNormal = normalize(normalMatrix * normal);
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    vViewDir = normalize(-mvPos.xyz);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const solarDiscFragmentShader = /* glsl */ `
  varying vec3 vNormal;
  varying vec3 vViewDir;
  void main() {
    float mu = clamp(dot(normalize(vNormal), normalize(vViewDir)), 0.0, 1.0);
    // Eddington limb darkening approximation for 5778K solar photosphere in vacuum
    float limb = 0.65 + 0.35 * pow(mu, 0.55);
    vec3 col = mix(vec3(1.0, 0.96, 0.89), vec3(1.0, 1.0, 0.99), limb) * 1.9;
    gl_FragColor = vec4(col, 1.0);
  }
`;

// Tight, realistic optical point-spread function (PSF) bloom around the solar disc
const psfVertexShader = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const psfFragmentShader = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vec2 p = (vUv - 0.5) * 2.0;
    float r = length(p);
    if (r > 1.0) discard;

    // Realistic logarithmic optical falloff (bright neutral core, soft veil, no cartoonish rays)
    float core = exp(-r * 16.0) * 1.35;
    float halo = exp(-r * 5.2) * 0.38;
    float veil = exp(-r * 2.4) * 0.075;
    float fade = smoothstep(1.0, 0.5, r);

    float intensity = (core + halo + veil) * fade;
    vec3 col = mix(vec3(0.95, 0.96, 1.0), vec3(1.0, 0.99, 0.96), smoothstep(0.5, 0.04, r));

    gl_FragColor = vec4(col * intensity, clamp(intensity, 0.0, 1.0));
  }
`;

export function createSunSystem(scene) {
  const sunGroup = new THREE.Group();
  sunGroup.name = 'AstronomicalSun';

  let solarAzimuthDeg = 48;
  let solarElevationDeg = 8;

  const computeSunPosition = (azDeg, elDeg) => {
    const az = THREE.MathUtils.degToRad(azDeg);
    const el = THREE.MathUtils.degToRad(elDeg);
    return new THREE.Vector3(
      SUN_DISTANCE * Math.cos(el) * Math.sin(az),
      SUN_DISTANCE * Math.sin(el),
      SUN_DISTANCE * Math.cos(el) * Math.cos(az)
    );
  };

  const initialPos = computeSunPosition(solarAzimuthDeg, solarElevationDeg);

  // 1. True-scale 5778K solar photosphere disc
  const discMesh = new THREE.Mesh(
    new THREE.SphereGeometry(SUN_RADIUS, 36, 36),
    new THREE.ShaderMaterial({
      vertexShader: solarDiscVertexShader,
      fragmentShader: solarDiscFragmentShader,
      depthWrite: true,
    })
  );
  sunGroup.add(discMesh);

  // 2. Physically restrained optical point-spread glow
  const psfPlane = new THREE.Mesh(
    new THREE.PlaneGeometry(SUN_RADIUS * 14, SUN_RADIUS * 14),
    new THREE.ShaderMaterial({
      vertexShader: psfVertexShader,
      fragmentShader: psfFragmentShader,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    })
  );
  sunGroup.add(psfPlane);

  sunGroup.position.copy(initialPos);
  scene.add(sunGroup);

  // 3. Vacuum Solar Illumination Rig
  // Harsh collimated sunlight (no atmosphere -> crisp black lunar terminator)
  const sunLight = new THREE.DirectionalLight(0xfffdf8, 3.6);
  sunLight.position.copy(initialPos);
  scene.add(sunLight);

  // Very faint cool Earthshine on the unlit lunar hemisphere (authentic low-lux bounce)
  const earthshineLight = new THREE.DirectionalLight(0x9bb2cc, 0.065);
  earthshineLight.position.set(-7200, 1450, 7400);
  scene.add(earthshineLight);

  // Minimal deep-space floor so night-side silhouettes remain subtly legible
  const ambientLight = new THREE.AmbientLight(0x8892a0, 0.018);
  scene.add(ambientLight);

  function setSolarAngle(azDeg, elDeg = solarElevationDeg) {
    solarAzimuthDeg = azDeg;
    solarElevationDeg = elDeg;
    const pos = computeSunPosition(solarAzimuthDeg, solarElevationDeg);
    sunGroup.position.copy(pos);
    sunLight.position.copy(pos);
  }

  function update(_elapsedTime, camera) {
    psfPlane.quaternion.copy(camera.quaternion);
  }

  function getSunWorldPosition(target = new THREE.Vector3()) {
    return target.copy(sunGroup.position);
  }

  return {
    sunGroup,
    sunLight,
    setSolarAngle,
    getSolarAzimuth: () => solarAzimuthDeg,
    getSunWorldPosition,
    update,
  };
}
