import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls';
import { CSS2DRenderer, CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer';
import { lunarSites } from './lunarSites.js';
import { createSunSystem } from './sunSystem.js';
import { createLensFlareSystem } from './lensFlare.js';
import { createSpaceEnvironment } from './spaceEnvironment.js';
import { createSpacecraftForSite } from './spacecraftModels.js';
import { createLandingSiteDetailSystem } from './landingSiteDetails.js';
import { createCameraController } from './cameraController.js';
import './style.css';

// --- CONFIGURATION ---
const MOON_ALBEDO_URL = '/moon_8k_lroc.webp';        // 8K (8192x4096) NASA LROC equirectangular albedo
const MOON_NORMAL_URL = '/moon_normal_4k.webp';      // 4K (4096x2048) Multi-scale selenographic normal map
const MOON_ROUGHNESS_URL = '/moon_roughness_4k.webp'; // 4K (4096x2048) Regolith roughness map
const MOON_RADIUS = 5;
const TILE_ROWS = 27;
const TILE_COLS = 54;

// --- CORE ENGINE STATE ---
let scene, camera, renderer, labelRenderer, controls, moon;
let sunSystem, lensFlare, spaceEnv, siteDetails, camController;
let shadedMaterial, atlasMaterial, moonNormalMap, moonRoughnessMap;
let atlasMode = false;
let hudVisible = true;
let markersVisible = true;
let activeFilter = 'all';

// --- SITES & TILING STATE ---
const siteMarkers = []; // { site, group, craft, reticle, labelObj, labelDiv, worldPos, normal }
let activeSite = null;
const tiles = [];
let detailTileGroup = null;
let loadedTileCount = 0;
let activeTileLoads = 0;
const MAX_CONCURRENT_TILES = 6;
const tileLoader = new THREE.TextureLoader();

const clock = new THREE.Clock();
const _sunPos = new THREE.Vector3();
const _camDir = new THREE.Vector3();
const _raycaster = new THREE.Raycaster();
const _mouse = new THREE.Vector2();

// --- LOADING FAILSAFE ---
const hideLoading = () => {
  const overlay = document.getElementById('loading-overlay');
  if (!overlay || overlay.dataset.hidden) return;
  overlay.dataset.hidden = '1';
  overlay.style.opacity = '0';
  setTimeout(() => {
    if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
  }, 900);
};
window.onerror = () => hideLoading();
setTimeout(hideLoading, 4500);

// --- SELENOGRAPHIC COORDINATE PROJECTION (VERIFIED WITH LROC 8K + 27K TILES) ---
// Matches Moon SphereGeometry rotated by y = -PI/2 (0° Lon -> +Z, +East -> +X, +North -> +Y)
function getVector3FromLatLng(lat, lng, radius) {
  const phi = (90 - lat) * (Math.PI / 180);
  const theta = (90 - lng) * (Math.PI / 180);
  return new THREE.Vector3(
    radius * Math.sin(phi) * Math.cos(theta),
    radius * Math.cos(phi),
    radius * Math.sin(phi) * Math.sin(theta)
  );
}

// --- HIGH-RES 4K/8K MOON + NORMAL/ROUGHNESS + FIXED 27K TILING ---
function loadMoon() {
  const loader = new THREE.TextureLoader();
  loader.setCrossOrigin('anonymous');
  const maxAniso = renderer.capabilities.getMaxAnisotropy();

  moonNormalMap = loader.load(MOON_NORMAL_URL);
  moonNormalMap.anisotropy = maxAniso;

  moonRoughnessMap = loader.load(MOON_ROUGHNESS_URL);
  moonRoughnessMap.anisotropy = maxAniso;

  loader.load(
    MOON_ALBEDO_URL,
    (albedoTex) => {
      albedoTex.colorSpace = THREE.SRGBColorSpace;
      albedoTex.anisotropy = maxAniso;

      const geometry = new THREE.SphereGeometry(MOON_RADIUS, 256, 256);

      // 1. Realistic Physically-Shaded Lunar Regolith Material (4K Normal + Roughness + 8K Albedo)
      shadedMaterial = new THREE.MeshStandardMaterial({
        map: albedoTex,
        normalMap: moonNormalMap,
        normalScale: new THREE.Vector2(1.15, 1.15),
        roughnessMap: moonRoughnessMap,
        roughness: 0.94,
        metalness: 0.0,
      });

      // 2. Unshaded Full-Albedo Atlas Mode Material
      atlasMaterial = new THREE.MeshBasicMaterial({
        map: albedoTex,
      });

      moon = new THREE.Mesh(geometry, atlasMode ? atlasMaterial : shadedMaterial);
      // Calibrated: 0° Longitude (UV 0.5) faces +Z, East (+Lon) goes +X
      moon.rotation.y = -Math.PI / 2;
      scene.add(moon);

      // Create FIXED 27K High-Resolution Tile Layer parented directly to `moon`
      createHighResTiles();

      // Create Realistic 3D Spacecraft & LROC NAC Zoom Track Patches
      createLandingSites();

      hideLoading();
    },
    undefined,
    (err) => {
      console.error('Failed to load Moon albedo:', err);
      hideLoading();
    }
  );
}

// --- FIXED 27K LROC DYNAMIC TILE STREAMING ---
function createHighResTiles() {
  detailTileGroup = new THREE.Group();
  detailTileGroup.name = 'LROC_27K_DetailTiles';
  // Parenting directly to `moon` guarantees exact alignment with moon.rotation.y = -PI/2!
  moon.add(detailTileGroup);

  const moonRotQuat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -Math.PI / 2);

  for (let r = 0; r < TILE_ROWS; r++) {
    for (let c = 0; c < TILE_COLS; c++) {
      const uMin = c / TILE_COLS;
      const uMax = (c + 1) / TILE_COLS;
      const vMin = 1 - (r + 1) / TILE_ROWS;
      const vMax = 1 - r / TILE_ROWS;

      const phiStart = uMin * Math.PI * 2;
      const phiLen = (uMax - uMin) * Math.PI * 2;
      const thetaStart = (1 - vMax) * Math.PI;
      const thetaLen = (vMax - vMin) * Math.PI;

      // Precompute true world-space unit normal of this tile's center!
      const midPhi = phiStart + phiLen * 0.5;
      const midTheta = thetaStart + thetaLen * 0.5;
      const localNormal = new THREE.Vector3(
        -Math.cos(midPhi) * Math.sin(midTheta),
        Math.cos(midTheta),
        Math.sin(midPhi) * Math.sin(midTheta)
      ).normalize();
      const worldNormal = localNormal.clone().applyQuaternion(moonRotQuat).normalize();

      const geometry = new THREE.SphereGeometry(
        MOON_RADIUS + 0.004,
        8,
        8,
        phiStart,
        phiLen,
        thetaStart,
        thetaLen
      );

      // Use PBR shaded material so tiles obey the real solar terminator!
      const shadedTileMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.94,
        metalness: 0.0,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });

      const atlasTileMat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });

      const tileMesh = new THREE.Mesh(geometry, atlasMode ? atlasTileMat : shadedTileMat);
      tileMesh.visible = false;
      tileMesh.userData = {
        r,
        c,
        worldNormal,
        loaded: false,
        loading: false,
        shadedTileMat,
        atlasTileMat,
      };
      detailTileGroup.add(tileMesh);
      tiles.push(tileMesh);
    }
  }
}

