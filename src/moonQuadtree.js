import * as THREE from 'three';

/**
 * Dual-Tier Google Earth / LROC QuickMap Spherical Quadtree LOD Streaming Engine
 * + Dedicated Leaf-Only Native 4K UHD LROC Photo Capture Preloader.
 *
 * 1. Live Browsing:
 *    - Standard Mode (Default, Ultra Harita OFF): NASA Moon Trek LRO WAC 303ppd (256px, z=4..8)
 *    - Ultra Harita ON: LROC QuickMap `wac_nac_nacroi` (512px, z=3..15, down to 0.33 m/px!)
 *    - Uses the shared `lunarSurface` ShaderMaterial so every tile matches the base sphere's
 *      3D NASA LOLA elevation displacement, LOLA normal map & Lommel-Seeliger photometry seamlessly!
 *
 * 2. Native 4K UHD Photo Capture (`preloadForCapture`):
 *    - Automatically streams crisp 512x512 LROC QuickMap leaves (+75°N..-90°S) + NASA Moon Trek
 *      North Polar cap (+75°N..+90°N) matched to the EXACT cropped telephoto 4K frustum.
 *    - Fetches ONLY the exact target leaf tiles (zero wasted parent slots!), covers grazing
 *      horizon limbs at full 1:1+ optical density, and reports live download progress.
 */

const TREK_WMTS_BASE =
  'https://trek.nasa.gov/tiles/Moon/EQ/LRO_WAC_Mosaic_Global_303ppd_v02/1.0.0/default/default028mm';
const QUICKMAP_ULTRA_BASE =
  'https://lroc-tiles.quickmap.io/tiles/wac_nac_nacroi/lunar-eqc';

