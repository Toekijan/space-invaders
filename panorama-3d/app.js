import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { PLYExporter } from 'three/addons/exporters/PLYExporter.js';

// ---------------------------------------------------------------------
// DOM references
// ---------------------------------------------------------------------
const dropzone = document.getElementById('dropzone');
const fileInput = document.getElementById('fileInput');
const fileNameEl = document.getElementById('fileName');
const generateBtn = document.getElementById('generateBtn');

const progressWrap = document.getElementById('progressWrap');
const progressText = document.getElementById('progressText');
const progressPct = document.getElementById('progressPct');
const progressFill = document.getElementById('progressFill');

const postPanel = document.getElementById('postPanel');
const calibPanel = document.getElementById('calibPanel');
const measurePanel = document.getElementById('measurePanel');
const exportPanel = document.getElementById('exportPanel');

const viewModeSeg = document.getElementById('viewModeSeg');
const depthStrengthInput = document.getElementById('depthStrength');
const depthStrengthVal = document.getElementById('depthStrengthVal');
const resolutionInput = document.getElementById('resolution');
const resolutionVal = document.getElementById('resolutionVal');
const pointSizeInput = document.getElementById('pointSize');
const pointSizeVal = document.getElementById('pointSizeVal');

const calibModeBtn = document.getElementById('calibModeBtn');
const calibDistance = document.getElementById('calibDistance');
const calibUnit = document.getElementById('calibUnit');
const applyCalibBtn = document.getElementById('applyCalibBtn');
const calibResult = document.getElementById('calibResult');

const measureModeBtn = document.getElementById('measureModeBtn');
const measureResult = document.getElementById('measureResult');

const exportGlbBtn = document.getElementById('exportGlbBtn');
const exportPlyBtn = document.getElementById('exportPlyBtn');

const viewerEl = document.getElementById('viewer');
const emptyState = document.getElementById('emptyState');
const viewerHint = document.getElementById('viewerHint');
const loadingOverlay = document.getElementById('loadingOverlay');
const loadingLabel = document.getElementById('loadingLabel');

// ---------------------------------------------------------------------
// App state
// ---------------------------------------------------------------------
const BASE_RADIUS = 5;
const MAX_PULL = BASE_RADIUS * 0.75;
const MARKER_RADIUS = BASE_RADIUS * 0.012;

const state = {
  file: null,
  colorCanvas: null,      // full-resolution color canvas used as texture
  depthInputCanvas: null, // small canvas fed to the AI model
  depthCanvas: null,      // grayscale depth-map canvas returned by the model
  viewMode: 'mesh',
  interactionMode: 'none', // 'none' | 'calib' | 'measure'
  calibPoints: [],
  calibMarkers: [],
  measurePoints: [],
  measureMarkers: [],
  scaleUnitLabel: 'eenheden',
};

let depthEstimator = null;

// ---------------------------------------------------------------------
// Three.js scene setup
// ---------------------------------------------------------------------
const scene = new THREE.Scene();
const group = new THREE.Group();
scene.add(group);

const camera = new THREE.PerspectiveCamera(75, 1, 0.01, 1000);
camera.position.set(0, 0, 0.01);

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
viewerEl.appendChild(renderer.domElement);

const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(0, 0, 0);
controls.minDistance = 0.05;
controls.maxDistance = BASE_RADIUS * 1.3;
controls.enablePan = false;
controls.rotateSpeed = -0.6; // natural "look around" feel from inside the model
controls.update();

const markerGroup = new THREE.Group();
group.add(markerGroup);

let mesh = null;
let points = null;

