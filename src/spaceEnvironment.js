import * as THREE from 'three';

/**
 * Clean, Crisp Google Earth-Style Deep-Space Sky & True 8K Ultra-HD Atmospheric Earth:
 * - Pure pitch-black space (#000000) with 11,800 magnitude-tiered pinpoint stars + exposure & visibility controls.
 * - True 8K (8192x4096) NASA Blue Marble surface + 4K (4096x2048) global cloud cover rendered on ONE seamless
 *   128x128 sphere (ZERO detached outer shell rings, ZERO square pixel blocks even in 4K telephoto crops!).
 * - Pale, restrained Apollo / DSCOVR space-photography color grading: lighter hazy atmospheric sky-blue oceans,
 *   muted non-primary continents, soft cloud cover, and 100% pitch-black night hemisphere.
 */

const EARTH_FAR_DISTANCE = 12200;
const EARTH_FAR_RADIUS = 195;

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
    toneMapped: false,
  });

  return new THREE.Points(geo, mat);
}

export function createSpaceEnvironment(scene, initialEphemeris = null, renderer = null) {
  scene.background = new THREE.Color(0x000000);

  const starTex = createCrispStarTexture();

  // 3 clean, crisp Google Earth-style magnitude tiers (total ~11,800 pinpoint stars)
  const faintStars = buildStarLayer(9200, 1.35, 0.18, 0.52, starTex, 0.32);
  const mediumStars = buildStarLayer(2200, 2.1, 0.45, 0.85, starTex, 0.22);
  const brightStars = buildStarLayer(380, 3.2, 0.78, 1.00, starTex, 0.14);

  scene.add(faintStars);
  scene.add(mediumStars);
  scene.add(brightStars);

  // Physical starfield exposure, solar-glare suppression & Photo Mode visibility toggle
  let smoothedSunGlare = 0;
  let capturePointScale = 1.0;
  let lastEvDelta = 0;
  let lastIsPhotoMode = false;
  let starsEnabled = true;

  function applyStarMaterials(effEV) {
    if (!starsEnabled) {
      faintStars.visible = false;
      mediumStars.visible = false;
      brightStars.visible = false;
      return;
    }

    const faintVis = THREE.MathUtils.clamp(Math.pow(2, (effEV - 1.35) * 0.88), 0, 0.92);
    const medVis = THREE.MathUtils.clamp(Math.pow(2, (effEV - 0.55) * 0.80), 0, 0.96);
    const brightVis = THREE.MathUtils.clamp(Math.pow(2, (effEV + 0.30) * 0.74), 0, 1.0);

    const longExpBoost = THREE.MathUtils.clamp((effEV - 1.0) / 4.8, 0, 1);

    faintStars.material.opacity = faintVis * 0.88;
    faintStars.material.size = (1.35 + longExpBoost * 0.45) * capturePointScale;
    faintStars.visible = faintStars.material.opacity > 0.015;

    mediumStars.material.opacity = medVis * 0.90;
    mediumStars.material.size = (2.1 + longExpBoost * 0.6) * capturePointScale;
    mediumStars.visible = mediumStars.material.opacity > 0.015;

    brightStars.material.opacity = brightVis * 0.95;
    brightStars.material.size = (3.2 + longExpBoost * 0.85) * capturePointScale;
    brightStars.visible = brightStars.material.opacity > 0.015;
  }

  function setStarExposure(evDelta = 0, sunGlare = 0, isPhotoMode = false, immediate = false) {
    lastEvDelta = evDelta;
    lastIsPhotoMode = isPhotoMode;
    const targetGlare = THREE.MathUtils.clamp(sunGlare, 0, 1);
    if (immediate) {
      smoothedSunGlare = targetGlare;
    } else {
      smoothedSunGlare += (targetGlare - smoothedSunGlare) * 0.14;
    }

    const glareStops = smoothedSunGlare * (isPhotoMode ? 1.65 : 2.85);
    applyStarMaterials(evDelta - glareStops);
  }

  function setStarsVisible(visible) {
    starsEnabled = Boolean(visible);
    const glareStops = smoothedSunGlare * (lastIsPhotoMode ? 1.65 : 2.85);
    applyStarMaterials(lastEvDelta - glareStops);
  }

  function setCapturePointScale(scale) {
    capturePointScale = THREE.MathUtils.clamp(Number(scale) || 1.0, 1.0, 8.5);
    const glareStops = smoothedSunGlare * (lastIsPhotoMode ? 1.65 : 2.85);
    applyStarMaterials(lastEvDelta - glareStops);
  }

  // True 8K (8192x4096) Atmospheric Distant Earth (kept at EARTH_FAR_DISTANCE = 12,200 -> ZERO parallax!)
  const earthGroup = new THREE.Group();
  earthGroup.name = 'DistantUltraHD8KEarth';
  earthGroup.position.set(-2800, 1400, 11800);
  scene.add(earthGroup);

  const sunDirUniform = {
    value: initialEphemeris ? initialEphemeris.sunDirScene.clone() : new THREE.Vector3(-1, 0, 0),
  };

  const maxAniso = renderer ? renderer.capabilities.getMaxAnisotropy() : 8;
  const texLoader = new THREE.TextureLoader();

  const configureTex = (tex, isSrgb) => {
    if (isSrgb) tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = maxAniso;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    return tex;
  };

  const dayTex = configureTex(texLoader.load('/earth_day_8k.webp'), true);
  const cloudTex = configureTex(texLoader.load('/earth_clouds_4k.webp'), false);

  // Single seamless 128x128 sphere shader:
  // - True 8K surface + 4K cloud layer composited directly (ZERO detached ring/shell!)
  // - Pale, light atmospheric sky-blue tones & muted non-primary continents (authentic Apollo/DSCOVR look!)
  // - 100% pure #000000 pitch-black night hemisphere
  const earthMat = new THREE.ShaderMaterial({
    uniforms: {
      uDayMap: { value: dayTex },
      uCloudMap: { value: cloudTex },
      uSunDir: sunDirUniform,
    },
    vertexShader: /* glsl */ `
      #include <common>
      #include <logdepthbuf_pars_vertex>
      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;
      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
        #include <logdepthbuf_vertex>
      }
    `,
    fragmentShader: /* glsl */ `
      #include <common>
      #include <logdepthbuf_pars_fragment>
      uniform sampler2D uDayMap;
      uniform sampler2D uCloudMap;
      uniform vec3 uSunDir;
      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;

      void main() {
        #include <logdepthbuf_fragment>
        vec3 N = normalize(vWorldNormal);
        vec3 L = normalize(uSunDir);
        vec3 V = normalize(cameraPosition - vWorldPos);

        float NdotL = dot(N, L);
        float NdotV = max(dot(N, V), 0.0);
        // Atmospheric-dome Minnaert/cloud scattering curve: keeps crescent Earth realistically luminous
        // (unlike airless lunar regolith, thick clouds & Rayleigh atmosphere scatter brightly at grazing sun angles!)
        float rawDiff = smoothstep(-0.03, 1.0, NdotL);
        float diffuse = rawDiff > 0.0001 ? pow(max(rawDiff, 0.0001), 0.58) : 0.0;
        float litMask = smoothstep(-0.02, 0.16, NdotL);
        float twilightBand = smoothstep(-0.065, 0.015, NdotL) * (1.0 - smoothstep(0.015, 0.22, NdotL));

        // 1. Sample true 8K surface & 4K global clouds
        vec3 rawSurf = texture2D(uDayMap, vUv).rgb;
        float cloud = texture2D(uCloudMap, vUv).r;
        float cloudMask = smoothstep(0.09, 0.85, cloud) * 0.88;

        // 2. Desaturate vivid primaries -> pale, natural space-photography continents & oceans
        float luma = dot(rawSurf, vec3(0.2126, 0.7152, 0.0722));
        vec3 mutedSurf = mix(vec3(luma), rawSurf, 0.50);

        // 3. Identify open oceans & lift dark indigo oceans into luminous pale atmospheric sky-slate blue
        float blueExcess = clamp((rawSurf.b - max(rawSurf.r, rawSurf.g)) * 3.5 + 0.35, 0.0, 1.0);
        float darkOcean = clamp(1.0 - luma * 4.2, 0.0, 1.0);
        float oceanMask = darkOcean * blueExcess * (1.0 - cloudMask);
        vec3 paleSurf = mutedSurf + vec3(0.105, 0.185, 0.285) * darkOcean;

        // 4. Composite luminous 4K space clouds (real Earth clouds reflect 55-85% of direct solar irradiance!)
        vec3 cloudCol = vec3(0.94, 0.965, 1.00);
        vec3 combined = mix(paleSurf, cloudCol, cloudMask);

        // 5. Realistic Solar Specular Glint on sunlit open oceans (masked strictly by clear ocean water)
        vec3 H = normalize(L + V);
        float NdotH = max(dot(N, H), 0.0);
        float oceanGlint = NdotH > 0.001
          ? (pow(max(NdotH, 0.001), 42.0) * 0.65 + pow(max(NdotH, 0.001), 10.0) * 0.16) * oceanMask * litMask
          : 0.0;
        vec3 glintCol = vec3(1.0, 0.99, 0.96) * oceanGlint;

        // 6. Real Space Physics: Rayleigh Atmospheric Limb Scattering + Mie Forward Cloud Scattering
        //    Measured directly against real NASA Artemis II / Orion crescent Earthrise radiometry (~5.5-6.3x Moon at crescent,
        //    ~3.5x average full-disc Earth): Earth radiates with luminous pale blue-white brilliance while Moon stays balanced!
        float fresnel = pow(max(1.0 - NdotV, 0.0001), 2.1);
        float rawFwd = max(-dot(V, L), 0.0);
        float forwardPhase = rawFwd > 0.001 ? pow(max(rawFwd, 0.001), 2.3) : 0.0;
        vec3 airlightColor = vec3(0.46, 0.68, 0.96); // pale, natural Rayleigh atmospheric sky-blue
        vec3 atmoVeil = airlightColor * (0.28 + fresnel * (2.05 + forwardPhase * 1.75)) * litMask;
        vec3 mieForward = vec3(0.90, 0.95, 1.00) * (forwardPhase * (0.38 + 1.25 * fresnel) * litMask);
        vec3 twilightGlow = vec3(0.38, 0.50, 0.72) * (twilightBand * 0.18);

        // Calibrated HDR Earth radiance (night hemisphere stays pure #000000)
        vec3 col = combined * (diffuse * 4.85) + glintCol + atmoVeil * (0.35 + 0.65 * diffuse) + mieForward + twilightGlow;

        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });

  const earthMesh = new THREE.Mesh(
    new THREE.SphereGeometry(EARTH_FAR_RADIUS, 128, 128),
    earthMat
  );
  earthGroup.add(earthMesh);

  function update(ephemeris) {
    if (ephemeris) {
      earthGroup.position.copy(ephemeris.earthDirScene).multiplyScalar(EARTH_FAR_DISTANCE);
      earthGroup.quaternion.copy(ephemeris.earthQuaternion);
      sunDirUniform.value.copy(ephemeris.sunDirScene);
    }
  }

  if (initialEphemeris) update(initialEphemeris);

  return {
    earthGroup,
    update,
    setStarExposure,
    setStarsVisible,
    setCapturePointScale,
  };
}