const TREK_LABELS = {
  3: '4K · 3.2 km/px (z3)',
  4: '8K · 1.6 km/px (z4)',
  5: '16K · 800 m/px (z5)',
  6: '32K · 400 m/px (z6)',
  7: '65K · 200 m/px (z7)',
  8: '131K · 100 m/px (z8)',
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

// Build spherical patch geometry centered around its own local origin (prevents 32-bit float jitter at z=15!)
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
  let ultraMode = false; // Default OFF: standard Trek WAC; ON: LROC QuickMap 0.33 m/px Ultra HD!
  let forceEval = false;
  let frameCounter = 0;
  let lastCamPos = new THREE.Vector3(999, 999, 999);
  let lastCamQuat = new THREE.Quaternion();
  let pendingQueue = [];
  let maxVisibleZ = 3;

  const _frustum = new THREE.Frustum();
  const _projScreenMatrix = new THREE.Matrix4();
  const _camDir = new THREE.Vector3();

  function computeTileBounds(z, y, x, isUltra) {
    const cols = 2 * (1 << z);
    const rows = 1 << z;
    const phiStart = (x / cols) * Math.PI * 2;
    const phiLen = (1 / cols) * Math.PI * 2;
    const fullThetaLen = (1 / rows) * Math.PI;

    // CRITICAL GEOREFERENCING:
    // - NASA Moon Trek 303ppd starts at +90°N (theta = 0).
    // - LROC QuickMap `lunar-eqc` tile matrix starts at EXACTLY +75.0°N (theta = PI/12)
    //   and steps down by 180°/rows per tile to -90°S (theta = PI).
    const thetaOrigin = isUltra ? Math.PI / 12 : 0;
    const rawThetaStart = thetaOrigin + (y / rows) * Math.PI;
    const rawThetaEnd = rawThetaStart + fullThetaLen;

    if (rawThetaStart >= Math.PI - 1e-6) return null;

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

  function createTileMaterial(z, bounds, opacity = 0.0, detailBoost = 1.0) {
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
        detailBoost,
        tileBounds: tileBoundsVec,
        tileVBottom: bounds.vBottom,
      });
    }
    return new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.96,
      metalness: 0.0,
      transparent: true,
      opacity,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -(z * 2),
      polygonOffsetUnits: -(z * 2),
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

  function tileShellRadius(z) {
    // Strictly above base sphere sagitta & strictly monotonic per zoom level -> ZERO poke-through!
    return moonRadius + (z <= 9 ? 0.00042 + (z - 2) * 0.000032 : 0.00066 + (z - 9) * 0.000010);
  }

  function createTileRecord(z, y, x, bounds) {
    const key = `${ultraMode ? 'q' : 't'}:${z}/${y}/${x}`;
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

    const mat = createTileMaterial(z, bounds, 0.0, 1.0);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.copy(bounds.localCenter);
    mesh.visible = false;
    mesh.renderOrder = z;
    quadGroup.add(mesh);

    const rec = {
      key,
      isUltra: ultraMode,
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

  function buildTileUrl(isUltra, z, y, x) {
    if (isUltra) {
      return `${QUICKMAP_ULTRA_BASE}/${z + 1}/${x}/${y}.jpg`;
    }
    return `${TREK_WMTS_BASE}/${z}/${y}/${x}.jpg`;
  }

  function startLoad(rec) {
    const maxConc = ultraMode ? 14 : 8;
    if (rec.loaded || rec.loading || rec.failed || activeLoads >= maxConc) return;
    rec.loading = true;
    activeLoads++;

    const url = buildTileUrl(rec.isUltra, rec.z, rec.y, rec.x);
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
    const maxCache = ultraMode ? 260 : 165;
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

  function evaluateNode(z, y, x, camera, fovFactor, horizonCos, minZ, maxZ, splitPx) {
    const key = `${ultraMode ? 'q' : 't'}:${z}/${y}/${x}`;
    const existing = tileCache.get(key);
    const bounds = existing ? existing.bounds : computeTileBounds(z, y, x, ultraMode);
    if (!bounds) return true;

    // 1. Backface horizon culling (generous angular pad so horizon limb tiles always stream cleanly!)
    const angPad = Math.min(0.72, bounds.boundRadius / moonRadius + 0.06);
    const dot = bounds.worldNormal.dot(_camDir);
    if (dot < horizonCos - angPad) return false;

    // 2. View frustum culling
    if (!_frustum.intersectsSphere(bounds.sphere)) return false;

    // 3. Screen-space pixel coverage estimation
    const distToTile = Math.max(
      0.00015,
      camera.position.distanceTo(bounds.worldCenter) - bounds.boundRadius * 0.55
    );
    const screenPixels = (bounds.arcSize / distToTile) * fovFactor;

    const shouldSubdivide = z < maxZ && screenPixels > splitPx;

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
            splitPx
          );
          if (!childReady) allChildrenReady = false;
        }
      }

      if (z >= minZ && !allChildrenReady) {
        const rec = existing || createTileRecord(z, y, x, bounds);
        rec.wanted = true;
        rec.lastUsed = frameCounter;
        if (!rec.loaded && !rec.loading && !rec.failed) {
          pendingQueue.push({ rec, priority: distToTile * 0.35 + z * 0.001 });
        }
        return rec.loaded;
      }
      return allChildrenReady;
    }

    if (z >= minZ) {
      const rec = existing || createTileRecord(z, y, x, bounds);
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

  function update(camera) {
    frameCounter++;
    const camDist = camera.position.length();
    const surfaceAlt = camDist - moonRadius;

    // Standard mode streams z=4..8 from orbital view (< 12.0 -> ~24,000 km);
    // LROC QuickMap Ultra HD mode streams z=3..15 immediately (< 32.0)!
    const needStreaming = surfaceAlt < (ultraMode ? 32.0 : 12.0);

    const camMoved =
      forceEval ||
      camera.position.distanceToSquared(lastCamPos) > 1e-8 ||
      Math.abs(camera.quaternion.dot(lastCamQuat)) < 0.999998;

    if (camMoved || frameCounter % 10 === 0) {
      forceEval = false;
      lastCamPos.copy(camera.position);
      lastCamQuat.copy(camera.quaternion);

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

        const minZ = ultraMode ? 3 : 4;
        const maxZ = ultraMode ? 15 : 8;
        const splitPx = ultraMode ? 220 : 225;

        for (let y = 0; y < 4; y++) {
          for (let x = 0; x < 8; x++) {
            evaluateNode(2, y, x, camera, fovFactor, horizonCos, minZ, maxZ, splitPx);
          }
        }

        pendingQueue.sort((a, b) => a.priority - b.priority);
      }

      evictOldTiles();
    }

    const maxConc = ultraMode ? 14 : 8;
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
    const labelTable = ultraMode ? QUICKMAP_LABELS : TREK_LABELS;
    return {
      maxZoom: maxVisibleZ,
      resolutionLabel: labelTable[maxVisibleZ] || labelTable[3],
      visibleCount,
      loadingCount: activeLoads,
      ultraMode,
    };
  }

  // =========================================================================
  // DEDICATED LEAF-ONLY 4K ULTRA HD PHOTO CAPTURE PRELOADER
  // Automatically pulls crisp 512x512 LROC QuickMap optical leaves (+75°N..-90°S)
  // + NASA Moon Trek North Polar cap (+75°N..+90°N) matched 1:1+ to the EXACT
  // cropped 4K telephoto frustum — zero wasted parent fetches, zero limb starvation!
  // =========================================================================
  async function preloadForCapture(camera, effectiveFullHeightPx, { onProgress = null, timeoutMs = 16000 } = {}) {
    camera.updateMatrixWorld();
    _projScreenMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    _frustum.setFromProjectionMatrix(_projScreenMatrix);
    _camDir.copy(camera.position).normalize();

    const camDist = camera.position.length();
    const horizonCos = Math.min(0.9995, moonRadius / Math.max(moonRadius + 0.00005, camDist));
    const fovFactor = effectiveFullHeightPx / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5)));

    // Collect ONLY exact leaf tiles for a given splitPx threshold (no intermediate parent waste!)
    function collectLeaves(isUltra, minZ, maxZ, splitPx, northCapOnly = false) {
      const leaves = [];

      function walk(z, y, x) {
        const bounds = computeTileBounds(z, y, x, isUltra);
        if (!bounds) return;

        // If collecting North Polar cap fallback (Trek only above +75°N = theta < PI/12), skip lower tiles
        if (northCapOnly && bounds.thetaStart >= Math.PI / 12 + 0.005) return;

        // Generous horizon angular pad so grazing Earthrise limb tiles are ALWAYS included!
        const angPad = Math.min(0.75, bounds.boundRadius / moonRadius + 0.08);
        const dot = bounds.worldNormal.dot(_camDir);
        if (dot < horizonCos - angPad) return;

        if (!_frustum.intersectsSphere(bounds.sphere)) return;

        const distToTile = Math.max(
          0.00015,
          camera.position.distanceTo(bounds.worldCenter) - bounds.boundRadius * 0.55
        );
        const screenPixels = (bounds.arcSize / distToTile) * fovFactor;

        if (z < maxZ && (z < minZ || screenPixels > splitPx)) {
          for (let dy = 0; dy < 2; dy++) {
            for (let dx = 0; dx < 2; dx++) {
              walk(z + 1, y * 2 + dy, x * 2 + dx);
            }
          }
        } else if (z >= minZ) {
          leaves.push({ isUltra, z, y, x, bounds, distToTile });
        }
      }

      for (let y = 0; y < 4; y++) {
        for (let x = 0; x < 8; x++) {
          walk(2, y, x);
        }
      }
      return leaves;
    }

    // Adaptive target density: aim for <= 96 crisp 512px LROC QuickMap leaves (supersampled 1.35x -> 512px per ~360px)
    // If a wide globe shot produces > 96 leaves, step splitPx gently so 100% of the visible Moon loads cleanly!
    let splitPx = 360;
    let qLeaves = collectLeaves(true, 3, 13, splitPx, false);
    while (qLeaves.length > 96 && splitPx < 900) {
      splitPx = Math.round(splitPx * 1.25);
      qLeaves = collectLeaves(true, 3, 13, splitPx, false);
    }

    // Add NASA Moon Trek tiles ONLY if the North Polar cap (+75°N..+90°N) is visible in this crop
    let nCapLeaves = collectLeaves(false, 4, 8, Math.round(splitPx * 0.58), true);
    if (nCapLeaves.length > 24) {
      nCapLeaves = collectLeaves(false, 4, 7, Math.round(splitPx * 0.85), true);
    }

    const allLeaves = [...qLeaves, ...nCapLeaves];
    const total = allLeaves.length;
    if (total === 0) {
      return () => {};
    }

    const captureGroup = new THREE.Group();
    captureGroup.name = 'Capture_4K_LROC_Leaves';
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
        // Check if this exact tile is ALREADY loaded in live tileCache -> reuse texture instantly!
        const cacheKey = `${leaf.isUltra ? 'q' : 't'}:${leaf.z}/${leaf.y}/${leaf.x}`;
        const cached = tileCache.get(cacheKey);
        const attachTexture = (tex, owned) => {
          const r = tileShellRadius(leaf.z) + 0.00004;
          const segs = leaf.z <= 3 ? 32 : leaf.z === 4 ? 22 : leaf.z === 5 ? 16 : 12;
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
          const mat = createTileMaterial(leaf.z, leaf.bounds, 1.0, 1.0);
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

        const url = buildTileUrl(leaf.isUltra, leaf.z, leaf.y, leaf.x);
        textureLoader.load(
          url,
          (tex) => {
            tex.colorSpace = THREE.SRGBColorSpace;
            tex.anisotropy = maxAniso;
            tex.wrapS = THREE.ClampToEdgeWrapping;
            tex.wrapT = THREE.ClampToEdgeWrapping;
            tex.generateMipmaps = true;
            tex.minFilter = THREE.LinearMipmapLinearFilter;
            if (renderer && renderer.initTexture) {
              renderer.initTexture(tex);
            }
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

    // Concurrency pool (16 parallel downloads so network saturates cleanly without browser stalls)
    const CONCURRENCY = 16;
    let cursor = 0;
    const worker = async () => {
      while (cursor < allLeaves.length && performance.now() < deadline) {
        const idx = cursor++;
        await loadLeaf(allLeaves[idx]);
      }
    };
    await Promise.race([
      Promise.all(Array.from({ length: Math.min(CONCURRENCY, allLeaves.length) }, worker)),
      new Promise((r) => setTimeout(r, timeoutMs)),
    ]);

    // Temporarily hide live quadGroup so ONLY our crisp full-opacity 4K capture leaves render!
    const prevQuadVisible = quadGroup.visible;
    quadGroup.visible = false;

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
    isUltraMode: () => ultraMode,
  };
}
