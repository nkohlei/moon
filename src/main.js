import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls';
import { CSS2DRenderer, CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer';
import { lunarSites } from './lunarSites.js';
import { translations } from './i18n.js';
import { createSunSystem } from './sunSystem.js';
import { computeRealTimeEphemeris } from './ephemeris.js';
import { createTimeController } from './timeController.js';
import { createPhotoExposureController } from './photoExposure.js';
import { createLensFlareSystem } from './lensFlare.js';
import { createSpaceEnvironment } from './spaceEnvironment.js';
import { createLunarSurfaceSystem } from './lunarMaterial.js';
import { createMoonQuadtree } from './moonQuadtree.js';
import { createUltraZoomMapSystem } from './lrocSurfaceOverlay.js';
import { createCameraController } from './cameraController.js';
import { createTelescopePostProcessor } from './telescopeShader.js';
import { createTelescopeController } from './telescopeController.js';
import { createTelescopeHUD } from './telescopeHud.js';
import { createTelescopeCameraController } from './telescopeCamera.js';
import { createSkyDomeView } from './skyDomeView.js';
import { createISSTracker } from './issTracker.js';
import { createTargetDetailRenderer } from './targetDetailRenderer.js';
import {
  getErzurumHorizonElevDeg,
  getErzurumLoadProgress,
  preloadErzurum16KAssets,
} from './horizonDome.js';
import './style.css';

// --- CONFIGURATION ---
// 8K (8192x4096) ZERO-SHADOW Natural-Color NASA LRO WAC Albedo — zero baked shadows, authentic warm-taupe lunar color!
const MOON_BASE_URL = '/moon_8k_lroc.webp';
const MOON_RADIUS = 5;

// --- ENGINE STATE ---
let scene, camera, renderer, labelRenderer, controls, moon;
let sunSystem, lensFlare, spaceEnv, lunarSurface, moonQuadtree, ultraMaps, camController, timeController, photoExposure;
let telescopePost, telescopeController, telescopeHUD, telescopeCamera, skyDomeView, issTracker, targetDetailRenderer;
let currentEphemeris = null;
let lastEphemerisMs = 0;
let moonMaterial = null;
let atlasMode = false;
let hudVisible = true;
let markersVisible = false;
let activeFilter = 'all';
let searchQuery = '';
let currentLang = 'tr';

// --- SITES & GALLERY STATE ---
const siteEntries = [];
let activeSite = null;
let galleryManifest = {};
let activeGallery = [];
let activeGalleryIdx = 0;

const _sunPos = new THREE.Vector3();
const _raycaster = new THREE.Raycaster();
const _mouse = new THREE.Vector2();
const _moonHitSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), MOON_RADIUS);
const _moonHitPoint = new THREE.Vector3();
let lastReadoutMs = 0;
let lastScopeEphMs = 0;
let lastScopeSimMs = NaN;
let lastMouseMoveMs = 0;

// --- LIGHTBOX PAN/ZOOM STATE ---
const lbState = { scale: 1, x: 0, y: 0, dragging: false, startX: 0, startY: 0 };

const t = () => translations[currentLang];
const pickLang = (val) => (val && typeof val === 'object' ? val[currentLang] || val.en : val);
const isMobileViewport = () => window.innerWidth <= 900;

function syncMobileChrome() {
  const mobile = isMobileViewport();
  const catalogOpen = document.getElementById('catalog-drawer')?.classList.contains('open');
  const dossierOpen = document.getElementById('info-panel')?.classList.contains('active');
  const photoOpen = document.getElementById('photo-panel')?.classList.contains('open');
  const timeOpen = document.getElementById('time-console')?.classList.contains('open');
  const pill = document.getElementById('mobile-site-pill');

  document.body.classList.toggle('sheet-open', Boolean(mobile && (catalogOpen || dossierOpen || photoOpen || timeOpen)));
  document.body.classList.toggle('dossier-open', Boolean(!mobile && dossierOpen));

  const showPill = Boolean(mobile && activeSite && !dossierOpen && !catalogOpen && !photoOpen && !timeOpen);
  if (pill) {
    pill.classList.toggle('visible', showPill);
    if (activeSite) {
      document.getElementById('msp-name').textContent = activeSite.mission;
      document.getElementById('msp-region').textContent = activeSite.region;
    }
  }
  document.body.classList.toggle('has-mobile-pill', showPill);
}

// --- FLOATING LIVE ASSET LOADING INDICATOR (16K ERZURUM / NASA ISS 3D) ---
const sceneLoadPillEl = document.getElementById('scene-load-pill');
const sceneLoadLabelEl = document.getElementById('scene-load-label');
const sceneLoadPctEl = document.getElementById('scene-load-pct');
const sceneLoadFillEl = document.getElementById('scene-load-fill');
let lastLoadPillKey = '';

function updateSceneLoadPill(show, label = '', pct = 0) {
  if (!sceneLoadPillEl) return;
  const clamped = Math.max(0, Math.min(100, Math.round(pct)));
  const key = show ? `1|${label}|${clamped}` : '0';
  if (key === lastLoadPillKey) return;
  lastLoadPillKey = key;
  if (show) {
    if (sceneLoadLabelEl) sceneLoadLabelEl.textContent = label;
    if (sceneLoadPctEl) sceneLoadPctEl.textContent = `${clamped}%`;
    if (sceneLoadFillEl) sceneLoadFillEl.style.width = `${Math.max(4, clamped)}%`;
    sceneLoadPillEl.classList.add('visible');
    sceneLoadPillEl.setAttribute('aria-hidden', 'false');
  } else {
    sceneLoadPillEl.classList.remove('visible');
    sceneLoadPillEl.setAttribute('aria-hidden', 'true');
  }
}

// --- LOADING FAILSAFE ---
const hideLoading = () => {
  const overlay = document.getElementById('loading-overlay');
  if (!overlay || overlay.dataset.hidden) return;
  overlay.dataset.hidden = '1';
  overlay.style.opacity = '0';
  setTimeout(() => {
    if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
  }, 750);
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

// --- LOAD 4K BASE MOON + LIVE GOOGLE EARTH 131K QUADTREE + 0.5M APOLLO NAC ---
function loadMoon() {
  const loader = new THREE.TextureLoader();
  loader.setCrossOrigin('anonymous');
  const maxAniso = renderer.capabilities.getMaxAnisotropy();

  loader.load(
    MOON_BASE_URL,
    (albedoTex) => {
      albedoTex.colorSpace = THREE.SRGBColorSpace;
      albedoTex.anisotropy = maxAniso;
      albedoTex.generateMipmaps = true;
      albedoTex.minFilter = THREE.LinearMipmapLinearFilter;

      const geometry = new THREE.SphereGeometry(MOON_RADIUS, 160, 120);

      // Register 8K true-color zero-shadow albedo for seamless chromaticity fusion with streaming 262K wac_albedo tiles!
      lunarSurface.setColorAlbedoTexture(albedoTex);

      // Shared Artemis II Zero-Shadow Physical Lunar Regolith + 8K LOLA Normal + 4K Ray-Marched Shadow Shader
      moonMaterial = lunarSurface.createMaterial(albedoTex, {
        transparent: false,
        opacity: 1.0,
        depthWrite: true,
        tileKind: 0.0,
      });
      lunarSurface.setAtlasMode(atlasMode);

      moon = new THREE.Mesh(geometry, moonMaterial);
      moon.rotation.y = -Math.PI / 2;
      scene.add(moon);

      // 1. Live Google Earth-style 131K (100 m/px) / LROC QuickMap 0.33 m/px Spherical Quadtree!
      moonQuadtree = createMoonQuadtree(moon, MOON_RADIUS, renderer, lunarSurface);

      // 2. Sub-meter 0.5 m/px Apollo LROC NAC ultra-zoom overlays stacked on top of z=8!
      ultraMaps = createUltraZoomMapSystem(moon, MOON_RADIUS, renderer);
      const sitesWithPositions = createLandingSiteLabels();
      ultraMaps.init(sitesWithPositions);

      hideLoading();
      // Gently pre-warm Erzurum 16K Digital Twin tiles in background once Space Moon finishes loading!
      setTimeout(() => preloadErzurum16KAssets(maxAniso), 1400);
    },
    (xhr) => {
      const sub = document.getElementById('loading-sub');
      if (sub && xhr && xhr.lengthComputable && xhr.total > 0) {
        const pct = Math.min(100, Math.round((xhr.loaded / xhr.total) * 100));
        sub.textContent = `NASA LROC 8K Harita · ${pct}%`;
      }
    },
    (err) => {
      console.error('Moon texture error:', err);
      hideLoading();
    }
  );
}

// Load curated mission surface/spacecraft photo gallery manifest
async function loadGalleryManifest() {
  try {
    const res = await fetch('/gallery/manifest.json');
    if (res.ok) galleryManifest = await res.json();
    if (activeSite) {
      buildSiteGallery(activeSite);
      renderGalleryViewer();
    }
  } catch (e) {
    console.warn('Gallery manifest unavailable:', e);
  }
}

// --- COMPACT PASS-THROUGH SITE LABELS (ZERO CIRCLE ICONS, 100% DRAG/ZOOM FRIENDLY) ---
function createLandingSiteLabels() {
  const container = new THREE.Group();
  container.name = 'SiteLabels';
  const result = [];

  lunarSites.forEach((site) => {
    const worldPos = getVector3FromLatLng(site.coordinates.lat, site.coordinates.lng, MOON_RADIUS);
    const normal = worldPos.clone().normalize();

    const anchor = new THREE.Group();
    anchor.position.copy(worldPos);
    anchor.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), normal);

    const labelDiv = document.createElement('div');
    labelDiv.className = 'lunar-label';
    const labelInner = document.createElement('div');
    labelInner.className = 'lunar-label-inner';
    labelInner.innerHTML = `<div class="label-text">${site.mission}</div><div class="label-dot"></div>`;
    labelDiv.appendChild(labelInner);

    const labelObj = new CSS2DObject(labelDiv);
    labelObj.position.set(0, 0.018, 0);
    anchor.add(labelObj);

    container.add(anchor);
    siteEntries.push({ site, labelObj, labelDiv, labelInner, worldPos, normal });
    result.push({ site, worldPos });
  });

  scene.add(container);
  return result;
}