function resizeRenderer() {
  const w = viewerEl.clientWidth;
  const h = viewerEl.clientHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
new ResizeObserver(resizeRenderer).observe(viewerEl);
resizeRenderer();

function animate() {
  requestAnimationFrame(animate);
  controls.update();
  renderer.render(scene, camera);
}
animate();

// ---------------------------------------------------------------------
// File selection
// ---------------------------------------------------------------------
dropzone.addEventListener('click', () => fileInput.click());
dropzone.addEventListener('dragover', e => { e.preventDefault(); dropzone.classList.add('drag'); });
dropzone.addEventListener('dragleave', () => dropzone.classList.remove('drag'));
dropzone.addEventListener('drop', e => {
  e.preventDefault();
  dropzone.classList.remove('drag');
  const f = e.dataTransfer.files && e.dataTransfer.files[0];
  if (f) handleFile(f);
});
fileInput.addEventListener('change', () => {
  if (fileInput.files[0]) handleFile(fileInput.files[0]);
});

function isHeic(file) {
  const type = (file.type || '').toLowerCase();
  const name = (file.name || '').toLowerCase();
  return type === 'image/heic' || type === 'image/heif' ||
    name.endsWith('.heic') || name.endsWith('.heif');
}

function handleFile(file) {
  if (!file.type.startsWith('image/') && !isHeic(file)) {
    alert('Kies een afbeeldingsbestand (JPG/PNG/HEIC).');
    return;
  }
  state.file = file;
  fileNameEl.textContent = file.name;
  generateBtn.disabled = false;
}

// ---------------------------------------------------------------------
// HEIC/HEIF conversion (iPhone panorama's zijn standaard HEIC; geen browser
// behalve Safari kan dit native decoderen, dus we converteren client-side).
// ---------------------------------------------------------------------
let heic2anyPromise = null;
function getHeic2any() {
  if (!heic2anyPromise) {
    heic2anyPromise = import('https://cdn.jsdelivr.net/npm/heic2any/+esm').then(m => m.default || m);
  }
  return heic2anyPromise;
}

async function ensureBrowserCompatible(file) {
  if (!isHeic(file)) return file;
  showLoading('HEIC-foto converteren...');
  const heic2any = await getHeic2any();
  const result = await heic2any({ blob: file, toType: 'image/jpeg', quality: 0.92 });
  const blob = Array.isArray(result) ? result[0] : result;
  return new File([blob], file.name.replace(/\.hei[cf]$/i, '.jpg'), { type: 'image/jpeg' });
}

// ---------------------------------------------------------------------
// Image helpers
// ---------------------------------------------------------------------
function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = reject;
    img.src = url;
  });
}

function drawToCanvas(img, maxDim) {
  let w = img.naturalWidth || img.width;
  let h = img.naturalHeight || img.height;
  if (w > maxDim) {
    h = Math.round(h * (maxDim / w));
    w = maxDim;
  }
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0, w, h);
  return canvas;
}

function canvasToObjectURL(canvas, quality = 0.92) {
  return new Promise(resolve => {
    canvas.toBlob(blob => resolve(URL.createObjectURL(blob)), 'image/jpeg', quality);
  });
}

// ---------------------------------------------------------------------
// Progress / loading UI
// ---------------------------------------------------------------------
function setProgress(label, pct) {
  progressWrap.classList.add('show');
  progressText.textContent = label;
  progressPct.textContent = pct == null ? '' : Math.round(pct) + '%';
  progressFill.style.width = (pct == null ? 0 : pct) + '%';
}
function hideProgress() {
  progressWrap.classList.remove('show');
}
function showLoading(label) {
  loadingLabel.textContent = label;
  loadingOverlay.classList.add('show');
}
function hideLoading() {
  loadingOverlay.classList.remove('show');
}

// ---------------------------------------------------------------------
// Depth estimation (transformers.js, runs fully client-side)
// ---------------------------------------------------------------------
async function getDepthEstimator() {
  if (depthEstimator) return depthEstimator;
  const { pipeline, env } = await import('https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.7.5');
  env.allowLocalModels = false;

  setProgress('AI-model downloaden...', 0);
  const files = {};
  depthEstimator = await pipeline('depth-estimation', 'onnx-community/depth-anything-v2-small', {
    progress_callback: (p) => {
      if (p.status === 'progress') {
        files[p.file] = p.progress || 0;
        const values = Object.values(files);
        const avg = values.reduce((a, b) => a + b, 0) / values.length;
        setProgress('AI-model downloaden...', avg);
      } else if (p.status === 'ready') {
        setProgress('AI-model geladen', 100);
      }
    },
  });
  return depthEstimator;
}

async function estimateDepth(colorCanvas) {
  const smallCanvas = drawToCanvas(colorCanvas, 1024);
  const url = await canvasToObjectURL(smallCanvas);
  try {
    const estimator = await getDepthEstimator();
    setProgress('Diepte berekenen...', null);
    const output = await estimator(url);
    return output.depth.toCanvas();
  } finally {
    URL.revokeObjectURL(url);
  }
}

