import * as THREE from 'three';

/**
 * Clean, Crisp Google Earth-Style Deep-Space Sky & Native 8K Ultra-HD Distant Earth:
 * - Pure pitch-black space (#000000) with 11,800 magnitude-tiered pinpoint stars + physical exposure control.
 * - Distant Earth kept far away (12,200 units -> zero parallax when zooming on Moon), rendered directly from
 *   full-resolution native /earth_8k.png (no blur/downscale!) with pale natural shader color grading,
 *   pitch-black night hemisphere, subtle surface-integrated Fresnel haze, and ZERO detached outer rim shell!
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

  // Physical starfield exposure & solar-glare suppression (magnitude-ordered fade!)
  let smoothedSunGlare = 0;
  let capturePointScale = 1.0;
  let lastEvDelta = 0;
  let lastIsPhotoMode = false;

  function applyStarMaterials(effEV) {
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

  // Scales fixed-pixel star sprites during native 4K (3840px) sub-window capture
  // so stars keep the exact same visual prominence and exposure density as in the live viewfinder!
  function setCapturePointScale(scale) {
    capturePointScale = THREE.MathUtils.clamp(Number(scale) || 1.0, 1.0, 8.5);
    const glareStops = smoothedSunGlare * (lastIsPhotoMode ? 1.65 : 2.85);
    applyStarMaterials(lastEvDelta - glareStops);
  }

  // Native 8K Ultra-HD Distant Earth (kept at EARTH_FAR_DISTANCE = 12,200 -> ZERO parallax on Moon zoom!)
  const earthGroup = new THREE.Group();
  earthGroup.name = 'DistantUltraHDEarth';
  earthGroup.position.set(-2800, 1400, 11800);
  scene.add(earthGroup);

  const sunDirUniform = {
    value: initialEphemeris ? initialEphemeris.sunDirScene.clone() : new THREE.Vector3(-1, 0, 0),
  };

  const maxAniso = renderer ? renderer.capabilities.getMaxAnisotropy() : 8;

  // Load FULL NATIVE RESOLUTION /earth_8k.png directly into GPU (zero downscaling, zero blur!)
  new THREE.TextureLoader().load('/earth_8k.png', (tex) => {
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = maxAniso;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;

    // Single seamless sphere shader: full 8K sharpness, pale natural color grading,
    // pitch-black night hemisphere, and delicate surface-integrated atmospheric limb (NO detached outer shell!)
    const earthMat = new THREE.ShaderMaterial({
      uniforms: {
        uMap: { value: tex },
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
          // Strict pitch-black night hemisphere (zero ambient floor!)
          float diffuse = smoothstep(0.0, 0.90, NdotL);
          float litMask = smoothstep(0.02, 0.28, NdotL);

          // Sample full native 8K texture (linear color space after automatic sRGB decode)
          vec3 rawCol = texture2D(uMap, vUv).rgb;

          // Subtle pale natural space-photography color grading in shader (preserves 100% 8K sharpness!):
          // 1. Gently desaturate harsh primary colors toward natural pale Apollo tones
          float luma = dot(rawCol, vec3(0.2126, 0.7152, 0.0722));
          vec3 muted = mix(vec3(luma), rawCol, 0.72);

          // 2. Lift overly dark navy ocean into natural pale cerulean/slate blue
          float darkMask = clamp(1.0 - luma * 3.8, 0.0, 1.0);
          vec3 graded = muted + vec3(0.032, 0.052, 0.082) * darkMask;

          // 3. Delicate integrated Rayleigh atmospheric scatter RIGHT ON the sunlit surface edge (no separate shell!)
          float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.4);
          vec3 atmoScatter = vec3(0.45, 0.62, 0.86) * fresnel * litMask * 0.42;

          vec3 col = graded * (diffuse * 1.65) + atmoScatter;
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
  });

  function update(ephemeris) {
    if (ephemeris) {
      earthGroup.position.copy(ephemeris.earthDirScene).multiplyScalar(EARTH_FAR_DISTANCE);
      earthGroup.quaternion.copy(ephemeris.earthQuaternion);
      sunDirUniform.value.copy(ephemeris.sunDirScene);
    }
  }

  if (initialEphemeris) update(initialEphemeris);

  return { earthGroup, update, setStarExposure, setCapturePointScale };
}