function updateSiteLabels() {
  const camPos = camera.position;
  const camDistFromCenter = camPos.length();
  const camDir = camPos.clone().normalize();
  const proportionalScale = THREE.MathUtils.clamp(12.2 / camDistFromCenter, 0.48, 1.12);
  // Gracefully fade labels out when pulled far back into deep space so they don't pile up on the small Moon
  const farFade = THREE.MathUtils.smoothstep(48 - camDistFromCenter, 0, 14);

  for (let i = 0; i < siteEntries.length; i++) {
    const entry = siteEntries[i];
    const facingDot = entry.normal.dot(camDir);
    const visible = markersVisible && hudVisible && farFade > 0.02 && facingDot > 0.08;

    entry.labelDiv.style.display = visible ? 'flex' : 'none';
    if (visible) {
      const distToSite = camPos.distanceTo(entry.worldPos);
      const limbAlpha = THREE.MathUtils.smoothstep(facingDot, 0.08, 0.26);
      const ultraCloseAlpha = THREE.MathUtils.clamp((distToSite - 0.05) / 0.14, 0.14, 1.0);
      entry.labelDiv.style.opacity = String(limbAlpha * ultraCloseAlpha * farFade);
      entry.labelInner.style.transform = `scale(${proportionalScale.toFixed(3)})`;
    }
  }
}

// --- MULTI-PHOTO MISSION GALLERY BUILDER ---
function buildSiteGallery(site) {
  const items = [];

  // 1. Primary NASA LROC NAC Orbital Satellite Plate
  items.push({
    url: site.lrocImage,
    tag: site.lrocFrame,
    res: site.lrocResolution,
    caption: currentLang === 'tr'
      ? `${site.mission} — NASA LRO Yörünge Uydu Görüntüsü (${site.lrocFrame})`
      : `${site.mission} — NASA LRO Orbital Satellite Plate (${site.lrocFrame})`,
  });

  // 2. Curated Verified NASA / Archival Surface & Spacecraft Photos
  const extra = galleryManifest[site.id] || [];
  extra.forEach((ph, idx) => {
    items.push({
      url: ph.url,
      tag: currentLang === 'tr' ? `ARŞİV #${idx + 1}` : `ARCHIVE #${idx + 1}`,
      res: String(site.year),
      caption: currentLang === 'tr' ? ph.tr : ph.en,
    });
  });

  // 3. Georeferenced LRO WAC 100 m/px Regional Basin Map
  items.push({
    url: `/site_maps/${site.id}_wac.webp`,
    tag: 'LRO WAC 303ppd',
    res: '100 m/px',
    caption: currentLang === 'tr'
      ? `${site.region} — Bölgesel LRO WAC Uydu Haritası (~90 km)`
      : `${site.region} — Regional LRO WAC Orbital Map (~90 km)`,
  });

  // 4. For Apollo sites, also include clean borderless 0.5 m/px NAC Orthomosaic!
  if (site.category === 'apollo') {
    items.push({
      url: `/site_maps/${site.id}_nac.webp`,
      tag: 'LROC NAC ORTHO',
      res: '0.5 m/px',
      caption: currentLang === 'tr'
        ? `${site.mission} — 0.5 m/px LROC NAC Ortomozaik Harita (~2 km)`
        : `${site.mission} — 0.5 m/px LROC NAC Orthomosaic Map (~2 km)`,
    });
  }

  activeGallery = items;
  activeGalleryIdx = 0;
}

function renderGalleryViewer() {
  if (!activeGallery.length) return;
  const cur = activeGallery[activeGalleryIdx] || activeGallery[0];

  const imgEl = document.getElementById('info-image');
  imgEl.src = cur.url;
  imgEl.alt = cur.caption;
  document.getElementById('info-lroc-frame').textContent = cur.tag;
  document.getElementById('info-lroc-res').textContent = cur.res;
  document.getElementById('gallery-caption').textContent = cur.caption;

  const thumbs = document.getElementById('gallery-thumbs');
  thumbs.innerHTML = '';
  activeGallery.forEach((item, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `gallery-thumb${idx === activeGalleryIdx ? ' active' : ''}`;
    btn.title = item.caption;
    btn.innerHTML = `<img src="${item.url}" alt="${item.tag}" loading="lazy">`;
    btn.addEventListener('click', () => {
      activeGalleryIdx = idx;
      renderGalleryViewer();
    });
    thumbs.appendChild(btn);
  });
}

// --- SITE TOGGLE / SELECTION / DESELECTION ---
function toggleOrSelectSite(site) {
  if (activeSite && activeSite.id === site.id) {
    deselectSite();
  } else {
    selectSite(site, true);
  }
}

function selectSite(site, fly = true) {
  activeSite = site;
  buildSiteGallery(site);
  populateDossier(site);

  const mobile = isMobileViewport();
  const catalogDrawer = document.getElementById('catalog-drawer');
  const catalogBtn = document.getElementById('catalog-toggle');
  const infoPanel = document.getElementById('info-panel');

  if (mobile) {
    // On mobile, collapse catalog and keep the full Moon unobstructed during flight;
    // the compact bottom mission pill gives 1-tap access to the full dossier.
    catalogDrawer.classList.remove('open');
    catalogBtn.classList.remove('active');
    infoPanel.classList.remove('active');
  } else {
    infoPanel.classList.add('active');
  }

  document.querySelectorAll('.catalog-row').forEach((el) => {
    el.classList.toggle('active', el.dataset.siteId === site.id);
  });
  siteEntries.forEach((e) => {
    e.labelDiv.classList.toggle('active', e.site.id === site.id);
  });
  updateFlightStatusText();
  syncMobileChrome();

  if (fly) {
    flyToSite(site, 'orbital');
  }
}

function deselectSite() {
  document.getElementById('info-panel').classList.remove('active');
  activeSite = null;
  document.querySelectorAll('.catalog-row').forEach((el) => el.classList.remove('active'));
  siteEntries.forEach((e) => e.labelDiv.classList.remove('active'));
  updateFlightStatusText();
  syncMobileChrome();
  camController.releaseTargetToCenter();
}

function formatCoords(lat, lng) {
  const ns = currentLang === 'tr' ? (lat >= 0 ? 'K' : 'G') : (lat >= 0 ? 'N' : 'S');
  const ew = currentLang === 'tr' ? (lng >= 0 ? 'D' : 'B') : (lng >= 0 ? 'E' : 'W');
  return `${Math.abs(lat).toFixed(4)}°${ns}, ${Math.abs(lng).toFixed(4)}°${ew}`;
}

function formatShortCoords(lat, lng) {
  const ns = currentLang === 'tr' ? (lat >= 0 ? 'K' : 'G') : (lat >= 0 ? 'N' : 'S');
  const ew = currentLang === 'tr' ? (lng >= 0 ? 'D' : 'B') : (lng >= 0 ? 'E' : 'W');
  return `${Math.abs(lat).toFixed(2)}°${ns} ${Math.abs(lng).toFixed(2)}°${ew}`;
}

function populateDossier(site) {
  document.getElementById('info-vehicle-top').textContent = site.vehicle;
  document.getElementById('info-title').textContent = site.mission;
  document.getElementById('info-region').textContent = site.region;
  document.getElementById('info-verification').textContent = `${t().lrocStatusPrefix}${pickLang(site.verification)}`;
  document.getElementById('info-coords').textContent = formatCoords(site.coordinates.lat, site.coordinates.lng);
  document.getElementById('info-elevation').textContent = `${site.elevationM >= 0 ? '+' : ''}${site.elevationM.toLocaleString()} m`;
  document.getElementById('info-date').textContent = site.dateUtc;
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
  renderGalleryViewer();
}

