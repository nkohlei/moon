import * as THREE from 'three';

/**
 * Sub-Meter Apollo LROC NAC (0.5 m/px) Ultra-Zoom Orthomosaic Layer.
 * Sits cleanly at r = moonRadius + 0.0036 RIGHT ON TOP of the global 131K (100 m/px, z=8)
 * NASA Moon Trek quadtree, providing 200x sharper sub-meter detail when descending into Apollo sites.
 */

function createFeatherMask() {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, size, size);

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
  mapGroup.name = 'Apollo_LROC_NAC_SubMeter_Overlays';
  moonMesh.add(mapGroup);

  const textureLoader = new THREE.TextureLoader();
  const alphaMap = createFeatherMask();
  const maxAniso = renderer ? Math.min(8, renderer.capabilities.getMaxAnisotropy()) : 8;

  const nacLayers = new Map();
  let atlasMode = false;
  let enabled = false; // Default OFF — enabled when user activates Ultra Harita!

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

  async function init(sitesWithPositions) {
    try {
      const res = await fetch('/site_maps/manifest.json');
      if (!res.ok) return;
      const manifest = await res.json();

      sitesWithPositions.forEach(({ site, worldPos }) => {
        const m = manifest[site.id];
        if (!m || !m.nac) return;
        const geo = createBboxSphereGeometry(m.nac.bbox, moonRadius + 0.00065, 16);
        const shadedMat = new THREE.MeshStandardMaterial({
          color: 0xffffff,
          alphaMap,
          roughness: 0.96,
          metalness: 0.0,
          transparent: true,
          opacity: 0,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -10,
        });
        const atlasMat = new THREE.MeshBasicMaterial({
          color: new THREE.Color(2.55, 2.51, 2.42),
          alphaMap,
          transparent: true,
          opacity: 0,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -10,
        });

        const mesh = new THREE.Mesh(geo, atlasMode ? atlasMat : shadedMat);
        mesh.visible = false;
        mesh.renderOrder = 10;
        mapGroup.add(mesh);

        nacLayers.set(site.id, {
          site,
          worldPos: worldPos.clone(),
          url: m.nac.url,
          mesh,
          shadedMat,
          atlasMat,
          loaded: false,
          loading: false,
        });
      });
    } catch (e) {
      console.error('NAC manifest error:', e);
    }
  }

  function setAtlasMode(isAtlas) {
    atlasMode = Boolean(isAtlas);
    nacLayers.forEach((layer) => {
      const op = layer.mesh.material.opacity;
      layer.mesh.material = atlasMode ? layer.atlasMat : layer.shadedMat;
      layer.mesh.material.opacity = op;
    });
  }

  function setEnabled(val) {
    enabled = Boolean(val);
    if (!enabled) {
      nacLayers.forEach((layer) => {
        layer.mesh.visible = false;
        layer.mesh.material.opacity = 0;
      });
    }
  }

  function update(cameraPosition, activeSiteId) {
    if (!enabled) return { activeSite: null };

    let activeNacSite = null;
    nacLayers.forEach((layer) => {
      const d = cameraPosition.distanceTo(layer.worldPos);
      const isSelected = activeSiteId === layer.site.id;

      if ((d < 0.7 || isSelected) && !layer.loaded) {
        loadLayer(layer);
      }

      const targetOp = layer.loaded
        ? THREE.MathUtils.clamp((0.42 - d) / (0.42 - 0.06), 0, 1)
        : 0;
      const mat = layer.mesh.material;
      mat.opacity += (targetOp - mat.opacity) * 0.16;
      layer.mesh.visible = mat.opacity > 0.01;

      if (mat.opacity > 0.25) {
        activeNacSite = layer.site;
      }
    });

    return { activeSite: activeNacSite };
  }

  return {
    init,
    setAtlasMode,
    setEnabled,
    isEnabled: () => enabled,
    update,
  };
}
