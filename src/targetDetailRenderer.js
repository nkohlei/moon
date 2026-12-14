import * as THREE from 'three';
import * as Astronomy from 'astronomy-engine';

/**
 * Photorealistic Camera-Relative Anti-Jitter 3D Observatory Renderer for Planets & ISS.
 *
 * Zero float32 jitter even at 4000x Space Telescope magnification via normalized camera-relative
 * placement (`D_SAFE = 10.0`) with exact angular radius `R = D_SAFE * tan(θ/2)`.
 *
 * Photorealism & Physical Optics:
 *  - Authentic Minnaert + Mie/Rayleigh Atmospheric Limb Darkening (eliminates "flat 3D ball" look!)
 *  - Jupiter: Domain-warped turbulent zonal belts, festoons, Great Red Spot wake, AND real-time
 *             analytical Galilean Moon transit shadows cast onto Jupiter's cloud tops (plus
 *             Jupiter's shadow cast onto eclipsing Galilean moons!).
 *  - Saturn: Oblate spheroid (0.098), real-time J2000 pole tilt, fine multi-ringlet C/B/Cassini/A/Encke
 *            rings with sharp bidirectional analytical penumbra shadows.
 *  - Mars: Bump-perturbed procedural geological relief (Tharsis/Valles Marineris/Syrtis Major),
 *          crisp polar ice caps, dusty terminator scatter & delicate blue-white Rayleigh limb haze.
 *  - Venus & Mercury: Authentic sulfuric UV chevron clouds / Lommel-Seeliger cratered regolith.
 *  - ISS: High-detail multi-part PBR engineering model (open 4-rail lattice Integrated Truss,
 *         8 twin golden-copper solar arrays + iROSA blankets, pleated thermal radiators, MLI-textured
 *         Destiny/Harmony/Columbus/Kibo/Zvezda/Zarya/Cupola modules, Canadarm2, Crew Dragon + Soyuz)
 *         lit by harsh vacuum sunlight + subtle nadir-directed blue Earthshine!
 */

const D_SAFE = 10.0;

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
  for (int i = 0; i < 6; i++) {
    v += a * noise3(p);
    p = p * 2.03 + vec3(13.7, 7.3, 19.1);
    a *= 0.5;
  }
  return v;
}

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

// Real-time Galilean Moon positions & radii in Jupiter local unscaled frame (for transit shadows!)
uniform vec3 uMoonPosLocal[4];
uniform float uMoonRadLocal[4];

varying vec3 vLocalPos;
varying vec3 vLocalNorm;
varying vec3 vWorldPos;
varying vec3 vWorldNorm;

// Physical Minnaert gas-giant limb darkening: authentic voluminous planetary falloff (no "flat 3D ball"!)
float minnaertLaw(float ndl, float ndv, float k) {
  float mu0 = max(ndl, 0.0);
  float mu = max(ndv, 0.001);
  return pow(mu0, k) * pow(mu, max(0.05, k - 1.0));
}

// High-detail Saturn multi-ringlet optical depth profile (r in equatorial planet radii: 1.23 .. 2.32)
float saturnRingDensity(float r) {
  if (r < 1.23 || r > 2.32) return 0.0;
  float ringlets = 0.5 + 0.3 * sin(r * 190.0) + 0.2 * sin(r * 410.0);
  float cRing = smoothstep(1.23, 1.28, r) * (1.0 - smoothstep(1.49, 1.525, r)) * (0.20 + 0.08 * ringlets);
  float bRing = smoothstep(1.522, 1.552, r) * (1.0 - smoothstep(1.935, 1.956, r)) * (0.86 + 0.12 * ringlets);
  // Crisp Cassini Division (1.956 .. 2.024)
  float aRing = smoothstep(2.022, 2.044, r) * (1.0 - smoothstep(2.295, 2.32, r)) * (0.60 + 0.10 * ringlets);
  float encke = 1.0 - (1.0 - smoothstep(0.0, 0.009, abs(r - 2.215))) * 0.88;
  float maxwell = 1.0 - (1.0 - smoothstep(0.0, 0.007, abs(r - 1.45))) * 0.65;
  return clamp(cRing * maxwell + bRing + aRing * encke, 0.0, 0.96);
}

// Real-time analytical Galilean Moon transit shadow cast onto Jupiter's cloud tops!
float computeJovianTransitShadow(vec3 pLocal, vec3 sunLoc) {
  float vis = 1.0;
  vec3 P = vec3(pLocal.x, pLocal.y * (1.0 - uOblateness), pLocal.z);
  for (int i = 0; i < 4; i++) {
    vec3 toM = uMoonPosLocal[i] - P;
    float proj = dot(toM, sunLoc);
    if (proj > 0.0) {
      vec3 perp = toM - sunLoc * proj;
      float d = length(perp);
      float rUmbra = uMoonRadLocal[i] * 0.88;
      float rPen = uMoonRadLocal[i] * 1.42;
      float sh = smoothstep(rUmbra, rPen, d);
      vis = min(vis, mix(0.04, 1.0, sh));
    }
  }
  return vis;
}

