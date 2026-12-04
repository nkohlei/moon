import * as THREE from 'three';

/**
 * Dual-Tier Google Earth / LROC QuickMap Spherical Quadtree LOD Streaming Engine.
 *
 * 1. Standard Mode (Default, Ultra Harita OFF):
 *    Streams NASA Moon Trek's global LRO WAC 303ppd (256px tiles, z=4..8, up to 131K / 100 m/px).
 *
 * 2. Ultra HD Mode (Ultra Harita ON):
 *    Streams LROC QuickMap's official live `wac_nac_nacroi` global-to-submeter pyramid:
 *      https://lroc-tiles.quickmap.io/tiles/wac_nac_nacroi/lunar-eqc/{z+1}/{x}/{y}.jpg
 *    - 512x512 tiles (4x pixel density at every zoom level!)
 *    - Seamless continuous zoom from z=3 (8K) -> z=8 (262K · 50 m/px) -> z=11 (2M · 6 m/px)
 *      -> z=13 (8M · 1.5 m/px NAC) -> z=15 (33M · 0.33 m/px LROC NAC!)
 *    - Local-origin tile vertex geometry eliminates 32-bit float jitter down to 75m altitude!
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
// Supports vMin UV clipping so QuickMap lunar-eqc South Pole tiles stop cleanly at -90°S with zero black padding!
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

export function createMoonQuadtree(moonMesh, moonRadius = 5, renderer) {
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
  let atlasMode = false;
  let ultraMode = false; // Default OFF: fast standard Trek WAC; ON: LROC QuickMap 0.33 m/px Ultra HD!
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
    // - LROC QuickMap `lunar-eqc` tile matrix starts at EXACTLY +75.0°N (theta = 15° = PI/12)
    //   and steps down by 180°/rows per tile to -90°S (theta = PI)!
    const thetaOrigin = isUltra ? Math.PI / 12 : 0;
    const rawThetaStart = thetaOrigin + (y / rows) * Math.PI;
    const rawThetaEnd = rawThetaStart + fullThetaLen;

    // Skip tiles completely past the South Pole (-90°S)
    if (rawThetaStart >= Math.PI - 1e-6) return null;

    const thetaStart = rawThetaStart;
    const thetaEnd = Math.min(Math.PI, rawThetaEnd);
    const thetaLen = thetaEnd - thetaStart;
    // Exact bottom UV inside the 512x512 JPEG so clipped South Pole tiles never show black padding!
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
    const boundRadius = Math.hypot(arcWidth, arcHeight) * 0.60;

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

  function createTileRecord(z, y, x, bounds) {
    const key = `${ultraMode ? 'q' : 't'}:${z}/${y}/${x}`;
    // Strictly monotonic radius above base 320x320 sphere + strictly higher curvature segments ->
    // ZERO diamond checkerboard z-fighting at z=3..5 AND well below 180m min altitude at z=15!
    const r = moonRadius + 0.00008 + (z - 2) * 0.000018;
    const segs = z <= 3 ? 24 : z === 4 ? 14 : z === 5 ? 10 : z <= 8 ? 8 : 6;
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

    const shadedMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.96,
      metalness: 0.0,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -(z * 2),
      polygonOffsetUnits: -(z * 2),
    });
    shadedMat.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <opaque_fragment>',
        `
        float _limbNV = clamp( dot( geometryNormal, geometryViewDir ), 0.0, 1.0 );
        float _limbFW = max( fwidth( _limbNV ), 0.008 );
        float _limbAA = smoothstep( 0.0, _limbFW * 1.9, _limbNV );
        float _peakLuma = max( outgoingLight.r, max( outgoingLight.g, outgoingLight.b ) );
        float _backlitMask = 1.0 - smoothstep( 0.06, 0.30, _peakLuma );
        outgoingLight *= mix( 1.0, _limbAA, _backlitMask );
        #include <opaque_fragment>
        `
      );
    };

    const atlasMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(2.55, 2.51, 2.42),
      transparent: true,
      opacity: 0,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -(z * 2),
      polygonOffsetUnits: -(z * 2),
    });

    const mesh = new THREE.Mesh(geo, atlasMode ? atlasMat : shadedMat);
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
      shadedMat,
      atlasMat,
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

  function buildTileUrl(rec) {
    if (rec.isUltra) {
      // LROC QuickMap `wac_nac_nacroi/lunar-eqc`: qz = z + 1, {qz}/{x}/{y}.jpg (512x512 tiles!)
      return `${QUICKMAP_ULTRA_BASE}/${rec.z + 1}/${rec.x}/${rec.y}.jpg`;
    }
    return `${TREK_WMTS_BASE}/${rec.z}/${rec.y}/${rec.x}.jpg`;
  }

  function startLoad(rec) {
    const maxConc = ultraMode ? 14 : 8;
    if (rec.loaded || rec.loading || rec.failed || activeLoads >= maxConc) return;
    rec.loading = true;
    activeLoads++;

    const url = buildTileUrl(rec);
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
        rec.shadedMat.map = tex;
        rec.shadedMat.needsUpdate = true;
        rec.atlasMat.map = tex;
        rec.atlasMat.needsUpdate = true;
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
    rec.shadedMat.dispose();
    rec.atlasMat.dispose();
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
    if (!bounds) return true; // Past South Pole (-90°S), nothing to render here

    // 1. Backface horizon culling
    const angPad = Math.min(0.68, bounds.boundRadius / moonRadius + 0.04);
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
          // Parents always load before deeper children for seamless progressive sharpening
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
    atlasMode = Boolean(isAtlas);
    tileCache.forEach((rec) => {
      const op = rec.mesh.material.opacity;
      rec.mesh.material = atlasMode ? rec.atlasMat : rec.shadedMat;
      rec.mesh.material.opacity = op;
    });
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

    // Standard mode streams z=4..8 when zoomed closer (< 6.8);
    // LROC QuickMap Ultra HD mode streams z=3..15 (0.33 m/px!) immediately from global orbit (< 28.0)!
    const needStreaming = surfaceAlt < (ultraMode ? 28.0 : 6.8);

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
        // QuickMap tiles are 512px -> splitting at 220 screen px keeps ~2.3x supersampled Ultra HD density!
        const splitPx = ultraMode ? 220 : 230;

        // Start traversal at z=2 root grid (8x4 = 32 lightweight roots)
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
        rec.mesh.material.opacity = Math.min(1.0, rec.mesh.material.opacity + 0.18);
        if (rec.z > highestZ) highestZ = rec.z;
        visibleCount++;
      } else if (rec.mesh.visible) {
        rec.mesh.material.opacity = Math.max(0.0, rec.mesh.material.opacity - 0.22);
        if (rec.mesh.material.opacity <= 0.01) {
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

  // Async high-res tile preloader for native 4K UHD (3840px) telephoto photo captures:
  // Evaluates the exact cropped camera frustum at effective 4K pixel density, fetches all needed
  // high-resolution lunar tiles in parallel (zero square pixels on tight 4K crops!), and snaps them to opacity 1.0.
  async function preloadForCapture(camera, effectiveFullHeightPx, timeoutMs = 4500) {
    camera.updateMatrixWorld();
    _projScreenMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    _frustum.setFromProjectionMatrix(_projScreenMatrix);
    _camDir.copy(camera.position).normalize();

    const camDist = camera.position.length();
    const horizonCos = Math.min(0.9995, moonRadius / Math.max(moonRadius + 0.00005, camDist));
    const fovFactor = effectiveFullHeightPx / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5)));

    const minZ = ultraMode ? 3 : 4;
    // Cap maxZ cleanly so a tight orbital crop fetches crisp 1:1 4K tiles (up to 131K Trek or 0.33m QuickMap)
    const maxZ = ultraMode ? 14 : 8;
    const splitPx = ultraMode ? 360 : 210;

    tileCache.forEach((rec) => {
      rec.wanted = false;
    });
    pendingQueue = [];

    for (let y = 0; y < 4; y++) {
      for (let x = 0; x < 8; x++) {
        evaluateNode(2, y, x, camera, fovFactor, horizonCos, minZ, maxZ, splitPx);
      }
    }

    // Collect all wanted tiles that still need loading (cap at 24 closest tiles so capture stays snappy!)
    const toLoad = [];
    tileCache.forEach((rec) => {
      if (rec.wanted && !rec.loaded && !rec.failed) {
        toLoad.push(rec);
      }
    });
    toLoad.sort(
      (a, b) =>
        camera.position.distanceToSquared(a.bounds.worldCenter) -
        camera.position.distanceToSquared(b.bounds.worldCenter)
    );
    const batch = toLoad.slice(0, 24);

    if (batch.length > 0) {
      const loadOne = (rec) =>
        new Promise((resolve) => {
          if (rec.loaded || rec.failed) {
            resolve();
            return;
          }
          const url = buildTileUrl(rec);
          textureLoader.load(
            url,
            (tex) => {
              if (!tileCache.has(rec.key)) {
                tex.dispose();
                resolve();
                return;
              }
              tex.colorSpace = THREE.SRGBColorSpace;
              tex.anisotropy = maxAniso;
              tex.wrapS = THREE.ClampToEdgeWrapping;
              tex.wrapT = THREE.ClampToEdgeWrapping;
              tex.generateMipmaps = true;
              tex.minFilter = THREE.LinearMipmapLinearFilter;
              rec.texture = tex;
              rec.shadedMat.map = tex;
              rec.shadedMat.needsUpdate = true;
              rec.atlasMat.map = tex;
              rec.atlasMat.needsUpdate = true;
              rec.loaded = true;
              rec.loading = false;
              resolve();
            },
            undefined,
            () => {
              rec.failed = true;
              rec.loading = false;
              resolve();
            }
          );
        });

      await Promise.race([
        Promise.all(batch.map(loadOne)),
        new Promise((r) => setTimeout(r, timeoutMs)),
      ]);
    }

    // Snap all loaded tiles needed for this 4K frame directly to full opacity!
    tileCache.forEach((rec) => {
      if (rec.wanted && rec.loaded) {
        rec.mesh.visible = true;
        rec.mesh.material.opacity = 1.0;
      } else if (!rec.wanted) {
        rec.mesh.visible = false;
        rec.mesh.material.opacity = 0.0;
      }
    });
  }

  return {
    update,
    preloadForCapture,
    setAtlasMode,
    setUltraMode,
    isUltraMode: () => ultraMode,
  };
}