function loadTileTexture(tile) {
  if (tile.userData.loading || tile.userData.loaded || activeTileLoads >= MAX_CONCURRENT_TILES) return;
  tile.userData.loading = true;
  activeTileLoads++;

  const url = `/tiles/tile_${tile.userData.r}_${tile.userData.c}.webp`;
  tileLoader.load(
    url,
    (texture) => {
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
      tile.userData.shadedTileMat.map = texture;
      tile.userData.shadedTileMat.bumpMap = texture;
      tile.userData.shadedTileMat.bumpScale = 0.016;
      tile.userData.shadedTileMat.needsUpdate = true;
      tile.userData.atlasTileMat.map = texture;
      tile.userData.atlasTileMat.needsUpdate = true;
      tile.userData.loaded = true;
      tile.userData.loading = false;
      loadedTileCount++;
      activeTileLoads--;
    },
    undefined,
    () => {
      tile.userData.loading = false;
      activeTileLoads--;
    }
  );
}

function updateHighResTiles() {
  if (!moon || tiles.length === 0) return;

  const camDist = camera.position.length();
  const surfaceAlt = camDist - MOON_RADIUS;
  _camDir.copy(camera.position).normalize();

  // Only stream 27K tiles when zoomed below ~4.8 units altitude
  const wantTiles = surfaceAlt < 4.8;
  // Tighter view cone when zoomed very close so we only load tiles right in front of the lens
  const minDot = surfaceAlt < 1.2 ? 0.92 : surfaceAlt < 2.5 ? 0.82 : 0.72;
  let visibleLoadedTiles = 0;

  for (let i = 0; i < tiles.length; i++) {
    const tile = tiles[i];
    const ud = tile.userData;
    const dot = _camDir.dot(ud.worldNormal);

    if (wantTiles && dot > minDot) {
      if (!ud.loaded) {
        loadTileTexture(tile);
      } else {
        tile.visible = true;
        tile.material.opacity = Math.min(tile.material.opacity + 0.08, 1.0);
        visibleLoadedTiles++;
      }
    } else if (tile.visible) {
      tile.material.opacity = Math.max(tile.material.opacity - 0.1, 0.0);
      if (tile.material.opacity <= 0.01) {
        tile.visible = false;
      }
    }
  }

  return visibleLoadedTiles;
}