function flyToSite(site, mode = 'orbital') {
  const surfacePt = getVector3FromLatLng(site.coordinates.lat, site.coordinates.lng, MOON_RADIUS);
  const isUltra = moonQuadtree && moonQuadtree.isUltraMode();

  if (mode === 'closeup') {
    // In LROC QuickMap Ultra HD mode, drop straight down into sub-meter 0.5 m/px LROC NAC (~600 m altitude)!
    camController.flyToSurfacePoint(surfacePt, {
      altitude: isUltra ? 0.0018 : (site.category === 'apollo' ? 0.009 : 0.055),
      duration: 1550,
    });
  } else {
    camController.flyToSurfacePoint(surfacePt, {
      altitude: 0.65,
      duration: 1550,
    });
  }
}

function updateFlightStatusText() {
  const el = document.getElementById('flight-mode-text');
  const hintEl = document.querySelector('.status-hint');
  const panOn = Boolean(camController && camController.is2DPanMode());
  if (el) {
    if (panOn) {
      const z = camController.get2DViewRect().zoom.toFixed(1);
      el.textContent = t().modePan2d(z);
    } else {
      el.textContent = activeSite ? t().modeFocus(activeSite.mission) : t().modeGlobal;
    }
  }
  if (hintEl) {
    hintEl.textContent = panOn ? t().hintPan2d : t().hintStatus;
  }
}

