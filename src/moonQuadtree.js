import * as THREE from 'three';

/**
 * Dual-Tier Spherical Quadtree LOD Streaming Engine + Zero-Shadow 4K Physical Capture Preloader.
 *
 * 1. Physical Zero-Shadow Mode (Default Normal Mode & STRICTLY enforced in Photo Mode):
 *    - Streams NASA/ASU LROC QuickMap `wac_albedo` (512x512, photometrically normalized
 *      ZERO-SHADOW albedo up to z=8 / 262K / 41 m/px) strictly inside the clean latitude band
 *      +68°N..-68°S (zero polar dropout black bands; poles render seamlessly via 8K moon_8k_lroc.webp).
 *    - Fused seamlessly in `lunarMaterial.js` with 8K true-color chromaticity + 8K NASA LOLA LDEM_64
 *      normals + 4K 12-bit LOLA GPU ray-marched live solar cast shadows!
 *
 * 2. Ultra Harita Survey Mode (Ultra Harita ON & Photo Mode OFF):
 *    - Streams LROC QuickMap `wac_nac_nacroi` (512x512, z=3..15, down to 0.33 m/px NAC!).
 *    - Whenever Photo Mode is enabled or a 4K photo is captured, baked-shadow survey tiles are
 *      strictly disabled so ALL photos are computed 100% from scratch with live Sun ray-marching.
 */

const QUICKMAP_ALBEDO_BASE =
  'https://lroc-tiles.quickmap.io/tiles/wac_albedo/lunar-eqc';
const QUICKMAP_ULTRA_BASE =
  'https://lroc-tiles.quickmap.io/tiles/wac_nac_nacroi/lunar-eqc';

const ALBEDO_LABELS = {
  3: 'LRO 8K · Fiziksel Albedo',
  4: 'LROC 16K · 660 m/px',
  5: 'LROC 32K · 330 m/px',
  6: 'LROC 65K · 165 m/px',
  7: 'LROC 131K · 83 m/px',
  8: 'LROC 262K · 41 m/px',
};

const QUICKMAP_LABELS = {
  3: 'LROC ULTRA · 8K (1.3 km/px)',
  4: 'LROC ULTRA · 16K (660 m/px)',
  5: 'LROC ULTRA · 32K (330 m/px)',
  6: 'LROC ULTRA · 65K (165 m/px)',
  7: 'LROC ULTRA · 131K (83 m/px)',
  8: 'LROC ULTRA · 262K (41 m/px)',
  9: 'LROC ULTRA · 524K (21 m/px)',
  10: 'LROC NAC · 1M (10 m/px)',
  11: 'LROC NAC · 2M (5.2 m/px)',
  12: 'LROC NAC · 4M (2.6 m/px)',
  13: 'LROC NAC · 8M (1.3 m/px)',
  14: 'LROC NAC · 16M (0.65 m/px)',
  15: 'LROC NAC · 33M (0.33 m/px)',
};

// Clean polar-free colatitude range for `wac_albedo` (+68°N -> theta=22°, -68°S -> theta=158°)
const ALBEDO_MIN_THETA = THREE.MathUtils.degToRad(22);
const ALBEDO_MAX_THETA = THREE.MathUtils.degToRad(158);