// --- REALISTIC 3D SPACECRAFT MODELS & LROC NAC TRACK PATCHES ---
function createLandingSites() {
  const sitesContainer = new THREE.Group();
  sitesContainer.name = 'LunarSpacecraftSites';

  lunarSites.forEach((site) => {
    const worldPos = getVector3FromLatLng(site.coordinates.lat, site.coordinates.lng, MOON_RADIUS);
    const normal = worldPos.clone().normalize();

    const siteGroup = createSpacecraftForSite(site);
    siteGroup.position.copy(worldPos);
    siteGroup.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), normal);

    // Register progressive zoom-in high-res LROC NAC surface + tracks patch on this site
    siteDetails.registerSitePatch(site, siteGroup, worldPos);

    // Crisp tactical CSS2D callout label
    const labelDiv = document.createElement('div');
    labelDiv.className = `lunar-label cat-${site.category}`;
    labelDiv.innerHTML = `
      <div class="label-tag">${site.mission}</div>
      <div class="label-stem"></div>
    `;
    labelDiv.addEventListener('click', (e) => {
      e.stopPropagation();
      selectAndInspectSite(site, false);
    });

    const labelObj = new CSS2DObject(labelDiv);
    labelObj.position.set(0, 0.16, 0);
    siteGroup.add(labelObj);

    sitesContainer.add(siteGroup);

    siteMarkers.push({
      site,
      group: siteGroup,
      craft: siteGroup.userData.craft,
      reticle: siteGroup.userData.reticle,
      labelObj,
      labelDiv,
      worldPos,
      normal,
    });
  });

  scene.add(sitesContainer);
}