// --- BILINGUAL LANGUAGE APPLICATION (TR / EN) ---
function applyLanguage() {
  const dict = t();
  document.documentElement.lang = currentLang;
  document.title = currentLang === 'tr'
    ? 'SELENO · LROC — Ay Yüzey Telemetri & Uydu Harita İstasyonu'
    : 'SELENO · LROC — Lunar Surface Telemetry & Orbital Map Workstation';

  document.querySelectorAll('[data-i18n]').forEach((el) => {
    const key = el.dataset.i18n;
    if (typeof dict[key] === 'string') {
      el.textContent = dict[key];
    }
  });

  document.getElementById('site-search').placeholder = dict.searchPlaceholder;
  document.getElementById('lang-toggle').textContent = currentLang === 'tr' ? 'TR · EN' : 'EN · TR';

  updateEphemerisReadouts();
  if (timeController) timeController.refreshLang();
  if (photoExposure) photoExposure.refreshLang();
  if (telescopeHUD) telescopeHUD.refreshLang();
  if (telescopeCamera) telescopeCamera.refreshLang();
  if (skyDomeView) skyDomeView.refreshLang();

  updateFlightStatusText();
  renderCatalog();
  if (activeSite) {
    const prevIdx = activeGalleryIdx;
    buildSiteGallery(activeSite);
    activeGalleryIdx = Math.min(prevIdx, activeGallery.length - 1);
    populateDossier(activeSite);
  }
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
      <div class="row-mid">
        <span class="row-region">${site.region}</span>
        <span>${site.operator}</span>
      </div>
      <div class="row-coords">
        <span>${formatShortCoords(site.coordinates.lat, site.coordinates.lng)}</span>
        <span>${site.lrocResolution}</span>
      </div>
    `;
    row.addEventListener('click', () => {
      toggleOrSelectSite(site);
      if (isMobileViewport()) {
        document.getElementById('catalog-drawer').classList.remove('open');
        document.getElementById('catalog-toggle').classList.remove('active');
        syncMobileChrome();
      }
    });
    list.appendChild(row);
  });
}

// --- FULLSCREEN ZOOMABLE MULTI-IMAGE LIGHTBOX ---
function applyLightboxTransform() {
  const img = document.getElementById('lb-image');
  img.style.transform = `translate(${lbState.x}px, ${lbState.y}px) scale(${lbState.scale})`;
  document.getElementById('lb-zoom-val').textContent = `${Math.round(lbState.scale * 100)}%`;
}

function syncLightboxImage() {
  if (!activeSite || !activeGallery.length) return;
  const cur = activeGallery[activeGalleryIdx] || activeGallery[0];
  lbState.scale = 1;
  lbState.x = 0;
  lbState.y = 0;
  document.getElementById('lb-title').textContent = cur.caption;
  document.getElementById('lb-frame').textContent = `${cur.tag} (${cur.res})`;
  document.getElementById('lb-coords').textContent = formatCoords(activeSite.coordinates.lat, activeSite.coordinates.lng);
  document.getElementById('lb-counter').textContent = `${activeGalleryIdx + 1}/${activeGallery.length}`;
  document.getElementById('lb-image').src = cur.url;
  applyLightboxTransform();
  renderGalleryViewer();
}

function openLightbox() {
  if (!activeSite) return;
  syncLightboxImage();
  const lb = document.getElementById('lroc-lightbox');
  lb.classList.add('open');
  lb.setAttribute('aria-hidden', 'false');
}

function closeLightbox() {
  const lb = document.getElementById('lroc-lightbox');
  lb.classList.remove('open');
  lb.setAttribute('aria-hidden', 'true');
}

function stepLightbox(delta) {
  if (!activeGallery.length) return;
  activeGalleryIdx = (activeGalleryIdx + delta + activeGallery.length) % activeGallery.length;
  syncLightboxImage();
}

function setupLightbox() {
  document.getElementById('open-lightbox-trigger').addEventListener('click', openLightbox);
  document.getElementById('lb-close').addEventListener('click', closeLightbox);
  document.getElementById('lb-prev').addEventListener('click', () => stepLightbox(-1));
  document.getElementById('lb-next').addEventListener('click', () => stepLightbox(1));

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
  let lbPinching = false;
  let lbPinchStartDist = 0;
  let lbPinchStartScale = 1;
  let lbLastTap = 0;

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

  // Native 2-finger pinch-zoom + double-tap toggle on mobile touchscreens
  stage.addEventListener(
    'touchstart',
    (e) => {
      if (e.touches.length === 2) {
        e.preventDefault();
        lbPinching = true;
        lbState.dragging = false;
        lbPinchStartDist = Math.max(
          10,
          Math.hypot(
            e.touches[1].clientX - e.touches[0].clientX,
            e.touches[1].clientY - e.touches[0].clientY
          )
        );
        lbPinchStartScale = lbState.scale;
      }
    },
    { passive: false }
  );

  stage.addEventListener(
    'touchmove',
    (e) => {
      if (e.touches.length === 2 && lbPinching) {
        e.preventDefault();
        const dist = Math.max(
          10,
          Math.hypot(
            e.touches[1].clientX - e.touches[0].clientX,
            e.touches[1].clientY - e.touches[0].clientY
          )
        );
        lbState.scale = THREE.MathUtils.clamp(lbPinchStartScale * (dist / lbPinchStartDist), 1, 5);
        if (lbState.scale <= 1.02) {
          lbState.scale = 1;
          lbState.x = 0;
          lbState.y = 0;
        }
        applyLightboxTransform();
      }
    },
    { passive: false }
  );

  stage.addEventListener(
    'touchend',
    (e) => {
      if (lbPinching && e.touches.length < 2) {
        lbPinching = false;
        lbLastTap = 0;
        return;
      }
      if (e.touches.length === 0 && !lbState.moved && e.changedTouches.length === 1) {
        const now = performance.now();
        if (now - lbLastTap < 300) {
          lbLastTap = 0;
          if (lbState.scale > 1.2) {
            lbState.scale = 1;
            lbState.x = 0;
            lbState.y = 0;
          } else {
            lbState.scale = 2.5;
          }
          applyLightboxTransform();
        } else {
          lbLastTap = now;
        }
      }
    },
    { passive: true }
  );

  stage.addEventListener('pointerdown', (e) => {
    if (lbPinching) return;
    lbState.dragging = true;
    lbState.moved = false;
    lbState.downX = e.clientX;
    lbState.downY = e.clientY;
    lbState.startX = e.clientX - lbState.x;
    lbState.startY = e.clientY - lbState.y;
  });
  window.addEventListener('pointermove', (e) => {
    if (!lbState.dragging || lbPinching) return;
    if (Math.hypot(e.clientX - lbState.downX, e.clientY - lbState.downY) > 6) {
      lbState.moved = true;
    }
    lbState.x = e.clientX - lbState.startX;
    lbState.y = e.clientY - lbState.startY;
    applyLightboxTransform();
  });
  window.addEventListener('pointerup', () => {
    lbState.dragging = false;
  });
  window.addEventListener('pointercancel', () => {
    lbState.dragging = false;
    lbPinching = false;
  });
}

// Native iOS/Android-style live swipe-down dismissal for mobile bottom sheets
// Supports real-time 1:1 finger tracking, velocity flick dismissal, and touch-action protection!
function attachSheetSwipeDown(sheetEl, handleEl, onDismiss) {
  if (!sheetEl || !handleEl) return;
  let startY = 0;
  let startX = 0;
  let lastY = 0;
  let lastT = 0;
  let velY = 0;
  let tracking = false;
  let draggingSheet = false;
  let pointerId = null;

  const isInteractiveTarget = (target) =>
    Boolean(target && target.closest && target.closest('button, input, select, textarea, a, label'));

  const begin = (x, y) => {
    tracking = true;
    draggingSheet = false;
    startX = x;
    startY = y;
    lastY = y;
    lastT = performance.now();
    velY = 0;
  };

  const move = (x, y, preventFn) => {
    if (!tracking) return;
    const dx = x - startX;
    const dy = y - startY;

    if (!draggingSheet) {
      // Lock into vertical sheet drag once downward movement clearly dominates
      if (dy > 6 && dy > Math.abs(dx) * 0.9) {
        draggingSheet = true;
        sheetEl.style.transition = 'none';
      } else if (Math.abs(dx) > 14 && Math.abs(dx) > Math.abs(dy)) {
        tracking = false;
        return;
      } else {
        return;
      }
    }

    if (preventFn) preventFn();
    const clampedDy = Math.max(0, dy);
    const now = performance.now();
    const dt = Math.max(1, now - lastT);
    velY = (y - lastY) / dt;
    lastY = y;
    lastT = now;
    sheetEl.style.transform = `translateY(${clampedDy}px)`;
  };

  const finish = (cancelled = false) => {
    if (!tracking) return;
    const wasDragging = draggingSheet;
    const dy = Math.max(0, lastY - startY);
    const shouldDismiss = !cancelled && wasDragging && (dy > 52 || (dy > 18 && velY > 0.35));

    tracking = false;
    draggingSheet = false;
    pointerId = null;

    if (wasDragging) {
      sheetEl.style.transition = '';
      sheetEl.style.transform = '';
    }
    if (shouldDismiss) {
      onDismiss();
    }
  };

  // Native Touch Events (highest reliability on iOS Safari & Android Chrome)
  handleEl.addEventListener(
    'touchstart',
    (e) => {
      if (!isMobileViewport() || e.touches.length !== 1 || isInteractiveTarget(e.target)) return;
      begin(e.touches[0].clientX, e.touches[0].clientY);
    },
    { passive: true }
  );
  handleEl.addEventListener(
    'touchmove',
    (e) => {
      if (!tracking || e.touches.length !== 1) return;
      move(e.touches[0].clientX, e.touches[0].clientY, () => {
        if (e.cancelable) e.preventDefault();
      });
    },
    { passive: false }
  );
  handleEl.addEventListener('touchend', () => finish(false), { passive: true });
  handleEl.addEventListener('touchcancel', () => finish(false), { passive: true });

  // Mouse / Pen Pointer fallback (for hybrid touchscreens & DevTools emulation)
  handleEl.addEventListener('pointerdown', (e) => {
    if (!isMobileViewport() || e.pointerType === 'touch' || e.button !== 0 || isInteractiveTarget(e.target)) return;
    pointerId = e.pointerId;
    if (handleEl.setPointerCapture) {
      try { handleEl.setPointerCapture(e.pointerId); } catch {}
    }
    begin(e.clientX, e.clientY);
  });
  handleEl.addEventListener('pointermove', (e) => {
    if (!tracking || e.pointerId !== pointerId) return;
    move(e.clientX, e.clientY, () => e.preventDefault());
  });
  handleEl.addEventListener('pointerup', (e) => {
    if (e.pointerId !== pointerId) return;
    finish(false);
  });
  handleEl.addEventListener('pointercancel', (e) => {
    if (e.pointerId !== pointerId) return;
    finish(true);
  });
}

// --- UI EVENTS ---
function setupUI() {
  setupLightbox();

  const catalogBtn = document.getElementById('catalog-toggle');
  const catalogDrawer = document.getElementById('catalog-drawer');
  const infoPanel = document.getElementById('info-panel');

  // Clean startup: ALL menus, panels, and labels start closed on both desktop and mobile
  catalogDrawer.classList.remove('open');
  catalogBtn.classList.remove('active');
  document.body.classList.toggle('labels-hidden', !markersVisible);
  document.getElementById('markers-toggle')?.classList.toggle('active', markersVisible);

  const closeCatalog = () => {
    catalogDrawer.classList.remove('open');
    catalogBtn.classList.remove('active');
    syncMobileChrome();
  };

  catalogBtn.addEventListener('click', () => {
    const isOpen = catalogDrawer.classList.toggle('open');
    catalogBtn.classList.toggle('active', isOpen);
    if (isOpen && isMobileViewport()) {
      infoPanel.classList.remove('active');
      if (photoExposure && photoExposure.isPhotoMode()) photoExposure.setPhotoMode(false);
      if (timeController && timeController.isOpen()) timeController.setOpen(false);
    }
    syncMobileChrome();
  });

  document.getElementById('close-catalog')?.addEventListener('click', closeCatalog);

  // Mobile floating zoom + compact site pill controls
  document.getElementById('mobile-zoom-in')?.addEventListener('click', () => {
    camController.zoomStep(0.68);
  });
  document.getElementById('mobile-zoom-out')?.addEventListener('click', () => {
    camController.zoomStep(1.45);
  });

  const openMobileDossier = () => {
    if (!activeSite) return;
    catalogDrawer.classList.remove('open');
    catalogBtn.classList.remove('active');
    if (photoExposure && photoExposure.isPhotoMode()) photoExposure.setPhotoMode(false);
    if (timeController && timeController.isOpen()) timeController.setOpen(false);
    infoPanel.classList.add('active');
    syncMobileChrome();
  };
  document.getElementById('msp-open')?.addEventListener('click', openMobileDossier);
  document.querySelector('#mobile-site-pill .msp-info')?.addEventListener('click', openMobileDossier);
  document.getElementById('msp-close')?.addEventListener('click', deselectSite);

  const photoPanelEl = document.getElementById('photo-panel');
  const timeConsoleEl = document.getElementById('time-console');
  const scopeControlsEl = document.getElementById('scope-controls');
  const scopeCamPanelEl = document.getElementById('scope-camera-panel');

  attachSheetSwipeDown(catalogDrawer, document.querySelector('.sheet-mobile-bar'), closeCatalog);
  attachSheetSwipeDown(catalogDrawer, document.querySelector('#catalog-drawer .archive-stats'), closeCatalog);
  attachSheetSwipeDown(infoPanel, document.querySelector('#info-panel .dossier-head'), () => {
    infoPanel.classList.remove('active');
    syncMobileChrome();
  });
  attachSheetSwipeDown(infoPanel, document.querySelector('#info-panel .mobile-only-handle'), () => {
    infoPanel.classList.remove('active');
    syncMobileChrome();
  });
  attachSheetSwipeDown(photoPanelEl, document.getElementById('photo-sheet-handle'), () => {
    if (photoExposure) photoExposure.setPhotoMode(false);
  });
  attachSheetSwipeDown(photoPanelEl, document.querySelector('#photo-panel .pp-head'), () => {
    if (photoExposure) photoExposure.setPhotoMode(false);
  });
  attachSheetSwipeDown(scopeControlsEl, document.getElementById('scope-sheet-handle'), () => {
    scopeControlsEl?.classList.remove('mobile-open');
    document.getElementById('scope-controls-toggle')?.classList.remove('active');
  });
  attachSheetSwipeDown(scopeControlsEl, document.querySelector('#scope-controls .scope-ctrl-head'), () => {
    scopeControlsEl?.classList.remove('mobile-open');
    document.getElementById('scope-controls-toggle')?.classList.remove('active');
  });
  attachSheetSwipeDown(scopeCamPanelEl, document.getElementById('scope-cam-sheet-handle'), () => {
    if (telescopeCamera) telescopeCamera.setOpen(false);
  });
  attachSheetSwipeDown(scopeCamPanelEl, document.querySelector('#scope-camera-panel .scope-cam-head'), () => {
    if (telescopeCamera) telescopeCamera.setOpen(false);
  });
  document.getElementById('scope-controls-toggle')?.addEventListener('click', () => {
    if (telescopeCamera && telescopeCamera.isOpen()) telescopeCamera.setOpen(false);
    if (timeController && timeController.isOpen()) timeController.setOpen(false);
  });
  attachSheetSwipeDown(timeConsoleEl, document.getElementById('time-sheet-handle'), () => {
    if (timeController) timeController.setOpen(false);
  });
  attachSheetSwipeDown(timeConsoleEl, document.querySelector('#time-console .tc-head'), () => {
    if (timeController) timeController.setOpen(false);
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

  document.getElementById('lang-toggle').addEventListener('click', () => {
    currentLang = currentLang === 'tr' ? 'en' : 'tr';
    applyLanguage();
  });

  const ultraBtn = document.getElementById('ultramap-toggle');
  ultraBtn.addEventListener('click', () => {
    const next = !(moonQuadtree && moonQuadtree.isUltraMode());
    if (moonQuadtree) moonQuadtree.setUltraMode(next);
    // Keep local NAC patch layer disabled when live LROC QuickMap wac_nac_nacroi is active (avoids double overlay)
    if (ultraMaps) ultraMaps.setEnabled(false);
    camController.setUltraZoomEnabled(next);
    ultraBtn.classList.toggle('active', next);
  });

  const atlasBtn = document.getElementById('atlas-toggle');
  atlasBtn.addEventListener('click', () => {
    atlasMode = !atlasMode;
    atlasBtn.classList.toggle('active', atlasMode);
    if (lunarSurface) lunarSurface.setAtlasMode(atlasMode);
    if (moonQuadtree) moonQuadtree.setAtlasMode(atlasMode);
    if (ultraMaps) ultraMaps.setAtlasMode(atlasMode);
  });

  document.getElementById('telescope-toggle')?.addEventListener('click', () => {
    if (!telescopeController) return;
    const entering = !telescopeController.isEngaged();
    if (photoExposure && photoExposure.isPhotoMode()) photoExposure.setPhotoMode(false);
    if (timeController && timeController.isOpen()) timeController.setOpen(false);
    // Guarantee exact 1x real-time Earth rotation & lunar drift speed when entering Telescope Mode
    if (entering && timeController && timeController.resetRateTo1x) {
      timeController.resetRateTo1x();
    }
    document.getElementById('catalog-drawer')?.classList.remove('open');
    document.getElementById('catalog-toggle')?.classList.remove('active');
    document.getElementById('info-panel')?.classList.remove('active');
    telescopeController.toggle();
  });

  document.getElementById('markers-toggle').addEventListener('click', toggleMarkers);
  document.getElementById('hud-toggle').addEventListener('click', toggleHUD);
  document.getElementById('hud-restore-btn').addEventListener('click', toggleHUD);

  document.getElementById('orbit-reset-btn').addEventListener('click', () => {
    document.getElementById('info-panel').classList.remove('active');
    activeSite = null;
    document.querySelectorAll('.catalog-row').forEach((el) => el.classList.remove('active'));
    siteEntries.forEach((e) => e.labelDiv.classList.remove('active'));
    camController.set2DPanMode(false);
    camController.reset2DFrame(true);
    if (photoExposure && photoExposure.syncPan2DUI) photoExposure.syncPan2DUI();
    updateFlightStatusText();
    syncMobileChrome();
    camController.resetToGlobalOrbit(currentEphemeris ? currentEphemeris.earthDir : null);
  });

  // Wire sleek monochrome camera orbit arrow buttons (press & hold for silky inertial orbit)
  document.querySelectorAll('#orbit-arrows .oa-btn').forEach((btn) => {
    const dir = btn.dataset.arrow;
    const press = (e) => {
      e.preventDefault();
      btn.classList.add('pressed');
      camController.setArrowInput(dir, true);
    };
    const release = () => {
      btn.classList.remove('pressed');
      camController.setArrowInput(dir, false);
    };
    btn.addEventListener('pointerdown', press);
    btn.addEventListener('pointerup', release);
    btn.addEventListener('pointerleave', release);
    btn.addEventListener('pointercancel', release);
  });

  // Adjustable arrow orbit speed stops (0.2x .. 4.0x)
  const ARROW_SPEEDS = [0.2, 0.5, 1.0, 1.5, 2.0, 3.0, 4.0];
  let arrowSpeedIdx = 2; // 1.0x default
  const oaSpeedVal = document.getElementById('oa-speed-val');
  const syncArrowSpeed = () => {
    const spd = ARROW_SPEEDS[arrowSpeedIdx];
    camController.setArrowSpeedMultiplier(spd);
    if (oaSpeedVal) oaSpeedVal.textContent = `${spd.toFixed(1)}x`;
  };
  document.getElementById('oa-speed-down')?.addEventListener('click', () => {
    arrowSpeedIdx = Math.max(0, arrowSpeedIdx - 1);
    syncArrowSpeed();
  });
  document.getElementById('oa-speed-up')?.addEventListener('click', () => {
    arrowSpeedIdx = Math.min(ARROW_SPEEDS.length - 1, arrowSpeedIdx + 1);
    syncArrowSpeed();
  });
  syncArrowSpeed();

  document.getElementById('close-info').addEventListener('click', () => {
    if (isMobileViewport() && activeSite) {
      // On mobile, collapse dossier back to the compact pill so the user can keep inspecting the site
      infoPanel.classList.remove('active');
      syncMobileChrome();
    } else {
      deselectSite();
    }
  });
  document.getElementById('release-focus-btn').addEventListener('click', deselectSite);
  document.getElementById('closeup-btn').addEventListener('click', () => {
    if (!activeSite) return;
    if (isMobileViewport()) {
      infoPanel.classList.remove('active');
      syncMobileChrome();
    }
    flyToSite(activeSite, 'closeup');
  });

  window.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT') return;
    const lbOpen = document.getElementById('lroc-lightbox').classList.contains('open');
    if (lbOpen) {
      if (e.key === 'Escape') closeLightbox();
      else if (e.key === 'ArrowLeft') stepLightbox(-1);
      else if (e.key === 'ArrowRight') stepLightbox(1);
      return;
    }
    const k = e.key.toLowerCase();
    if (telescopeController && telescopeController.isEngaged()) {
      if (k === 't') telescopeController.exit();
      return;
    }
    if (e.key === 'Escape' && activeSite) deselectSite();
    else if (k === 'h') toggleHUD();
    else if (k === 'm') toggleMarkers();
    else if (k === 'a') atlasBtn.click();
    else if (k === 'c') catalogBtn.click();
    else if (k === 't' && telescopeController) document.getElementById('telescope-toggle')?.click();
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

// --- CANVAS POINTER HANDLING (100% NATIVE DRAG/ZOOM OVER LABELS + THUMB-FRIENDLY TAP HIT-TEST) ---
let downPos = { x: 0, y: 0 };
const activePointerIds = new Set();
let hadMultiTouch = false;

function onPointerDown(e) {
  activePointerIds.add(e.pointerId);
  if (activePointerIds.size > 1) {
    hadMultiTouch = true;
  } else {
    hadMultiTouch = false;
    downPos = { x: e.clientX, y: e.clientY };
  }
}

function onPointerCancel(e) {
  activePointerIds.delete(e.pointerId);
  if (activePointerIds.size === 0) hadMultiTouch = false;
}

function onPointerUp(e) {
  activePointerIds.delete(e.pointerId);
  const wasMulti = hadMultiTouch;
  if (activePointerIds.size === 0) hadMultiTouch = false;
  if (wasMulti) return;

  const maxMove = e.pointerType === 'touch' ? 14 : 5;
  if (Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y) > maxMove) return;
  if (e.target !== renderer.domElement) return;
  if (telescopeController && telescopeController.isEngaged()) return;
  if (camController && camController.is2DPanMode()) return;
  if (!markersVisible || !hudVisible) return;

  const pad = e.pointerType === 'touch' ? 18 : 5;
  let bestEntry = null;
  let bestDist = Infinity;

  for (let i = 0; i < siteEntries.length; i++) {
    const entry = siteEntries[i];
    if (entry.labelDiv.style.display === 'none') continue;
    const rect = entry.labelInner.getBoundingClientRect();
    if (
      e.clientX >= rect.left - pad &&
      e.clientX <= rect.right + pad &&
      e.clientY >= rect.top - pad &&
      e.clientY <= rect.bottom + pad
    ) {
      const cx = (rect.left + rect.right) * 0.5;
      const cy = (rect.top + rect.bottom) * 0.5;
      const d = Math.hypot(e.clientX - cx, e.clientY - cy);
      if (d < bestDist) {
        bestDist = d;
        bestEntry = entry;
      }
    }
  }

  if (bestEntry) {
    toggleOrSelectSite(bestEntry.site);
  }
}

function onMouseMove(e) {
  if (!moon || isMobileViewport() || (telescopeController && telescopeController.isEngaged())) return;
  const now = performance.now();
  if (now - lastMouseMoveMs < 40) return;
  lastMouseMoveMs = now;

  _mouse.x = (e.clientX / window.innerWidth) * 2 - 1;
  _mouse.y = -(e.clientY / window.innerHeight) * 2 + 1;

  // Analytical O(1) sphere intersection (100,000x faster than triangle raycasting!)
  _raycaster.setFromCamera(_mouse, camera);
  if (_raycaster.ray.intersectSphere(_moonHitSphere, _moonHitPoint)) {
    const p = _moonHitPoint;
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

function updateEphemerisReadouts() {
  if (!currentEphemeris) return;
  const dict = t();
  const pct = Math.round(currentEphemeris.illumination * 100);
  const name = dict.phases[currentEphemeris.phaseKey] || '';
  const phaseEl = document.getElementById('phase-display');
  if (phaseEl) {
    phaseEl.textContent = currentLang === 'tr' ? `${name} · %${pct}` : `${name} · ${pct}%`;
  }
  const distEl = document.getElementById('earth-dist-display');
  if (distEl) {
    distEl.textContent = `${Math.round(currentEphemeris.earthMoonDistKm).toLocaleString()} km`;
  }
}

function updateReadouts(quadStats, ultraStatus, altitudeKm) {
  const altEl = document.getElementById('alt-display');
  if (altEl) {
    if (altitudeKm < 1.0) {
      altEl.textContent = `${Math.round(altitudeKm * 1000)} m`;
    } else if (altitudeKm < 100) {
      altEl.textContent = `${altitudeKm.toFixed(1)} km`;
    } else {
      altEl.textContent = `${Math.round(altitudeKm).toLocaleString()} km`;
    }
  }

  const tierEl = document.getElementById('res-tier-text');
  if (!tierEl) return;
  if (ultraStatus && ultraStatus.activeSite) {
    tierEl.textContent = t().tierNac(ultraStatus.activeSite.mission);
  } else if (quadStats) {
    const busy = quadStats.loadingCount > 0 ? ' ↻' : '';
    tierEl.textContent = `${quadStats.resolutionLabel}${busy}`;
  } else {
    tierEl.textContent = t().tierGlobal;
  }
}

function onWindowResize() {
  camera.aspect = window.innerWidth / window.innerHeight;
  if (camController && !(telescopeController && telescopeController.isEngaged())) {
    camController.reapply2DFrame();
  }
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
  labelRenderer.setSize(window.innerWidth, window.innerHeight);
  lensFlare.resize();
  if (telescopePost) telescopePost.resize(window.innerWidth, window.innerHeight);
  if (telescopeHUD) telescopeHUD.resizeReticle();
  if (skyDomeView) skyDomeView.resize();
  syncMobileChrome();
}

function applySimulationDate(dateObj) {
  currentEphemeris = computeRealTimeEphemeris(dateObj, MOON_RADIUS);
  sunSystem.update(currentEphemeris);
  spaceEnv.update(currentEphemeris);
  if (lunarSurface) lunarSurface.updateLighting(currentEphemeris);
  updateEphemerisReadouts();
}

// --- MAIN LOOP ---
function animate() {
  requestAnimationFrame(animate);

  // CRITICAL: Pause live quadtree & WebGL viewport loop while native 4K UHD capture is preloading/rendering
  // so live framing never clobbers the cropped 4K viewOffset or evicts freshly preloaded LROC tiles!
  if ((photoExposure && photoExposure.isCapturing()) || (telescopeCamera && telescopeCamera.isCapturing())) return;

  const now = performance.now();

  // --- EARTH-SURFACE REALISTIC TELESCOPE OBSERVATION MODE (60/120 FPS SILKY CONTINUOUS DRIFT) ---
  if (telescopeController && telescopeController.isEngaged()) {
    const tickRes = timeController ? timeController.tick(now) : { date: new Date(), isFast: false };
    const simDate = tickRes.date;
    const simMsNow = simDate.getTime();
    const isMoonActiveTarget = telescopeController.getTargetId() === 'moon';
    const domeOpenNow = Boolean(skyDomeView && skyDomeView.isOpen());
    // Compute exact per-frame lunar ephemeris whenever simDate changes (scrub/jump/pause-edit),
    // Moon is active, Sky-Dome is open, or fast-forwarding -> Moon lit limb stays 100% locked to Sun!
    if (isMoonActiveTarget || domeOpenNow || tickRes.isFast || simMsNow !== lastScopeSimMs || now - lastScopeEphMs > 500) {
      lastScopeSimMs = simMsNow;
      currentEphemeris = computeRealTimeEphemeris(simDate, MOON_RADIUS);
      sunSystem.update(currentEphemeris);
      if (lunarSurface) lunarSurface.updateLighting(currentEphemeris);
      if (now - lastScopeEphMs > 500) {
        lastScopeEphMs = now;
        updateEphemerisReadouts();
      }
    }

    // Hide decorative distant Earth sphere while standing ON Earth's surface
    if (spaceEnv && spaceEnv.earthGroup && spaceEnv.earthGroup.visible) spaceEnv.earthGroup.visible = false;
    if (lunarSurface && lunarSurface.setTelescopeMode) lunarSurface.setTelescopeMode(true);
    if (spaceEnv) {
      const starEv = telescopeCamera ? telescopeCamera.getStarExposureDeltaEV() : 0.35;
      spaceEnv.setStarExposure(starEv, 0, false);
    }

    const scopeFrame = telescopeController.update(now, simDate, currentEphemeris);
    if (scopeFrame) {
      const isMoonTarget = scopeFrame.targetId === 'moon';
      const starEv = telescopeCamera ? telescopeCamera.getStarExposureDeltaEV() : 0.35;

      let activeScene = scene;
      let activeCam = camera;
      if (isMoonTarget) {
        // Realistic human naked-eye perceptual Moon presence at 1x-5x Ground Mode (2.6x at 1x -> strictly 1.000x exact
        // physical geometry at >= 6x binoculars/telescope & in Space Mode so craters/eclipses stay 100% exact!)
        if (moon) {
          const m = Math.max(1.0, scopeFrame.magnification);
          const rawMoonScale = scopeFrame.platformMode === 'ground' && m < 12.0
            ? Math.pow(12.0 / m, 0.455)
            : 1.0;
          moon.scale.setScalar(THREE.MathUtils.lerp(1.0, rawMoonScale, scopeFrame.blend));
        }
        if (spaceEnv) {
          spaceEnv.setTelescopeSkyOptics({
            magnification: scopeFrame.magnification,
            fovDeg: scopeFrame.verticalFovDeg,
            sunAltDeg: scopeFrame.telemetry.sunAltitudeDeg,
            spaceMode: scopeFrame.platformMode === 'space',
            starEv,
            zenithScene: scopeFrame.telemetry.zenithScene,
            seeingEnabled: scopeFrame.seeingEnabled,
            seeingScale: scopeFrame.seeingScale,
            timeSec: now * 0.001,
          });
          spaceEnv.update(currentEphemeris, {
            mode: 'topocentric',
            latDeg: scopeFrame.telemetry.latDeg,
            lonDeg: scopeFrame.telemetry.lonDeg,
            elevM: scopeFrame.telemetry.elevMeters || 0,
          });
          spaceEnv.syncCameraPosition(camera);
          spaceEnv.updateGroundHorizon(
            scopeFrame.platformMode === 'ground'
              ? {
                  visible: true,
                  topo: scopeFrame.telemetry,
                  camera,
                  sunFromEarthDirScene: currentEphemeris.sunFromEarthDirScene,
                  illumination: currentEphemeris.illumination,
                  magnification: scopeFrame.magnification,
                }
              : { visible: false }
          );
        }
        // In Ground Mode, the pixel-exact terrain-occluded physical Sun renders inside horizonDome SKY_FRAG
        // (strictly BEHIND 16K Erzurum roofs & Palandöken peaks!), so hide the vacuum 3D Sun sphere!
        // In Space Telescope Mode, keep the 3D vacuum Sun anchored to exact topocentric sightline!
        if (sunSystem) {
          if (sunSystem.sunGroup) sunSystem.sunGroup.visible = scopeFrame.platformMode === 'space';
          if (sunSystem.syncForTelescopeObserver && currentEphemeris.sunFromEarthDirScene) {
            sunSystem.syncForTelescopeObserver(camera, currentEphemeris.sunFromEarthDirScene, MOON_RADIUS);
          }
        }
        if (moonQuadtree) moonQuadtree.update(camera);
      } else if (targetDetailRenderer) {
        if (spaceEnv && spaceEnv.updateGroundHorizon) spaceEnv.updateGroundHorizon({ visible: false });
        targetDetailRenderer.updateTargetScene({
          targetTelemetry: scopeFrame.telemetry,
          targetSelected: scopeFrame.targetSelected,
          simDate,
          lookDirHoriz: scopeFrame.lookDirHoriz,
          upDirHoriz: scopeFrame.upDirHoriz,
          verticalFovDeg: scopeFrame.verticalFovDeg,
          starExposureDeltaEV: starEv,
          spaceMode: scopeFrame.platformMode === 'space',
          magnification: scopeFrame.magnification,
          seeingEnabled: scopeFrame.seeingEnabled,
          seeingScale: scopeFrame.seeingScale,
          timeSec: now * 0.001,
        });
        activeScene = targetDetailRenderer.scene;
        activeCam = targetDetailRenderer.camera;
      }

      telescopePost.updateOptics({
        timeSec: now * 0.001,
        blend: scopeFrame.blend,
        magnification: scopeFrame.magnification,
        seeingEnabled: scopeFrame.seeingEnabled,
        seeingScale: scopeFrame.seeingScale,
        altitudeDeg: scopeFrame.telemetry.altitudeDeg,
        viewAltDeg: scopeFrame.viewAltDeg,
        airmass: scopeFrame.telemetry.airmass,
        sunAltitudeDeg: scopeFrame.telemetry.sunAltitudeDeg,
        isAboveHorizon: scopeFrame.telemetry.isAboveHorizon,
        bloomStrength: scopeFrame.telemetry.bloomStrength ?? 0.05,
        spaceMode: scopeFrame.platformMode === 'space',
        targetId: scopeFrame.targetId,
        cameraProfile: telescopeCamera ? telescopeCamera.getShaderProfile() : null,
      });
      const domeOpen = Boolean(skyDomeView && skyDomeView.isOpen());
      if (skyDomeView) skyDomeView.update(scopeFrame, simDate, now);

      // Drive live floating Observatory loading animation while 16K Erzurum or ISS 3D assets stream!
      const isGroundScope = scopeFrame.platformMode === 'ground' && !domeOpen;
      const erzProg = isGroundScope ? getErzurumLoadProgress() : null;
      const issProg = scopeFrame.targetId === 'iss' && targetDetailRenderer && targetDetailRenderer.getIssLoadProgress
        ? targetDetailRenderer.getIssLoadProgress()
        : null;
      if (erzProg && !erzProg.ready) {
        const stageLbl = erzProg.stage
          ? `${erzProg.stage} (${erzProg.loaded}/${erzProg.total})`
          : `16K Erzurum Ortamı Yükleniyor (${erzProg.loaded}/${erzProg.total})`;
        updateSceneLoadPill(true, stageLbl, erzProg.pct);
      } else if (issProg && issProg.status === 'loading') {
        updateSceneLoadPill(true, 'NASA 3B ISS Modeli Yükleniyor...', issProg.pct || 18);
      } else {
        updateSceneLoadPill(false);
      }

      if (!domeOpen) {
        telescopePost.render(activeScene, activeCam);

        // Render the exact Main-Space-style photographic Sun & optical flare in Telescope Mode,
        // physically eclipsed behind the real 16K Erzurum roofs & Palandöken peaks via our 360° horizon profile!
        if (lensFlare && sunSystem) {
          const isSpacePlat = scopeFrame.platformMode === 'space';
          const telSunPos = _sunPos;
          let sunAzDeg = 0;
          let sunAltDeg = Number.isFinite(scopeFrame.telemetry?.sunAltitudeDeg)
            ? scopeFrame.telemetry.sunAltitudeDeg
            : -30;

          if (isMoonTarget) {
            const topo = scopeFrame.telemetry;
            if (!isSpacePlat && topo && Number.isFinite(topo.sunAzimuthDeg) && Number.isFinite(topo.sunAltitudeDeg)) {
              // Exact apparent refracted solar position in Lunar Scene Frame (matches SKY_FRAG Sun to 0.000°!)
              sunAzDeg = topo.sunAzimuthDeg;
              sunAltDeg = topo.sunAltitudeDeg;
              const sAzR = THREE.MathUtils.degToRad(sunAzDeg);
              const sAltR = THREE.MathUtils.degToRad(sunAltDeg);
              const cAlt = Math.cos(sAltR);
              telSunPos
                .set(0, 0, 0)
                .addScaledVector(topo.eastTangentScene, cAlt * Math.sin(sAzR))
                .addScaledVector(topo.northTangentScene, cAlt * Math.cos(sAzR))
                .addScaledVector(topo.zenithScene, Math.sin(sAltR))
                .normalize()
                .multiplyScalar(18500)
                .add(camera.position);
            } else {
              sunSystem.getSunWorldPosition(telSunPos);
              const sDir = currentEphemeris?.sunFromEarthDirScene;
              if (topo && sDir) {
                const sE = sDir.dot(topo.eastTangentScene);
                const sN = sDir.dot(topo.northTangentScene);
                const sU = THREE.MathUtils.clamp(sDir.dot(topo.zenithScene), -1, 1);
                sunAzDeg = (((Math.atan2(sE, sN) * 180) / Math.PI) % 360 + 360) % 360;
                sunAltDeg = (Math.asin(sU) * 180) / Math.PI;
              }
            }
          } else if (targetDetailRenderer && targetDetailRenderer.getSunWorldPosition) {
            targetDetailRenderer.getSunWorldPosition(telSunPos);
            const sh = targetDetailRenderer.getSunDirectionHoriz();
            sunAzDeg = (((Math.atan2(sh.x, -sh.z) * 180) / Math.PI) % 360 + 360) % 360;
            sunAltDeg = (Math.asin(THREE.MathUtils.clamp(sh.y, -1, 1)) * 180) / Math.PI;
          }

          let horizonVis = 1.0;
          if (!isSpacePlat) {
            const hElev = getErzurumHorizonElevDeg(sunAzDeg);
            // Strictly fade camera-lens diffraction & glare to 0 as soon as the Sun touches the real Erzurum skyline
            // (so 2D lens optics NEVER paint a red/orange glare over mountains or house roofs!)
            horizonVis = THREE.MathUtils.smoothstep(sunAltDeg, hElev + 0.05, hElev + 1.8)
                       * THREE.MathUtils.smoothstep(sunAltDeg, 1.5, 10.0);
          }

          const camProf = telescopeCamera ? telescopeCamera.getShaderProfile() : null;
          const isCircularEyepiece = !isSpacePlat && !(camProf && camProf.enabled) && scopeFrame.magnification > 8.5;
          const clipCircleRadiusPx = isCircularEyepiece
            ? Math.min(window.innerWidth, window.innerHeight) * 0.4575
            : 0;

          activeCam.updateMatrixWorld();
          lensFlare.update(activeCam, telSunPos, {
            skipMoonMask: !isMoonTarget,
            horizonVis,
            clipCircleRadiusPx,
            groundAtmosphere: !isSpacePlat ? { sunAltDeg, sunAzDeg } : null,
          });
        }

        if (telescopeHUD) telescopeHUD.updateTelemetry(scopeFrame, now);
        if (telescopeCamera) telescopeCamera.updateHistogram(scopeFrame, now);
      } else if (lensFlare && lensFlare.clear) {
        lensFlare.clear();
      }
      return;
    }

    // Just finished smooth exit back to free space: restore distant Earth, Moon 1:1 scale, selenocentric planets, Sun & normal shading!
    updateSceneLoadPill(false);
    if (moon) moon.scale.setScalar(1.0);
    if (sunSystem) {
      if (sunSystem.sunGroup) sunSystem.sunGroup.visible = true;
      if (sunSystem.restoreSpacePosition) sunSystem.restoreSpacePosition();
    }
    if (spaceEnv) {
      if (spaceEnv.setTelescopeSkyOptics) spaceEnv.setTelescopeSkyOptics(null);
      if (spaceEnv.updateGroundHorizon) spaceEnv.updateGroundHorizon({ visible: false });
      if (spaceEnv.earthGroup) spaceEnv.earthGroup.visible = true;
      spaceEnv.update(currentEphemeris);
    }
    if (lunarSurface && lunarSurface.setTelescopeMode) lunarSurface.setTelescopeMode(false);
  }

  const camState = camController.update(now);

  // Live simulation clock & continuous time-scrubbing ephemeris updates
  if (timeController) {
    const { date, isFast } = timeController.tick(now);
    if (isFast || now - lastEphemerisMs > 4000) {
      lastEphemerisMs = now;
      applySimulationDate(date);
    }
  }

  sunSystem.getSunWorldPosition(_sunPos);
  sunSystem.updateForCamera(camera, MOON_RADIUS);

  const quadStats = moonQuadtree ? moonQuadtree.update(camera) : null;
  const ultraStatus = ultraMaps
    ? ultraMaps.update(camera.position, activeSite ? activeSite.id : null)
    : null;

  // Skip 22 DOM matrix transforms + CSS2DRenderer pass whenever labels or HUD are hidden!
  if (markersVisible && hudVisible) {
    updateSiteLabels();
  }
  if (now - lastReadoutMs > 85) {
    lastReadoutMs = now;
    updateReadouts(quadStats, ultraStatus, camState.altitudeKm);
  }

  if (spaceEnv && spaceEnv.syncCameraPosition) {
    spaceEnv.syncCameraPosition(camera);
  }
  renderer.render(scene, camera);
  if (markersVisible && hudVisible) {
    labelRenderer.render(scene, camera);
  }
  const sunGlare = lensFlare.update(camera, _sunPos);
  if (photoExposure) photoExposure.update(sunGlare);
}

// --- INITIALIZATION ---
function init() {
  try {
    scene = new THREE.Scene();

    const aspect = Math.max(0.25, window.innerWidth / Math.max(1, window.innerHeight));
    camera = new THREE.PerspectiveCamera(44, aspect, 0.00004, 42000);
    currentEphemeris = computeRealTimeEphemeris(new Date(), MOON_RADIUS);

    // Always greet the user with the exact Earth-facing Near Side of the Moon, cleanly framed for any screen aspect!
    const tanHalfV = Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5));
    const limTan = aspect < 1.0 ? tanHalfV * aspect : tanHalfV;
    const fillFrac = aspect < 1.0 ? 0.74 : 0.64;
    const initialDist = MOON_RADIUS * Math.sqrt(1 + 1 / Math.pow(fillFrac * limTan, 2));
    const earthFacingDir = currentEphemeris.earthDirScene
      ? currentEphemeris.earthDirScene.clone().normalize()
      : new THREE.Vector3(0, 0, 1);
    camera.position.copy(earthFacingDir).multiplyScalar(initialDist);
    camera.lookAt(0, 0, 0);

    renderer = new THREE.WebGLRenderer({
      canvas: document.getElementById('lunar-canvas'),
      antialias: true,
      logarithmicDepthBuffer: true,
      powerPreference: 'high-performance',
    });
    renderer.setSize(window.innerWidth, window.innerHeight);
    // Cap live DPR to 1.5x (mobile) / 1.75x (desktop) for silky 60fps across all GPUs (4K photo capture remains native 3840x2160!)
    const maxLiveDpr = isMobileViewport() ? 1.75 : 2.0;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, maxLiveDpr));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.62;

    labelRenderer = new CSS2DRenderer();
    labelRenderer.setSize(window.innerWidth, window.innerHeight);
    labelRenderer.domElement.style.position = 'absolute';
    labelRenderer.domElement.style.top = '0px';
    labelRenderer.domElement.style.pointerEvents = 'none';
    labelRenderer.domElement.style.zIndex = '20';
    document.getElementById('app').appendChild(labelRenderer.domElement);

    // Auto-rotation DISABLED permanently per user request
    controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.06;
    controls.enablePan = false;
    controls.autoRotate = false;

    camController = createCameraController(camera, controls, renderer.domElement, MOON_RADIUS);
    lastEphemerisMs = performance.now();
    sunSystem = createSunSystem(scene, currentEphemeris);
    lensFlare = createLensFlareSystem(document.getElementById('lens-flare-canvas'), MOON_RADIUS);
    spaceEnv = createSpaceEnvironment(scene, currentEphemeris, renderer);
    lunarSurface = createLunarSurfaceSystem(renderer, MOON_RADIUS);
    lunarSurface.updateLighting(currentEphemeris);
    photoExposure = createPhotoExposureController({
      scene,
      camera,
      renderer,
      lensFlare,
      spaceEnv,
      lunarSurface,
      camController,
      getMoonQuadtree: () => moonQuadtree,
      getSunWorldPos: (t) => sunSystem.getSunWorldPosition(t),
      getLang: () => currentLang,
      onPhotoModeChange: (active) => {
        if (moonQuadtree) moonQuadtree.setPhotoMode(active);
        if (active && isMobileViewport()) {
          document.getElementById('catalog-drawer')?.classList.remove('open');
          document.getElementById('catalog-toggle')?.classList.remove('active');
          document.getElementById('info-panel')?.classList.remove('active');
          if (timeController && timeController.isOpen()) timeController.setOpen(false);
        }
        updateFlightStatusText();
        syncMobileChrome();
      },
    });
    camController.setOn2DFrameChange(() => {
      if (photoExposure && photoExposure.syncPan2DUI) photoExposure.syncPan2DUI();
      updateFlightStatusText();
    });
    timeController = createTimeController({
      getLang: () => currentLang,
      onTimeJump: (d) => {
        lastEphemerisMs = performance.now();
        applySimulationDate(d);
      },
      onToggle: (isOpen) => {
        if (isOpen && isMobileViewport()) {
          document.getElementById('catalog-drawer')?.classList.remove('open');
          document.getElementById('catalog-toggle')?.classList.remove('active');
          document.getElementById('info-panel')?.classList.remove('active');
          if (photoExposure && photoExposure.isPhotoMode()) photoExposure.setPhotoMode(false);
        }
        syncMobileChrome();
      },
    });

    issTracker = createISSTracker();
    targetDetailRenderer = createTargetDetailRenderer(renderer);
    telescopePost = createTelescopePostProcessor(renderer);
    telescopeController = createTelescopeController({
      camera,
      controls,
      domElement: renderer.domElement,
      moonRadius: MOON_RADIUS,
      issTracker,
      getSimulationDate: () => (timeController ? timeController.getDate() : new Date()),
      onDateJump: (d) => {
        if (timeController) timeController.setDate(d);
        else applySimulationDate(d);
      },
      onStateChange: (state) => {
        const btn = document.getElementById('telescope-toggle');
        if (btn) btn.classList.toggle('active', state.active);
        if (state.active) {
          // Clear 2D lens flare canvas cleanly when entering telescope eyepiece
          const lfCanvas = document.getElementById('lens-flare-canvas');
          if (lfCanvas) {
            const lfCtx = lfCanvas.getContext('2d');
            if (lfCtx) lfCtx.clearRect(0, 0, lfCanvas.width, lfCanvas.height);
          }
          if (moonQuadtree) moonQuadtree.setPhotoMode(true); // Always use zero-shadow physical LRO albedo & live shadows!
        } else if (state.mode === 'inactive') {
          if (moon) moon.scale.setScalar(1.0);
          if (sunSystem) {
            if (sunSystem.sunGroup) sunSystem.sunGroup.visible = true;
            if (sunSystem.restoreSpacePosition) sunSystem.restoreSpacePosition();
          }
          if (spaceEnv) {
            if (spaceEnv.setTelescopeSkyOptics) spaceEnv.setTelescopeSkyOptics(null);
            if (spaceEnv.updateGroundHorizon) spaceEnv.updateGroundHorizon({ visible: false });
            if (spaceEnv.earthGroup) spaceEnv.earthGroup.visible = true;
            if (currentEphemeris) spaceEnv.update(currentEphemeris);
          }
          if (lunarSurface && lunarSurface.setTelescopeMode) lunarSurface.setTelescopeMode(false);
          if (moonQuadtree && photoExposure) moonQuadtree.setPhotoMode(photoExposure.isPhotoMode());
        }
        if (telescopeHUD) telescopeHUD.syncControlsFromState(state);
        if (telescopeCamera) telescopeCamera.onTelescopeStateChange(state);
        if (!state.active && skyDomeView && skyDomeView.isOpen()) skyDomeView.close();
      },
    });
    skyDomeView = createSkyDomeView({
      getLang: () => currentLang,
      getPhaseName: (key) => (t().phases && t().phases[key]) || '',
      issTracker,
      onOpenTimeConsole: () => {
        if (timeController) timeController.setOpen(!timeController.isOpen());
      },
    });
    telescopeHUD = createTelescopeHUD({
      telescopeController,
      issTracker,
      getLang: () => currentLang,
      getPhaseName: (key) => (t().phases && t().phases[key]) || '',
      getSimulationDate: () => (timeController ? timeController.getDate() : new Date()),
      getTimeRate: () => (timeController && timeController.getRate ? timeController.getRate() : 1),
      getCurrentEphemeris: () => currentEphemeris,
      onOpenTimeConsole: () => {
        if (telescopeCamera && telescopeCamera.isOpen() && isMobileViewport()) {
          telescopeCamera.setOpen(false);
        }
        if (timeController) timeController.setOpen(!timeController.isOpen());
      },
      onOpenSkyDome: () => {
        if (skyDomeView) skyDomeView.open();
      },
    });
    telescopeCamera = createTelescopeCameraController({
      scene,
      camera,
      getActiveRenderPair: () => {
        const st = telescopeController ? telescopeController.getStateSnapshot() : null;
        if (st && st.targetId !== 'moon' && targetDetailRenderer) {
          return {
            scene: targetDetailRenderer.scene,
            camera: targetDetailRenderer.camera,
            isMoon: false,
            setCapturePointScale: targetDetailRenderer.setCapturePointScale,
          };
        }
        return { scene, camera, isMoon: true };
      },
      renderer,
      telescopePost,
      telescopeController,
      lunarSurface,
      spaceEnv,
      getMoonQuadtree: () => moonQuadtree,
      getLang: () => currentLang,
      getPhaseName: (key) => (t().phases && t().phases[key]) || '',
      onPanelToggle: (isOpen) => {
        document.body.classList.toggle('scope-camera-open', isOpen);
        if (isOpen) {
          document.getElementById('scope-controls')?.classList.remove('mobile-open');
          document.getElementById('scope-controls-toggle')?.classList.remove('active');
          if (isMobileViewport() && timeController && timeController.isOpen()) {
            timeController.setOpen(false);
          }
        }
      },
    });

    setupUI();
    loadGalleryManifest();
    loadMoon();

    window.addEventListener('resize', onWindowResize);
    window.addEventListener('orientationchange', () => setTimeout(onWindowResize, 150));
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
    syncMobileChrome();

    animate();
  } catch (err) {
    console.error('Initialization Error:', err);
    hideLoading();
  }
}

init();
