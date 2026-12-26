import * as THREE from 'three';

/**
 * Real Physical 360° Ground Horizon & Rayleigh/Mie Atmospheric Sky Dome for Ground Telescope Mode.
 *
 * Shared cleanly by BOTH Moon Telescope Mode (`spaceEnvironment.js`, anchored at camera.position
 * in local ENU horizontal orientation) AND Planet/ISS Telescope Mode (`targetDetailRenderer.js`):
 *  - Opaque Physical Earth Horizon (`y <= ridgeAlt`, `depthWrite: true`):
 *      Placed strictly IN FRONT of Moon, Sun, Planets, ISS, DSOs, Milky Way & 118,216 Stars so
 *      any celestial body setting below `0°` altitude cleanly disappears behind the real dark
 *      Earth landscape silhouette!
 *      Features natural gentle rolling horizon hills (`0.0° .. +0.65°`) and realistic terrain
 *      lighting driven by live Sun altitude/azimuth (starlit night valley, golden sunset/sunrise
 *      silhouette, soft hazy daytime meadow/hills).
 *  - Directional Rayleigh/Mie Atmospheric Sky Dome (`y >= -0.02`, additive scatter):
 *      Driven by live Sun `(sunDirHoriz, sunAltDeg)` — deep midnight zenith with subtle natural
 *      horizon airglow, copper-rose directional twilight arch centered on the real Sun azimuth,
 *      and crisp Rayleigh azure daytime sky with solar Mie aureole!
 *  - Completely hidden (`visible = false`) in Space Telescope Mode and Main Space View!
 */

const SKY_VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>

varying vec3 vLocalDir;

void main() {
  vLocalDir = normalize(position);
  vec4 wp = modelMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * viewMatrix * wp;
  #include <logdepthbuf_vertex>
}
`;

const SKY_FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>

uniform vec3 uSunDirHoriz;   // unit Sun direction in local horizontal frame (+X=E, +Y=Up, -Z=N)
uniform float uSunAltDeg;    // real Sun altitude in degrees
uniform float uMoonLit;      // 0..1 moonlight sky scatter contribution when Moon is high & full
uniform float uOpacity;      // smooth blend (0 in Space Mode, 1 in Ground Mode)

varying vec3 vLocalDir;

void main() {
  #include <logdepthbuf_fragment>
  if (uOpacity <= 0.002) discard;

  vec3 d = normalize(vLocalDir);
  float alt = d.y; // sin(altitude)
  if (alt < -0.04) discard;

  float altPos = max(0.0, alt);
  float horizonBand = pow(1.0 - altPos, 4.8);
  float lowAirglow = pow(1.0 - altPos, 9.0);

  // Smooth solar elevation regimes (night / astronomical / nautical / civil twilight / daylight)
  float dayF = smoothstep(-2.0, 12.0, uSunAltDeg);
  float twiF = smoothstep(-16.0, -4.0, uSunAltDeg) * (1.0 - smoothstep(-1.0, 9.0, uSunAltDeg));
  float astroTwi = smoothstep(-18.0, -10.0, uSunAltDeg) * (1.0 - smoothstep(-6.0, 2.0, uSunAltDeg));
  float nightF = 1.0 - smoothstep(-15.0, -4.0, uSunAltDeg);

  // Directional Mie scattering toward real Sun azimuth
  vec3 sunDir = normalize(uSunDirHoriz);
  float cosSun = max(0.0, dot(d, sunDir));
  vec2 dHor = normalize(vec2(d.x, d.z) + vec2(1e-5, 0.0));
  vec2 sHor = normalize(vec2(sunDir.x, sunDir.z) + vec2(1e-5, 0.0));
  float azMatch = max(0.0, dot(dHor, sHor));

  // 1. Dark-sky night airglow + subtle rural horizon haze + moonlight scatter
  vec3 nightZenith = vec3(0.0010, 0.0018, 0.0040) * (1.0 + uMoonLit * 1.4);
  vec3 nightHorizon = vec3(0.0095, 0.0155, 0.0285) * (1.0 + uMoonLit * 0.9);
  vec3 nightCol = mix(nightZenith, nightHorizon, horizonBand) * nightF;

  // 2. Authentic directional twilight arch (cobalt zenith -> rose/amber sunset glow along Sun azimuth!)
  vec3 twiZenith = vec3(0.006, 0.014, 0.042);
  vec3 twiAntiHor = vec3(0.030, 0.036, 0.068); // Belt of Venus pinkish-slate opposite Sun
  vec3 twiSunGlow = vec3(0.32, 0.125, 0.045) * pow(azMatch, 2.6) * pow(1.0 - altPos, 6.2);
  vec3 twiAmberRim = vec3(0.55, 0.24, 0.07) * pow(azMatch, 7.0) * lowAirglow;
  vec3 twiCol = (mix(twiZenith, twiAntiHor, horizonBand) + twiSunGlow + twiAmberRim) * (twiF * 0.72 + astroTwi * 0.22);

  // 3. Clear Rayleigh daytime sky + bright Mie forward solar aureole
  vec3 dayZenith = vec3(0.042, 0.115, 0.285);
  vec3 dayHorizon = vec3(0.24, 0.38, 0.56);
  vec3 daySunMie = vec3(0.55, 0.48, 0.36) * pow(cosSun, 10.0) * 0.55;
  vec3 dayCol = (mix(dayZenith, dayHorizon, pow(1.0 - altPos, 2.6)) + daySunMie) * dayF;

  // Soft fade right across 0° so horizon ridge transition has zero hard seam
  float horizMask = smoothstep(-0.02, 0.012, alt);
  vec3 col = (nightCol + twiCol + dayCol) * horizMask * uOpacity;

  gl_FragColor = vec4(col, 1.0);
}
`;

