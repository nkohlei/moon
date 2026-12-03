import * as THREE from 'three';

/**
 * Clean, Crisp Google Earth-Style Deep-Space Sky & Distant Soft Pale Earth:
 * - Pure pitch-black space (#000000) with 11,800 razor-sharp pinpoint stars.
 * - Distant Earth kept far away (~12,200 units -> zero parallax when zooming on the Moon!)
 *   with softened, muted pale natural colors, light cloud veil, and delicate pale sunlit atmosphere
 *   (matching distant Apollo / LRO photography—never overly dark blue or harsh).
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
  });

  return new THREE.Points(geo, mat);
}

// Soften and mute /earth_8k.png into a pale, atmospheric, non-sharp distant Earth texture
// (lifts dark navy oceans into soft pale slate-blue, desaturates primary colors, softens continents, adds wispy cloud veil)
function createSoftPaleEarthTexture(sourceImg) {
  const w = 1024;
  const h = 512;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');

  // 1. Soft atmospheric optical blur so distant Earth details are naturally soft, never sharp
  ctx.filter = 'blur(2.2px) saturate(0.56) brightness(1.16) contrast(0.84)';
  ctx.drawImage(sourceImg, 0, 0, w, h);
  ctx.filter = 'none';

  // 2. Lift deep navy shadows gently into a pale, hazy atmospheric blue-grey (not dark saturated blue!)
  const imgData = ctx.getImageData(0, 0, w, h);
  const d = imgData.data;
  for (let i = 0; i < d.length; i += 4) {
    let r = d[i];
    let g = d[i + 1];
    let b = d[i + 2];

    // Soft atmospheric airlight veil (Rayleigh haze scatter across entire illuminated disc)
    const lum = r * 0.299 + g * 0.587 + b * 0.114;
    // Desaturate gently toward pale neutral-cool daylight
    const sat = 0.62;
    r = lum + (r - lum) * sat;
    g = lum + (g - lum) * sat;
    b = lum + (b - lum) * sat;

    // Lift dark oceans noticeably so Earth's blue is pale & dusty rather than deep navy
    const darkLift = Math.max(0, 1 - lum / 150);
    r = Math.min(242, r + darkLift * 54 + 14);
    g = Math.min(244, g + darkLift * 68 + 18);
    b = Math.min(248, b + darkLift * 84 + 24);

    d[i] = r;
    d[i + 1] = g;
    d[i + 2] = b;
  }
  ctx.putImageData(imgData, 0, 0);

  // 3. Subtle wispy high-altitude cloud streaks for soft distant atmospheric depth
  ctx.save();
  ctx.filter = 'blur(4px)';
  ctx.globalCompositeOperation = 'screen';
  for (let i = 0; i < 42; i++) {
    const cx = ((i * 197 + 63) % w);
    const cy = 70 + ((i * 131 + 29) % (h - 140));
    const rx = 38 + ((i * 53) % 95);
    const ry = 8 + ((i * 29) % 20);
    const rot = (((i * 17) % 10) - 5) * 0.04;
    const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, rx);
    grad.addColorStop(0, 'rgba(235, 240, 246, 0.20)');
    grad.addColorStop(0.55, 'rgba(225, 232, 242, 0.09)');
    grad.addColorStop(1, 'rgba(220, 230, 240, 0)');
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(rot);
    ctx.scale(1, ry / rx);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(0, 0, rx, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  ctx.restore();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  return tex;
}

export function createSpaceEnvironment(scene, initialEphemeris = null) {
  scene.background = new THREE.Color(0x000000);

  const starTex = createCrispStarTexture();

  // 3 clean, crisp Google Earth-style magnitude tiers (total ~11,800 pinpoint stars)
  const faintStars = buildStarLayer(9200, 1.4, 0.18, 0.52, starTex, 0.32);
  const mediumStars = buildStarLayer(2200, 2.2, 0.45, 0.85, starTex, 0.22);
  const brightStars = buildStarLayer(380, 3.3, 0.78, 1.00, starTex, 0.14);

  scene.add(faintStars);
  scene.add(mediumStars);
  scene.add(brightStars);

  // Physical starfield exposure & solar-glare suppression (magnitude-ordered fade!)
  // At nominal (evDelta=0, sunGlare=0): preserves exact default look.
  // When looking into the blazing Sun or shooting fast shutter / low ISO: faint stars vanish first, then medium, then bright!
  // At long exposure / high ISO: all 11,800 stars intensify naturally.
  let smoothedSunGlare = 0;

  function setStarExposure(evDelta = 0, sunGlare = 0, isPhotoMode = false) {
    smoothedSunGlare += (THREE.MathUtils.clamp(sunGlare, 0, 1) - smoothedSunGlare) * 0.14;

    // Real solar glare suppresses stars strongly in normal view and realistically in manual photo mode
    const glareStops = smoothedSunGlare * (isPhotoMode ? 1.65 : 2.85);
    const effEV = evDelta - glareStops;

    // Calibrated reference density & brightness:
    // - At -2.0 EV (1/1000 s · ISO 100 Apollo daylight): nearly zero stars (authentic pitch-black sky)
    // - At  0.0 EV (nominal): restrained, natural space starfield
    // - At +3..+12 EV (long exposure / high ISO): rich deep-space starfield & galactic band
    const faintVis = THREE.MathUtils.clamp(Math.pow(2, (effEV - 1.35) * 0.88), 0, 0.92);
    const medVis = THREE.MathUtils.clamp(Math.pow(2, (effEV - 0.55) * 0.80), 0, 0.96);
    const brightVis = THREE.MathUtils.clamp(Math.pow(2, (effEV + 0.30) * 0.74), 0, 1.0);

    const longExpBoost = THREE.MathUtils.clamp((effEV - 1.0) / 4.8, 0, 1);

    faintStars.material.opacity = faintVis * 0.88;
    faintStars.material.size = 1.35 + longExpBoost * 0.45;
    faintStars.visible = faintStars.material.opacity > 0.015;

    mediumStars.material.opacity = medVis * 0.90;
    mediumStars.material.size = 2.1 + longExpBoost * 0.6;
    mediumStars.visible = mediumStars.material.opacity > 0.015;

    brightStars.material.opacity = brightVis * 0.95;
    brightStars.material.size = 3.2 + longExpBoost * 0.85;
    brightStars.visible = brightStars.material.opacity > 0.015;
  }

  // Distant Soft Pale Atmospheric Earth (always kept at EARTH_FAR_DISTANCE = 12,200 -> ZERO parallax on Moon zoom!)
  const earthGroup = new THREE.Group();
  earthGroup.name = 'DistantAtmosphericEarth';
  earthGroup.position.set(-2800, 1400, 11800);
  scene.add(earthGroup);

  const sunDirUniform = {
    value: initialEphemeris ? initialEphemeris.sunDirScene.clone() : new THREE.Vector3(-1, 0, 0),
  };

  let earthMesh = null;

  // Load /earth_8k.png -> soften & pale-grade it once for authentic distant atmospheric look
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => {
    const paleTex = createSoftPaleEarthTexture(img);

    const earthMat = new THREE.ShaderMaterial({
      uniforms: {
        uMap: { value: paleTex },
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
        uniform sampler2D uMap;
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
          // Pitch-black night hemisphere: zero ambient floor on dark side, clean realistic terminator
          float diffuse = smoothstep(0.0, 0.92, NdotL);
          float litMask = smoothstep(0.01, 0.26, NdotL);

          vec3 baseCol = texture2D(uMap, vUv).rgb;

          // Pale misty atmospheric veil strictly on the sunlit limb (never bleeds onto night side!)
          float fresnel = pow(1.0 - max(dot(N, V), 0.0), 2.5);
          vec3 paleAtmo = vec3(0.62, 0.72, 0.84) * fresnel * litMask * 0.54;

          // Zero ambient floor -> Earth's dark hemisphere is pure #000000 pitch black
          vec3 col = baseCol * (diffuse * 1.18) + paleAtmo;

          gl_FragColor = vec4(col, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });

    earthMesh = new THREE.Mesh(
      new THREE.SphereGeometry(EARTH_FAR_RADIUS, 64, 64),
      earthMat
    );
    earthGroup.add(earthMesh);

    // Very delicate, pale atmospheric outer rim (sunlit side ONLY — soft hazy edge, zero bright glow!)
    const rimMat = new THREE.ShaderMaterial({
      uniforms: { uSunDir: sunDirUniform },
      transparent: true,
      depthWrite: false,
      side: THREE.BackSide,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        #include <common>
        #include <logdepthbuf_pars_vertex>
        varying vec3 vWorldNormal;
        varying vec3 vWorldPos;
        void main() {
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
        uniform vec3 uSunDir;
        varying vec3 vWorldNormal;
        varying vec3 vWorldPos;
        void main() {
          #include <logdepthbuf_fragment>
          vec3 N = normalize(vWorldNormal);
          vec3 V = normalize(cameraPosition - vWorldPos);
          vec3 L = normalize(uSunDir);
          float viewDot = clamp(dot(-N, V), 0.0, 1.0);
          float rim = pow(clamp(1.0 - viewDot, 0.0, 1.0), 4.4);
          float sunMask = smoothstep(0.02, 0.34, dot(N, L));
          float alpha = rim * sunMask * 0.40;
          if (alpha < 0.002) discard;
          vec3 paleSky = vec3(0.66, 0.76, 0.88);
          gl_FragColor = vec4(paleSky * alpha, alpha);
        }
      `,
    });

    const rimMesh = new THREE.Mesh(
      new THREE.SphereGeometry(EARTH_FAR_RADIUS * 1.045, 48, 48),
      rimMat
    );
    earthGroup.add(rimMesh);
  };
  img.src = '/earth_8k.png';

  function update(ephemeris) {
    if (ephemeris) {
      // Keep Earth at EARTH_FAR_DISTANCE (12,200) -> ZERO parallax on Moon zoom,
      // while direction & axial rotation follow real-time ephemeris!
      earthGroup.position.copy(ephemeris.earthDirScene).multiplyScalar(EARTH_FAR_DISTANCE);
      earthGroup.quaternion.copy(ephemeris.earthQuaternion);
      sunDirUniform.value.copy(ephemeris.sunDirScene);
    }
  }

  if (initialEphemeris) update(initialEphemeris);

  return { earthGroup, update, setStarExposure };
}