// Update distance-adaptive spacecraft scale, reticle visibility, and horizon label culling
function updateSpacecraftMarkers(elapsedTime) {
  const camPos = camera.position;
  const camDir = camPos.clone().normalize();

  for (let i = 0; i < siteMarkers.length; i++) {
    const m = siteMarkers[i];
    const dist = camPos.distanceTo(m.worldPos);
    const isSelected = activeSite && activeSite.id === m.site.id;

    // 1. Smooth distance-adaptive 3D spacecraft scale:
    // Close-up (dist ~0.25): true hero scale (~0.022) sitting right beside rover tracks!
    // Orbital (dist ~12): gently scales up (~0.075) so metallic 3D craft remains visible without looking huge!
    const adaptiveScale = THREE.MathUtils.clamp(0.021 + dist * 0.0052, 0.023, 0.092);
    m.craft.scale.setScalar(isSelected ? adaptiveScale * 1.12 : adaptiveScale);

    // 2. Tactical orbital targeting ring: prominent from orbit, smoothly fades out on ultra-close surface inspection
    // so pure realistic 3D lander + tracks take center stage!
    const reticleFade = THREE.MathUtils.clamp((dist - 0.34) / 0.75, 0, 1);
    const reticleScale = THREE.MathUtils.clamp(0.55 + dist * 0.10, 0.6, 2.2);
    m.reticle.visible = markersVisible && reticleFade > 0.02;
    m.reticle.scale.setScalar(reticleScale);
    m.reticle.rotation.y = elapsedTime * (isSelected ? 0.55 : 0.18);
    if (m.reticle.userData.ringMat) {
      m.reticle.userData.ringMat.opacity = (isSelected ? 0.95 : 0.62) * reticleFade;
      m.reticle.userData.hairMat.opacity = (isSelected ? 0.65 : 0.32) * reticleFade;
    }

    // 3. Horizon culling for CSS2D labels (hide labels on the far side of the Moon cleanly!)
    const facingDot = m.normal.dot(camDir);
    const labelVisible = markersVisible && hudVisible && facingDot > 0.04;
    m.labelDiv.style.display = labelVisible ? 'flex' : 'none';
    if (labelVisible) {
      // Softly fade labels right near the limb & when zoomed super close into the lander
      const limbAlpha = THREE.MathUtils.smoothstep(facingDot, 0.04, 0.24);
      const closeAlpha = isSelected ? THREE.MathUtils.clamp((dist - 0.16) / 0.25, 0.25, 1) : THREE.MathUtils.clamp((dist - 0.28) / 0.45, 0, 1);
      m.labelDiv.style.opacity = String(limbAlpha * closeAlpha);
      // Adjust label vertical height cleanly as we zoom
      m.labelObj.position.y = Math.max(0.032, Math.min(0.22, dist * 0.018));
    }
  }
}

// --- SITE SELECTION, DOSSIER & FLIGHT ---
function renderMissionDeck() {
  const rail = document.getElementById('sites-list');
  rail.innerHTML = '';

  const filtered =
    activeFilter === 'all'
      ? lunarSites
      : lunarSites.filter((s) => s.category === activeFilter);

  filtered.forEach((site) => {
    const card = document.createElement('div');
    card.className = `site-card cat-${site.category}`;
    if (activeSite && activeSite.id === site.id) card.classList.add('active');
    card.dataset.siteId = site.id;
    card.innerHTML = `
      <div class="site-card-top">
        <span class="site-card-year">${site.year}</span>
        <span>${site.operator}</span>
      </div>
      <h4>${site.mission}</h4>
      <div class="site-card-sub">${site.callsign}</div>
    `;
    card.addEventListener('click', () => {
      selectAndInspectSite(site, true);
    });
    rail.appendChild(card);
  });
}

function selectAndInspectSite(site, autoFly = true) {
  activeSite = site;

  document.getElementById('info-callsign').textContent = `${site.callsign} // TARGET LOCKED`;
  document.getElementById('info-title').textContent = site.mission;
  document.getElementById('info-region').textContent = site.region;
  document.getElementById('info-year').textContent = site.date;
  document.getElementById('info-operator').textContent = site.operator;
  document.getElementById('info-type').textContent = site.type.toUpperCase();
  document.getElementById('info-verified-by').textContent = site.verifiedBy;
  document.getElementById('info-traverse').textContent = site.traverseInfo;
  document.getElementById('info-description').textContent = site.description;
  document.getElementById('info-details').textContent = site.details;
  document.getElementById('source-link').href = site.source;

  const latStr = `${Math.abs(site.coordinates.lat).toFixed(4)}°${site.coordinates.lat >= 0 ? 'N' : 'S'}`;
  const lngStr = `${Math.abs(site.coordinates.lng).toFixed(4)}°${site.coordinates.lng >= 0 ? 'E' : 'W'}`;
  document.getElementById('info-coords').textContent = `${latStr} | ${lngStr}`;

  const imgEl = document.getElementById('info-image');
  imgEl.style.opacity = '0.35';
  imgEl.onload = () => {
    imgEl.style.opacity = '1';
  };
  imgEl.onerror = () => {
    // Crisp fallback to local moon map texture if external Wikimedia/ISRO link blocks hotlinking
    imgEl.src = '/moon_equi_4k.jpg';
    imgEl.style.opacity = '1';
  };
  imgEl.src = site.image;

  document.getElementById('info-panel').classList.add('active');

  document.querySelectorAll('.site-card').forEach((el) => {
    el.classList.toggle('active', el.dataset.siteId === site.id);
  });

  siteMarkers.forEach((m) => {
    m.labelDiv.classList.toggle('active', m.site.id === site.id);
  });

  if (autoFly) {
    flyToSite(site, 'orbital');
  }
}

