import * as THREE from 'three';

/**
 * Clean Scientific Geodetic Cartographic Site Markers.
 * - Pure hairline reticle & center datum dot at exact IAU Mean Earth coordinates.
 * - Zero pasted sticker overlays over the 3D Moon sphere (keeps 8K/27K lunar surface 100% authentic).
 * - Scales cleanly with orbital altitude so markers stay crisp without dominating the globe.
 */
export function createGeodeticMarkerSystem() {
  const entries = new Map();

  function createMarker(site, siteGroup, worldPos) {
    const g = new THREE.Group();

    const mat = new THREE.MeshBasicMaterial({
      color: 0xdcdedf,
      transparent: true,
      opacity: 0.72,
      side: THREE.DoubleSide,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -3,
    });

    // Fine outer datum circle
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.036, 0.042, 32), mat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.003;
    g.add(ring);

    // Center datum dot
    const dot = new THREE.Mesh(new THREE.CircleGeometry(0.009, 16), mat);
    dot.rotation.x = -Math.PI / 2;
    dot.position.y = 0.0032;
    g.add(dot);

    // 4 hairline cardinal ticks
    for (let i = 0; i < 4; i++) {
      const a = (i * Math.PI) / 2;
      const tick = new THREE.Mesh(new THREE.PlaneGeometry(0.018, 0.003), mat);
      tick.rotation.x = -Math.PI / 2;
      tick.rotation.z = -a;
      tick.position.set(Math.cos(a) * 0.056, 0.003, Math.sin(a) * 0.056);
      g.add(tick);
    }

    // Invisible click target sphere
    const hitMesh = new THREE.Mesh(
      new THREE.SphereGeometry(0.09, 10, 10),
      new THREE.MeshBasicMaterial({ visible: false })
    );
    hitMesh.userData.site = site;
    g.add(hitMesh);

    siteGroup.add(g);
    entries.set(site.id, {
      site,
      group: g,
      mat,
      worldPos: worldPos.clone(),
    });
    return g;
  }

  function update(cameraPosition, activeSiteId, markersVisible) {
    entries.forEach((entry) => {
      const d = cameraPosition.distanceTo(entry.worldPos);
      const isSelected = activeSiteId === entry.site.id;

      // Keep reticle visually proportional to the Moon's surface
      const scale = THREE.MathUtils.clamp(0.42 + d * 0.068, 0.35, 1.55);
      entry.group.visible = markersVisible;
      entry.group.scale.setScalar(isSelected ? scale * 1.18 : scale);
      entry.mat.opacity = isSelected ? 0.98 : 0.62;
      entry.mat.color.setHex(isSelected ? 0xffffff : 0xc8ccd2);
    });
  }

  return { createMarker, update };
}
