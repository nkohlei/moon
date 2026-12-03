import * as THREE from 'three';

/**
 * Google Earth-Style Spherical Quadtree LOD Streaming Engine for the Entire Moon.
 * Streams NASA Moon Trek's official global LRO WAC 303 ppd (131,072 x 65,536 = 100 m/px)
 * WMTS pyramid (levels z=4..8) directly into Three.js WebGL with:
 * - Frustum & horizon culling
 * - Screen-space pixel-error subdivision (only loads what's under your lens!)
 * - Priority queue (center-of-screen craters sharpen first)
 * - Automatic LRU GPU texture/geometry disposal
 * - Seamless parent fallback (zero holes or flicker while refining)
 */

const WMTS_BASE =
  'https://trek.nasa.gov/tiles/Moon/EQ/LRO_WAC_Mosaic_Global_303ppd_v02/1.0.0/default/default028mm';

const MIN_STREAM_Z = 4; // Base 4K sphere covers z=0..3 instantaneously!
const MAX_STREAM_Z = 8; // 512x256 tiles of 256px = 131,072 x 65,536 (100 m/px everywhere!)
const MAX_CONCURRENT_LOADS = 8;
const MAX_CACHE_TILES = 165;

const RESOLUTION_LABELS = {
  3: '4K · 3.2 km/px (z3)',
  4: '8K · 1.6 km/px (z4)',
  5: '16K · 800 m/px (z5)',
  6: '32K · 400 m/px (z6)',
  7: '65K · 200 m/px (z7)',
  8: '131K · 100 m/px (z8)',
};

