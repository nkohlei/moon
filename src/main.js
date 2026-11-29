import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls';
import { CSS2DRenderer, CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer';
import { lunarSites } from './lunarSites.js';
import { translations } from './i18n.js';
import { createSunSystem } from './sunSystem.js';
import { createLensFlareSystem } from './lensFlare.js';
import { createSpaceEnvironment } from './spaceEnvironment.js';
import { createGeodeticMarkerSystem } from './lrocSurfaceOverlay.js';
import { createCameraController } from './cameraController.js';
import './style.css';

// --- CONFIGURATION ---
const MOON_ALBEDO_URL = '/moon_8k_lroc.webp'; // 8K NASA LROC equirectangular map
const MOON_RADIUS = 5;
const TILE_ROWS = 27;
const TILE_COLS = 54;

// --- ENGINE STATE ---
let scene, camera, renderer, labelRenderer, controls, moon;
let sunSystem, lensFlare, spaceEnv, markerSystem, camController;
let shadedMaterial, atlasMaterial;
let atlasMode = false;
let hudVisible = true;
let markersVisible = true;
let activeFilter = 'all';
let searchQuery = '';
let currentLang = 'tr'; // Default Turkish, toggleable TR / EN

// --- SITES & 27K TILING ---
const siteEntries = []; // { site, group, labelObj, labelDiv, labelInner, worldPos, normal }
let activeSite = null;
const tiles = [];
let activeTileLoads = 0;
const MAX_CONCURRENT_TILES = 6;
const tileLoader = new THREE.TextureLoader();

const _sunPos = new THREE.Vector3();
const _camDir = new THREE.Vector3();
const _raycaster = new THREE.Raycaster();
const _mouse = new THREE.Vector2();

// --- LIGHTBOX PAN/ZOOM STATE ---
const lbState = { scale: 1, x: 0, y: 0, dragging: false, startX: 0, startY: 0 };

const t = () => translations[currentLang];
const pickLang = (val) => (val && typeof val === 'object' ? val[currentLang] || val.en : val);

// --- LOADING FAILSAFE ---
const hideLoading = () => {
  const overlay = document.getElementById('loading-overlay');
  if (!overlay || overlay.dataset.hidden) return;
  overlay.dataset.hidden = '1';
  overlay.style.opacity = '0';
  setTimeout(() => {
    if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
  }, 800);
};
window.onerror = () => hideLoading();
setTimeout(hideLoading, 4500);

// --- SELENOGRAPHIC PROJECTION (IAU Mean Earth / Polar Axis) ---
function getVector3FromLatLng(lat, lng, radius) {
  const phi = (90 - lat) * (Math.PI / 180);
  const theta = (90 - lng) * (Math.PI / 180);
  return new THREE.Vector3(
    radius * Math.sin(phi) * Math.cos(theta),
    radius * Math.cos(phi),
    radius * Math.sin(phi) * Math.sin(theta)
  );
}

// --- LOAD 8K MOON + IDENTICALLY-SHADED 27K LROC TILE MOSAIC ---
// Both global 8K map and close-up 27K tiles use identical matte PBR parameters
// so the Moon looks visually identical near and far with zero tonal shift or fake bump noise.
function loadMoon() {
  const loader = new THREE.TextureLoader();
  loader.setCrossOrigin('anonymous');
  const maxAniso = renderer.capabilities.getMaxAnisotropy();

  loader.load(
    MOON_ALBEDO_URL,
    (albedoTex) => {
      albedoTex.colorSpace = THREE.SRGBColorSpace;
      albedoTex.anisotropy = maxAniso;
      albedoTex.generateMipmaps = true;
      albedoTex.minFilter = THREE.LinearMipmapLinearFilter;

      const geometry = new THREE.SphereGeometry(MOON_RADIUS, 256, 256);

      shadedMaterial = new THREE.MeshStandardMaterial({
        map: albedoTex,
        roughness: 0.96,
        metalness: 0.0,
      });

      atlasMaterial = new THREE.MeshBasicMaterial({ map: albedoTex });

      moon = new THREE.Mesh(geometry, atlasMode ? atlasMaterial : shadedMaterial);
      moon.rotation.y = -Math.PI / 2;
      scene.add(moon);

      createHighResTiles();
      createLandingSiteMarkers();
      hideLoading();
    },
    undefined,
    (err) => {
      console.error('Moon texture error:', err);
      hideLoading();
    }
  );
}

// --- 27K LROC DYNAMIC TILE STREAMING (SEAMLESS WITH 8K BASE) ---
function createHighResTiles() {
  const detailGroup = new THREE.Group();
  detailGroup.name = 'LROC_27K_Tiles';
  moon.add(detailGroup);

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

      const midPhi = phiStart + phiLen * 0.5;
      const midTheta = thetaStart + thetaLen * 0.5;
      const localNormal = new THREE.Vector3(
        -Math.cos(midPhi) * Math.sin(midTheta),
        Math.cos(midTheta),
        Math.sin(midPhi) * Math.sin(midTheta)
      ).normalize();
      const worldNormal = localNormal.clone().applyQuaternion(moonRotQuat).normalize();

      const geometry = new THREE.SphereGeometry(
        MOON_RADIUS + 0.003,
        8,
        8,
        phiStart,
        phiLen,
        thetaStart,
        thetaLen
      );

      // EXACT same PBR response as the base 8K Moon sphere -> zero near/far visual seam!
      const shadedTileMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.96,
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
      detailGroup.add(tileMesh);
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
      tile.userData.shadedTileMat.needsUpdate = true;

      tile.userData.atlasTileMat.map = texture;
      tile.userData.atlasTileMat.needsUpdate = true;
      tile.userData.loaded = true;
      tile.userData.loading = false;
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
  if (!moon || tiles.length === 0) return 0;

  const surfaceAlt = camera.position.length() - MOON_RADIUS;
  _camDir.copy(camera.position).normalize();

  const wantTiles = surfaceAlt < 4.5;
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
      if (tile.material.opacity <= 0.01) tile.visible = false;
    }
  }

  return visibleLoadedTiles;
}

