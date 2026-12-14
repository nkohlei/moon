import * as THREE from 'three';
import * as Astronomy from 'astronomy-engine';

/**
 * Camera-Relative Anti-Jitter 3D Observatory Renderer for Solar System Planets & ISS.
 *
 * Eliminates float32 precision jitter and z-fighting even at 400x magnification by placing
 * the active target at a fixed camera-relative safe distance (`D_SAFE = 10.0`) inside an
 * observer-centered Horizontal ENU coordinate frame (+X=East, +Y=Up/Zenith, +Z=North),
 * scaling the physical 3D object to its EXACT real-time angular diameter (`R = D_SAFE * tan(θ/2)`).
 *
 * Visual Fidelity Highlights:
 *  - Mercury: Cratered airless silicate regolith with Lommel-Seeliger phase terminator.
 *  - Venus: High-albedo sulfuric cloud deck with UV chevron streaks & thick atmosphere limb glow.
 *  - Mars: Rusty iron-oxide surface markings, North/South polar ice caps & thin Fresnel rim.
 *  - Jupiter: Oblate spheroid (0.0649), turbulent zonal cloud bands, Great Red Spot, AND 4 real-time
 *             Galilean Moons (Io, Europa, Ganymede, Callisto) from `Astronomy.JupiterMoons()`.
 *  - Saturn: Oblate spheroid (0.098), real-time J2000 pole tilt, translucent C/B/Cassini/A/Encke rings
 *            with bidirectional analytical shadows (rings cast shadow onto globe & globe casts shadow onto rings!).
 *  - Uranus & Neptune: Authentic methane palette, subtle banding, & Uranus's 97.8° tilted epsilon ring.
 *  - ISS: Detailed multi-part 3D engineering model (109m truss, 8 golden photovoltaic solar wings with
 *         specular glints, radiators, pressurized modules, Cupola, Crew Dragon) oriented in real-time
 *         LVLH orbital attitude with live Sunlit / Penumbra / Earth-Eclipse lighting!
 */

const D_SAFE = 10.0;

// Shared GLSL 3D Simplex-like Value Noise for procedural planetary surfaces & atmospheric bands
const NOISE_GLSL = /* glsl */ `
float hash31(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.yzx + 33.33);
  return fract((p.x + p.y) * p.z);
}

float noise3(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(
      mix(hash31(i + vec3(0, 0, 0)), hash31(i + vec3(1, 0, 0)), f.x),
      mix(hash31(i + vec3(0, 1, 0)), hash31(i + vec3(1, 1, 0)), f.x),
      f.y
    ),
    mix(
      mix(hash31(i + vec3(0, 0, 1)), hash31(i + vec3(1, 0, 1)), f.x),
      mix(hash31(i + vec3(0, 1, 1)), hash31(i + vec3(1, 1, 1)), f.x),
      f.y
    ),
    f.z
  );
}

float fbm3(vec3 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 5; i++) {
    v += a * noise3(p);
    p = p * 2.04 + vec3(13.7, 7.3, 19.1);
    a *= 0.5;
  }
  return v;
}

// Fast 3D Worley cell distance for Mercury crater basins
float worley3(vec3 p) {
  vec3 n = floor(p);
  vec3 f = fract(p);
  float minD = 1.0;
  for (int z = -1; z <= 1; z++) {
    for (int y = -1; y <= 1; y++) {
      for (int x = -1; x <= 1; x++) {
        vec3 g = vec3(float(x), float(y), float(z));
        vec3 o = vec3(
          hash31(n + g),
          hash31(n + g + vec3(17.1, 3.7, 9.2)),
          hash31(n + g + vec3(5.3, 29.4, 11.8))
        );
        vec3 r = g + o - f;
        minD = min(minD, dot(r, r));
      }
    }
  }
  return sqrt(minD);
}
`;

const PLANET_VERT = /* glsl */ `
varying vec3 vLocalPos;
varying vec3 vLocalNorm;
varying vec3 vWorldPos;
varying vec3 vWorldNorm;

void main() {
  vLocalPos = position;
  vLocalNorm = normalize(normal);
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  vWorldNorm = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const PLANET_FRAG = /* glsl */ `
#include <common>
${NOISE_GLSL}

uniform int uPlanetType;     // 1=Mercury, 2=Venus, 3=Mars, 4=Jupiter, 5=Saturn, 6=Uranus, 7=Neptune
uniform vec3 uSunDirWorld;
uniform vec3 uSunDirLocal;
uniform float uOblateness;
uniform float uTime;

varying vec3 vLocalPos;
varying vec3 vLocalNorm;
varying vec3 vWorldPos;
varying vec3 vWorldNorm;

// Analytical Saturn Ring Opacity profile (r in equatorial planet radii: 1.23 .. 2.32)
float saturnRingDensity(float r) {
  if (r < 1.23 || r > 2.32) return 0.0;
  float cRing = smoothstep(1.23, 1.30, r) * (1.0 - smoothstep(1.49, 1.53, r)) * 0.24;
  float bRing = smoothstep(1.52, 1.56, r) * (1.0 - smoothstep(1.93, 1.96, r)) * (0.86 + 0.12 * sin(r * 95.0));
  // Cassini Division (1.955 .. 2.025)
  float aRing = smoothstep(2.02, 2.045, r) * (1.0 - smoothstep(2.29, 2.32, r)) * (0.62 + 0.08 * sin(r * 130.0));
  // Encke Gap (~2.215)
  float encke = 1.0 - smoothstep(0.0, 0.012, abs(r - 2.215)) * 0.78;
  return clamp(cRing + bRing + aRing * encke, 0.0, 0.95);
}

