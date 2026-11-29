import * as THREE from 'three';

/**
 * Georeferenced Ultra-Zoom NASA LROC Surface Map System.
 * - NO chunky circle/crosshair icons blocking the lunar surface.
 * - Mounts exact spherical-BBOX 1024x1024 NASA LROC WAC (100 m/px) and Apollo LROC NAC (0.5 m/px)
 *   georeferenced surface map layers directly onto the Moon mesh, with smooth radial edge feathering
 *   and identical PBR lighting so they blend seamlessly as the camera zooms in.
 */

function createSoftSquareFeatherMask() {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, size, size);

  // Smooth rounded-square / elliptical alpha feather so tile edges vanish completely on the Moon
  const mid = size / 2;
  const g = ctx.createRadialGradient(mid, mid, size * 0.28, mid, mid, size * 0.495);
  g.addColorStop(0.0, '#ffffff');
  g.addColorStop(0.72, '#f5f5f5');
  g.addColorStop(0.90, '#666666');
  g.addColorStop(1.0, '#000000');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);

  return new THREE.CanvasTexture(c);
}

function createBboxSphereGeometry(bbox, radius, segments = 16) {
  const [minLon, maxLon, minLat, maxLat] = bbox;
  const phiStart = THREE.MathUtils.degToRad(minLon + 180);
  const phiLength = THREE.MathUtils.degToRad(maxLon - minLon);
  const thetaStart = THREE.MathUtils.degToRad(90 - maxLat);
  const thetaLength = THREE.MathUtils.degToRad(maxLat - minLat);
  return new THREE.SphereGeometry(radius, segments, segments, phiStart, phiLength, thetaStart, thetaLength);
}

export function createUltraZoomMapSystem(moonMesh, moonRadius = 5, renderer) {
  const mapGroup = new THREE.Group();
  mapGroup.name = 'GeoreferencedUltraZoomMaps';
  moonMesh.add(mapGroup);

  const textureLoader = new THREE.TextureLoader();
  const alphaMap = createSoftSquareFeatherMask();
  const maxAniso = renderer ? Math.min(8, renderer.capabilities.getMaxAnisotropy()) : 8;

  const siteLayers = new Map(); // siteId -> { site, worldPos, wac, nac }
  let atlasMode = false;
  let enabled = true;

  function makeLayerMesh(info, radiusOffset, renderOrder) {
    const geo = createBboxSphereGeometry(info.bbox, moonRadius + radiusOffset, 18);
    const shadedMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      alphaMap,
      roughness: 0.96,
      metalness: 0.0,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -renderOrder,
    });
    const atlasMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      alphaMap,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -renderOrder,
    });

    const mesh = new THREE.Mesh(geo, atlasMode ? atlasMat : shadedMat);
    mesh.visible = false;
    mesh.renderOrder = renderOrder;
    mapGroup.add(mesh);

    return {
      url: info.url,
      mesh,
      shadedMat,
      atlasMat,
      loaded: false,
      loading: false,
    };
  }

  function loadLayer(layer) {
    if (!layer || layer.loaded || layer.loading) return;
    layer.loading = true;
    textureLoader.load(
      layer.url,
      (tex) => {
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.anisotropy = maxAniso;
        tex.generateMipmaps = true;
        tex.minFilter = THREE.LinearMipmapLinearFilter;
        layer.shadedMat.map = tex;
        layer.shadedMat.needsUpdate = true;
        layer.atlasMat.map = tex;
        layer.atlasMat.needsUpdate = true;
        layer.loaded = true;
        layer.loading = false;
      },
      undefined,
      () => {
        layer.loading = false;
      }
    );
  }

  // Load manifest.json containing exact georeferenced bboxes for all 22 sites
  async function init(sitesWithPositions) {
    try {
      const res = await fetch('/site_maps/manifest.json');
      if (!res.ok) return;
      const manifest = await res.json();

      sitesWithPositions.forEach(({ site, worldPos }) => {
        const m = manifest[site.id];
        if (!m) return;
        const wac = m.wac ? makeLayerMesh(m.wac, 0.005, 2) : null;
        const nac = m.nac ? makeLayerMesh(m.nac, 0.0075, 3) : null;
        siteLayers.set(site.id, {
          site,
          worldPos: worldPos.clone(),
          wac,
          nac,
        });
      });
    } catch (e) {
      console.error('Ultra-zoom manifest load error:', e);
    }
  }

  function setAtlasMode(isAtlas) {
    atlasMode = Boolean(isAtlas);
    siteLayers.forEach((entry) => {
      [entry.wac, entry.nac].forEach((layer) => {
        if (!layer) return;
        const op = layer.mesh.material.opacity;
        layer.mesh.material = atlasMode ? layer.atlasMat : layer.shadedMat;
        layer.mesh.material.opacity = op;
      });
    });
  }

  function setEnabled(val) {
    enabled = Boolean(val);
    if (!enabled) {
      siteLayers.forEach((entry) => {
        [entry.wac, entry.nac].forEach((layer) => {
          if (!layer) return;
          layer.mesh.visible = false;
          layer.mesh.material.opacity = 0;
        });
      });
    }
  }

  // Progressively load & fade in georeferenced WAC (dist < 2.2) and ultra-zoom NAC (dist < 0.35)!
  function update(cameraPosition, activeSiteId) {
    if (!enabled) return { activeTier: null, activeSite: null };

    let bestTier = null;
    let bestSite = null;

    siteLayers.forEach((entry) => {
      const d = cameraPosition.distanceTo(entry.worldPos);
      const isSelected = activeSiteId === entry.site.id;

      // Tier 1: Georeferenced 100 m/px LRO WAC Ultra-Zoom Map
      if (entry.wac) {
        if ((d < 2.4 || isSelected) && !entry.wac.loaded) {
          loadLayer(entry.wac);
        }
        const targetWac = entry.wac.loaded
          ? THREE.MathUtils.clamp((2.1 - d) / (2.1 - 0.85), 0, 1)
          : 0;
        const mat = entry.wac.mesh.material;
        mat.opacity += (targetWac - mat.opacity) * 0.14;
        entry.wac.mesh.visible = mat.opacity > 0.01;
        if (mat.opacity > 0.35 && bestTier !== 'nac') {
          bestTier = 'wac';
          bestSite = entry.site;
        }
      }

      // Tier 2: Georeferenced 0.5 m/px LROC NAC Ultra-Zoom Orthomosaic (Apollo sites)
      if (entry.nac) {
        if ((d < 0.65 || isSelected) && !entry.nac.loaded) {
          loadLayer(entry.nac);
        }
        const targetNac = entry.nac.loaded
          ? THREE.MathUtils.clamp((0.38 - d) / (0.38 - 0.12), 0, 1)
          : 0;
        const mat = entry.nac.mesh.material;
        mat.opacity += (targetNac - mat.opacity) * 0.16;
        entry.nac.mesh.visible = mat.opacity > 0.01;
        if (mat.opacity > 0.25) {
          bestTier = 'nac';
          bestSite = entry.site;
        }
      }
    });

    return { activeTier: bestTier, activeSite: bestSite };
  }

  return {
    init,
    setAtlasMode,
    setEnabled,
    isEnabled: () => enabled,
    update,
  };
}