void main() {
  vec3 N = normalize(vWorldNorm);
  vec3 V = normalize(cameraPosition - vWorldPos);
  vec3 L = normalize(uSunDirWorld);
  vec3 pObj = normalize(vLocalPos);

  float ndl = dot(N, L);
  float ndv = max(dot(N, V), 0.001);
  float fresnel = pow(1.0 - ndv, 3.0);
  float lat = asin(clamp(pObj.y, -1.0, 1.0));
  float lon = atan(pObj.z, pObj.x);

  vec3 albedo = vec3(0.5);
  vec3 rimCol = vec3(0.0);
  float rimAmt = 0.0;
  float shade = 0.0;

  if (uPlanetType == 1) {
    // --- MERCURY: High-detail cratered silicate regolith with procedural bump normal ---
    float macro = fbm3(pObj * 3.8);
    float fine = fbm3(pObj * 18.0);
    float c1 = worley3(pObj * 7.0);
    float c2 = worley3(pObj * 19.0);
    float h = macro * 0.5 + fine * 0.25 + smoothstep(0.16, 0.42, c1) * 0.42 + smoothstep(0.12, 0.36, c2) * 0.18;

    // Subtle procedural micro-normal perturbation along crater rims
    vec3 epsX = normalize(cross(abs(pObj.y) < 0.9 ? vec3(0,1,0) : vec3(1,0,0), pObj));
    vec3 epsY = normalize(cross(pObj, epsX));
    float hx = worley3((pObj + epsX * 0.012) * 7.0);
    float hy = worley3((pObj + epsY * 0.012) * 7.0);
    vec3 nPert = normalize(N + (epsX * (c1 - hx) + epsY * (c1 - hy)) * 1.35);
    float ndlP = dot(nPert, L);

    float rays = pow(max(0.0, 1.0 - c1 * 2.15), 4.5) * 0.42;
    albedo = mix(vec3(0.32, 0.30, 0.29), vec3(0.62, 0.59, 0.55), h * 0.85);
    albedo += vec3(rays * 0.48);

    // Lommel-Seeliger airless porous regolith photometry
    float ls = max(0.0, ndlP) / (max(0.0, ndlP) + ndv * 0.62 + 0.001);
    shade = mix(max(0.0, ndlP), ls * 1.48, 0.74) * smoothstep(-0.025, 0.06, ndl);
  } else if (uPlanetType == 2) {
    // --- VENUS: Thick Sulfuric Cloud Deck + UV Chevrons + Soft Atmospheric Phase & Limb Glow ---
    float yAbs = abs(pObj.y);
    float warp = (fbm3(pObj * 3.4) - 0.5) * 0.65;
    float chevron = sin((lon + yAbs * yAbs * 3.4 + warp) * 2.0);
    float swirls = fbm3(vec3(pObj.x * 2.6, pObj.y * 6.5, pObj.z * 2.6));
    albedo = mix(vec3(0.92, 0.86, 0.74), vec3(1.04, 1.00, 0.90), swirls * 0.62 + chevron * 0.14 + 0.24);
    // Warm amber scattering right along the soft sulfuric terminator
    float termBand = smoothstep(-0.18, 0.18, ndl) * (1.0 - smoothstep(0.18, 0.58, ndl));
    albedo = mix(albedo, vec3(0.98, 0.84, 0.64), termBand * 0.32);

    float mShade = minnaertLaw(smoothstep(-0.16, 1.0, ndl), ndv, 1.24);
    shade = mShade * 1.38;
    rimCol = vec3(1.0, 0.96, 0.86);
    rimAmt = pow(1.0 - ndv, 2.5) * smoothstep(-0.24, 0.35, ndl) * 0.58;
  } else if (uPlanetType == 3) {
    // --- MARS: Geological Relief Shading, Dark Basalt Albedo, Crisp Polar Caps & Rayleigh Haze ---
    float cont = fbm3(pObj * 2.5 + vec3(2.1, 0.4, -1.3));
    float ridges = fbm3(pObj * 8.5);
    float micro = fbm3(pObj * 24.0);
    float darkMaria = smoothstep(0.45, 0.68, cont + (ridges - 0.5) * 0.28);

    // Subtle procedural topographic relief shading (Tharsis/canyon rims catch low-angle sunlight!)
    vec3 epsX = normalize(cross(abs(pObj.y) < 0.9 ? vec3(0,1,0) : vec3(1,0,0), pObj));
    vec3 epsY = normalize(cross(pObj, epsX));
    float h0 = cont * 0.5 + ridges * 0.35 + micro * 0.15;
    float hx = fbm3((pObj + epsX * 0.015) * 8.5) * 0.35 + fbm3((pObj + epsX * 0.015) * 2.5 + vec3(2.1, 0.4, -1.3)) * 0.5;
    float hy = fbm3((pObj + epsY * 0.015) * 8.5) * 0.35 + fbm3((pObj + epsY * 0.015) * 2.5 + vec3(2.1, 0.4, -1.3)) * 0.5;
    vec3 nMars = normalize(N + (epsX * (h0 - hx) + epsY * (h0 - hy)) * 0.95);
    float ndlM = dot(nMars, L);

    vec3 ochre = vec3(0.84, 0.45, 0.24);
    vec3 brightDust = vec3(0.94, 0.60, 0.37);
    vec3 basalt = vec3(0.38, 0.21, 0.14);
    albedo = mix(ochre, brightDust, smoothstep(0.30, 0.72, ridges * 0.7 + micro * 0.3));
    albedo = mix(albedo, basalt, darkMaria * 0.72 * (1.0 - smoothstep(0.60, 0.86, abs(pObj.y))));

    // Crisp jagged North & South CO2/Water Polar Ice Caps
    float polarEdge = (ridges - 0.5) * 0.10 + (micro - 0.5) * 0.04;
    float iceMask = max(smoothstep(0.83, 0.89, pObj.y + polarEdge), smoothstep(0.86, 0.92, -pObj.y + polarEdge));
    albedo = mix(albedo, vec3(0.96, 0.96, 0.95), iceMask);

    // Authentic Minnaert limb darkening + subtle blue-white Rayleigh morning/evening limb clouds
    shade = minnaertLaw(smoothstep(-0.04, 0.96, ndlM), ndv, 1.28) * 1.24;
    rimCol = mix(vec3(0.92, 0.62, 0.46), vec3(0.68, 0.84, 1.00), 0.48);
    rimAmt = pow(1.0 - ndv, 2.8) * smoothstep(-0.08, 0.42, ndl) * 0.48;
  } else if (uPlanetType == 4) {
    // --- JUPITER: Domain-Warped Turbulent Zonal Belts, Festoons, Great Red Spot & Real Moon Transit Shadows! ---
    vec3 warpVec = vec3(
      fbm3(vec3(pObj.x * 4.2, pObj.y * 12.0, pObj.z * 4.2)) - 0.5,
      fbm3(vec3(pObj.x * 6.5, pObj.y * 18.0, pObj.z * 6.5) + vec3(5.2, 1.8, -3.1)) - 0.5,
      fbm3(vec3(pObj.x * 4.2, pObj.y * 12.0, pObj.z * 4.2) + vec3(-4.1, 7.2, 2.6)) - 0.5
    );
    float fineEddie = (fbm3(vec3(pObj.x * 16.0, pObj.y * 38.0, pObj.z * 16.0) + warpVec * 1.4) - 0.5) * 0.036;
    float yBand = pObj.y + warpVec.y * 0.095 + fineEddie;

    vec3 creamZone = vec3(0.94, 0.89, 0.80);
    vec3 warmCream = vec3(0.86, 0.77, 0.64);
    vec3 ochreBelt = vec3(0.72, 0.47, 0.30);
    vec3 rustBelt = vec3(0.58, 0.33, 0.21);
    vec3 slateFestoon = vec3(0.46, 0.52, 0.58);
    vec3 polarHood = vec3(0.50, 0.48, 0.46);

    float neb = exp(-pow((yBand - 0.20) / 0.088, 2.0));
    float seb = exp(-pow((yBand + 0.25) / 0.105, 2.0));
    float ntb = exp(-pow((yBand - 0.46) / 0.055, 2.0));
    float stb = exp(-pow((yBand + 0.49) / 0.055, 2.0));
    float nntb = exp(-pow((yBand - 0.62) / 0.045, 2.0));
    float fineStripes = 0.5 + 0.5 * sin(yBand * 54.0 + warpVec.x * 9.0);

    // Blue-gray equatorial festoons tucked along the south edge of NEB (classic Hubble/C14 Jupiter detail!)
    float festoonBand = exp(-pow((yBand - 0.105) / 0.036, 2.0));
    float festoonPlume = smoothstep(0.52, 0.78, fbm3(vec3(pObj.x * 11.0, pObj.y * 20.0, pObj.z * 11.0) + warpVec * 1.8));

    // White anticyclonic ovals along South Temperate Belt (Oval BA / string of pearls)
    float ovalLat = exp(-pow((pObj.y + 0.52) / 0.038, 2.0));
    float ovalMask = ovalLat * smoothstep(0.68, 0.84, sin(lon * 7.0 + 1.2) * 0.5 + 0.5);

    albedo = mix(creamZone, warmCream, fineStripes * 0.42);
    albedo = mix(albedo, ochreBelt, clamp(ntb * 0.72 + stb * 0.65 + nntb * 0.55, 0.0, 1.0));
    albedo = mix(albedo, rustBelt, clamp(neb * 0.88 + seb * 0.82, 0.0, 1.0));
    albedo = mix(albedo, slateFestoon, festoonBand * festoonPlume * 0.62);
    albedo = mix(albedo, creamZone * 1.06, ovalMask * 0.72);
    albedo = mix(albedo, polarHood, smoothstep(0.66, 0.94, abs(yBand)) * 0.82);

    // Great Red Spot with turbulent wake & white hollow collar
    float dLon = atan(sin(lon - 0.45), cos(lon - 0.45));
    float dLat = (lat + 0.37);
    float grsR = length(vec2(dLon / 0.25, dLat / 0.12));
    float grsCollar = smoothstep(1.42, 1.02, grsR) * smoothstep(0.76, 1.02, grsR);
    float grsCore = smoothstep(1.04, 0.22, grsR);
    float grsSpiral = 0.5 + 0.5 * sin(grsR * 16.0 + atan(dLat, dLon) * 2.0 + warpVec.x * 4.5);
    albedo = mix(albedo, creamZone * 1.05, grsCollar * 0.65);
    albedo = mix(albedo, mix(vec3(0.84, 0.35, 0.19), vec3(0.60, 0.19, 0.12), grsSpiral), grsCore * 0.92);

    // Real-Time Galilean Moon Transit Shadows cast onto Jupiter's cloud tops!
    float transitSh = computeJovianTransitShadow(vLocalPos, normalize(uSunDirLocal));

    // Authentic Jovian Minnaert limb darkening (k = 1.48 gives rich spherical volume & soft darkened limb!)
    float mShade = minnaertLaw(smoothstep(-0.02, 0.98, ndl), ndv, 1.48);
    shade = mShade * transitSh * 1.32;
    // Very subtle warm-blue atmospheric edge scatter on sunlit limb
    rimCol = vec3(0.86, 0.84, 0.80);
    rimAmt = pow(1.0 - ndv, 4.2) * smoothstep(0.05, 0.6, ndl) * 0.14;
  } else if (uPlanetType == 5) {
    // --- SATURN: Silky Butterscotch Bands + North Hexagonal Polar Tint + Crisp Ring Shadow! ---
    float turb = (fbm3(vec3(pObj.x * 3.5, pObj.y * 16.0, pObj.z * 3.5)) - 0.5) * 0.036;
    float yB = pObj.y + turb;
    vec3 paleCream = vec3(0.95, 0.88, 0.70);
    vec3 warmGold = vec3(0.80, 0.68, 0.49);
    vec3 taupeBand = vec3(0.67, 0.58, 0.44);
    vec3 northHex = vec3(0.48, 0.54, 0.55);

    float bands = 0.5 + 0.5 * sin(yB * 32.0);
    float eqBright = exp(-pow(yB / 0.17, 2.0));
    float midBelt = exp(-pow((abs(yB) - 0.34) / 0.10, 2.0));
    albedo = mix(warmGold, paleCream, bands * 0.45 + eqBright * 0.50);
    albedo = mix(albedo, taupeBand, midBelt * 0.45);
    albedo = mix(albedo, northHex, smoothstep(0.70, 0.95, pObj.y) * 0.72);
    albedo = mix(albedo, vec3(0.56, 0.54, 0.48), smoothstep(0.74, 0.96, -pObj.y) * 0.58);

    // Analytical Ray-Plane Shadow from Saturn's Rings onto Saturn's Oblate Cloud Tops!
    float ringShadow = 1.0;
    vec3 sLoc = normalize(uSunDirLocal);
    if (abs(sLoc.y) > 0.0015) {
      float yScaled = vLocalPos.y * (1.0 - uOblateness);
      float tHit = -yScaled / sLoc.y;
      if (tHit > 0.0) {
        vec2 hitXZ = vLocalPos.xz + sLoc.xz * tHit;
        float rRing = length(hitXZ);
        // 3-sample solar-disk penumbra filter across ring density for razor-realistic Cassini bright line!
        float d0 = saturnRingDensity(rRing);
        float d1 = saturnRingDensity(rRing + 0.008);
        float d2 = saturnRingDensity(rRing - 0.008);
        float dens = d0 * 0.5 + (d1 + d2) * 0.25;
        ringShadow = 1.0 - dens * 0.90;
      }
    }

    float mShade = minnaertLaw(smoothstep(-0.02, 0.98, ndl), ndv, 1.46);
    shade = mShade * ringShadow * 1.28;
    rimCol = vec3(0.90, 0.84, 0.70);
    rimAmt = pow(1.0 - ndv, 4.0) * smoothstep(0.05, 0.6, ndl) * 0.12;
  } else if (uPlanetType == 6) {
    // --- URANUS: Pale Cyan-Aquamarine Methane Globe + Bright Polar Hood + Minnaert Falloff ---
    float subtle = fbm3(vec3(pObj.x * 2.5, pObj.y * 8.0, pObj.z * 2.5)) * 0.05;
    float poleHood = smoothstep(0.32, 0.94, abs(pObj.y));
    albedo = mix(vec3(0.58, 0.84, 0.89), vec3(0.80, 0.95, 0.97), poleHood * 0.50 + subtle);
    shade = minnaertLaw(smoothstep(-0.04, 0.96, ndl), ndv, 1.42) * 1.22;
    rimCol = vec3(0.74, 0.95, 1.00);
    rimAmt = pow(1.0 - ndv, 3.2) * smoothstep(-0.02, 0.45, ndl) * 0.24;
  } else {
    // --- NEPTUNE: Deep Cobalt-Azure Methane Globe + High-Altitude Bright Cirrus Bands ---
    float n1 = fbm3(vec3(pObj.x * 3.5, pObj.y * 14.0, pObj.z * 3.5));
    float streaks = smoothstep(0.66, 0.85, fbm3(vec3(pObj.x * 5.5, pObj.y * 26.0, pObj.z * 5.5))) * (1.0 - abs(pObj.y) * 0.65);
    float darkSpot = exp(-pow(length(vec2(atan(sin(lon - 0.8), cos(lon - 0.8)) / 0.24, (lat + 0.34) / 0.14)), 2.0));
    albedo = mix(vec3(0.15, 0.30, 0.76), vec3(0.26, 0.48, 0.92), n1);
    albedo = mix(albedo, vec3(0.09, 0.18, 0.52), darkSpot * 0.62);
    albedo = mix(albedo, vec3(0.82, 0.90, 1.00), streaks * 0.52);
    shade = minnaertLaw(smoothstep(-0.04, 0.96, ndl), ndv, 1.44) * 1.26;
    rimCol = vec3(0.45, 0.72, 1.00);
    rimAmt = pow(1.0 - ndv, 3.0) * smoothstep(-0.02, 0.45, ndl) * 0.30;
  }

  vec3 col = albedo * shade + rimCol * rimAmt;
  float nightFloor = uPlanetType <= 2 ? 0.0015 : 0.006;
  col += albedo * nightFloor * smoothstep(-0.30, 0.25, ndl);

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
    float band = smoothstep(1.62, 1.655, r) * (1.0 - smoothstep(1.735, 1.77, r));
    float inner = smoothstep(1.42, 1.44, r) * (1.0 - smoothstep(1.48, 1.50, r)) * 0.45;
    float alpha = (band * 0.34 + inner * 0.20);
    if (alpha < 0.01) discard;
    gl_FragColor = vec4(vec3(0.66, 0.82, 0.88), alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    return;
  }

  if (r < 1.23 || r > 2.32) discard;

  // High-frequency Cassini spacecraft-grade radial ringlet micro-structure
  float r1 = 0.5 + 0.5 * sin(r * 195.0);
  float r2 = 0.5 + 0.5 * sin(r * 460.0 + 1.4);
  float r3 = 0.5 + 0.5 * sin(r * 920.0);
  float ringlets = r1 * 0.52 + r2 * 0.32 + r3 * 0.16;

  float cMask = smoothstep(1.23, 1.275, r) * (1.0 - smoothstep(1.495, 1.522, r));
  float maxwellCut = 1.0 - (1.0 - smoothstep(0.0, 0.007, abs(r - 1.45))) * 0.72;
  float bMask = smoothstep(1.522, 1.548, r) * (1.0 - smoothstep(1.936, 1.955, r));
  float aMask = smoothstep(2.022, 2.042, r) * (1.0 - smoothstep(2.298, 2.32, r));
  float enckeCut = 1.0 - (1.0 - smoothstep(0.0, 0.009, abs(r - 2.215))) * 0.90;
  float keelerCut = 1.0 - (1.0 - smoothstep(0.0, 0.004, abs(r - 2.29))) * 0.75;

  float alpha = clamp(
    cMask * maxwellCut * (0.18 + 0.10 * ringlets) +
    bMask * (0.84 + 0.13 * ringlets) +
    aMask * enckeCut * keelerCut * (0.56 + 0.12 * ringlets),
    0.0,
    0.95
  );
  if (alpha < 0.015) discard;

  vec3 cCol = mix(vec3(0.46, 0.43, 0.40), vec3(0.60, 0.55, 0.49), ringlets);
  vec3 bCol = mix(vec3(0.84, 0.76, 0.60), vec3(1.00, 0.95, 0.84), ringlets * 0.72);
  vec3 aCol = mix(vec3(0.76, 0.71, 0.62), vec3(0.90, 0.85, 0.76), ringlets * 0.58);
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
    float edgePen = smoothstep(0.0, 0.042, disc);
    planetShadow = mix(1.0, 0.025, edgePen);
  }

  col *= planetShadow * 1.15;
  gl_FragColor = vec4(col, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

// =========================================================================
// PROCEDURAL PBR TEXTURES FOR HIGH-DETAIL ISS (Solar Arrays, MLI Foil, Radiators)
// =========================================================================

function createSolarArrayPBRTextures() {
  const w = 512;
  const h = 1024;
  const cAlb = document.createElement('canvas');
  cAlb.width = w;
  cAlb.height = h;
  const gA = cAlb.getContext('2d');

  const cRough = document.createElement('canvas');
  cRough.width = w;
  cRough.height = h;
  const gR = cRough.getContext('2d');

  // Deep kapton-copper backing
  gA.fillStyle = '#3b2410';
  gA.fillRect(0, 0, w, h);
  gR.fillStyle = '#909090';
  gR.fillRect(0, 0, w, h);

  // 2 twin solar blankets separated by a central deployable mast seam
  const panels = [
    { x0: 14, x1: 236 },
    { x0: 276, x1: 498 },
  ];
  const rows = 42;
  const colsPerBlanket = 6;
  const rh = h / rows;

  for (const p of panels) {
    const cw = (p.x1 - p.x0) / colsPerBlanket;
    for (let r = 0; r < rows; r++) {
      // Hinge fold line every 6 rows
      const isFold = r % 6 === 0;
      for (let c = 0; c < colsPerBlanket; c++) {
        const v = 0.86 + (((r * 17 + c * 11) % 7) * 0.032);
        const cr = Math.round(168 * v);
        const cg = Math.round(112 * v);
        const cb = Math.round(48 * v);
        gA.fillStyle = `rgb(${cr},${cg},${cb})`;
        gA.fillRect(p.x0 + c * cw + 2, r * rh + 1.5, cw - 4, rh - 3);

        // Ultra-fine silver photovoltaic busbar grid lines across each cell
        gA.fillStyle = 'rgba(248, 224, 178, 0.22)';
        gA.fillRect(p.x0 + c * cw + cw * 0.5, r * rh + 1.5, 1.2, rh - 3);

        // Low roughness (glossy specular glint!) on glass-coated solar cells
        const rVal = Math.round(38 + (((r * 7 + c * 13) % 5) * 6));
        gR.fillStyle = `rgb(${rVal},${rVal},${rVal})`;
        gR.fillRect(p.x0 + c * cw + 2, r * rh + 1.5, cw - 4, rh - 3);
      }
      if (isFold) {
        gA.fillStyle = '#24180d';
        gA.fillRect(p.x0, r * rh, p.x1 - p.x0, 2.5);
      }
    }
  }

  // Central aluminum deployable mast
  gA.fillStyle = '#c8ccd4';
  gA.fillRect(244, 0, 24, h);
  gA.fillStyle = '#6c727e';
  for (let y = 0; y < h; y += 20) {
    gA.fillRect(246, y, 20, 3);
  }
  gR.fillStyle = '#707070';
  gR.fillRect(244, 0, 24, h);

  const map = new THREE.CanvasTexture(cAlb);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;

  const roughnessMap = new THREE.CanvasTexture(cRough);
  roughnessMap.colorSpace = THREE.NoColorSpace;

  return { map, roughnessMap };
}

function createMLIModuleTexture() {
  const s = 512;
  const c = document.createElement('canvas');
  c.width = s;
  c.height = s;
  const g = c.getContext('2d');

  g.fillStyle = '#dce0e7';
  g.fillRect(0, 0, s, s);

  // Subtle Whipple micrometeoroid shield panel seams & quilted MLI foil micro-creases
  const tile = 64;
  for (let y = 0; y < s; y += tile) {
    for (let x = 0; x < s; x += tile) {
      const shade = 212 + (((x * 3 + y * 7) % 19) - 9);
      g.fillStyle = `rgb(${shade},${shade + 2},${shade + 5})`;
      g.fillRect(x + 1, y + 1, tile - 2, tile - 2);
      g.strokeStyle = 'rgba(70, 78, 92, 0.35)';
      g.lineWidth = 1.5;
      g.strokeRect(x + 0.5, y + 0.5, tile - 1, tile - 1);
      // Corner fastener rivets
      g.fillStyle = 'rgba(90, 96, 108, 0.5)';
      g.fillRect(x + 4, y + 4, 2, 2);
      g.fillRect(x + tile - 6, y + 4, 2, 2);
      g.fillRect(x + 4, y + tile - 6, 2, 2);
      g.fillRect(x + tile - 6, y + tile - 6, 2, 2);
    }
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 2);
  return tex;
}

function createRadiatorTexture() {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 512;
  const g = c.getContext('2d');
  g.fillStyle = '#eef1f6';
  g.fillRect(0, 0, 256, 512);
  // Accordion radiator panel ribs
  for (let y = 0; y < 512; y += 22) {
    g.fillStyle = 'rgba(130, 138, 152, 0.36)';
    g.fillRect(0, y, 256, 3);
    g.fillStyle = 'rgba(255, 255, 255, 0.6)';
    g.fillRect(0, y + 3, 256, 4);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * High-Detail Multi-Part PBR International Space Station (ISS) Engineering Model.
 * Meter-accurate normalized scale: total truss/solar span along X is `[-1.0, +1.0]` (= 109 m).
 * LVLH Attitude: +Z = Orbital Velocity (Forward), -Y = Nadir (toward Earth / Cupola), +X = Starboard.
 */
function buildPhotorealisticISSModel() {
  const root = new THREE.Group();
  root.name = 'ISS_Photorealistic_PBR';

  const { map: solarMap, roughnessMap: solarRough } = createSolarArrayPBRTextures();
  const mliTex = createMLIModuleTexture();
  const radTex = createRadiatorTexture();

  const matTruss = new THREE.MeshStandardMaterial({
    color: 0xd0d4dc,
    metalness: 0.78,
    roughness: 0.30,
  });
  const matDarkMetal = new THREE.MeshStandardMaterial({
    color: 0x303640,
    metalness: 0.72,
    roughness: 0.38,
  });
  const matModuleMLI = new THREE.MeshStandardMaterial({
    map: mliTex,
    bumpMap: mliTex,
    bumpScale: 0.004,
    color: 0xf0f2f7,
    metalness: 0.22,
    roughness: 0.42,
  });
  const matGoldMLI = new THREE.MeshStandardMaterial({
    map: mliTex,
    color: 0xd8b97a,
    metalness: 0.68,
    roughness: 0.28,
  });
  const matRadiator = new THREE.MeshStandardMaterial({
    map: radTex,
    bumpMap: radTex,
    bumpScale: 0.003,
    color: 0xf7f9fc,
    metalness: 0.14,
    roughness: 0.26,
    side: THREE.DoubleSide,
  });
  const matSolar = new THREE.MeshStandardMaterial({
    map: solarMap,
    roughnessMap: solarRough,
    color: 0xffe0a3,
    metalness: 0.84,
    roughness: 0.17,
    side: THREE.DoubleSide,
  });
  const matIrosa = new THREE.MeshStandardMaterial({
    color: 0x1d2c44,
    metalness: 0.85,
    roughness: 0.14,
    side: THREE.DoubleSide,
  });

  // 1. OPEN 4-RAIL LATTICE INTEGRATED TRUSS STRUCTURE (S6..P6, ~94m span = 1.72 units)
  const trussLen = 1.72;
  const railOff = 0.026;
  const railGeo = new THREE.BoxGeometry(trussLen, 0.009, 0.009);
  for (const ry of [-railOff, railOff]) {
    for (const rz of [-railOff, railOff]) {
      const rail = new THREE.Mesh(railGeo, matTruss);
      rail.position.set(0, ry, rz);
      root.add(rail);
    }
  }
  // Open cross-frame bulkheads & diagonal bay struts along the entire truss
  const frameGeo = new THREE.BoxGeometry(0.008, railOff * 2.1, railOff * 2.1);
  for (let i = -14; i <= 14; i++) {
    const x = (i / 14) * (trussLen * 0.49);
    const bay = new THREE.Mesh(frameGeo, i % 4 === 0 ? matDarkMetal : matTruss);
    bay.position.set(x, 0, 0);
    root.add(bay);
  }
  // Central S0 truss keel & SARJ (Solar Alpha Rotary Joints)
  const s0Keel = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.072, 0.078), matModuleMLI);
  root.add(s0Keel);
  for (const sx of [-0.52, 0.52]) {
    const sarj = new THREE.Mesh(new THREE.CylinderGeometry(0.048, 0.048, 0.036, 20), matDarkMetal);
    sarj.rotation.z = Math.PI * 0.5;
    sarj.position.set(sx, 0, 0);
    root.add(sarj);
  }

  // 2. 8 TWIN-BLANKET GOLDEN PHOTOVOLTAIC SOLAR ARRAY WINGS + MODERN iROSA ROLL-OUT ARRAYS
  const wingGeo = new THREE.BoxGeometry(0.185, 0.005, 0.65);
  const canisterGeo = new THREE.CylinderGeometry(0.018, 0.018, 0.09, 12);
  const solarXs = [-0.88, -0.66, 0.66, 0.88];
  const solarTilt = THREE.MathUtils.degToRad(26);

  for (let idx = 0; idx < solarXs.length; idx++) {
    const sx = solarXs[idx];
    const pair = new THREE.Group();
    pair.position.set(sx, 0, 0);
    pair.rotation.x = solarTilt;

    const hub = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.055, 0.08), matDarkMetal);
    pair.add(hub);

    for (const dir of [-1, 1]) {
      const can = new THREE.Mesh(canisterGeo, matTruss);
      can.rotation.x = Math.PI * 0.5;
      can.position.set(0, 0, dir * 0.055);
      pair.add(can);

      const wing = new THREE.Mesh(wingGeo, matSolar);
      wing.position.set(0, 0, dir * 0.40);
      pair.add(wing);

      // Modern dark-blue glossy iROSA roll-out solar array mounted over inner wing half!
      if (idx === 0 || idx === 3 || (idx === 1 && dir === 1) || (idx === 2 && dir === -1)) {
        const irosa = new THREE.Mesh(new THREE.BoxGeometry(0.145, 0.004, 0.34), matIrosa);
        irosa.position.set(0, 0.014, dir * 0.28);
        pair.add(irosa);
      }
    }
    root.add(pair);
  }

  // 3. THERMAL CONTROL RADIATORS (P1/S1 Triple Accordion Wings + P4/S4 Photovoltaic Radiators)
  const radMainGeo = new THREE.BoxGeometry(0.068, 0.005, 0.44);
  for (const rx of [-0.30, -0.22, -0.14, 0.14, 0.22, 0.30]) {
    const rad = new THREE.Mesh(radMainGeo, matRadiator);
    rad.position.set(rx, 0.025, -0.26);
    rad.rotation.x = THREE.MathUtils.degToRad(12);
    root.add(rad);
  }
  const radPvGeo = new THREE.BoxGeometry(0.045, 0.005, 0.28);
  for (const rx of [-0.58, 0.58]) {
    const radPv = new THREE.Mesh(radPvGeo, matRadiator);
    radPv.position.set(rx, -0.02, -0.18);
    root.add(radPv);
  }

  // 4. PRESSURIZED MODULES SPINE (Zvezda -> Zarya -> Unity -> Destiny -> Harmony + Columbus/Kibo/Cupola)
  const addCyl = (rTop, rBot, len, z, mat = matModuleMLI, x = 0, y = -0.055) => {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(rTop, rBot, len, 24), mat);
    m.rotation.x = Math.PI * 0.5;
    m.position.set(x, y, z);
    root.add(m);
    return m;
  };
  const addRing = (r, z, x = 0, y = -0.055) => {
    const m = new THREE.Mesh(new THREE.TorusGeometry(r, 0.006, 8, 20), matDarkMetal);
    m.position.set(x, y, z);
    root.add(m);
  };

  // Russian Orbital Segment (Aft: -Z)
  addCyl(0.036, 0.046, 0.24, -0.49, matModuleMLI); // Zvezda Service Module
  addRing(0.044, -0.38);
  const ruSolar = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.004, 0.068), matSolar);
  ruSolar.position.set(0, -0.045, -0.49);
  root.add(ruSolar);
  addCyl(0.046, 0.042, 0.22, -0.25, matGoldMLI);   // Zarya FGB
  addRing(0.045, -0.14);
  // Nadir Nauka MLM + Prichal Node
  const nauka = new THREE.Mesh(new THREE.CylinderGeometry(0.034, 0.038, 0.16, 18), matModuleMLI);
  nauka.position.set(0, -0.15, -0.44);
  root.add(nauka);

  // USOS Core (Unity -> Destiny -> Harmony)
  addCyl(0.050, 0.050, 0.12, -0.07, matModuleMLI); // Unity Node 1
  addCyl(0.048, 0.048, 0.19, 0.09, matModuleMLI);  // US Destiny Lab
  addRing(0.050, 0.0);
  addRing(0.050, 0.185);
  addCyl(0.050, 0.050, 0.15, 0.27, matModuleMLI);  // Harmony Node 2

  // Quest Joint Airlock (+X on Unity) & Tranquility + 7-Window Cupola (-X/-Y on Unity)
  const quest = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.036, 0.11, 16), matModuleMLI);
  quest.rotation.z = Math.PI * 0.5;
  quest.position.set(0.09, -0.055, -0.07);
  root.add(quest);

  const tranq = new THREE.Mesh(new THREE.CylinderGeometry(0.044, 0.044, 0.14, 18), matModuleMLI);
  tranq.rotation.z = Math.PI * 0.5;
  tranq.position.set(-0.10, -0.055, -0.07);
  root.add(tranq);

  const cupola = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.034, 0.045, 10), matDarkMetal);
  cupola.position.set(-0.11, -0.115, -0.07);
  root.add(cupola);

  // European Columbus (+X on Harmony) & Japanese Kibo Lab + Exposed Facility (-X on Harmony)
  const columbus = new THREE.Mesh(new THREE.CylinderGeometry(0.046, 0.046, 0.16, 20), matModuleMLI);
  columbus.rotation.z = Math.PI * 0.5;
  columbus.position.set(0.13, -0.055, 0.27);
  root.add(columbus);

  const kibo = new THREE.Mesh(new THREE.CylinderGeometry(0.048, 0.048, 0.22, 20), matModuleMLI);
  kibo.rotation.z = Math.PI * 0.5;
  kibo.position.set(-0.16, -0.055, 0.27);
  root.add(kibo);
  const kiboPorch = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.024, 0.07), matTruss);
  kiboPorch.position.set(-0.30, -0.06, 0.27);
  root.add(kiboPorch);

  // Canadarm2 Articulated Robotic Arm mounted on S0 Mobile Base System
  const arm1 = new THREE.Mesh(new THREE.CylinderGeometry(0.007, 0.007, 0.16, 8), matModuleMLI);
  arm1.position.set(0.06, 0.065, 0.04);
  arm1.rotation.z = -0.55;
  root.add(arm1);
  const arm2 = new THREE.Mesh(new THREE.CylinderGeometry(0.007, 0.007, 0.15, 8), matModuleMLI);
  arm2.position.set(0.13, 0.09, 0.08);
  arm2.rotation.x = 0.65;
  root.add(arm2);

  // Docked SpaceX Crew Dragon (Forward IDA-2 at +Z)
  addCyl(0.016, 0.034, 0.095, 0.40, matModuleMLI);
  addCyl(0.034, 0.034, 0.075, 0.48, matDarkMetal);

  // Docked Soyuz MS Spacecraft (Aft Zvezda port at -Z)
  const soyuzOrb = new THREE.Mesh(new THREE.SphereGeometry(0.028, 14, 12), matDarkMetal);
  soyuzOrb.position.set(0, -0.055, -0.635);
  root.add(soyuzOrb);
  addCyl(0.026, 0.028, 0.08, -0.695, matDarkMetal);
  const soyuzWings = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.003, 0.028), matSolar);
  soyuzWings.position.set(0, -0.055, -0.71);
  root.add(soyuzWings);

  return root;
}