void main() {
  vec3 N = normalize(vWorldNorm);
  vec3 V = normalize(cameraPosition - vWorldPos);
  vec3 L = normalize(uSunDirWorld);
  vec3 pObj = normalize(vLocalPos);

  float ndl = dot(N, L);
  float ndv = max(dot(N, V), 0.001);
  float fresnel = pow(1.0 - ndv, 3.2);
  float lat = asin(clamp(pObj.y, -1.0, 1.0));
  float lon = atan(pObj.z, pObj.x);

  vec3 albedo = vec3(0.5);
  vec3 rimCol = vec3(0.0);
  float rimAmt = 0.0;
  float shade = 0.0;

  if (uPlanetType == 1) {
    // --- MERCURY (Heavily Cratered Silicate Regolith, Lommel-Seeliger Airless Phase) ---
    float macro = fbm3(pObj * 3.8);
    float fine = fbm3(pObj * 14.0);
    float c1 = worley3(pObj * 6.5);
    float c2 = worley3(pObj * 16.0);
    float basin = smoothstep(0.18, 0.42, c1) * 0.75 + smoothstep(0.14, 0.36, c2) * 0.25;
    float rays = pow(max(0.0, 1.0 - c1 * 2.1), 4.0) * 0.35;
    albedo = mix(vec3(0.36, 0.34, 0.32), vec3(0.62, 0.59, 0.56), macro * 0.55 + fine * 0.45);
    albedo *= (0.76 + 0.30 * basin);
    albedo += vec3(rays * 0.45);
    // Airless porous regolith photometry (crisp terminator like the Moon!)
    float ls = max(0.0, ndl) / (max(0.0, ndl) + ndv * 0.65 + 0.001);
    shade = mix(max(0.0, ndl), ls * 1.42, 0.72) * smoothstep(-0.02, 0.06, ndl);
  } else if (uPlanetType == 2) {
    // --- VENUS (Blazing High-Albedo Sulfuric Cloud Deck + Thick Atmospheric Phase) ---
    float yAbs = abs(pObj.y);
    float chevron = sin((lon + yAbs * yAbs * 3.2) * 2.0 + fbm3(pObj * 3.0) * 2.2);
    float swirls = fbm3(vec3(pObj.x * 2.2, pObj.y * 5.0, pObj.z * 2.2));
    albedo = mix(vec3(0.95, 0.90, 0.78), vec3(1.04, 1.00, 0.91), swirls * 0.65 + chevron * 0.12 + 0.22);
    // Soft thick Mie cloud scattering across terminator (classic glowing crescent Venus!)
    float softNdl = smoothstep(-0.14, 0.95, ndl);
    float limbDark = pow(ndv, 0.26);
    shade = softNdl * limbDark * 1.38;
    rimCol = vec3(1.0, 0.96, 0.85);
    rimAmt = fresnel * smoothstep(-0.22, 0.35, ndl) * 0.52;
  } else if (uPlanetType == 3) {
    // --- MARS (Rusty Iron-Oxide Continents, Dark Basalt Maria, Polar Ice Caps & Thin Rim) ---
    float cont = fbm3(pObj * 2.6 + vec3(2.1, 0.4, -1.3));
    float detail = fbm3(pObj * 9.5);
    float darkMaria = smoothstep(0.46, 0.68, cont + (detail - 0.5) * 0.26);
    vec3 ochre = vec3(0.84, 0.46, 0.25);
    vec3 brightDust = vec3(0.92, 0.58, 0.36);
    vec3 basalt = vec3(0.42, 0.24, 0.16);
    albedo = mix(ochre, brightDust, smoothstep(0.32, 0.72, detail));
    albedo = mix(albedo, basalt, darkMaria * 0.68 * (1.0 - smoothstep(0.62, 0.88, abs(pObj.y))));

    // Authentic North & South CO2/Water Polar Ice Caps!
    float polarNoise = (detail - 0.5) * 0.09;
    float northCap = smoothstep(0.84, 0.91, pObj.y + polarNoise);
    float southCap = smoothstep(0.87, 0.94, -pObj.y + polarNoise);
    float iceMask = max(northCap, southCap);
    albedo = mix(albedo, vec3(0.96, 0.95, 0.93), iceMask);

    float limbDark = pow(ndv, 0.28);
    shade = smoothstep(-0.04, 0.92, ndl) * limbDark * 1.15;
    // Thin dusty salmon-blue Martian atmospheric limb scatter
    rimCol = mix(vec3(0.94, 0.64, 0.48), vec3(0.68, 0.80, 0.96), 0.35);
    rimAmt = fresnel * smoothstep(-0.06, 0.40, ndl) * 0.44;
  } else if (uPlanetType == 4) {
    // --- JUPITER (Rich Turbulent Zonal Cloud Belts + Great Red Spot) ---
    float turb = (fbm3(vec3(pObj.x * 4.5, pObj.y * 14.0, pObj.z * 4.5)) - 0.5) * 0.085;
    float fineTurb = (fbm3(vec3(pObj.x * 11.0, pObj.y * 28.0, pObj.z * 11.0)) - 0.5) * 0.032;
    float yBand = pObj.y + turb + fineTurb;

    vec3 creamZone = vec3(0.92, 0.87, 0.78);
    vec3 ochreBelt = vec3(0.70, 0.47, 0.32);
    vec3 rustBelt = vec3(0.60, 0.36, 0.24);
    vec3 polarSlate = vec3(0.56, 0.53, 0.48);

    // Classic Jovian zonal architecture: EZ, NEB, SEB, NTB, STB, polar hoods
    float neb = exp(-pow((yBand - 0.21) / 0.095, 2.0));
    float seb = exp(-pow((yBand + 0.24) / 0.105, 2.0));
    float ntb = exp(-pow((yBand - 0.48) / 0.065, 2.0));
    float stb = exp(-pow((yBand + 0.49) / 0.062, 2.0));
    float fineStripes = 0.5 + 0.5 * sin(yBand * 44.0 + turb * 18.0);

    albedo = mix(creamZone, vec3(0.84, 0.76, 0.64), fineStripes * 0.34);
    albedo = mix(albedo, ochreBelt, clamp(ntb * 0.68 + stb * 0.62, 0.0, 1.0));
    albedo = mix(albedo, rustBelt, clamp(neb * 0.85 + seb * 0.78, 0.0, 1.0));
    albedo = mix(albedo, polarSlate, smoothstep(0.64, 0.94, abs(yBand)) * 0.78);

    // Great Red Spot (centered around ~22°S, oval storm vortex with pale collar)
    float dLon = atan(sin(lon - 0.55), cos(lon - 0.55));
    float dLat = (lat + 0.37);
    float grsR = length(vec2(dLon / 0.26, dLat / 0.125));
    float grsCollar = smoothstep(1.38, 1.02, grsR) * smoothstep(0.75, 1.02, grsR);
    float grsCore = smoothstep(1.04, 0.25, grsR);
    float grsSwirl = 0.5 + 0.5 * sin(grsR * 12.0 + atan(dLat, dLon) * 2.0);
    albedo = mix(albedo, creamZone * 1.04, grsCollar * 0.55);
    albedo = mix(albedo, mix(vec3(0.80, 0.34, 0.20), vec3(0.64, 0.22, 0.14), grsSwirl), grsCore * 0.88);

    float limbDark = pow(ndv, 0.42);
    shade = smoothstep(-0.03, 0.95, ndl) * limbDark * 1.18;
    rimCol = vec3(0.92, 0.86, 0.76);
    rimAmt = fresnel * smoothstep(-0.02, 0.45, ndl) * 0.12;
  } else if (uPlanetType == 5) {
    // --- SATURN (Creamy Butterscotch Zonal Bands + Analytical Real-Time Ring Shadow!) ---
    float turb = (fbm3(vec3(pObj.x * 3.0, pObj.y * 12.0, pObj.z * 3.0)) - 0.5) * 0.04;
    float yB = pObj.y + turb;
    vec3 paleGold = vec3(0.92, 0.84, 0.66);
    vec3 warmTan = vec3(0.78, 0.67, 0.49);
    vec3 northHex = vec3(0.56, 0.58, 0.54);

    float bands = 0.5 + 0.5 * sin(yB * 26.0);
    float eqBright = exp(-pow(yB / 0.18, 2.0));
    albedo = mix(warmTan, paleGold, bands * 0.55 + eqBright * 0.42);
    albedo = mix(albedo, northHex, smoothstep(0.72, 0.96, abs(yB)) * 0.65);

    // Analytical Ray-Plane Shadow from Saturn's Rings onto Saturn's Cloud Tops!
    // In local unscaled sphere space, oblate planet point is (vLocalPos.x, vLocalPos.y * (1-obl), vLocalPos.z),
    // and ring plane is y = 0. Intersect ray P + t * uSunDirLocal with y = 0!
    float ringShadow = 1.0;
    vec3 sLoc = normalize(uSunDirLocal);
    if (abs(sLoc.y) > 0.002) {
      float yScaled = vLocalPos.y * (1.0 - uOblateness);
      float tHit = -yScaled / sLoc.y;
      if (tHit > 0.0) {
        vec2 hitXZ = vLocalPos.xz + sLoc.xz * tHit;
        float rRing = length(hitXZ);
        float dens = saturnRingDensity(rRing);
        ringShadow = 1.0 - dens * 0.88;
      }
    }

    float limbDark = pow(ndv, 0.44);
    shade = smoothstep(-0.03, 0.95, ndl) * limbDark * ringShadow * 1.15;
  } else if (uPlanetType == 6) {
    // --- URANUS (Pale Cyan-Aquamarine Methane Atmosphere + Subtle Polar Brightening) ---
    float subtle = fbm3(pObj * 3.0) * 0.06;
    float poleHood = smoothstep(0.35, 0.95, abs(pObj.y));
    albedo = mix(vec3(0.62, 0.86, 0.90), vec3(0.78, 0.94, 0.96), poleHood * 0.45 + subtle);
    float limbDark = pow(ndv, 0.48);
    shade = smoothstep(-0.05, 0.92, ndl) * limbDark * 1.08;
    rimCol = vec3(0.72, 0.94, 0.98);
    rimAmt = fresnel * smoothstep(-0.05, 0.4, ndl) * 0.22;
  } else {
    // --- NEPTUNE (Deep Azure-Cobalt Methane Globe + Bright Cirrus Streaks) ---
    float n1 = fbm3(vec3(pObj.x * 3.5, pObj.y * 12.0, pObj.z * 3.5));
    float streaks = smoothstep(0.68, 0.86, fbm3(vec3(pObj.x * 5.0, pObj.y * 22.0, pObj.z * 5.0))) * (1.0 - abs(pObj.y) * 0.7);
    albedo = mix(vec3(0.18, 0.34, 0.78), vec3(0.28, 0.50, 0.92), n1);
    albedo = mix(albedo, vec3(0.76, 0.86, 0.99), streaks * 0.45);
    float limbDark = pow(ndv, 0.46);
    shade = smoothstep(-0.05, 0.92, ndl) * limbDark * 1.12;
    rimCol = vec3(0.42, 0.68, 1.0);
    rimAmt = fresnel * smoothstep(-0.05, 0.4, ndl) * 0.28;
  }

  vec3 col = albedo * shade + rimCol * rimAmt;
  // Tiny ambient floor prevents harsh pitch-black clipping on gas giants while keeping crescent Mercury/Venus dark!
  float nightFloor = uPlanetType <= 2 ? 0.002 : 0.012;
  col += albedo * nightFloor * smoothstep(-0.35, 0.25, ndl);

  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const SATURN_RING_VERT = /* glsl */ `
varying vec3 vLocalPos;
void main() {
  vLocalPos = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const SATURN_RING_FRAG = /* glsl */ `
#include <common>

uniform vec3 uSunDirLocal;
uniform float uOblateness;
uniform float uUranusRing;

varying vec3 vLocalPos;

void main() {
  float r = length(vLocalPos.xz);

  if (uUranusRing > 0.5) {
    // Whisper-thin translucent Uranus epsilon ring
    float band = smoothstep(1.62, 1.66, r) * (1.0 - smoothstep(1.74, 1.78, r));
    float inner = smoothstep(1.42, 1.44, r) * (1.0 - smoothstep(1.48, 1.50, r)) * 0.45;
    float alpha = (band * 0.32 + inner * 0.20);
    if (alpha < 0.01) discard;
    gl_FragColor = vec4(vec3(0.64, 0.80, 0.86), alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    return;
  }

  if (r < 1.23 || r > 2.32) discard;

  // Fine multi-ringlet optical structure (C ring, B ring, Cassini Division, A ring, Encke Gap)
  float ripple = 0.5 + 0.5 * sin(r * 165.0) * 0.6 + 0.4 * sin(r * 340.0);
  float cMask = smoothstep(1.23, 1.29, r) * (1.0 - smoothstep(1.49, 1.525, r));
  float bMask = smoothstep(1.52, 1.555, r) * (1.0 - smoothstep(1.93, 1.958, r));
  float aMask = smoothstep(2.022, 2.045, r) * (1.0 - smoothstep(2.295, 2.32, r));
  float enckeCut = 1.0 - (1.0 - smoothstep(0.0, 0.011, abs(r - 2.215))) * 0.85;

  float alpha = clamp(cMask * (0.20 + 0.08 * ripple) + bMask * (0.84 + 0.12 * ripple) + aMask * enckeCut * (0.58 + 0.10 * ripple), 0.0, 0.94);
  if (alpha < 0.015) discard;

  vec3 cCol = vec3(0.54, 0.50, 0.45);
  vec3 bCol = mix(vec3(0.86, 0.78, 0.62), vec3(0.98, 0.93, 0.82), ripple * 0.65);
  vec3 aCol = mix(vec3(0.78, 0.73, 0.64), vec3(0.88, 0.83, 0.74), ripple * 0.55);
  vec3 col = (cCol * cMask + bCol * bMask + aCol * aMask) / max(0.001, cMask + bMask + aMask);

  // Analytical Oblate Planetary Shadow cast by Saturn's Globe across the back of the Rings!
  vec3 sLoc = normalize(uSunDirLocal);
  float invFlattening = 1.0 / max(0.5, 1.0 - uOblateness);
  vec3 P = vec3(vLocalPos.x, 0.0, vLocalPos.z);
  vec3 D = normalize(vec3(sLoc.x, sLoc.y * invFlattening, sLoc.z));
  float b = dot(P, D);
  float c = dot(P, P) - 1.0;
  float disc = b * b - c;
  float planetShadow = 1.0;
  if (b < 0.0 && disc > 0.0) {
    // Soft penumbra edge on Saturn's globe shadow
    float edgePen = smoothstep(0.0, 0.065, disc);
    planetShadow = mix(1.0, 0.05, edgePen);
  }

  col *= planetShadow * 1.12;
  gl_FragColor = vec4(col, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/**
 * Builds a high-detail procedural photovoltaic cell-grid texture for ISS golden-copper solar wings.
 */
function createSolarArrayTexture() {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 512;
  const ctx = c.getContext('2d');

  ctx.fillStyle = '#5e3c1b';
  ctx.fillRect(0, 0, 256, 512);

  // Draw crisp solar cell sub-panels & metallic gold busbars
  const cols = 8;
  const rows = 24;
  const cw = 256 / cols;
  const rh = 512 / rows;
  for (let r = 0; r < rows; r++) {
    for (let col = 0; col < cols; col++) {
      const shade = 0.88 + (((r * 13 + col * 7) % 5) * 0.05);
      ctx.fillStyle = `rgb(${Math.round(148 * shade)}, ${Math.round(98 * shade)}, ${Math.round(44 * shade)})`;
      ctx.fillRect(col * cw + 2, r * rh + 1.5, cw - 4, rh - 3);
    }
  }
  // Center mast seam
  ctx.fillStyle = '#b9a88e';
  ctx.fillRect(124, 0, 8, 512);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

/**
 * Constructs a detailed, meter-proportioned 3D International Space Station (ISS) engineering model.
 * Normalized so total truss/solar-array span along X is `[-1.0, +1.0]` (= 109 meters -> radius 1.0).
 * Local LVLH Convention:
 *   +Z = Orbital velocity vector (Forward: Harmony / Crew Dragon)
 *   -Y = Nadir (toward Earth: Cupola)
 *   +X = Starboard truss (S0..S6)
 */
function buildDetailedISSModel() {
  const root = new THREE.Group();
  root.name = 'ISS_Model';

  const solarTex = createSolarArrayTexture();

  const matTruss = new THREE.MeshStandardMaterial({
    color: 0xc2c6ce,
    metalness: 0.72,
    roughness: 0.34,
  });
  const matModuleWhite = new THREE.MeshStandardMaterial({
    color: 0xe9ecf2,
    metalness: 0.25,
    roughness: 0.38,
  });
  const matModuleGold = new THREE.MeshStandardMaterial({
    color: 0xd4b679,
    metalness: 0.65,
    roughness: 0.28,
  });
  const matRadiator = new THREE.MeshStandardMaterial({
    color: 0xf4f6fa,
    metalness: 0.15,
    roughness: 0.28,
    side: THREE.DoubleSide,
  });
  const matSolar = new THREE.MeshStandardMaterial({
    map: solarTex,
    color: 0xffd596,
    metalness: 0.78,
    roughness: 0.18,
    side: THREE.DoubleSide,
  });
  const matDark = new THREE.MeshStandardMaterial({
    color: 0x3b4048,
    metalness: 0.6,
    roughness: 0.45,
  });

  // 1. Main Integrated Truss Spine (109m -> 1.84 units core beam + solar mast tips)
  const trussMain = new THREE.Mesh(new THREE.BoxGeometry(1.74, 0.055, 0.055), matTruss);
  root.add(trussMain);

  // SARJ rotary joint rings & truss segment ribs
  for (const xPos of [-0.62, -0.34, 0.0, 0.34, 0.62]) {
    const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.044, 0.044, 0.05, 16), matDark);
    collar.rotation.z = Math.PI * 0.5;
    collar.position.x = xPos;
    root.add(collar);
  }

  // 2. 8 Giant Golden Solar Array Wings (4 Port: P4/P6, 4 Starboard: S4/S6)
  // Each wing ~35m long (0.64 units) x 11.6m wide (0.21 units)
  const wingGeo = new THREE.BoxGeometry(0.18, 0.008, 0.64);
  const mastGeo = new THREE.BoxGeometry(0.018, 0.018, 1.38);
  const solarXs = [-0.88, -0.68, 0.68, 0.88];
  const solarTilt = THREE.MathUtils.degToRad(24);

  for (const sx of solarXs) {
    const pairGroup = new THREE.Group();
    pairGroup.position.set(sx, 0, 0);
    pairGroup.rotation.x = solarTilt;

    const mast = new THREE.Mesh(mastGeo, matTruss);
    pairGroup.add(mast);

    const wingFwd = new THREE.Mesh(wingGeo, matSolar);
    wingFwd.position.set(0, 0, 0.38);
    pairGroup.add(wingFwd);

    const wingAft = new THREE.Mesh(wingGeo, matSolar);
    wingAft.position.set(0, 0, -0.38);
    pairGroup.add(wingAft);

    root.add(pairGroup);
  }

  // 3. Thermal Control Radiators (Port & Starboard P1/S1 bright white radiator banks)
  const radGeo = new THREE.BoxGeometry(0.065, 0.008, 0.42);
  for (const rx of [-0.26, -0.18, 0.18, 0.26]) {
    const rad = new THREE.Mesh(radGeo, matRadiator);
    rad.position.set(rx, 0.02, -0.25);
    rad.rotation.x = THREE.MathUtils.degToRad(14);
    root.add(rad);
  }

  // 4. Pressurized Habitation & Laboratory Spine (along Z: Aft Zvezda -> Fwd Harmony/Dragon)
  const addCylinderMod = (radius, length, zCenter, mat = matModuleWhite, xOff = 0, yOff = -0.05) => {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, length, 20), mat);
    m.rotation.x = Math.PI * 0.5;
    m.position.set(xOff, yOff, zCenter);
    root.add(m);
    return m;
  };

  // Russian Segment (Aft: -Z)
  addCylinderMod(0.044, 0.24, -0.44, matModuleWhite); // Zvezda Service Module
  addCylinderMod(0.046, 0.22, -0.22, matModuleGold);  // Zarya FGB
  // Small Russian Zvezda solar panels
  const ruSolar = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.006, 0.065), matSolar);
  ruSolar.position.set(0, -0.04, -0.44);
  root.add(ruSolar);

  // USOS Core Modules (Unity -> Destiny -> Harmony)
  addCylinderMod(0.052, 0.12, -0.06, matModuleWhite); // Unity Node 1
  addCylinderMod(0.050, 0.18, 0.09, matModuleWhite);  // US Destiny Lab
  addCylinderMod(0.052, 0.14, 0.25, matModuleWhite);  // Harmony Node 2

  // Cross Laboratories: European Columbus (+X) & Japanese Kibo (-X)
  const columbus = new THREE.Mesh(new THREE.CylinderGeometry(0.048, 0.048, 0.18, 18), matModuleWhite);
  columbus.rotation.z = Math.PI * 0.5;
  columbus.position.set(0.14, -0.05, 0.25);
  root.add(columbus);

  const kibo = new THREE.Mesh(new THREE.CylinderGeometry(0.050, 0.050, 0.24, 18), matModuleWhite);
  kibo.rotation.z = Math.PI * 0.5;
  kibo.position.set(-0.17, -0.05, 0.25);
  root.add(kibo);

  // Nadir-facing Tranquility + Cupola Observatory Dome (-Y)
  const cupola = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.036, 0.05, 12), matDark);
  cupola.position.set(0, -0.11, -0.05);
  root.add(cupola);

  // Docked Crew Dragon Spacecraft at Forward Harmony IDA (+Z)
  const dragonCone = new THREE.Mesh(new THREE.ConeGeometry(0.036, 0.09, 16), matModuleWhite);
  dragonCone.rotation.x = Math.PI * 0.5;
  dragonCone.position.set(0, -0.05, 0.39);
  root.add(dragonCone);
  const dragonTrunk = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.036, 0.07, 16), matDark);
  dragonTrunk.rotation.x = Math.PI * 0.5;
  dragonTrunk.position.set(0, -0.05, 0.46);
  root.add(dragonTrunk);

  return root;
}

