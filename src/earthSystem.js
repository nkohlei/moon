import * as THREE from 'three';

/**
 * Photorealistic Real-Scale 3D Earth in the Lunar Sky (Apollo 8 / LRO Earthrise fidelity).
 * Positioned at its exact real-time selenocentric distance (~356,500 – 406,700 km -> ~1.9° angular size),
 * true optical libration coordinates, real 23.44° axial obliquity, and live UTC Greenwich Sidereal rotation!
 *
 * Layers:
 *  1. NASA Blue Marble day surface + ocean specular glint + subtle night-side city lights (custom shader)
 *  2. Thin NASA atmospheric cloud shell (slightly above surface, lit by real Sun vector)
 *  3. Physically restrained Rayleigh atmospheric limb halo (ONLY visible on Earth's sunlit crescent!)
 */
export function createEarthSystem(scene, initialEphemeris, renderer) {
  const earthGroup = new THREE.Group();
  earthGroup.name = 'RealTimeAstronomicalEarth';

  const earthRadius = initialEphemeris.earthRadiusUnits; // ~18.335 units (6371 km at Moon=5 scale)
  const loader = new THREE.TextureLoader();
  const maxAniso = renderer ? Math.min(8, renderer.capabilities.getMaxAnisotropy()) : 4;

  const loadTex = (url, isSrgb = true) => {
    const tex = loader.load(url);
    if (isSrgb) tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = maxAniso;
    return tex;
  };

  const dayTex = loadTex('/earth/earth_day.webp', true);
  const nightTex = loadTex('/earth/earth_night.webp', true);
  const specTex = loadTex('/earth/earth_specular.webp', false);
  const cloudTex = loadTex('/earth/earth_clouds.webp', true);

  const sunDirUniform = { value: initialEphemeris.sunDirScene.clone() };

  // 1. Photorealistic Day / Ocean Specular / Night Lights Earth Surface Shader
  const earthSurfaceMat = new THREE.ShaderMaterial({
    uniforms: {
      uDayMap: { value: dayTex },
      uNightMap: { value: nightTex },
      uSpecMap: { value: specTex },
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
      uniform sampler2D uNightMap;
      uniform sampler2D uSpecMap;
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
        float dayMask = smoothstep(-0.08, 0.14, NdotL);
        float diffuse = max(NdotL, 0.0);

        vec3 dayColor = texture2D(uDayMap, vUv).rgb;
        vec3 nightColor = texture2D(uNightMap, vUv).rgb;
        float oceanMask = texture2D(uSpecMap, vUv).r;

        // Subtle solar glint on oceans
        vec3 H = normalize(L + V);
        float spec = pow(max(dot(N, H), 0.0), 38.0) * oceanMask * 0.42 * dayMask;

        // Subtle Rayleigh blue scatter near Earth's sunlit limb & delicate atmospheric terminator
        float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.0);
        vec3 limbScatter = vec3(0.28, 0.56, 0.96) * fresnel * smoothstep(-0.10, 0.32, NdotL) * 0.62;
        float twilight = exp(-pow((NdotL + 0.01) / 0.07, 2.0));
        vec3 twilightTint = vec3(0.32, 0.24, 0.28) * twilight * 0.05;

        // Day radiance calibrated cleanly for ACESFilmicToneMapping (matches sunlit Moon contrast)
        vec3 litDay = dayColor * (diffuse * 1.78 + 0.010) + vec3(spec) + limbScatter + twilightTint;

        // Restrained city lights only on the genuinely dark night hemisphere
        float nightMask = smoothstep(0.04, -0.18, NdotL);
        vec3 litNight = nightColor * nightMask * 0.36;

        vec3 color = litDay + litNight;
        gl_FragColor = vec4(color, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });

  const earthGeo = new THREE.SphereGeometry(earthRadius, 64, 64);
  const earthMesh = new THREE.Mesh(earthGeo, earthSurfaceMat);
  earthGroup.add(earthMesh);

  // 2. Thin Cloud Layer (sits ~1.2% above Earth radius, illuminated by exact Sun vector)
  const cloudMat = new THREE.ShaderMaterial({
    uniforms: {
      uCloudMap: { value: cloudTex },
      uSunDir: sunDirUniform,
    },
    transparent: true,
    depthWrite: false,
    vertexShader: /* glsl */ `
      #include <common>
      #include <logdepthbuf_pars_vertex>
      varying vec2 vUv;
      varying vec3 vWorldNormal;
      void main() {
        vUv = uv;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        #include <logdepthbuf_vertex>
      }
    `,
    fragmentShader: /* glsl */ `
      #include <common>
      #include <logdepthbuf_pars_fragment>
      uniform sampler2D uCloudMap;
      uniform vec3 uSunDir;
      varying vec2 vUv;
      varying vec3 vWorldNormal;
      void main() {
        #include <logdepthbuf_fragment>
        vec4 c = texture2D(uCloudMap, vUv);
        float NdotL = dot(normalize(vWorldNormal), normalize(uSunDir));
        float lit = max(NdotL, 0.0);
        float alpha = c.a * smoothstep(-0.10, 0.12, NdotL) * 0.78;
        if (alpha < 0.004) discard;
        vec3 col = c.rgb * (lit * 1.48 + 0.04);
        gl_FragColor = vec4(col, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });

  const cloudMesh = new THREE.Mesh(
    new THREE.SphereGeometry(earthRadius * 1.011, 48, 48),
    cloudMat
  );
  earthGroup.add(cloudMesh);

  // 3. Delicate Physical Rayleigh Atmosphere Outer Limb Rim (BackSide, sunlit crescent ONLY!)
  const atmoMat = new THREE.ShaderMaterial({
    uniforms: {
      uSunDir: sunDirUniform,
    },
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

        // BackSide normal faces outward; rim intensity peaks cleanly at the grazing limb
        float viewDot = clamp(dot(-N, V), 0.0, 1.0);
        float rim = pow(clamp(1.0 - viewDot, 0.0, 1.0), 4.2);
        float sunMask = smoothstep(-0.16, 0.32, dot(N, L));
        float intensity = rim * sunMask * 0.68;
        if (intensity < 0.002) discard;

        vec3 skyBlue = mix(vec3(0.32, 0.60, 1.0), vec3(0.68, 0.84, 1.0), rim);
        gl_FragColor = vec4(skyBlue * intensity, intensity);
      }
    `,
  });

  const atmoMesh = new THREE.Mesh(
    new THREE.SphereGeometry(earthRadius * 1.045, 48, 48),
    atmoMat
  );
  earthGroup.add(atmoMesh);

  // Apply initial real-time position & sidereal orientation
  function applyEphemeris(eph) {
    earthGroup.position.copy(eph.earthPositionScene);
    earthGroup.quaternion.copy(eph.earthQuaternion);
    sunDirUniform.value.copy(eph.sunDirScene);
  }

  applyEphemeris(initialEphemeris);
  scene.add(earthGroup);

  return {
    earthGroup,
    update: applyEphemeris,
  };
}