// --- GEODETIC SITE MARKERS + PROPORTIONALLY SCALED LABELS WITH WHEEL/DRAG PASSTHROUGH ---
function createLandingSiteMarkers() {
  const container = new THREE.Group();
  container.name = 'GeodeticSites';

  lunarSites.forEach((site) => {
    const worldPos = getVector3FromLatLng(site.coordinates.lat, site.coordinates.lng, MOON_RADIUS);
    const normal = worldPos.clone().normalize();

    const siteGroup = new THREE.Group();
    siteGroup.position.copy(worldPos);
    siteGroup.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), normal);

    markerSystem.createMarker(site, siteGroup, worldPos);

    const labelDiv = document.createElement('div');
    labelDiv.className = 'lunar-label';
    const labelInner = document.createElement('div');
    labelInner.className = 'lunar-label-inner';
    labelInner.innerHTML = `<div class="label-text">${site.mission}</div><div class="label-tick"></div>`;
    labelDiv.appendChild(labelInner);

    // 1. Seamless scroll-wheel zoom directly over labels -> forward to WebGL canvas!
    labelDiv.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        renderer.domElement.dispatchEvent(
          new WheelEvent('wheel', {
            deltaX: e.deltaX,
            deltaY: e.deltaY,
            deltaZ: e.deltaZ,
            deltaMode: e.deltaMode,
            clientX: e.clientX,
            clientY: e.clientY,
            ctrlKey: e.ctrlKey,
            shiftKey: e.shiftKey,
            altKey: e.altKey,
            metaKey: e.metaKey,
            bubbles: true,
            cancelable: true,
          })
        );
      },
      { passive: false }
    );

    // 2. Click on label toggles site focus on/off (second click releases focus & returns normal Moon orbit!)
    labelDiv.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleOrSelectSite(site);
    });

    const labelObj = new CSS2DObject(labelDiv);
    labelObj.position.set(0, 0.08, 0);
    siteGroup.add(labelObj);

    container.add(siteGroup);
    siteEntries.push({ site, group: siteGroup, labelObj, labelDiv, labelInner, worldPos, normal });
  });

  scene.add(container);
}