function flyToSite(site, mode = 'orbital') {
  const surfacePoint = getVector3FromLatLng(site.coordinates.lat, site.coordinates.lng, MOON_RADIUS);
  if (mode === 'closeup') {
    // Ultra-close LROC NAC oblique pass showing 3D lander, rover & crisp surface tracks!
    camController.flyToSurfacePoint(surfacePoint, {
      altitude: 0.28,
      obliqueAngle: 0.56,
      duration: 1850,
      lookAtSurface: true,
    });
  } else {
    // Dramatic mid-low recon orbit pass showing basin, 27K tiles & track signature
    camController.flyToSurfacePoint(surfacePoint, {
      altitude: 0.92,
      obliqueAngle: 0.36,
      duration: 1950,
      lookAtSurface: true,
    });
  }
}

function closeInfo() {
  document.getElementById('info-panel').classList.remove('active');
  activeSite = null;
  document.querySelectorAll('.site-card').forEach((el) => el.classList.remove('active'));
  siteMarkers.forEach((m) => m.labelDiv.classList.remove('active'));
}

// --- HUD & CONTROLS WIRING ---
function setupUI() {
  renderMissionDeck();

  // Category filter tabs
  document.getElementById('filter-tabs').addEventListener('click', (e) => {
    const btn = e.target.closest('.filter-tab');
    if (!btn) return;
    activeFilter = btn.dataset.filter;
    document.querySelectorAll('.filter-tab').forEach((t) => t.classList.toggle('active', t === btn));
    renderMissionDeck();
  });

  // Mission Deck collapse toggle
  const dock = document.getElementById('mission-dock');
  const dockBtn = document.getElementById('dock-collapse-btn');
  dockBtn.addEventListener('click', () => {
    const isCollapsed = dock.classList.toggle('collapsed');
    dockBtn.textContent = isCollapsed ? '▲ DECK' : '▼ DECK';
  });

  // Atlas Mode toggle (applies across Moon + 27K Tiles + LROC NAC Site Patches)
  const atlasBtn = document.getElementById('atlas-toggle');
  const atlasStatus = document.getElementById('atlas-status');
  atlasBtn.addEventListener('click', () => {
    atlasMode = !atlasMode;
    atlasBtn.classList.toggle('active', atlasMode);
    atlasStatus.textContent = atlasMode ? 'ON' : 'OFF';

    if (moon && shadedMaterial && atlasMaterial) {
      moon.material = atlasMode ? atlasMaterial : shadedMaterial;
    }
    tiles.forEach((t) => {
      const op = t.material.opacity;
      t.material = atlasMode ? t.userData.atlasTileMat : t.userData.shadedTileMat;
      t.material.opacity = op;
    });
    siteDetails.setAtlasMode(atlasMode);
  });

  // Solar Phase / Sun Azimuth Slider
  const solarSlider = document.getElementById('solar-angle-slider');
  const solarVal = document.getElementById('solar-angle-val');
  solarSlider.addEventListener('input', (e) => {
    const deg = Number(e.target.value);
    solarVal.textContent = `${deg}°`;
    sunSystem.setSolarAngle(deg);
  });

  // Optical Lens Flare toggle
  const flareBtn = document.getElementById('flare-toggle');
  flareBtn.addEventListener('click', () => {
    const next = !lensFlare.isEnabled();
    lensFlare.setEnabled(next);
    flareBtn.classList.toggle('active', next);
  });

  // Markers / Beacons toggle
  document.getElementById('markers-toggle').addEventListener('click', toggleMarkers);

  // HUD Stealth Mode toggle + restore button
  document.getElementById('hud-toggle').addEventListener('click', toggleHUD);
  document.getElementById('hud-restore-btn').addEventListener('click', toggleHUD);

  // Solar Horizon / Lens Flare Camera View button
  document.getElementById('sun-view-btn').addEventListener('click', () => {
    closeInfo();
    sunSystem.getSunWorldPosition(_sunPos);
    camController.flyToSolarEclipseView(_sunPos);
  });

  // Orbit Reset button
  document.getElementById('orbit-reset-btn').addEventListener('click', () => {
    closeInfo();
    camController.resetToGlobalOrbit();
  });

  // Dossier buttons
  document.getElementById('close-info').addEventListener('click', closeInfo);
  document.getElementById('fly-to-btn').addEventListener('click', () => {
    if (activeSite) flyToSite(activeSite, 'orbital');
  });
  document.getElementById('closeup-btn').addEventListener('click', () => {
    if (activeSite) flyToSite(activeSite, 'closeup');
  });

  // Keyboard tactical hotkeys
  window.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT') return;
    const k = e.key.toLowerCase();
    if (k === 'h') toggleHUD();
    else if (k === 'm') toggleMarkers();
    else if (k === 'f') flareBtn.click();
    else if (k === 'a') atlasBtn.click();
    else if (k === 's') {
      closeInfo();
      sunSystem.getSunWorldPosition(_sunPos);
      camController.flyToSolarEclipseView(_sunPos);
    }
    else if (k === 'r') {
      closeInfo();
      camController.resetToGlobalOrbit();
    } else if (e.key === 'Escape') {
      closeInfo();
    }
  });
}