/**
 * Builds a realistic magnitude-tiered J2000 celestial starfield dome in the target scene
 * (rotates live with Earth's sidereal orientation so planets & ISS drift across genuine stars!).
 */
function buildCelestialStarDome() {
  const count = 4200;
  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);

  // Deterministic LCG seeded star distribution across full celestial sphere
  let seed = 133742;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  const R = 120.0;
  const palette = [
    [0.78, 0.86, 1.00], // B/A blue-white
    [0.95, 0.96, 1.00], // F white
    [1.00, 0.94, 0.82], // G yellow-white
    [1.00, 0.80, 0.62], // K orange
  ];

  for (let i = 0; i < count; i++) {
    const u = rand() * 2 - 1;
    const phi = rand() * Math.PI * 2;
    const s = Math.sqrt(Math.max(0, 1 - u * u));
    positions[i * 3 + 0] = R * s * Math.cos(phi);
    positions[i * 3 + 1] = R * s * Math.sin(phi);
    positions[i * 3 + 2] = R * u;

    // Power-law stellar magnitude brightness distribution
    const magT = Math.pow(rand(), 3.6);
    const bright = 0.14 + magT * 0.86;
    const c = palette[Math.floor(rand() * palette.length)];
    colors[i * 3 + 0] = c[0] * bright;
    colors[i * 3 + 1] = c[1] * bright;
    colors[i * 3 + 2] = c[2] * bright;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));

  const mat = new THREE.PointsMaterial({
    size: 1.55,
    sizeAttenuation: false,
    vertexColors: true,
    transparent: true,
    opacity: 0.82,
    depthWrite: false,
  });

  const pts = new THREE.Points(geo, mat);
  pts.frustumCulled = false;
  return { pts, mat };
}