// Scale every site label directly in proportion to the Moon's apparent screen size!
function updateSiteLabels() {
  const camPos = camera.position;
  const camDistFromCenter = camPos.length();
  const camDir = camPos.clone().normalize();

  // Apparent Moon angular radius scales inversely with distance from Moon center (reference dist = 14.5)
  const proportionalScale = THREE.MathUtils.clamp(14.5 / camDistFromCenter, 0.36, 1.75);

  for (let i = 0; i < siteEntries.length; i++) {
    const entry = siteEntries[i];
    const facingDot = entry.normal.dot(camDir);
    const visible = markersVisible && hudVisible && facingDot > 0.06;

    entry.labelDiv.style.display = visible ? 'flex' : 'none';
    if (visible) {
      const limbAlpha = THREE.MathUtils.smoothstep(facingDot, 0.06, 0.24);
      entry.labelDiv.style.opacity = String(limbAlpha);
      entry.labelInner.style.transform = `scale(${proportionalScale.toFixed(3)})`;
      entry.labelObj.position.y = Math.max(0.03, Math.min(0.14, 0.075));
    }
  }
}

// --- SITE TOGGLE / SELECTION / DESELECTION ---
// Clicking an already-selected site DESELECTS it and releases camera focus back to Moon center!
function toggleOrSelectSite(site) {
  if (activeSite && activeSite.id === site.id) {
    deselectSite();
  } else {
    selectSite(site, true);
  }
}

function selectSite(site, fly = true) {
  activeSite = site;
  populateDossier(site);

  document.getElementById('info-panel').classList.add('active');
  document.querySelectorAll('.catalog-row').forEach((el) => {
    el.classList.toggle('active', el.dataset.siteId === site.id);
  });
  siteEntries.forEach((e) => {
    e.labelDiv.classList.toggle('active', e.site.id === site.id);
  });

  if (fly) {
    flyToSite(site, 'orbital');
  }
}

function deselectSite() {
  document.getElementById('info-panel').classList.remove('active');
  activeSite = null;
  document.querySelectorAll('.catalog-row').forEach((el) => el.classList.remove('active'));
  siteEntries.forEach((e) => e.labelDiv.classList.remove('active'));
  // Smoothly return orbit pivot to Moon center (0,0,0) so user can rotate the Moon normally!
  camController.releaseTargetToCenter();
}

function formatCoords(lat, lng) {
  const ns = currentLang === 'tr' ? (lat >= 0 ? 'K' : 'G') : (lat >= 0 ? 'N' : 'S');
  const ew = currentLang === 'tr' ? (lng >= 0 ? 'D' : 'B') : (lng >= 0 ? 'E' : 'W');
  return `${Math.abs(lat).toFixed(4)}°${ns}, ${Math.abs(lng).toFixed(4)}°${ew}`;
}

function populateDossier(site) {
  document.getElementById('info-title').textContent = site.mission;
  document.getElementById('info-region').textContent = site.region;
  document.getElementById('info-lroc-frame').textContent = site.lrocFrame;
  document.getElementById('info-lroc-res').textContent = site.lrocResolution;
  document.getElementById('info-verification').textContent = `${t().lrocStatusPrefix}${pickLang(site.verification)}`;
  document.getElementById('info-coords').textContent = formatCoords(site.coordinates.lat, site.coordinates.lng);
  document.getElementById('info-elevation').textContent = `${site.elevationM >= 0 ? '+' : ''}${site.elevationM.toLocaleString()} m`;
  document.getElementById('info-date').textContent = site.dateUtc;
  document.getElementById('info-vehicle').textContent = site.vehicle;
  document.getElementById('info-operator').textContent = `${site.operator} (${site.country})`;
  document.getElementById('info-stay').textContent = pickLang(site.stayDuration);
  document.getElementById('info-samples').textContent = site.sampleMassKg;
  document.getElementById('info-traverse').textContent = pickLang(site.traverseDist);
  document.getElementById('info-geology').textContent = pickLang(site.geology);
  document.getElementById('info-description').textContent = pickLang(site.description);
  document.getElementById('info-instruments').textContent = pickLang(site.instruments);
  document.getElementById('info-details').textContent = pickLang(site.details);
  document.getElementById('source-link').href = site.source;
  document.getElementById('quickmap-link').href = site.quickmapUrl;

  const imgEl = document.getElementById('info-image');
  imgEl.src = site.lrocImage;
  imgEl.alt = `${site.mission} — ${site.lrocFrame}`;
}

function flyToSite(site, mode = 'orbital') {
  const surfacePt = getVector3FromLatLng(site.coordinates.lat, site.coordinates.lng, MOON_RADIUS);
  if (mode === 'closeup') {
    camController.flyToSurfacePoint(surfacePt, {
      altitude: 0.45,
      obliqueAngle: 0.16,
      duration: 1650,
      lookAtSurface: true,
    });
  } else {
    camController.flyToSurfacePoint(surfacePt, {
      altitude: 1.35,
      obliqueAngle: 0.2,
      duration: 1750,
      lookAtSurface: true,
    });
  }
}