function toggleHUD() {
  hudVisible = !hudVisible;
  document.body.classList.toggle('hud-hidden', !hudVisible);
}

function toggleMarkers() {
  markersVisible = !markersVisible;
  document.getElementById('markers-toggle').classList.toggle('active', markersVisible);
  document.body.classList.toggle('labels-hidden', !markersVisible);
}

// --- POINTER TELEMETRY & 3D SPACECRAFT CLICKING ---
let pointerDownPos = { x: 0, y: 0 };

function onPointerDown(e) {
  pointerDownPos = { x: e.clientX, y: e.clientY };
}

function onPointerUp(e) {
  // Only trigger click if pointer didn't drag the globe
  if (Math.hypot(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y) > 6) return;
  if (e.target !== renderer.domElement) return;

  _mouse.x = (e.clientX / window.innerWidth) * 2 - 1;
  _mouse.y = -(e.clientY / window.innerHeight) * 2 + 1;
  _raycaster.setFromCamera(_mouse, camera);

  const clickableObjects = siteMarkers.map((m) => m.group);
  const hits = _raycaster.intersectObjects(clickableObjects, true);
  if (hits.length > 0) {
    let obj = hits[0].object;
    while (obj && !obj.userData.site) obj = obj.parent;
    if (obj && obj.userData.site) {
      selectAndInspectSite(obj.userData.site, true);
    }
  }
}

function onMouseMove(e) {
  if (!moon) return;
  _mouse.x = (e.clientX / window.innerWidth) * 2 - 1;
  _mouse.y = -(e.clientY / window.innerHeight) * 2 + 1;

  _raycaster.setFromCamera(_mouse, camera);
  const intersects = _raycaster.intersectObject(moon);
  if (intersects.length > 0) {
    const p = intersects[0].point;
    const lat = Math.asin(THREE.MathUtils.clamp(p.y / MOON_RADIUS, -1, 1)) * (180 / Math.PI);
    const lng = 90 - Math.atan2(p.z, p.x) * (180 / Math.PI);
    let normLng = (lng + 180) % 360;
    if (normLng < 0) normLng += 360;
    normLng -= 180;

    document.getElementById('lat-display').textContent = `${lat >= 0 ? '+' : ''}${lat.toFixed(3)}°`;
    document.getElementById('lng-display').textContent = `${normLng >= 0 ? '+' : ''}${normLng.toFixed(3)}°`;
  }
}