// ---------------------------------------------------------------------
// Geometry construction
// ---------------------------------------------------------------------
function sampleDepthGrid(depthCanvas, gridW, gridH) {
  const off = document.createElement('canvas');
  off.width = gridW;
  off.height = gridH;
  const ctx = off.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(depthCanvas, 0, 0, gridW, gridH);
  const data = ctx.getImageData(0, 0, gridW, gridH).data;
  const grid = new Float32Array(gridW * gridH);
  for (let i = 0; i < gridW * gridH; i++) {
    grid[i] = data[i * 4] / 255; // red channel, 0..1, higher = closer
  }
  return grid;
}

function buildEquirectGeometry(widthSegments, heightSegments, depthGrid, strength) {
  const gridW = widthSegments + 1;
  const gridH = heightSegments + 1;
  const positions = new Float32Array(gridW * gridH * 3);
  const uvs = new Float32Array(gridW * gridH * 2);

  for (let y = 0; y < gridH; y++) {
    const v = y / heightSegments;      // 0 (top) .. 1 (bottom)
    const phi = v * Math.PI;           // colatitude, 0 = up
    const sinPhi = Math.sin(phi);
    const cosPhi = Math.cos(phi);
    for (let x = 0; x < gridW; x++) {
      const u = x / widthSegments;     // 0 .. 1 around
      const theta = u * Math.PI * 2;
      const closeness = depthGrid[y * gridW + x];
      const radius = BASE_RADIUS - closeness * strength * MAX_PULL;

      const idx = (y * gridW + x);
      positions[idx * 3 + 0] = radius * sinPhi * Math.cos(theta);
      positions[idx * 3 + 1] = radius * cosPhi;
      positions[idx * 3 + 2] = radius * sinPhi * Math.sin(theta);
      uvs[idx * 2 + 0] = u;
      uvs[idx * 2 + 1] = 1 - v;
    }
  }

  const indexCount = widthSegments * heightSegments * 6;
  const indices = new Uint32Array(indexCount);
  let p = 0;
  for (let y = 0; y < heightSegments; y++) {
    for (let x = 0; x < widthSegments; x++) {
      const a = y * gridW + x;
      const b = a + gridW;
      indices[p++] = a; indices[p++] = b; indices[p++] = a + 1;
      indices[p++] = b; indices[p++] = b + 1; indices[p++] = a + 1;
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  geometry.computeVertexNormals();
  return geometry;
}

function sampleColorGrid(colorCanvas, gridW, gridH) {
  const off = document.createElement('canvas');
  off.width = gridW;
  off.height = gridH;
  const ctx = off.getContext('2d');
  ctx.drawImage(colorCanvas, 0, 0, gridW, gridH);
  return ctx.getImageData(0, 0, gridW, gridH).data;
}

function addVertexColors(geometry, colorCanvas, widthSegments, heightSegments) {
  const gridW = widthSegments + 1;
  const gridH = heightSegments + 1;
  const rgba = sampleColorGrid(colorCanvas, gridW, gridH);
  const colors = new Float32Array(gridW * gridH * 3);
  for (let i = 0; i < gridW * gridH; i++) {
    colors[i * 3 + 0] = rgba[i * 4 + 0] / 255;
    colors[i * 3 + 1] = rgba[i * 4 + 1] / 255;
    colors[i * 3 + 2] = rgba[i * 4 + 2] / 255;
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
}

// ---------------------------------------------------------------------
// Rebuild mesh / points from current sliders
// ---------------------------------------------------------------------
let rebuildTimer = null;
function scheduleRebuild() {
  clearTimeout(rebuildTimer);
  rebuildTimer = setTimeout(rebuildModel, 60);
}

function rebuildModel() {
  if (!state.depthCanvas || !state.colorCanvas) return;

  const widthSegments = parseInt(resolutionInput.value, 10);
  const heightSegments = Math.max(2, Math.round(widthSegments / 2));
  const strength = parseInt(depthStrengthInput.value, 10) / 100;

  const gridW = widthSegments + 1;
  const gridH = heightSegments + 1;
  const depthGrid = sampleDepthGrid(state.depthCanvas, gridW, gridH);
  const geometry = buildEquirectGeometry(widthSegments, heightSegments, depthGrid, strength);

  // ---- textured mesh ----
  if (mesh) {
    mesh.geometry.dispose();
    mesh.geometry = geometry;
  } else {
    const texture = new THREE.CanvasTexture(state.colorCanvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.minFilter = THREE.LinearFilter;
    texture.needsUpdate = true;
    const material = new THREE.MeshBasicMaterial({ map: texture, side: THREE.DoubleSide });
    mesh = new THREE.Mesh(geometry, material);
    group.add(mesh);
  }

  // ---- point cloud (own geometry copy w/ vertex colors) ----
  const pointsGeometry = geometry.clone();
  addVertexColors(pointsGeometry, state.colorCanvas, widthSegments, heightSegments);
  if (points) {
    points.geometry.dispose();
    points.geometry = pointsGeometry;
    points.material.size = parseFloat(pointSizeInput.value) * 0.01;
  } else {
    const material = new THREE.PointsMaterial({
      size: parseFloat(pointSizeInput.value) * 0.01,
      vertexColors: true,
    });
    points = new THREE.Points(pointsGeometry, material);
    group.add(points);
  }

  applyViewMode();
}

function applyViewMode() {
  if (!mesh || !points) return;
  mesh.visible = state.viewMode === 'mesh';
  points.visible = state.viewMode === 'points';
}

viewModeSeg.addEventListener('click', e => {
  const btn = e.target.closest('button[data-mode]');
  if (!btn) return;
  [...viewModeSeg.children].forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  state.viewMode = btn.dataset.mode;
  applyViewMode();
});

depthStrengthInput.addEventListener('input', () => {
  depthStrengthVal.textContent = depthStrengthInput.value + '%';
  scheduleRebuild();
});
resolutionInput.addEventListener('input', () => {
  resolutionVal.textContent = resolutionInput.value;
  scheduleRebuild();
});
pointSizeInput.addEventListener('input', () => {
  pointSizeVal.textContent = parseFloat(pointSizeInput.value).toFixed(1);
  if (points) points.material.size = parseFloat(pointSizeInput.value) * 0.01;
});

// ---------------------------------------------------------------------
// Generate button
// ---------------------------------------------------------------------
generateBtn.addEventListener('click', async () => {
  if (!state.file) return;
  generateBtn.disabled = true;
  showLoading('Foto laden...');
  try {
    const workingFile = await ensureBrowserCompatible(state.file);
    const img = await loadImage(workingFile);
    state.colorCanvas = drawToCanvas(img, 4096);

    showLoading('Diepte-AI wordt voorbereid...');
    state.depthCanvas = await estimateDepth(state.colorCanvas);

    showLoading('3D model bouwen...');
    hideProgress();
    rebuildModel();

    emptyState.classList.add('hidden');
    viewerHint.classList.remove('hidden');
    postPanel.classList.remove('hidden');
    calibPanel.classList.remove('hidden');
    measurePanel.classList.remove('hidden');
    exportPanel.classList.remove('hidden');
  } catch (err) {
    console.error(err);
    alert('Er ging iets mis bij het genereren van het 3D-model: ' + err.message);
  } finally {
    hideLoading();
    hideProgress();
    generateBtn.disabled = false;
  }
});

// ---------------------------------------------------------------------
// Click-to-pick (calibration & measuring)
// ---------------------------------------------------------------------
const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();

function addMarker(worldPoint, color) {
  const geo = new THREE.SphereGeometry(MARKER_RADIUS, 12, 12);
  const mat = new THREE.MeshBasicMaterial({ color, depthTest: false });
  const marker = new THREE.Mesh(geo, mat);
  marker.position.copy(worldPoint);
  marker.renderOrder = 999;
  markerGroup.add(marker);
  return marker;
}

function clearMarkers(list) {
  for (const m of list) {
    markerGroup.remove(m);
    m.geometry.dispose();
    m.material.dispose();
  }
  list.length = 0;
}

renderer.domElement.addEventListener('click', (e) => {
  if (state.interactionMode === 'none' || !mesh) return;
  const rect = renderer.domElement.getBoundingClientRect();
  pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
  pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(pointer, camera);
  const hits = raycaster.intersectObject(mesh, false);
  if (hits.length === 0) return;
  const worldPoint = hits[0].point.clone();

  if (state.interactionMode === 'calib') {
    if (state.calibPoints.length >= 2) return;
    state.calibPoints.push(worldPoint);
    state.calibMarkers.push(addMarker(worldPoint, 0x4fc3f7));
    if (state.calibPoints.length === 2) {
      applyCalibBtn.disabled = false;
      calibResult.textContent = 'Twee punten gekozen. Vul de echte afstand in en klik "Toepassen".';
      setInteractionMode('none');
    }
  } else if (state.interactionMode === 'measure') {
    if (state.measurePoints.length >= 2) return;
    state.measurePoints.push(worldPoint);
    state.measureMarkers.push(addMarker(worldPoint, 0xffca28));
    if (state.measurePoints.length === 2) {
      const dist = state.measurePoints[0].distanceTo(state.measurePoints[1]);
      measureResult.textContent = `Afstand: ${dist.toFixed(2)} ${state.scaleUnitLabel}`;
      setInteractionMode('none');
    }
  }
});

function setInteractionMode(mode) {
  state.interactionMode = mode;
  calibModeBtn.classList.toggle('active', mode === 'calib');
  measureModeBtn.classList.toggle('active', mode === 'measure');
  renderer.domElement.style.cursor = mode === 'none' ? 'grab' : 'crosshair';
  calibModeBtn.textContent = mode === 'calib' ? '● Klik twee punten op het model...' : '📏 Kalibratiepunten kiezen';
  measureModeBtn.textContent = mode === 'measure' ? '● Klik twee punten op het model...' : '📐 Meetpunten kiezen';
}

calibModeBtn.addEventListener('click', () => {
  clearMarkers(state.calibMarkers);
  state.calibPoints = [];
  applyCalibBtn.disabled = true;
  calibResult.textContent = '';
  setInteractionMode(state.interactionMode === 'calib' ? 'none' : 'calib');
});

measureModeBtn.addEventListener('click', () => {
  clearMarkers(state.measureMarkers);
  state.measurePoints = [];
  measureResult.textContent = '';
  setInteractionMode(state.interactionMode === 'measure' ? 'none' : 'measure');
});

applyCalibBtn.addEventListener('click', () => {
  const realValue = parseFloat(calibDistance.value);
  if (!realValue || realValue <= 0 || state.calibPoints.length < 2) return;
  const realMeters = realValue * parseFloat(calibUnit.value);

  // Convert the two world-space picks to mesh-local (unscaled) coordinates
  // so repeated calibrations compute an absolute scale rather than compounding.
  const local1 = mesh.worldToLocal(state.calibPoints[0].clone());
  const local2 = mesh.worldToLocal(state.calibPoints[1].clone());
  const localDist = local1.distanceTo(local2);
  if (localDist < 1e-6) return;

  const newScale = realMeters / localDist;
  group.scale.setScalar(newScale);
  controls.maxDistance = BASE_RADIUS * newScale * 1.3;
  controls.minDistance = 0.02 * newScale;

  state.scaleUnitLabel = 'm';
  calibResult.textContent = `Gekalibreerd: model staat nu op ware grootte (1 scene-eenheid ≈ ${(newScale).toFixed(3)} m).`;
  clearMarkers(state.calibMarkers);
  state.calibPoints = [];
  applyCalibBtn.disabled = true;
});

// ---------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------
function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

exportGlbBtn.addEventListener('click', () => {
  if (!mesh) return;
  const exporter = new GLTFExporter();
  exporter.parse(
    mesh,
    (result) => downloadBlob(new Blob([result], { type: 'model/gltf-binary' }), 'panorama-3d-model.glb'),
    (err) => { console.error(err); alert('Export mislukt: ' + err.message); },
    { binary: true }
  );
});

exportPlyBtn.addEventListener('click', () => {
  if (!points) return;
  const exporter = new PLYExporter();
  exporter.parse(
    points,
    (result) => downloadBlob(new Blob([result], { type: 'text/plain' }), 'panorama-3d-pointcloud.ply'),
    { binary: false, excludeNormals: true }
  );
});