// --- BILINGUAL LANGUAGE APPLICATION (TR / EN) ---
function applyLanguage() {
  const dict = t();
  document.documentElement.lang = currentLang;
  document.title = currentLang === 'tr'
    ? 'Ay Arşivi — Selenografik Atlas & LROC Uydu Veritabanı'
    : 'Lunar Archive — Selenographic Atlas & LROC Satellite Repository';

  document.querySelectorAll('[data-i18n]').forEach((el) => {
    const key = el.dataset.i18n;
    if (typeof dict[key] === 'string') {
      el.textContent = dict[key];
    }
  });

  document.getElementById('site-search').placeholder = dict.searchPlaceholder;
  document.getElementById('lang-toggle').textContent = currentLang === 'tr' ? 'TR · EN' : 'EN · TR';

  // Update real-time astronomical lunar phase text
  if (sunSystem && sunSystem.phaseInfo) {
    const p = sunSystem.phaseInfo;
    const pct = Math.round(p.illumination * 100);
    const name = dict.phases[p.phaseKey] || '';
    document.getElementById('phase-display').textContent =
      currentLang === 'tr' ? `${name} · %${pct}` : `${name} · ${pct}%`;
  }

  renderCatalog();
  if (activeSite) populateDossier(activeSite);
}

// --- CATALOG RENDERING & SEARCH ---
function renderCatalog() {
  const list = document.getElementById('sites-list');
  list.innerHTML = '';

  const q = searchQuery.trim().toLowerCase();
  const filtered = lunarSites.filter((s) => {
    const matchesCat = activeFilter === 'all' || s.category === activeFilter;
    if (!matchesCat) return false;
    if (!q) return true;
    return (
      s.mission.toLowerCase().includes(q) ||
      s.region.toLowerCase().includes(q) ||
      s.operator.toLowerCase().includes(q) ||
      pickLang(s.geology).toLowerCase().includes(q) ||
      String(s.year).includes(q)
    );
  });

  filtered.forEach((site) => {
    const row = document.createElement('div');
    row.className = 'catalog-row';
    if (activeSite && activeSite.id === site.id) row.classList.add('active');
    row.dataset.siteId = site.id;
    row.innerHTML = `
      <div class="row-top">
        <span class="row-name">${site.mission}</span>
        <span class="row-year">${site.year}</span>
      </div>
      <div class="row-meta">
        <span class="row-region">${site.region}</span>
        <span>${site.operator}</span>
      </div>
    `;
    row.addEventListener('click', () => {
      toggleOrSelectSite(site);
      if (window.innerWidth <= 768) {
        document.getElementById('catalog-drawer').classList.remove('open');
      }
    });
    list.appendChild(row);
  });
}

// --- INTERACTIVE ZOOMABLE LROC SATELLITE LIGHTBOX ---
function applyLightboxTransform() {
  const img = document.getElementById('lb-image');
  img.style.transform = `translate(${lbState.x}px, ${lbState.y}px) scale(${lbState.scale})`;
  document.getElementById('lb-zoom-val').textContent = `${Math.round(lbState.scale * 100)}%`;
}

function openLightbox() {
  if (!activeSite) return;
  lbState.scale = 1;
  lbState.x = 0;
  lbState.y = 0;
  document.getElementById('lb-title').textContent = `${activeSite.mission} — ${activeSite.region}`;
  document.getElementById('lb-frame').textContent = `${activeSite.lrocFrame} (${activeSite.lrocResolution})`;
  document.getElementById('lb-coords').textContent = formatCoords(activeSite.coordinates.lat, activeSite.coordinates.lng);
  document.getElementById('lb-image').src = activeSite.lrocImage;
  applyLightboxTransform();
  const lb = document.getElementById('lroc-lightbox');
  lb.classList.add('open');
  lb.setAttribute('aria-hidden', 'false');
}

function closeLightbox() {
  const lb = document.getElementById('lroc-lightbox');
  lb.classList.remove('open');
  lb.setAttribute('aria-hidden', 'true');
}