function updateResolutionBadge(visibleTiles, detailStatus, altitudeKm) {
  const altEl = document.getElementById('alt-display');
  if (altEl) {
    altEl.textContent = altitudeKm >= 100
      ? `${Math.round(altitudeKm).toLocaleString()} KM`
      : `${altitudeKm.toFixed(1)} KM`;
  }

  const badge = document.getElementById('res-tier-badge');
  const text = document.getElementById('res-tier-text');
  if (!badge || !text) return;

  if (detailStatus && detailStatus.maxDetailOpacity > 0.25) {
    badge.className = 'tier-badge tier-nac';
    text.textContent = `NAC ULTRA-HD // ${detailStatus.closestSite.mission.toUpperCase()} TRACKS`;
  } else if (visibleTiles > 0) {
    badge.className = 'tier-badge tier-27k';
    text.textContent = `27K LROC TILES ACTIVE (${visibleTiles})`;
  } else {
    badge.className = 'tier-badge tier-4k';
    text.textContent = '4K/8K LROC GLOBAL';
  }
}

function onWindowResize() {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
  labelRenderer.setSize(window.innerWidth, window.innerHeight);
  lensFlare.resize();
}

// --- MAIN 60FPS ANIMATION LOOP ---
function animate() {
  requestAnimationFrame(animate);

  const elapsed = clock.getElapsedTime();
  const nowMs = performance.now();

  const camState = camController.update(nowMs);

  // Update Sun photosphere plasma, corona & solar position
  sunSystem.update(elapsed, camera);
  sunSystem.getSunWorldPosition(_sunPos);

  // Update Milky Way star shimmer & Earth rotation/atmosphere
  spaceEnv.update(elapsed, _sunPos);

  // Stream 27K LROC tiles + progressive NAC landing-site close-up track patches
  const visibleTiles = updateHighResTiles();
  const detailStatus = siteDetails.update(camera.position);

  // Update 3D spacecraft adaptive scale, reticles & horizon-culled labels
  updateSpacecraftMarkers(elapsed);

  // Update HUD altitude & active imagery tier
  updateResolutionBadge(visibleTiles, detailStatus, camState.altitudeKm);

  // Render 3D scene + CSS2D tactical callouts + dynamic optical camera lens flare
  renderer.render(scene, camera);
  labelRenderer.render(scene, camera);
  lensFlare.update(camera, _sunPos, elapsed);
}

// --- INITIALIZATION ---
function init() {
  try {
    scene = new THREE.Scene();

    camera = new THREE.PerspectiveCamera(46, window.innerWidth / window.innerHeight, 0.015, 36000);
    // Initial cinematic framing showing illuminated lunar nearside + realistic Sun peeking right of limb!
    camera.position.set(2.4, 1.5, 13.8);

    renderer = new THREE.WebGLRenderer({
      canvas: document.getElementById('lunar-canvas'),
      antialias: true,
      powerPreference: 'high-performance',
    });
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.06;

    // CSS2D Label Renderer
    labelRenderer = new CSS2DRenderer();
    labelRenderer.setSize(window.innerWidth, window.innerHeight);
    labelRenderer.domElement.style.position = 'absolute';
    labelRenderer.domElement.style.top = '0px';
    labelRenderer.domElement.style.pointerEvents = 'none';
    labelRenderer.domElement.style.zIndex = '25';
    document.getElementById('app').appendChild(labelRenderer.domElement);

    // Smooth Inertial OrbitControls
    controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.055;
    controls.enablePan = false;
    controls.autoRotate = true;
    controls.autoRotateSpeed = 0.09;

    // Subsystems
    camController = createCameraController(camera, controls, MOON_RADIUS);
    sunSystem = createSunSystem(scene);
    lensFlare = createLensFlareSystem(document.getElementById('lens-flare-canvas'), MOON_RADIUS);
    spaceEnv = createSpaceEnvironment(scene);
    siteDetails = createLandingSiteDetailSystem(MOON_RADIUS);

    // Build UI & load 4K/8K/27K Moon + 3D Spacecraft
    setupUI();
    loadMoon();

    // Global events
    window.addEventListener('resize', onWindowResize);
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointerup', onPointerUp);

    animate();
  } catch (err) {
    console.error('Critical Initialization Error:', err);
    hideLoading();
  }
}

init();