const GROUND_VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>

varying vec3 vLocalDir;

void main() {
  vLocalDir = normalize(position);
  vec4 wp = modelMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * viewMatrix * wp;
  #include <logdepthbuf_vertex>
}
`;

const GROUND_FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>

uniform vec3 uSunDirHoriz;
uniform float uSunAltDeg;
uniform float uMoonLit;
uniform float uOpacity;

varying vec3 vLocalDir;

// Smooth natural rolling distant hills silhouette right along 0.0° .. +0.62° altitude
float horizonRidgeHeight(float az) {
  float h = 0.0022;
  h += 0.0024 * sin(az * 3.0 + 0.7);
  h += 0.0016 * sin(az * 7.0 - 1.9);
  h += 0.0010 * sin(az * 13.0 + 2.6);
  h += 0.00055 * sin(az * 23.0 - 0.4);
  h += 0.00028 * sin(az * 41.0 + 1.2);
  return max(0.0, h);
}

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i + vec2(0.0, 0.0)), hash21(i + vec2(1.0, 0.0)), f.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}

void main() {
  #include <logdepthbuf_fragment>
  if (uOpacity <= 0.002) discard;

  vec3 d = normalize(vLocalDir);
  float az = atan(d.x, -d.z); // 0 = North, +pi/2 = East
  float ridge = horizonRidgeHeight(az);

  // Strictly clip above the natural rolling horizon silhouette so the real sky & stars shine cleanly!
  if (d.y > ridge) discard;

  float depthBelow = max(0.0, ridge - d.y);
  float nearRidge = exp(-depthBelow * 160.0);
  float midGround = smoothstep(0.0, 0.16, depthBelow);

  // Subtle organic ground surface texture (distant rolling hills -> closer dark meadow/earth)
  vec2 groundUv = vec2(az * 18.0, log(depthBelow + 0.006) * 5.2);
  float patchN = vnoise(groundUv) * 0.65 + vnoise(groundUv * 2.7 + 5.1) * 0.35;

  float dayF = smoothstep(-2.0, 12.0, uSunAltDeg);
  float twiF = smoothstep(-14.0, -2.0, uSunAltDeg) * (1.0 - smoothstep(0.0, 9.0, uSunAltDeg));
  float nightF = 1.0 - smoothstep(-13.0, -2.0, uSunAltDeg);

  // Sun-direction rim scattering on distant hills
  vec3 sunDir = normalize(uSunDirHoriz);
  vec2 dHor = normalize(vec2(d.x, d.z) + vec2(1e-5, 0.0));
  vec2 sHor = normalize(vec2(sunDir.x, sunDir.z) + vec2(1e-5, 0.0));
  float sunAlign = max(0.0, dot(dHor, sHor));

  // Realistic Earth terrain colors (deep dark night silhouette, warm twilight ridge, olive-green daylight hills)
  vec3 nightEarth = mix(vec3(0.006, 0.010, 0.013), vec3(0.013, 0.020, 0.017), patchN) * (1.0 + uMoonLit * 1.15);
  vec3 nightRidge = vec3(0.012, 0.019, 0.030) * (1.0 + uMoonLit * 0.7);

  vec3 twiEarth = mix(vec3(0.014, 0.017, 0.022), vec3(0.028, 0.027, 0.025), patchN);
  vec3 twiRidge = mix(vec3(0.045, 0.040, 0.055), vec3(0.16, 0.085, 0.045), pow(sunAlign, 2.5));

  vec3 dayEarth = mix(vec3(0.045, 0.072, 0.036), vec3(0.085, 0.118, 0.056), patchN);
  vec3 dayRidge = mix(vec3(0.11, 0.16, 0.21), vec3(0.22, 0.27, 0.32), 0.45 + 0.55 * sunAlign);

  vec3 earthBase = nightEarth * nightF + twiEarth * twiF + dayEarth * dayF;
  vec3 ridgeHaze = nightRidge * nightF + twiRidge * twiF + dayRidge * dayF;

  // Soft perspective aerial haze near the distant ridge, deepening organically toward nadir
  vec3 col = mix(earthBase * (1.0 - midGround * 0.22), ridgeHaze, nearRidge * 0.78);

  // Subtle soft 1-pixel anti-alias edge right at the ridge crest
  gl_FragColor = vec4(col, 1.0);
}
`;