function setupLightbox() {
  document.getElementById('open-lightbox-trigger').addEventListener('click', openLightbox);
  document.getElementById('lb-close').addEventListener('click', closeLightbox);

  document.getElementById('lb-zoom-in').addEventListener('click', () => {
    lbState.scale = Math.min(5, lbState.scale * 1.35);
    applyLightboxTransform();
  });
  document.getElementById('lb-zoom-out').addEventListener('click', () => {
    lbState.scale = Math.max(1, lbState.scale / 1.35);
    if (lbState.scale === 1) { lbState.x = 0; lbState.y = 0; }
    applyLightboxTransform();
  });
  document.getElementById('lb-zoom-reset').addEventListener('click', () => {
    lbState.scale = 1; lbState.x = 0; lbState.y = 0;
    applyLightboxTransform();
  });

  const stage = document.getElementById('lb-stage');
  stage.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.16 : 1 / 1.16;
      lbState.scale = THREE.MathUtils.clamp(lbState.scale * factor, 1, 5);
      if (lbState.scale === 1) { lbState.x = 0; lbState.y = 0; }
      applyLightboxTransform();
    },
    { passive: false }
  );

  stage.addEventListener('pointerdown', (e) => {
    lbState.dragging = true;
    lbState.startX = e.clientX - lbState.x;
    lbState.startY = e.clientY - lbState.y;
  });
  window.addEventListener('pointermove', (e) => {
    if (!lbState.dragging) return;
    lbState.x = e.clientX - lbState.startX;
    lbState.y = e.clientY - lbState.startY;
    applyLightboxTransform();
  });
  window.addEventListener('pointerup', () => {
    lbState.dragging = false;
  });
}

// --- UI EVENTS ---
function setupUI() {
  setupLightbox();

  const catalogBtn = document.getElementById('catalog-toggle');
  const catalogDrawer = document.getElementById('catalog-drawer');
  catalogBtn.addEventListener('click', () => {
    const isOpen = catalogDrawer.classList.toggle('open');
    catalogBtn.classList.toggle('active', isOpen);
  });

  document.getElementById('site-search').addEventListener('input', (e) => {
    searchQuery = e.target.value;
    renderCatalog();
  });

  document.getElementById('filter-tabs').addEventListener('click', (e) => {
    const btn = e.target.closest('.filter-chip');
    if (!btn) return;
    activeFilter = btn.dataset.filter;
    document.querySelectorAll('.filter-chip').forEach((c) => c.classList.toggle('active', c === btn));
    renderCatalog();
  });

  // Language toggle (TR / EN)
  document.getElementById('lang-toggle').addEventListener('click', () => {
    currentLang = currentLang === 'tr' ? 'en' : 'tr';
    applyLanguage();
  });

  // Atlas (unshaded albedo) toggle
  const atlasBtn = document.getElementById('atlas-toggle');
  atlasBtn.addEventListener('click', () => {
    atlasMode = !atlasMode;
    atlasBtn.classList.toggle('active', atlasMode);
    if (moon && shadedMaterial && atlasMaterial) {
      moon.material = atlasMode ? atlasMaterial : shadedMaterial;
    }
    tiles.forEach((tile) => {
      const op = tile.material.opacity;
      tile.material = atlasMode ? tile.userData.atlasTileMat : tile.userData.shadedTileMat;
      tile.material.opacity = op;
    });
  });

  document.getElementById('markers-toggle').addEventListener('click', toggleMarkers);
  document.getElementById('hud-toggle').addEventListener('click', toggleHUD);
  document.getElementById('hud-restore-btn').addEventListener('click', toggleHUD);

  document.getElementById('orbit-reset-btn').addEventListener('click', () => {
    document.getElementById('info-panel').classList.remove('active');
    activeSite = null;
    document.querySelectorAll('.catalog-row').forEach((el) => el.classList.remove('active'));
    siteEntries.forEach((e) => e.labelDiv.classList.remove('active'));
    camController.resetToGlobalOrbit();
  });

  document.getElementById('close-info').addEventListener('click', deselectSite);
  document.getElementById('release-focus-btn').addEventListener('click', deselectSite);
  document.getElementById('closeup-btn').addEventListener('click', () => {
    if (activeSite) flyToSite(activeSite, 'closeup');
  });

  window.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT') return;
    const k = e.key.toLowerCase();
    if (e.key === 'Escape') {
      if (document.getElementById('lroc-lightbox').classList.contains('open')) closeLightbox();
      else if (activeSite) deselectSite();
    } else if (k === 'h') toggleHUD();
    else if (k === 'm') toggleMarkers();
    else if (k === 'a') atlasBtn.click();
    else if (k === 'c') catalogBtn.click();
    else if (k === 'r') document.getElementById('orbit-reset-btn').click();
  });

  applyLanguage();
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