function buildCelestialStarDome() {
  const count = 4800;
  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);

  let seed = 133742;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  const R = 120.0;
  const palette = [
    [0.76, 0.86, 1.00],
    [0.95, 0.96, 1.00],
    [1.00, 0.94, 0.82],
    [1.00, 0.78, 0.58],
  ];

  for (let i = 0; i < count; i++) {
    const u = rand() * 2 - 1;
    const phi = rand() * Math.PI * 2;
    const s = Math.sqrt(Math.max(0, 1 - u * u));
    positions[i * 3 + 0] = R * s * Math.cos(phi);
    positions[i * 3 + 1] = R * s * Math.sin(phi);
    positions[i * 3 + 2] = R * u;

    const magT = Math.pow(rand(), 3.8);
    const bright = 0.14 + magT * 2.15;
    const c = palette[Math.floor(rand() * palette.length)];
    colors[i * 3 + 0] = c[0] * bright;
    colors[i * 3 + 1] = c[1] * bright;
    colors[i * 3 + 2] = c[2] * bright;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));

  const mat = new THREE.PointsMaterial({
    size: 1.65,
    sizeAttenuation: false,
    vertexColors: true,
    transparent: true,
    opacity: 0.85,
    depthWrite: false,
  });

  const pts = new THREE.Points(geo, mat);
  pts.frustumCulled = false;
  return { pts, mat };
}