export function createMoonQuadtree(moonMesh, moonRadius = 5, renderer) {
  const quadGroup = new THREE.Group();
  quadGroup.name = 'NASA_LRO_WAC_131K_Quadtree';
  moonMesh.add(quadGroup);

  const textureLoader = new THREE.TextureLoader();
  textureLoader.setCrossOrigin('anonymous');
  const maxAniso = renderer ? renderer.capabilities.getMaxAnisotropy() : 8;

  // Rotation quaternion matching moonMesh.rotation.y = -Math.PI / 2
  const moonRotQuat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -Math.PI / 2);

  // Tile cache: key "z/y/x" -> tileRecord
  const tileCache = new Map();
  let activeLoads = 0;
  let atlasMode = false;
  let ultraMode = false; // Default OFF: standard LOD; ON: 4x pixel density Ultra HD streaming everywhere!
  let forceEval = false;
  let frameCounter = 0;
  let lastCamPos = new THREE.Vector3(999, 999, 999);
  let lastCamQuat = new THREE.Quaternion();
  let pendingQueue = []; // { z, y, x, priority }
  let maxVisibleZ = 3;

  const _frustum = new THREE.Frustum();
  const _projScreenMatrix = new THREE.Matrix4();
  const _camDir = new THREE.Vector3();

  // Compute exact world-space bounding sphere & arc size for tile (z, y, x)
  function computeTileBounds(z, y, x) {
    const cols = 2 * (1 << z);
    const rows = 1 << z;
    const phiStart = (x / cols) * Math.PI * 2;
    const phiLen = (1 / cols) * Math.PI * 2;
    const thetaStart = (y / rows) * Math.PI;
    const thetaLen = (1 / rows) * Math.PI;

    const midPhi = phiStart + phiLen * 0.5;
    const midTheta = thetaStart + thetaLen * 0.5;

    // Three.js SphereGeometry vertex formula
    const localCenter = new THREE.Vector3(
      -Math.cos(midPhi) * Math.sin(midTheta),
      Math.cos(midTheta),
      Math.sin(midPhi) * Math.sin(midTheta)
    ).multiplyScalar(moonRadius);

    const worldCenter = localCenter.clone().applyQuaternion(moonRotQuat);
    const arcHeight = moonRadius * thetaLen;
    const arcWidth = moonRadius * Math.sin(midTheta) * phiLen;
    const boundRadius = Math.hypot(arcWidth, arcHeight) * 0.58;

    return {
      phiStart,
      phiLen,
      thetaStart,
      thetaLen,
      worldCenter,
      worldNormal: worldCenter.clone().normalize(),
      boundRadius,
      arcSize: Math.max(arcHeight, arcWidth),
      sphere: new THREE.Sphere(worldCenter, boundRadius),
    };
  }

  function createTileRecord(z, y, x, bounds) {
    const key = `${z}/${y}/${x}`;
    // Tight precision radius stacking works cleanly with logarithmicDepthBuffer down to 700m altitude!
    const r = moonRadius + (z - 3) * 0.00008;
    const segs = z >= 6 ? 6 : 8;
    const geo = new THREE.SphereGeometry(
      r,
      segs,
      segs,
      bounds.phiStart,
      bounds.phiLen,
      bounds.thetaStart,
      bounds.thetaLen
    );

    const shadedMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.96,
      metalness: 0.0,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -(z - 2),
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
      polygonOffsetFactor: -(z - 2),
    });

    const mesh = new THREE.Mesh(geo, atlasMode ? atlasMat : shadedMat);
    mesh.visible = false;
    mesh.renderOrder = z - 2;
    quadGroup.add(mesh);

    const rec = {
      key,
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
      wanted: false,
      lastUsed: frameCounter,
    };
    tileCache.set(key, rec);
    return rec;
  }

  function startLoad(rec) {
    const maxConc = ultraMode ? 14 : MAX_CONCURRENT_LOADS;
    if (rec.loaded || rec.loading || activeLoads >= maxConc) return;
    rec.loading = true;
    activeLoads++;

    const url = `${WMTS_BASE}/${rec.z}/${rec.y}/${rec.x}.jpg`;
    textureLoader.load(
      url,
      (tex) => {
        activeLoads--;
        rec.loading = false;
        // Check if tile was evicted while in flight
        if (!tileCache.has(rec.key)) {
          tex.dispose();
          return;
        }
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.anisotropy = maxAniso;
        tex.wrapS = THREE.ClampToEdgeWrapping;
        tex.wrapT = THREE.ClampToEdgeWrapping;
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
      }
    );
  }

  function evictOldTiles() {
    const maxCache = ultraMode ? 280 : MAX_CACHE_TILES;
    if (tileCache.size <= maxCache) return;
    const candidates = [];
    tileCache.forEach((rec) => {
      if (!rec.wanted && !rec.loading) candidates.push(rec);
    });
    candidates.sort((a, b) => a.lastUsed - b.lastUsed);

    let toRemove = tileCache.size - maxCache;
    for (let i = 0; i < candidates.length && toRemove > 0; i++) {
      const rec = candidates[i];
      quadGroup.remove(rec.mesh);
      rec.geo.dispose();
      rec.shadedMat.dispose();
      rec.atlasMat.dispose();
      if (rec.texture) rec.texture.dispose();
      tileCache.delete(rec.key);
      toRemove--;
    }
  }

  // Recursive Google Earth quadtree traversal
  function evaluateNode(z, y, x, camera, camDist, fovFactor, horizonCos, wantedSet) {
    const key = `${z}/${y}/${x}`;
    const existing = tileCache.get(key);
    const bounds = existing ? existing.bounds : computeTileBounds(z, y, x);

    // 1. Backface horizon culling (fast dot product against Moon center-to-camera ray)
    const angPad = Math.min(0.65, bounds.boundRadius / moonRadius);
    const dot = bounds.worldNormal.dot(_camDir);
    if (dot < horizonCos - angPad) return false;

    // 2. View frustum culling
    if (!_frustum.intersectsSphere(bounds.sphere)) return false;

    // 3. Screen-space pixel size estimation for this 256px tile
    const distToTile = Math.max(0.008, camera.position.distanceTo(bounds.worldCenter) - bounds.boundRadius * 0.45);
    const screenPixels = (bounds.arcSize / distToTile) * fovFactor;

    // Ultra HD mode halves the pixel threshold (forces +1 LOD level = 4x pixel density everywhere!)
    const splitPx = ultraMode ? 115 : 230;
    const shouldSubdivide = z < MAX_STREAM_Z && screenPixels > splitPx;

    if (shouldSubdivide) {
      // Evaluate 4 children first; keep parent wanted as seamless fallback if any child isn't loaded yet!
      let allChildrenReady = true;
      for (let dy = 0; dy < 2; dy++) {
        for (let dx = 0; dx < 2; dx++) {
          const cz = z + 1;
          const cy = y * 2 + dy;
          const cx = x * 2 + dx;
          const childReady = evaluateNode(cz, cy, cx, camera, camDist, fovFactor, horizonCos, wantedSet);
          if (!childReady) allChildrenReady = false;
        }
      }

      if (z >= MIN_STREAM_Z && !allChildrenReady) {
        const rec = existing || createTileRecord(z, y, x, bounds);
        rec.wanted = true;
        rec.lastUsed = frameCounter;
        wantedSet.add(rec.key);
        if (!rec.loaded && !rec.loading) {
          pendingQueue.push({ rec, priority: distToTile * 0.5 }); // Parents load first!
        }
        return rec.loaded;
      }
      return allChildrenReady;
    }

    // Leaf node at desired LOD
    if (z >= MIN_STREAM_Z) {
      const rec = existing || createTileRecord(z, y, x, bounds);
      rec.wanted = true;
      rec.lastUsed = frameCounter;
      wantedSet.add(rec.key);
      if (!rec.loaded && !rec.loading) {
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
    ultraMode = Boolean(isUltra);
    forceEval = true;
  }

  function update(camera) {
    frameCounter++;
    const camDist = camera.position.length();
    const surfaceAlt = camDist - moonRadius;

    // Standard mode streams z=4..8 when zoomed in (< 6.8); Ultra HD mode streams IMMEDIATELY from global orbit (< 24.0)!
    const needStreaming = surfaceAlt < (ultraMode ? 24.0 : 6.8);

    const camMoved =
      forceEval ||
      camera.position.distanceToSquared(lastCamPos) > 1e-5 ||
      Math.abs(camera.quaternion.dot(lastCamQuat)) < 0.99999;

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

        const horizonCos = Math.min(0.99, moonRadius / Math.max(moonRadius + 0.001, camDist));
        const fovFactor = window.innerHeight / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5)));
        const wantedSet = new Set();

        // Start traversal at z=3 root grid (16x8 = 128 lightweight bounds)
        const rootCols = 16;
        const rootRows = 8;
        for (let y = 0; y < rootRows; y++) {
          for (let x = 0; x < rootCols; x++) {
            evaluateNode(3, y, x, camera, camDist, fovFactor, horizonCos, wantedSet);
          }
        }

        // Prioritize closest tiles directly under the lens!
        pendingQueue.sort((a, b) => a.priority - b.priority);
      }

      evictOldTiles();
    }

    // Drain concurrent load queue
    const maxConc = ultraMode ? 14 : MAX_CONCURRENT_LOADS;
    while (activeLoads < maxConc && pendingQueue.length > 0) {
      const item = pendingQueue.shift();
      if (item && item.rec.wanted && !item.rec.loaded && !item.rec.loading) {
        startLoad(item.rec);
      }
    }

    // Smooth opacity fade-in/out & track active max zoom level
    let highestZ = 3;
    let visibleCount = 0;
    tileCache.forEach((rec) => {
      if (rec.wanted && rec.loaded) {
        rec.mesh.visible = true;
        rec.mesh.material.opacity = Math.min(1.0, rec.mesh.material.opacity + 0.14);
        if (rec.z > highestZ) highestZ = rec.z;
        visibleCount++;
      } else if (rec.mesh.visible) {
        rec.mesh.material.opacity = Math.max(0.0, rec.mesh.material.opacity - 0.18);
        if (rec.mesh.material.opacity <= 0.01) {
          rec.mesh.visible = false;
        }
      }
    });

    maxVisibleZ = highestZ;
    return {
      maxZoom: maxVisibleZ,
      resolutionLabel: (ultraMode ? 'ULTRA · ' : '') + (RESOLUTION_LABELS[maxVisibleZ] || RESOLUTION_LABELS[3]),
      visibleCount,
      loadingCount: activeLoads,
      ultraMode,
    };
  }

  return {
    update,
    setAtlasMode,
    setUltraMode,
    isUltraMode: () => ultraMode,
  };
}