function buildLocalOriginPatchGeometry(
  r,
  segs,
  phiStart,
  phiLen,
  thetaStart,
  thetaLen,
  localCenter,
  vBottom = 0.0
) {
  const verts = [];
  const norms = [];
  const uvs = [];
  const indices = [];

  for (let iy = 0; iy <= segs; iy++) {
    const vFrac = iy / segs;
    const theta = thetaStart + vFrac * thetaLen;
    const sinT = Math.sin(theta);
    const cosT = Math.cos(theta);
    const uvV = 1.0 - vFrac * (1.0 - vBottom);

    for (let ix = 0; ix <= segs; ix++) {
      const uFrac = ix / segs;
      const phi = phiStart + uFrac * phiLen;

      const nx = -Math.cos(phi) * sinT;
      const ny = cosT;
      const nz = Math.sin(phi) * sinT;

      verts.push(nx * r - localCenter.x, ny * r - localCenter.y, nz * r - localCenter.z);
      norms.push(nx, ny, nz);
      uvs.push(uFrac, uvV);
    }
  }

  const stride = segs + 1;
  for (let iy = 0; iy < segs; iy++) {
    for (let ix = 0; ix < segs; ix++) {
      const a = iy * stride + ix;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      indices.push(a, c, b);
      indices.push(b, c, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(norms, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

export function createMoonQuadtree(moonMesh, moonRadius = 5, renderer, lunarSurface = null) {
  const quadGroup = new THREE.Group();
  quadGroup.name = 'NASA_LROC_Quadtree';
  moonMesh.add(quadGroup);

  const textureLoader = new THREE.TextureLoader();
  textureLoader.setCrossOrigin('anonymous');
  const maxAniso = renderer ? renderer.capabilities.getMaxAnisotropy() : 8;

  // Rotation quaternion matching moonMesh.rotation.y = -Math.PI / 2
  const moonRotQuat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -Math.PI / 2);

  const tileCache = new Map();
  let activeLoads = 0;
  let ultraMode = false;
  let photoMode = false;
  let forceEval = false;
  let frameCounter = 0;
  let lastCamPos = new THREE.Vector3(999, 999, 999);
  let lastCamQuat = new THREE.Quaternion();
  let lastCamFov = 44;
  let pendingQueue = [];
  let maxVisibleZ = 3;

  const _frustum = new THREE.Frustum();
  const _projScreenMatrix = new THREE.Matrix4();
  const _camDir = new THREE.Vector3();

  // Active live stream mode: Photo Mode ALWAYS forces zero-shadow `wac_albedo`!
  const isSurveyUltraActive = () => ultraMode && !photoMode;

  function computeTileBounds(z, y, x, isSurveyUltra) {
    const cols = 2 * (1 << z);
    const rows = 1 << z;
    const phiStart = (x / cols) * Math.PI * 2;
    const phiLen = (1 / cols) * Math.PI * 2;
    const fullThetaLen = (1 / rows) * Math.PI;

    // Both QuickMap `wac_albedo` and `wac_nac_nacroi` lunar-eqc matrices start at +75.0°N (theta = PI/12)!
    const thetaOrigin = Math.PI / 12;
    const rawThetaStart = thetaOrigin + (y / rows) * Math.PI;
    const rawThetaEnd = rawThetaStart + fullThetaLen;

    if (rawThetaStart >= Math.PI - 1e-6) return null;

    // For shadow-free `wac_albedo`, strictly stay inside the clean +68°N..-68°S band (zero polar black dropouts!)
    if (!isSurveyUltra && (rawThetaStart < ALBEDO_MIN_THETA || rawThetaEnd > ALBEDO_MAX_THETA)) {
      return null;
    }

    const thetaStart = rawThetaStart;
    const thetaEnd = Math.min(Math.PI, rawThetaEnd);
    const thetaLen = thetaEnd - thetaStart;
    const vBottom = 1.0 - thetaLen / fullThetaLen;

    const midPhi = phiStart + phiLen * 0.5;
    const midTheta = thetaStart + thetaLen * 0.5;

    const localCenter = new THREE.Vector3(
      -Math.cos(midPhi) * Math.sin(midTheta),
      Math.cos(midTheta),
      Math.sin(midPhi) * Math.sin(midTheta)
    ).multiplyScalar(moonRadius);

    const worldCenter = localCenter.clone().applyQuaternion(moonRotQuat);
    const arcHeight = moonRadius * thetaLen;
    const arcWidth = moonRadius * Math.sin(midTheta) * phiLen;
    const boundRadius = Math.hypot(arcWidth, arcHeight) * 0.62;

    return {
      phiStart,
      phiLen,
      thetaStart,
      thetaLen,
      vBottom,
      localCenter,
      worldCenter,
      worldNormal: worldCenter.clone().normalize(),
      boundRadius,
      arcSize: Math.max(arcHeight, arcWidth),
      sphere: new THREE.Sphere(worldCenter, boundRadius),
    };
  }

  function tileShellRadius(z) {
    // Strictly above base sphere sagitta & strictly monotonic per zoom level -> ZERO poke-through!
    return moonRadius + (z <= 9 ? 0.00042 + (z - 2) * 0.000032 : 0.00066 + (z - 9) * 0.000010);
  }

  function createTileMaterial(z, bounds, opacity = 0.0, isSurveyUltra = false) {
    const tileBoundsVec = new THREE.Vector4(
      bounds.phiStart / (Math.PI * 2),
      bounds.phiLen / (Math.PI * 2),
      bounds.thetaStart / Math.PI,
      bounds.thetaLen / Math.PI
    );
    if (lunarSurface) {
      return lunarSurface.createMaterial(null, {
        transparent: true,
        opacity,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -(z * 2),
        polygonOffsetUnits: -(z * 2),
        tileBounds: tileBoundsVec,
        tileVBottom: bounds.vBottom,
        tileKind: isSurveyUltra ? 2.0 : 1.0,
      });
    }
    return new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.96,
      metalness: 0.0,
      transparent: true,
      opacity,
      depthWrite: false,
    });
  }

  function setMatOpacity(mat, op) {
    if (mat.uniforms && mat.uniforms.uOpacity) {
      mat.uniforms.uOpacity.value = op;
    } else {
      mat.opacity = op;
    }
  }

  function getMatOpacity(mat) {
    if (mat.uniforms && mat.uniforms.uOpacity) {
      return mat.uniforms.uOpacity.value;
    }
    return mat.opacity;
  }

  function setMatTexture(mat, tex) {
    if (mat.uniforms && mat.uniforms.uMap) {
      mat.uniforms.uMap.value = tex;
    } else {
      mat.map = tex;
      mat.needsUpdate = true;
    }
  }

  function buildTileUrl(isSurveyUltra, z, y, x) {
    const base = isSurveyUltra ? QUICKMAP_ULTRA_BASE : QUICKMAP_ALBEDO_BASE;
    return `${base}/${z + 1}/${x}/${y}.jpg`;
  }

  function createTileRecord(z, y, x, bounds, isSurveyUltra) {
    const key = `${isSurveyUltra ? 'u' : 'a'}:${z}/${y}/${x}`;
    const r = tileShellRadius(z);
    const segs = z <= 3 ? 28 : z === 4 ? 18 : z === 5 ? 14 : z <= 8 ? 10 : 8;
    const geo = buildLocalOriginPatchGeometry(
      r,
      segs,
      bounds.phiStart,
      bounds.phiLen,
      bounds.thetaStart,
      bounds.thetaLen,
      bounds.localCenter,
      bounds.vBottom
    );

    const mat = createTileMaterial(z, bounds, 0.0, isSurveyUltra);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.copy(bounds.localCenter);
    mesh.visible = false;
    mesh.renderOrder = z;
    quadGroup.add(mesh);

    const rec = {
      key,
      isSurveyUltra,
      z,
      y,
      x,
      bounds,
      mesh,
      geo,
      mat,
      texture: null,
      loaded: false,
      loading: false,
      failed: false,
      wanted: false,
      lastUsed: frameCounter,
    };
    tileCache.set(key, rec);
    return rec;
  }

  function startLoad(rec) {
    const maxConc = 14;
    if (rec.loaded || rec.loading || rec.failed || activeLoads >= maxConc) return;
    rec.loading = true;
    activeLoads++;

    const url = buildTileUrl(rec.isSurveyUltra, rec.z, rec.y, rec.x);
    textureLoader.load(
      url,
      (tex) => {
        activeLoads--;
        rec.loading = false;
        if (!tileCache.has(rec.key)) {
          tex.dispose();
          return;
        }
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.anisotropy = maxAniso;
        tex.wrapS = THREE.ClampToEdgeWrapping;
        tex.wrapT = THREE.ClampToEdgeWrapping;
        tex.generateMipmaps = true;
        tex.minFilter = THREE.LinearMipmapLinearFilter;
        rec.texture = tex;
        setMatTexture(rec.mat, tex);
        rec.loaded = true;
      },
      undefined,
      () => {
        activeLoads--;
        rec.loading = false;
        rec.failed = true;
      }
    );
  }

  function disposeRecord(rec) {
    quadGroup.remove(rec.mesh);
    rec.geo.dispose();
    rec.mat.dispose();
    if (rec.texture) rec.texture.dispose();
    tileCache.delete(rec.key);
  }

  function clearAllTiles() {
    const all = Array.from(tileCache.values());
    for (const rec of all) disposeRecord(rec);
    pendingQueue = [];
  }

  function evictOldTiles() {
    const maxCache = 240;
    if (tileCache.size <= maxCache) return;
    const candidates = [];
    tileCache.forEach((rec) => {
      if (!rec.wanted && !rec.loading) candidates.push(rec);
    });
    candidates.sort((a, b) => a.lastUsed - b.lastUsed);

    let toRemove = tileCache.size - maxCache;
    for (let i = 0; i < candidates.length && toRemove > 0; i++) {
      disposeRecord(candidates[i]);
      toRemove--;
    }
  }

  function evaluateNode(z, y, x, camera, fovFactor, horizonCos, minZ, maxZ, splitPx, isSurveyUltra) {
    const key = `${isSurveyUltra ? 'u' : 'a'}:${z}/${y}/${x}`;
    const existing = tileCache.get(key);

    // Check full unclipped parent traversal bounds so a z=2/3 tile spanning polar edge still traverses children inside +68..-68!
    const rawRows = 1 << z;
    const rawThetaStart = Math.PI / 12 + (y / rawRows) * Math.PI;
    const rawThetaEnd = rawThetaStart + Math.PI / rawRows;
    if (rawThetaStart >= Math.PI - 1e-6) return true;
    if (!isSurveyUltra && (rawThetaEnd <= ALBEDO_MIN_THETA || rawThetaStart >= ALBEDO_MAX_THETA)) {
      return true;
    }

    const bounds = existing ? existing.bounds : computeTileBounds(z, y, x, isSurveyUltra);

    // For parent traversal when tile partially crosses +68/-68, compute a quick rough sphere for frustum/subdivide
    let testSphere, testCenter, testNormal, testBoundR, testArcSize;
    if (bounds) {
      testSphere = bounds.sphere;
      testCenter = bounds.worldCenter;
      testNormal = bounds.worldNormal;
      testBoundR = bounds.boundRadius;
      testArcSize = bounds.arcSize;
    } else {
      const cols = 2 * (1 << z);
      const phiStart = (x / cols) * Math.PI * 2;
      const phiLen = (1 / cols) * Math.PI * 2;
      const thetaLen = Math.min(Math.PI, rawThetaEnd) - rawThetaStart;
      const midPhi = phiStart + phiLen * 0.5;
      const midTheta = rawThetaStart + thetaLen * 0.5;
      const lc = new THREE.Vector3(
        -Math.cos(midPhi) * Math.sin(midTheta),
        Math.cos(midTheta),
        Math.sin(midPhi) * Math.sin(midTheta)
      ).multiplyScalar(moonRadius);
      testCenter = lc.clone().applyQuaternion(moonRotQuat);
      testNormal = testCenter.clone().normalize();
      const ah = moonRadius * thetaLen;
      const aw = moonRadius * Math.sin(midTheta) * phiLen;
      testBoundR = Math.hypot(aw, ah) * 0.62;
      testArcSize = Math.max(ah, aw);
      testSphere = new THREE.Sphere(testCenter, testBoundR);
    }

    // 1. Backface horizon culling
    const angPad = Math.min(0.72, testBoundR / moonRadius + 0.06);
    if (testNormal.dot(_camDir) < horizonCos - angPad) return false;

    // 2. View frustum culling
    if (!_frustum.intersectsSphere(testSphere)) return false;

    // 3. Screen-space pixel coverage estimation
    const distToTile = Math.max(0.00015, camera.position.distanceTo(testCenter) - testBoundR * 0.55);
    const screenPixels = (testArcSize / distToTile) * fovFactor;

    const shouldSubdivide = z < maxZ && (z < minZ || screenPixels > splitPx);

    if (shouldSubdivide) {
      let allChildrenReady = true;
      for (let dy = 0; dy < 2; dy++) {
        for (let dx = 0; dx < 2; dx++) {
          const childReady = evaluateNode(
            z + 1,
            y * 2 + dy,
            x * 2 + dx,
            camera,
            fovFactor,
            horizonCos,
            minZ,
            maxZ,
            splitPx,
            isSurveyUltra
          );
          if (!childReady) allChildrenReady = false;
        }
      }

      if (bounds && z >= minZ && !allChildrenReady) {
        const rec = existing || createTileRecord(z, y, x, bounds, isSurveyUltra);
        rec.wanted = true;
        rec.lastUsed = frameCounter;
        if (!rec.loaded && !rec.loading && !rec.failed) {
          pendingQueue.push({ rec, priority: distToTile * 0.35 + z * 0.001 });
        }
        return rec.loaded;
      }
      return allChildrenReady;
    }

    if (bounds && z >= minZ) {
      const rec = existing || createTileRecord(z, y, x, bounds, isSurveyUltra);
      rec.wanted = true;
      rec.lastUsed = frameCounter;
      if (!rec.loaded && !rec.loading && !rec.failed) {
        pendingQueue.push({ rec, priority: distToTile });
      }
      return rec.loaded;
    }

    return true;
  }

  function setAtlasMode(isAtlas) {
    if (lunarSurface) {
      lunarSurface.setAtlasMode(isAtlas);
    }
  }

  function setUltraMode(isUltra) {
    const next = Boolean(isUltra);
    if (next === ultraMode) return;
    ultraMode = next;
    clearAllTiles();
    forceEval = true;
  }

  function setPhotoMode(isPhoto) {
    const next = Boolean(isPhoto);
    if (next === photoMode) return;
    const prevSurvey = isSurveyUltraActive();
    photoMode = next;
    if (isSurveyUltraActive() !== prevSurvey) {
      clearAllTiles();
      forceEval = true;
    }
  }

  function update(camera) {
    frameCounter++;
    const camDist = camera.position.length();
    const surfaceAlt = camDist - moonRadius;
    const surveyUltra = isSurveyUltraActive();

    // Base sphere is ALREADY crisp 8K zero-shadow NASA color albedo + 8K LOLA normals!
    // FOV-aware effective altitude ensures both close orbital flights AND Earth-based high-magnification
    // telephoto views (e.g., 100x-320x Telescope Mode at 0.16°-0.52° FOV!) stream crisp 512px LROC crater tiles!
    const fovScale = Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5)) / Math.tan(THREE.MathUtils.degToRad(22));
    const effectiveAlt = surfaceAlt * fovScale;
    const needStreaming = effectiveAlt < (surveyUltra ? 30.0 : 8.5);

    const camMoved =
      forceEval ||
      camera.position.distanceToSquared(lastCamPos) > 1e-8 ||
      Math.abs(camera.quaternion.dot(lastCamQuat)) < 0.999998 ||
      Math.abs(camera.fov - lastCamFov) > 0.002;

    if (camMoved || frameCounter % 10 === 0) {
      forceEval = false;
      lastCamPos.copy(camera.position);
      lastCamQuat.copy(camera.quaternion);
      lastCamFov = camera.fov;

      tileCache.forEach((rec) => {
        rec.wanted = false;
      });
      pendingQueue = [];

      if (needStreaming) {
        camera.updateMatrixWorld();
        _projScreenMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
        _frustum.setFromProjectionMatrix(_projScreenMatrix);
        _camDir.copy(camera.position).normalize();

        const horizonCos = Math.min(0.9995, moonRadius / Math.max(moonRadius + 0.00005, camDist));
        const fovFactor = window.innerHeight / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5)));

        const minZ = surveyUltra ? 3 : 4;
        const maxZ = surveyUltra ? 15 : 8;
        const splitPx = surveyUltra ? 220 : 280;

        for (let y = 0; y < 4; y++) {
          for (let x = 0; x < 8; x++) {
            evaluateNode(2, y, x, camera, fovFactor, horizonCos, minZ, maxZ, splitPx, surveyUltra);
          }
        }

        pendingQueue.sort((a, b) => a.priority - b.priority);
      }

      evictOldTiles();
    }

    const maxConc = 14;
    while (activeLoads < maxConc && pendingQueue.length > 0) {
      const item = pendingQueue.shift();
      if (item && item.rec.wanted && !item.rec.loaded && !item.rec.loading && !item.rec.failed) {
        startLoad(item.rec);
      }
    }

    let highestZ = 3;
    let visibleCount = 0;
    tileCache.forEach((rec) => {
      if (rec.wanted && rec.loaded) {
        rec.mesh.visible = true;
        setMatOpacity(rec.mat, Math.min(1.0, getMatOpacity(rec.mat) + 0.18));
        if (rec.z > highestZ) highestZ = rec.z;
        visibleCount++;
      } else if (rec.mesh.visible) {
        const nextOp = Math.max(0.0, getMatOpacity(rec.mat) - 0.22);
        setMatOpacity(rec.mat, nextOp);
        if (nextOp <= 0.01) {
          rec.mesh.visible = false;
        }
      }
    });

    maxVisibleZ = highestZ;
    const labelTable = surveyUltra ? QUICKMAP_LABELS : ALBEDO_LABELS;
    return {
      maxZoom: maxVisibleZ,
      resolutionLabel: labelTable[maxVisibleZ] || labelTable[3],
      visibleCount,
      loadingCount: activeLoads,
      ultraMode: surveyUltra,
    };
  }

  // =========================================================================
  // ZERO-SHADOW 4K ULTRA HD PHOTO CAPTURE PRELOADER
  // Strictly uses shadow-free `wac_albedo` (512x512, +68°N..-68°S) + 8K true-color
  // base + 8K LOLA LDEM_64 normals + 4K 12-bit GPU ray-marched live solar shadows!
  // NEVER loads baked-shadow survey maps during 4K photo capture!
  // =========================================================================
  async function preloadForCapture(camera, effectiveFullHeightPx, { onProgress = null, timeoutMs = 15000 } = {}) {
    // Ensure 8K LOLA normals & 4K 12-bit ray-march heightmap finished loading before rendering 4K!
    if (lunarSurface && !lunarSurface.isLolaReady()) {
      const waitStart = performance.now();
      while (!lunarSurface.isLolaReady() && performance.now() - waitStart < 4000) {
        await new Promise((r) => setTimeout(r, 80));
      }
    }

    camera.updateMatrixWorld();
    _projScreenMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    _frustum.setFromProjectionMatrix(_projScreenMatrix);
    _camDir.copy(camera.position).normalize();

    const camDist = camera.position.length();
    const horizonCos = Math.min(0.9995, moonRadius / Math.max(moonRadius + 0.00005, camDist));
    const fovFactor = effectiveFullHeightPx / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5)));

    function collectZeroShadowLeaves(splitPx) {
      const leaves = [];

      function walk(z, y, x) {
        const rawRows = 1 << z;
        const rawThetaStart = Math.PI / 12 + (y / rawRows) * Math.PI;
        const rawThetaEnd = rawThetaStart + Math.PI / rawRows;
        if (rawThetaStart >= Math.PI - 1e-6) return;
        if (rawThetaEnd <= ALBEDO_MIN_THETA || rawThetaStart >= ALBEDO_MAX_THETA) return;

        const bounds = computeTileBounds(z, y, x, false);
        let testSphere, testCenter, testNormal, testBoundR, testArcSize;
        if (bounds) {
          testSphere = bounds.sphere;
          testCenter = bounds.worldCenter;
          testNormal = bounds.worldNormal;
          testBoundR = bounds.boundRadius;
          testArcSize = bounds.arcSize;
        } else {
          const cols = 2 * (1 << z);
          const phiStart = (x / cols) * Math.PI * 2;
          const phiLen = (1 / cols) * Math.PI * 2;
          const thetaLen = Math.min(Math.PI, rawThetaEnd) - rawThetaStart;
          const midPhi = phiStart + phiLen * 0.5;
          const midTheta = rawThetaStart + thetaLen * 0.5;
          const lc = new THREE.Vector3(
            -Math.cos(midPhi) * Math.sin(midTheta),
            Math.cos(midTheta),
            Math.sin(midPhi) * Math.sin(midTheta)
          ).multiplyScalar(moonRadius);
          testCenter = lc.clone().applyQuaternion(moonRotQuat);
          testNormal = testCenter.clone().normalize();
          const ah = moonRadius * thetaLen;
          const aw = moonRadius * Math.sin(midTheta) * phiLen;
          testBoundR = Math.hypot(aw, ah) * 0.62;
          testArcSize = Math.max(ah, aw);
          testSphere = new THREE.Sphere(testCenter, testBoundR);
        }

        const angPad = Math.min(0.75, testBoundR / moonRadius + 0.08);
        if (testNormal.dot(_camDir) < horizonCos - angPad) return;
        if (!_frustum.intersectsSphere(testSphere)) return;

        const distToTile = Math.max(0.00015, camera.position.distanceTo(testCenter) - testBoundR * 0.55);
        const screenPixels = (testArcSize / distToTile) * fovFactor;

        if (z < 8 && (z < 4 || screenPixels > splitPx)) {
          for (let dy = 0; dy < 2; dy++) {
            for (let dx = 0; dx < 2; dx++) {
              walk(z + 1, y * 2 + dy, x * 2 + dx);
            }
          }
        } else if (bounds && z >= 4) {
          leaves.push({ z, y, x, bounds });
        }
      }

      for (let y = 0; y < 4; y++) {
        for (let x = 0; x < 8; x++) {
          walk(2, y, x);
        }
      }
      return leaves;
    }

    let splitPx = 360;
    let leaves = collectZeroShadowLeaves(splitPx);
    while (leaves.length > 88 && splitPx < 950) {
      splitPx = Math.round(splitPx * 1.25);
      leaves = collectZeroShadowLeaves(splitPx);
    }

    const total = leaves.length;
    const prevQuadVisible = quadGroup.visible;
    quadGroup.visible = false;

    if (total === 0) {
      return () => {
        quadGroup.visible = prevQuadVisible;
      };
    }

    const captureGroup = new THREE.Group();
    captureGroup.name = 'Capture_4K_ZeroShadow_Albedo';
    moonMesh.add(captureGroup);

    const createdMeshes = [];
    const createdTextures = [];
    let completed = 0;
    const deadline = performance.now() + timeoutMs;

    if (onProgress) onProgress(0, total);

    const loadLeaf = (leaf) =>
      new Promise((resolve) => {
        if (performance.now() > deadline) {
          resolve();
          return;
        }
        const cacheKey = `a:${leaf.z}/${leaf.y}/${leaf.x}`;
        const cached = tileCache.get(cacheKey);
        const attachTexture = (tex, owned) => {
          const r = tileShellRadius(leaf.z) + 0.00004;
          const segs = leaf.z <= 4 ? 22 : leaf.z === 5 ? 16 : 12;
          const geo = buildLocalOriginPatchGeometry(
            r,
            segs,
            leaf.bounds.phiStart,
            leaf.bounds.phiLen,
            leaf.bounds.thetaStart,
            leaf.bounds.thetaLen,
            leaf.bounds.localCenter,
            leaf.bounds.vBottom
          );
          const mat = createTileMaterial(leaf.z, leaf.bounds, 1.0, false);
          setMatTexture(mat, tex);

          const mesh = new THREE.Mesh(geo, mat);
          mesh.position.copy(leaf.bounds.localCenter);
          mesh.renderOrder = 20 + leaf.z;
          captureGroup.add(mesh);
          createdMeshes.push({ mesh, geo, mat });
          if (owned) createdTextures.push(tex);
        };

        if (cached && cached.loaded && cached.texture) {
          attachTexture(cached.texture, false);
          completed++;
          if (onProgress) onProgress(completed, total);
          resolve();
          return;
        }

        const url = buildTileUrl(false, leaf.z, leaf.y, leaf.x);
        textureLoader.load(
          url,
          (tex) => {
            tex.colorSpace = THREE.SRGBColorSpace;
            tex.anisotropy = maxAniso;
            tex.wrapS = THREE.ClampToEdgeWrapping;
            tex.wrapT = THREE.ClampToEdgeWrapping;
            tex.generateMipmaps = true;
            tex.minFilter = THREE.LinearMipmapLinearFilter;
            if (renderer && renderer.initTexture) renderer.initTexture(tex);
            attachTexture(tex, true);
            completed++;
            if (onProgress) onProgress(completed, total);
            resolve();
          },
          undefined,
          () => {
            completed++;
            if (onProgress) onProgress(completed, total);
            resolve();
          }
        );
      });

    const CONCURRENCY = 16;
    let cursor = 0;
    const worker = async () => {
      while (cursor < leaves.length && performance.now() < deadline) {
        const idx = cursor++;
        await loadLeaf(leaves[idx]);
      }
    };
    await Promise.race([
      Promise.all(Array.from({ length: Math.min(CONCURRENCY, leaves.length) }, worker)),
      new Promise((r) => setTimeout(r, timeoutMs)),
    ]);

    return function cleanupCaptureTiles() {
      quadGroup.visible = prevQuadVisible;
      moonMesh.remove(captureGroup);
      for (const item of createdMeshes) {
        item.geo.dispose();
        item.mat.dispose();
      }
      for (const tex of createdTextures) {
        tex.dispose();
      }
    };
  }

  return {
    update,
    preloadForCapture,
    setAtlasMode,
    setUltraMode,
    setPhotoMode,
    isUltraMode: () => ultraMode,
  };
}