export function createTargetDetailRenderer() {
  const targetScene = new THREE.Scene();
  const targetCamera = new THREE.PerspectiveCamera(1.0, window.innerWidth / Math.max(1, window.innerHeight), 0.1, 250);
  targetCamera.position.set(0, 0, 0);

  // Celestial star dome (oriented live via EQJ -> ENU rotation matrix!)
  const { pts: starDome, mat: starMat } = buildCelestialStarDome();
  targetScene.add(starDome);

  // Lighting specifically for 3D ISS model & Galilean Moons
  const issSunLight = new THREE.DirectionalLight(0xffffff, 3.6);
  targetScene.add(issSunLight);
  const issEarthshineLight = new THREE.HemisphereLight(0x4b74b8, 0x1a2638, 0.25);
  targetScene.add(issEarthshineLight);

  // --- PLANET GLOBE & RINGS ---
  const planetGroup = new THREE.Group();
  targetScene.add(planetGroup);

  const sphereGeo = new THREE.SphereGeometry(1.0, 96, 72);
  const planetUniforms = {
    uPlanetType: { value: 4 },
    uSunDirWorld: { value: new THREE.Vector3(1, 0, 0) },
    uSunDirLocal: { value: new THREE.Vector3(1, 0, 0) },
    uOblateness: { value: 0.0 },
    uTime: { value: 0.0 },
  };
  const planetMat = new THREE.ShaderMaterial({
    uniforms: planetUniforms,
    vertexShader: PLANET_VERT,
    fragmentShader: PLANET_FRAG,
    toneMapped: true,
  });
  const planetMesh = new THREE.Mesh(sphereGeo, planetMat);
  planetGroup.add(planetMesh);

  // Ring disc in XZ equatorial plane (inner 1.22 -> outer 2.34)
  const ringGeo = new THREE.RingGeometry(1.22, 2.34, 180, 4);
  ringGeo.rotateX(-Math.PI * 0.5);
  const ringUniforms = {
    uSunDirLocal: { value: new THREE.Vector3(1, 0, 0) },
    uOblateness: { value: 0.098 },
    uUranusRing: { value: 0.0 },
  };
  const ringMat = new THREE.ShaderMaterial({
    uniforms: ringUniforms,
    vertexShader: SATURN_RING_VERT,
    fragmentShader: SATURN_RING_FRAG,
    transparent: true,
    side: THREE.DoubleSide,
    depthWrite: false,
    toneMapped: true,
  });
  const ringMesh = new THREE.Mesh(ringGeo, ringMat);
  ringMesh.visible = false;
  planetGroup.add(ringMesh);

  // --- JUPITER'S 4 GALILEAN MOONS (Io, Europa, Ganymede, Callisto) ---
  const galileanGroup = new THREE.Group();
  galileanGroup.visible = false;
  targetScene.add(galileanGroup);

  const moonGeoSmall = new THREE.SphereGeometry(1.0, 24, 18);
  const galileanMeshes = [];
  for (let i = 0; i < 4; i++) {
    const mMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.85,
      metalness: 0.02,
      emissive: 0x000000,
    });
    const m = new THREE.Mesh(moonGeoSmall, mMat);
    galileanGroup.add(m);
    galileanMeshes.push(m);
  }

  // --- DETAILED 3D INTERNATIONAL SPACE STATION (ISS) ---
  const issGroup = buildDetailedISSModel();
  issGroup.visible = false;
  targetScene.add(issGroup);

  // Scratch vectors/quaternions (zero per-frame GC allocation!)
  const _upY = new THREE.Vector3(0, 1, 0);
  const _poleQuat = new THREE.Quaternion();
  const _spinQuat = new THREE.Quaternion();
  const _invPlanetQuat = new THREE.Quaternion();
  const _sunLocal = new THREE.Vector3();
  const _issX = new THREE.Vector3();
  const _issY = new THREE.Vector3();
  const _issZ = new THREE.Vector3();
  const _issMat = new THREE.Matrix4();
  const _starMat4 = new THREE.Matrix4();
  const _camTarget = new THREE.Vector3();

  const PLANET_TYPE_MAP = {
    mercury: 1,
    venus: 2,
    mars: 3,
    jupiter: 4,
    saturn: 5,
    uranus: 6,
    neptune: 7,
  };

  /**
   * Updates the camera-relative target scene pose, exact angular diameter scaling,
   * real-time J2000 pole tilt, Saturn ring shadows, Galilean moon positions, ISS LVLH attitude,
   * and starfield sidereal alignment!
   */
  function updateTargetScene({
    targetTelemetry,
    simDate,
    lookDirHoriz,
    upDirHoriz,
    verticalFovDeg,
    starExposureDeltaEV = 0.35,
    timeSec = 0,
  }) {
    if (!targetTelemetry || targetTelemetry.targetId === 'moon') return;

    const aspect = Math.max(0.25, window.innerWidth / Math.max(1, window.innerHeight));
    if (Math.abs(targetCamera.aspect - aspect) > 1e-4 || Math.abs(targetCamera.fov - verticalFovDeg) > 1e-4) {
      targetCamera.aspect = aspect;
      targetCamera.fov = verticalFovDeg;
      targetCamera.updateProjectionMatrix();
    }

    targetCamera.position.set(0, 0, 0);
    targetCamera.up.copy(upDirHoriz);
    _camTarget.copy(lookDirHoriz).multiplyScalar(10);
    targetCamera.lookAt(_camTarget);

    // 1. Align celestial starfield dome to observer's real live Alt/Az sky orientation!
    const aTime = Astronomy.MakeTime(simDate);
    const obs = new Astronomy.Observer(targetTelemetry.latDeg, targetTelemetry.lonDeg, targetTelemetry.elevMeters || 0);
    const rot = Astronomy.Rotation_EQJ_HOR(aTime, obs).rot;
    // Astronomy HOR: x=North, y=West, z=Zenith -> ENU: x=East=-y_hor, y=Up=z_hor, z=North=x_hor
    _starMat4.set(
      -rot[1][0], -rot[1][1], -rot[1][2], 0,
      rot[2][0],  rot[2][1],  rot[2][2],  0,
      rot[0][0],  rot[0][1],  rot[0][2],  0,
      0,          0,          0,          1
    );
    starDome.quaternion.setFromRotationMatrix(_starMat4);
    starMat.opacity = THREE.MathUtils.clamp(0.45 + starExposureDeltaEV * 0.18, 0.12, 1.0);

    // 2. Exact camera-relative target placement at D_SAFE = 10.0 preserving EXACT angular diameter!
    const targetDir = targetTelemetry.targetDirHoriz;
    const angRadiusRad = THREE.MathUtils.degToRad(Math.max(0.0001, targetTelemetry.angularDiameterDeg * 0.5));
    const rSafe = D_SAFE * Math.tan(angRadiusRad);
    const tPosX = targetDir.x * D_SAFE;
    const tPosY = targetDir.y * D_SAFE;
    const tPosZ = targetDir.z * D_SAFE;

    const sunHoriz = targetTelemetry.sunDirHoriz || _upY;
    issSunLight.position.copy(sunHoriz).multiplyScalar(30);

    // --- ISS RENDERING ---
    if (targetTelemetry.targetId === 'iss') {
      planetGroup.visible = false;
      galileanGroup.visible = false;
      issGroup.visible = true;

      issGroup.position.set(tPosX, tPosY, tPosZ);
      issGroup.scale.setScalar(rSafe);

      // Authentic LVLH orbital orientation (+Z = velocity, -Y = nadir toward Earth, +X = starboard truss)
      _issZ.copy(targetTelemetry.velDirHoriz || targetDir).normalize();
      _issY.copy(targetTelemetry.nadirDirHoriz || _upY).negate().normalize();
      _issX.crossVectors(_issY, _issZ);
      if (_issX.lengthSq() < 1e-6) _issX.set(1, 0, 0);
      else _issX.normalize();
      _issY.crossVectors(_issZ, _issX).normalize();
      _issMat.makeBasis(_issX, _issY, _issZ);
      issGroup.quaternion.setFromRotationMatrix(_issMat);

      // Live Sunlit / Earth-Limb Penumbra / Deep Shadow illumination!
      const sf = targetTelemetry.sunlitFactor ?? 1.0;
      if (sf > 0.92) {
        issSunLight.color.setRGB(1.0, 0.99, 0.96);
        issSunLight.intensity = 4.6;
        issEarthshineLight.intensity = 0.28;
      } else if (sf > 0.04) {
        // Warm coppery sunset penumbra passing through Earth's stratosphere!
        issSunLight.color.setRGB(1.0, 0.56 + 0.42 * sf, 0.28 + 0.68 * sf);
        issSunLight.intensity = 4.6 * sf;
        issEarthshineLight.intensity = 0.22;
      } else {
        // Inside Earth's shadow cone -> dim cool Earthshine silhouette!
        issSunLight.intensity = 0.0;
        issEarthshineLight.intensity = 0.16;
      }
      return;
    }

    // --- SOLAR SYSTEM PLANET RENDERING ---
    issGroup.visible = false;
    planetGroup.visible = true;

    const pType = PLANET_TYPE_MAP[targetTelemetry.targetId] || 4;
    const obl = targetTelemetry.spec.oblateness || 0.0;

    planetGroup.position.set(tPosX, tPosY, tPosZ);
    planetGroup.scale.setScalar(rSafe);

    // Orient planet's North Pole (+Y) to exact real-time J2000 pole direction in observer's sky!
    _poleQuat.setFromUnitVectors(_upY, targetTelemetry.poleDirHoriz || _upY);
    _spinQuat.setFromAxisAngle(_upY, targetTelemetry.spinAngleRad || 0);
    planetGroup.quaternion.copy(_poleQuat).multiply(_spinQuat);

    // Oblate spheroid compression (Jupiter 0.0649, Saturn 0.0980!)
    planetMesh.scale.set(1.0, 1.0 - obl, 1.0);

    // Transform Sun direction into planet's pole-aligned (un-spun) local space for ring shadows!
    _invPlanetQuat.copy(planetGroup.quaternion).invert();
    _sunLocal.copy(sunHoriz).applyQuaternion(_invPlanetQuat).normalize();

    planetUniforms.uPlanetType.value = pType;
    planetUniforms.uSunDirWorld.value.copy(sunHoriz);
    planetUniforms.uSunDirLocal.value.copy(_sunLocal);
    planetUniforms.uOblateness.value = obl;
    planetUniforms.uTime.value = timeSec;

    // Saturn & Uranus translucent rings
    if (targetTelemetry.targetId === 'saturn' || targetTelemetry.targetId === 'uranus') {
      ringMesh.visible = true;
      ringUniforms.uSunDirLocal.value.copy(_sunLocal);
      ringUniforms.uOblateness.value = obl;
      ringUniforms.uUranusRing.value = targetTelemetry.targetId === 'uranus' ? 1.0 : 0.0;
    } else {
      ringMesh.visible = false;
    }

    // Jupiter's 4 real-time Galilean Moons (Io, Europa, Ganymede, Callisto)
    if (targetTelemetry.targetId === 'jupiter' && Array.isArray(targetTelemetry.jupiterMoons)) {
      galileanGroup.visible = true;
      issSunLight.color.setRGB(1.0, 0.99, 0.97);
      issSunLight.intensity = 3.2;
      issEarthshineLight.intensity = 0.05;

      // Keep Galilean moon discs realistically tiny (~0.9″–1.6″) while crisp at 150x–400x!
      const minMoonR = D_SAFE * Math.tan(THREE.MathUtils.degToRad(0.55 / 3600));
      for (let i = 0; i < 4; i++) {
        const md = targetTelemetry.jupiterMoons[i];
        const mesh = galileanMeshes[i];
        if (!md || !mesh) continue;
        mesh.position.set(
          tPosX + md.posHorizRj.x * rSafe,
          tPosY + md.posHorizRj.y * rSafe,
          tPosZ + md.posHorizRj.z * rSafe
        );
        const moonR = Math.max(minMoonR, md.radiusRj * rSafe * 1.45);
        mesh.scale.setScalar(moonR);
        mesh.material.color.setHex(md.colorHex);
      }
    } else {
      galileanGroup.visible = false;
    }
  }

  return {
    scene: targetScene,
    camera: targetCamera,
    updateTargetScene,
  };
}