// --- POINTER TELEMETRY & 3D MARKER CLICKING ---
let downPos = { x: 0, y: 0 };

function onPointerDown(e) {
  downPos = { x: e.clientX, y: e.clientY };
}

function onPointerUp(e) {
  if (Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y) > 6) return;
  if (e.target !== renderer.domElement) return;

  _mouse.x = (e.clientX / window.innerWidth) * 2 - 1;
  _mouse.y = -(e.clientY / window.innerHeight) * 2 + 1;
  _raycaster.setFromCamera(_mouse, camera);

  const hits = _raycaster.intersectObjects(siteEntries.map((s) => s.group), true);
  if (hits.length > 0) {
    let obj = hits[0].object;
    while (obj && !obj.userData.site) obj = obj.parent;
    if (obj && obj.userData.site) toggleOrSelectSite(obj.userData.site);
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

    const ns = currentLang === 'tr' ? (lat >= 0 ? 'K' : 'G') : (lat >= 0 ? 'N' : 'S');
    const ew = currentLang === 'tr' ? (normLng >= 0 ? 'D' : 'B') : (normLng >= 0 ? 'E' : 'W');
    document.getElementById('lat-display').textContent = `${Math.abs(lat).toFixed(3)}°${ns}`;
    document.getElementById('lng-display').textContent = `${Math.abs(normLng).toFixed(3)}°${ew}`;
  }
}

function updateReadouts(visibleTiles, altitudeKm) {
  const altEl = document.getElementById('alt-display');
  if (altEl) {
    altEl.textContent =
      altitudeKm >= 100
        ? `${Math.round(altitudeKm).toLocaleString()} km`
        : `${altitudeKm.toFixed(1)} km`;
  }

  const tierEl = document.getElementById('res-tier-text');
  if (!tierEl) return;
  tierEl.textContent = visibleTiles > 0 ? t().tierMosaic(visibleTiles) : t().tierGlobal;
}

function onWindowResize() {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
  labelRenderer.setSize(window.innerWidth, window.innerHeight);
  lensFlare.resize();
}

// --- MAIN LOOP ---
function animate() {
  requestAnimationFrame(animate);

  const camState = camController.update(performance.now());

  sunSystem.getSunWorldPosition(_sunPos);
  spaceEnv.update();

  const visibleTiles = updateHighResTiles();
  markerSystem.update(camera.position, activeSite ? activeSite.id : null, markersVisible && hudVisible);

  updateSiteLabels();
  updateReadouts(visibleTiles, camState.altitudeKm);

  renderer.render(scene, camera);
  labelRenderer.render(scene, camera);
  lensFlare.update(camera, _sunPos);
}

// --- INITIALIZATION ---
function init() {
  try {
    scene = new THREE.Scene();

    camera = new THREE.PerspectiveCamera(44, window.innerWidth / window.innerHeight, 0.015, 42000);
    camera.position.set(1.8, 0.9, 14.5);

    renderer = new THREE.WebGLRenderer({
      canvas: document.getElementById('lunar-canvas'),
      antialias: true,
      powerPreference: 'high-performance',
    });
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.02;

    labelRenderer = new CSS2DRenderer();
    labelRenderer.setSize(window.innerWidth, window.innerHeight);
    labelRenderer.domElement.style.position = 'absolute';
    labelRenderer.domElement.style.top = '0px';
    labelRenderer.domElement.style.pointerEvents = 'none';
    labelRenderer.domElement.style.zIndex = '20';
    document.getElementById('app').appendChild(labelRenderer.domElement);

    controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.055;
    controls.enablePan = false;
    controls.autoRotate = true;
    controls.autoRotateSpeed = 0.05;

    camController = createCameraController(camera, controls, MOON_RADIUS);
    sunSystem = createSunSystem(scene);
    lensFlare = createLensFlareSystem(document.getElementById('lens-flare-canvas'), MOON_RADIUS);
    spaceEnv = createSpaceEnvironment(scene, renderer);
    markerSystem = createGeodeticMarkerSystem();

    setupUI();
    loadMoon();

    window.addEventListener('resize', onWindowResize);
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointerup', onPointerUp);

    animate();
  } catch (err) {
    console.error('Initialization Error:', err);
    hideLoading();
  }
}

init();