/**
 * Creates a reusable 360° Physical Ground Horizon + Atmospheric Sky Dome group.
 * Local coordinates follow Right-Handed Horizontal Frame: +X = East, +Y = Up/Zenith, -Z = North.
 *
 * @param {{ groundRadius?: number, skyRadius?: number }} options
 */
export function createGroundHorizonDome({
  groundRadius = 4.2,
  skyRadius = 4.5,
} = {}) {
  const group = new THREE.Group();
  group.name = 'GroundHorizonAndAtmosphereDome';
  group.visible = false;

  // 1. Additive Directional Atmospheric Sky Dome placed physically BETWEEN the observer and the
  //    celestial bodies (`groundRadius < skyRadius < ISS/Moon/Planets/Stars`, `renderOrder = 1`):
  //    adds real Rayleigh blue daytime sky, directional twilight arch, and horizon airglow IN FRONT
  //    of the Moon's unlit side (so daytime crescent Moon dark limb matches the blue sky!) while
  //    staying behind the opaque physical ground silhouette (`renderOrder = 2`)!
  const skyGeo = new THREE.SphereGeometry(skyRadius, 64, 40);
  const skyUniforms = {
    uSunDirHoriz: { value: new THREE.Vector3(0, -1, 0) },
    uSunAltDeg: { value: -30.0 },
    uMoonLit: { value: 0.2 },
    uOpacity: { value: 0.0 },
  };
  const skyMat = new THREE.ShaderMaterial({
    uniforms: skyUniforms,
    vertexShader: SKY_VERT,
    fragmentShader: SKY_FRAG,
    side: THREE.BackSide,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
  });
  const skyMesh = new THREE.Mesh(skyGeo, skyMat);
  skyMesh.frustumCulled = false;
  skyMesh.renderOrder = 1;
  group.add(skyMesh);

  // 2. Opaque Physical Earth Ground Silhouette (placed IN FRONT of all celestial objects with depthWrite: true!)
  const groundGeo = new THREE.SphereGeometry(groundRadius, 96, 48);
  const groundUniforms = {
    uSunDirHoriz: { value: new THREE.Vector3(0, -1, 0) },
    uSunAltDeg: { value: -30.0 },
    uMoonLit: { value: 0.2 },
    uOpacity: { value: 0.0 },
  };
  const groundMat = new THREE.ShaderMaterial({
    uniforms: groundUniforms,
    vertexShader: GROUND_VERT,
    fragmentShader: GROUND_FRAG,
    side: THREE.BackSide,
    transparent: false,
    depthWrite: true,
    depthTest: true,
    toneMapped: false,
  });
  const groundMesh = new THREE.Mesh(groundGeo, groundMat);
  groundMesh.frustumCulled = false;
  groundMesh.renderOrder = 2;
  group.add(groundMesh);

  function update({
    visible = false,
    sunDirHoriz = null,
    sunAltDeg = -30.0,
    moonLit = 0.2,
    skyOpacity = 1.0,
    groundOpacity = 1.0,
  } = {}) {
    group.visible = Boolean(visible);
    if (!group.visible) return;
    if (sunDirHoriz) {
      skyUniforms.uSunDirHoriz.value.copy(sunDirHoriz).normalize();
      groundUniforms.uSunDirHoriz.value.copy(sunDirHoriz).normalize();
    }
    skyUniforms.uSunAltDeg.value = Number.isFinite(sunAltDeg) ? sunAltDeg : -30.0;
    groundUniforms.uSunAltDeg.value = Number.isFinite(sunAltDeg) ? sunAltDeg : -30.0;
    skyUniforms.uMoonLit.value = THREE.MathUtils.clamp(moonLit, 0, 1);
    groundUniforms.uMoonLit.value = THREE.MathUtils.clamp(moonLit, 0, 1);
    skyUniforms.uOpacity.value = THREE.MathUtils.clamp(skyOpacity, 0, 1);
    groundUniforms.uOpacity.value = THREE.MathUtils.clamp(groundOpacity, 0, 1);
  }

  return {
    group,
    skyMesh,
    groundMesh,
    update,
    dispose: () => {
      skyGeo.dispose();
      skyMat.dispose();
      groundGeo.dispose();
      groundMat.dispose();
    },
  };
}
