import * as THREE from 'three';

/**
 * Scientific Geodetic Cartographic Markers & Real NASA LROC NAC Satellite Surface Overlays.
 * - No procedural 3D toy spacecraft or painted tracks.
 * - Clean hairline geodetic crosshairs on the lunar sphere.
 * - Progressively loads and fades in the real NASA LROC NAC orbital photograph
 *   directly onto the curved lunar surface as the camera descends toward a landing site.
 */

// Shared smooth radial feather alpha mask so LROC NAC frames blend organically onto the Moon
function createFeatherAlphaMap() {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  const mid = size / 2;

  const grad = ctx.createRadialGradient(mid, mid, size * 0.36, mid, mid, size * 0.495);
  grad.addColorStop(0.0, '#ffffff');
  grad.addColorStop(0.78, '#f0f0f0');
  grad.addColorStop(0.94, '#606060');
  grad.addColorStop(1.0, '#000000');

  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  return new THREE.CanvasTexture(c);
}

// Curvature-conforming spherical surface patch tangent at (0, 0, 0) along local +Y
function createCurvedLrocPlateGeometry(patchWidth, moonRadius, segments = 24) {
  const geo = new THREE.PlaneGeometry(patchWidth, patchWidth, segments, segments);
  geo.rotateX(-Math.PI / 2);

  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const r2 = x * x + z * z;
    const yDrop = Math.sqrt(Math.max(0.001, moonRadius * moonRadius - r2)) - moonRadius;
    pos.setY(i, yDrop + 0.0025);
  }
  geo.computeVertexNormals();
  return geo;
}

// Subtle, razor-clean cartographic crosshair + circle (neutral archival off-white, static)
function createGeodeticMarker(site) {
  const g = new THREE.Group();

  const mat = new THREE.MeshBasicMaterial({
    color: 0xe2e4e8,
    transparent: true,
    opacity: 0.72,
    side: THREE.DoubleSide,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -3,
  });

  // Fine outer circle
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.038, 0.043, 32), mat);
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.003;
  g.add(ring);

  // Subtle center datum dot
  const dot = new THREE.Mesh(new THREE.CircleGeometry(0.008, 16), mat);
  dot.rotation.x = -Math.PI / 2;
  dot.position.y = 0.0032;
  g.add(dot);

  // 4 hairline cardinal ticks (scientific datum reticle)
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2;
    const tick = new THREE.Mesh(new THREE.PlaneGeometry(0.018, 0.003), mat);
    tick.rotation.x = -Math.PI / 2;
    tick.rotation.z = -a;
    tick.position.set(Math.cos(a) * 0.056, 0.003, Math.sin(a) * 0.056);
    g.add(tick);
  }

  // Invisible hit-sphere for accurate clicking from orbital altitude
  const hitMesh = new THREE.Mesh(
    new THREE.SphereGeometry(0.085, 10, 10),
    new THREE.MeshBasicMaterial({ visible: false })
  );
  hitMesh.userData.site = site;
  g.add(hitMesh);

  g.userData = { mat, site };
  return g;
}

export function createLrocSurfaceSystem(moonRadius = 5) {
  const entries = new Map();
  const textureLoader = new THREE.TextureLoader();
  const alphaMap = createFeatherAlphaMap();
  const plateGeo = createCurvedLrocPlateGeometry(0.32, moonRadius, 24);
  let isAtlasMode = false;
  let overlaysEnabled = true;

  function registerSite(site, siteGroup, worldPos) {
    // 1. Hairline geodetic marker
    const marker = createGeodeticMarker(site);
    siteGroup.add(marker);

    // 2. Real NASA LROC NAC satellite photo surface plate (lazy-loaded on approach)
    const shadedMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      alphaMap,
      roughness: 0.96,
      metalness: 0.0,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    });

    const atlasMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      alphaMap,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    });

    const plateMesh = new THREE.Mesh(plateGeo, isAtlasMode ? atlasMat : shadedMat);
    plateMesh.visible = false;
    plateMesh.renderOrder = 2;
    siteGroup.add(plateMesh);

    entries.set(site.id, {
      site,
      marker,
      plateMesh,
      worldPos: worldPos.clone(),
      loaded: false,
      loading: false,
      shadedMat,
      atlasMat,
    });

    return marker;
  }

  function loadPlateTexture(entry) {
    if (entry.loaded || entry.loading || !entry.site.lrocImage) return;
    entry.loading = true;

    textureLoader.load(
      entry.site.lrocImage,
      (tex) => {
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.anisotropy = 8;
        entry.shadedMat.map = tex;
        entry.shadedMat.bumpMap = tex;
        entry.shadedMat.bumpScale = 0.012;
        entry.shadedMat.needsUpdate = true;

        entry.atlasMat.map = tex;
        entry.atlasMat.needsUpdate = true;
        entry.loaded = true;
        entry.loading = false;
      },
      undefined,
      () => {
        entry.loading = false;
      }
    );
  }

  function setAtlasMode(atlas) {
    isAtlasMode = Boolean(atlas);
    entries.forEach((entry) => {
      const curOp = entry.plateMesh.material.opacity;
      entry.plateMesh.material = isAtlasMode ? entry.atlasMat : entry.shadedMat;
      entry.plateMesh.material.opacity = curOp;
    });
  }

  function setOverlaysEnabled(val) {
    overlaysEnabled = Boolean(val);
    if (!overlaysEnabled) {
      entries.forEach((entry) => {
        entry.plateMesh.visible = false;
        entry.plateMesh.material.opacity = 0;
      });
    }
  }

  function update(cameraPosition, activeSiteId, markersVisible) {
    let closestSite = null;
    let closestDist = Infinity;
    let maxPlateOpacity = 0;

    entries.forEach((entry) => {
      const d = cameraPosition.distanceTo(entry.worldPos);
      const isSelected = activeSiteId === entry.site.id;

      if (d < closestDist) {
        closestDist = d;
        closestSite = entry.site;
      }

      // Scale geodetic crosshair cleanly with orbital distance, fade out smoothly inside close-up plate
      const markerFade = THREE.MathUtils.clamp((d - 0.30) / 0.55, 0, 1);
      const markerScale = THREE.MathUtils.clamp(0.45 + d * 0.09, 0.48, 1.85);
      entry.marker.visible = markersVisible && markerFade > 0.02;
      entry.marker.scale.setScalar(markerScale);
      entry.marker.userData.mat.opacity = (isSelected ? 0.98 : 0.58) * markerFade;
      entry.marker.userData.mat.color.setHex(isSelected ? 0xffffff : 0xc6cbd2);

      // Load real NASA LROC NAC satellite image when approaching or when site is selected
      if (overlaysEnabled && (d < 1.85 || isSelected) && !entry.loaded) {
        loadPlateTexture(entry);
      }

      // Smooth fade-in of real LROC NAC orbital plate on zoom (dist 1.45 -> 0.45)
      const targetOpacity =
        overlaysEnabled && entry.loaded
          ? THREE.MathUtils.clamp((1.45 - d) / (1.45 - 0.46), 0, 0.96)
          : 0;

      const mat = entry.plateMesh.material;
      mat.opacity += (targetOpacity - mat.opacity) * 0.14;
      entry.plateMesh.visible = mat.opacity > 0.01;

      if (mat.opacity > maxPlateOpacity) {
        maxPlateOpacity = mat.opacity;
      }
    });

    return {
      closestSite,
      closestDist,
      maxPlateOpacity,
    };
  }

  return {
    registerSite,
    setAtlasMode,
    setOverlaysEnabled,
    isOverlaysEnabled: () => overlaysEnabled,
    update,
  };
}