export function createTargetDetailRenderer() {
  const targetScene = new THREE.Scene();
  const targetCamera = new THREE.PerspectiveCamera(1.0, window.innerWidth / Math.max(1, window.innerHeight), 0.08, 260);
  targetCamera.position.set(0, 0, 0);

  const { pts: starDome, mat: starMat } = buildCelestialStarDome();
  targetScene.add(starDome);

  // Harsh Vacuum Sunlight + Nadir-Directed Cool-Blue Earthshine Fill (specifically for PBR ISS & Moons!)
  const issSunLight = new THREE.DirectionalLight(0xffffff, 5.2);
  targetScene.add(issSunLight);

  const issEarthshineDir = new THREE.DirectionalLight(0x5590e8, 0.42);
  targetScene.add(issEarthshineDir);

  // Near-zero vacuum ambient (keeps shadow faces authentically deep space-black!)
  const vacuumAmbient = new THREE.AmbientLight(0x0c1018, 0.04);
  targetScene.add(vacuumAmbient);

  // --- PLANET GLOBE & RINGS ---
  const planetGroup = new THREE.Group();
  targetScene.add(planetGroup);

  const sphereGeo = new THREE.SphereGeometry(1.0, 112, 84);
  const planetUniforms = {
    uPlanetType: { value: 4 },
    uSunDirWorld: { value: new THREE.Vector3(1, 0, 0) },
    uSunDirLocal: { value: new THREE.Vector3(1, 0, 0) },
    uOblateness: { value: 0.0 },
    uTime: { value: 0.0 },
    uMoonPosLocal: {
      value: [
        new THREE.Vector3(100, 0, 0),
        new THREE.Vector3(100, 0, 0),
        new THREE.Vector3(100, 0, 0),
        new THREE.Vector3(100, 0, 0),
      ],
    },
    uMoonRadLocal: { value: [0.025, 0.022, 0.037, 0.034] },
  };
  const planetMat = new THREE.ShaderMaterial({
    uniforms: planetUniforms,
    vertexShader: PLANET_VERT,
    fragmentShader: PLANET_FRAG,
    toneMapped: true,
  });
  const planetMesh = new THREE.Mesh(sphereGeo, planetMat);
  planetGroup.add(planetMesh);

  const ringGeo = new THREE.RingGeometry(1.22, 2.34, 220, 4);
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

  // --- JUPITER'S 4 GALILEAN MOONS ---
  const galileanGroup = new THREE.Group();
  galileanGroup.visible = false;
  targetScene.add(galileanGroup);

  const moonGeoSmall = new THREE.SphereGeometry(1.0, 28, 22);
  const galileanMeshes = [];
  for (let i = 0; i < 4; i++) {
    const mMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.82,
      metalness: 0.02,
      emissive: 0x000000,
    });
    const m = new THREE.Mesh(moonGeoSmall, mMat);
    galileanGroup.add(m);
    galileanMeshes.push(m);
  }

  // --- PHOTOREALISTIC MULTI-PART PBR ISS ---
  const issGroup = buildPhotorealisticISSModel();
  issGroup.visible = false;
  targetScene.add(issGroup);

  // Scratch objects (zero per-frame GC allocation)
  const _upY = new THREE.Vector3(0, 1, 0);
  const _poleQuat = new THREE.Quaternion();
  const _spinQuat = new THREE.Quaternion();
  const _invPlanetQuat = new THREE.Quaternion();
  const _sunLocal = new THREE.Vector3();
  const _moonLocalTmp = new THREE.Vector3();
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

    // 1. Align celestial starfield dome to observer's real live Alt/Az sky orientation
    const aTime = Astronomy.MakeTime(simDate);
    const obs = new Astronomy.Observer(targetTelemetry.latDeg, targetTelemetry.lonDeg, targetTelemetry.elevMeters || 0);
    const rot = Astronomy.Rotation_EQJ_HOR(aTime, obs).rot;
    _starMat4.set(
      -rot[1][0], -rot[1][1], -rot[1][2], 0,
      rot[2][0],  rot[2][1],  rot[2][2],  0,
      rot[0][0],  rot[0][1],  rot[0][2],  0,
      0,          0,          0,          1
    );
    starDome.quaternion.setFromRotationMatrix(_starMat4);
    starMat.opacity = THREE.MathUtils.clamp(0.45 + starExposureDeltaEV * 0.20, 0.14, 1.0);

    // 2. Exact camera-relative target placement at D_SAFE = 10.0 preserving EXACT angular diameter
    const targetDir = targetTelemetry.targetDirHoriz;
    const angRadiusRad = THREE.MathUtils.degToRad(Math.max(0.0001, targetTelemetry.angularDiameterDeg * 0.5));
    const rSafe = D_SAFE * Math.tan(angRadiusRad);
    const tPosX = targetDir.x * D_SAFE;
    const tPosY = targetDir.y * D_SAFE;
    const tPosZ = targetDir.z * D_SAFE;

    const sunHoriz = targetTelemetry.sunDirHoriz || _upY;
    issSunLight.position.copy(sunHoriz).multiplyScalar(30);

    // --- PHOTOREALISTIC PBR ISS RENDERING ---
    if (targetTelemetry.targetId === 'iss') {
      planetGroup.visible = false;
      galileanGroup.visible = false;
      issGroup.visible = true;

      issGroup.position.set(tPosX, tPosY, tPosZ);
      issGroup.scale.setScalar(rSafe);

      // Authentic LVLH orbital orientation (+Z = velocity, -Y = nadir toward Earth, +X = starboard truss)
      const nadir = targetTelemetry.nadirDirHoriz || _upY;
      _issZ.copy(targetTelemetry.velDirHoriz || targetDir).normalize();
      _issY.copy(nadir).negate().normalize();
      _issX.crossVectors(_issY, _issZ);
      if (_issX.lengthSq() < 1e-6) _issX.set(1, 0, 0);
      else _issX.normalize();
      _issY.crossVectors(_issZ, _issX).normalize();
      _issMat.makeBasis(_issX, _issY, _issZ);
      issGroup.quaternion.setFromRotationMatrix(_issMat);

      // Nadir-directed cool-blue Earthshine reflects strictly upward from Earth onto ISS underside!
      issEarthshineDir.position.copy(nadir).multiplyScalar(25);
      const sf = targetTelemetry.sunlitFactor ?? 1.0;
      if (sf > 0.92) {
        issSunLight.color.setRGB(1.0, 0.99, 0.95);
        issSunLight.intensity = 7.4; // Harsh blazing orbital sunlight for authentic metallic specular glints!
        issEarthshineDir.intensity = 0.48;
        vacuumAmbient.intensity = 0.025;
      } else if (sf > 0.04) {
        // Warm coppery sunset penumbra passing through Earth's stratosphere
        issSunLight.color.setRGB(1.0, 0.52 + 0.46 * sf, 0.22 + 0.74 * sf);
        issSunLight.intensity = 7.4 * sf;
        issEarthshineDir.intensity = 0.34;
        vacuumAmbient.intensity = 0.02;
      } else {
        // Deep Earth shadow -> dramatic dark silhouette with faint blue Earthshine
        issSunLight.intensity = 0.0;
        issEarthshineDir.intensity = 0.26;
        vacuumAmbient.intensity = 0.018;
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

    _poleQuat.setFromUnitVectors(_upY, targetTelemetry.poleDirHoriz || _upY);
    _spinQuat.setFromAxisAngle(_upY, targetTelemetry.spinAngleRad || 0);
    planetGroup.quaternion.copy(_poleQuat).multiply(_spinQuat);

    planetMesh.scale.set(1.0, 1.0 - obl, 1.0);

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

    // Jupiter's 4 real-time Galilean Moons + Real-Time Transit Shadow Uniforms + Jovian Eclipse!
    if (targetTelemetry.targetId === 'jupiter' && Array.isArray(targetTelemetry.jupiterMoons)) {
      galileanGroup.visible = true;
      issSunLight.color.setRGB(1.0, 0.99, 0.97);
      issSunLight.intensity = 3.6;
      issEarthshineDir.intensity = 0.0;
      vacuumAmbient.intensity = 0.02;

      const minMoonR = D_SAFE * Math.tan(THREE.MathUtils.degToRad(0.42 / 3600));
      for (let i = 0; i < 4; i++) {
        const md = targetTelemetry.jupiterMoons[i];
        const mesh = galileanMeshes[i];
        if (!md || !mesh) continue;

        mesh.position.set(
          tPosX + md.posHorizRj.x * rSafe,
          tPosY + md.posHorizRj.y * rSafe,
          tPosZ + md.posHorizRj.z * rSafe
        );
        const moonR = Math.max(minMoonR, md.radiusRj * rSafe * 1.25);
        mesh.scale.setScalar(moonR);

        // Pass exact moon position into Jupiter's fragment shader for real-time transit shadows!
        _moonLocalTmp.copy(md.posHorizRj).applyQuaternion(_invPlanetQuat);
        planetUniforms.uMoonPosLocal.value[i].copy(_moonLocalTmp);
        planetUniforms.uMoonRadLocal.value[i] = md.radiusRj;

        // Check if this Galilean moon is currently eclipsed inside Jupiter's shadow cone!
        const projBehind = md.posHorizRj.dot(sunHoriz);
        let moonEclipsed = false;
        if (projBehind < 0) {
          const perpSq = md.posHorizRj.lengthSq() - projBehind * projBehind;
          if (perpSq < 0.96) moonEclipsed = true;
        }
        mesh.material.color.setHex(md.colorHex);
        // Bright HDR sunlit albedo radiance so Galilean moons gleam crisply & trigger Space Telescope diffraction spikes!
        mesh.material.emissive.setHex(moonEclipsed ? 0x000000 : md.colorHex);
        mesh.material.emissiveIntensity = moonEclipsed ? 0.0 : 2.15;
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
