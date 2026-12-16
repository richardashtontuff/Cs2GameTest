import * as THREE from 'three';
import CustomShaderMaterial from 'three-custom-shader-material/vanilla';
import { waterSharedUniforms } from './WaterShader';

/**
 * Vegetation atlas + alpha-card system.
 *
 * The undergrowth was previously flat-coloured planes, which read as coloured paper at any
 * distance. This module draws real fern / grass / bush sprites into an atlas on a canvas,
 * then builds cross-card clusters that billboard toward the camera. It costs one texture
 * and one material for the whole camp.
 *
 * The sprites are generated (not authored art) so there is no binary asset to ship, but the
 * drawing routine deliberately mimics the silhouette of a woodland fern: a central rachis
 * with paired pinnae that shorten toward the tip, plus scattered grass tufts and broad
 * leaves for variety.
 *
 * Two atlases live here:
 * - the **ground atlas** (8 cells): ferns, green + dry grass, broadleaf, bush, dead fern,
 *   leaf litter — used by the instanced vegetation field;
 * - the **needle atlas** (4 cells): painted conifer branches with needle fascicles — used
 *   by the tree archetypes in `Forest.ts`.
 */

let atlasCache: THREE.Texture | null = null;
let materialCache: THREE.MeshStandardMaterial | null = null;
let vegetationPlayerUniform: { value: THREE.Vector3 } | null = null;
let vegetationInteractionUniform: { value: number } | null = null;
let needleAtlasCache: THREE.Texture | null = null;
let needleMaterialCache: THREE.MeshStandardMaterial | null = null;

const ATLAS_CELL = 256;
const ATLAS_COLS = 4;
const ATLAS_ROWS = 2;

/** Atlas cell indices (row-major, canvas top-left origin). */
export const VEG_CELL = {
  FERN: 0,
  FERN_ALT: 1,
  GRASS: 2,
  DRY_GRASS: 3,
  BROADLEAF: 4,
  BUSH: 5,
  DEAD_FERN: 6,
  LITTER: 7,
} as const;

/* ------------------------------------------------------------------ */
/* Ground-atlas painting                                               */
/* ------------------------------------------------------------------ */

/** Draws one fern frond into a canvas cell, pointing "up" from the base at (cx, by). */
function drawFern(ctx: CanvasRenderingContext2D, cx: number, by: number, h: number, hue: number) {
  const steps = 26;
  const sway = (Math.random() - 0.5) * 0.14;
  const dark = `hsl(${hue}, 34%, 16%)`;
  const mid = `hsl(${hue + 4}, 38%, 24%)`;
  const lite = `hsl(${hue + 8}, 42%, 33%)`;

  for (let i = 0; i < steps; i++) {
    const t = i / steps;
    const y = by - t * h;
    const x = cx + Math.sin(t * 1.5) * h * sway;
    // Pinnae shrink toward the tip
    const len = h * 0.30 * (1 - t * 0.82) * (0.85 + Math.random() * 0.3);
    for (const dir of [-1, 1]) {
      const ang = dir * (0.55 + t * 0.25);
      const ex = x + Math.sin(ang) * len * dir;
      const ey = y - Math.cos(ang) * len * 0.5;
      ctx.strokeStyle = t < 0.5 ? mid : lite;
      ctx.lineWidth = Math.max(0.8, (1 - t) * 3.2);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.quadraticCurveTo((x + ex) / 2, (y + ey) / 2 - len * 0.12, ex, ey);
      ctx.stroke();
    }
  }

  // Rachis
  ctx.strokeStyle = dark;
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  ctx.moveTo(cx, by);
  for (let i = 0; i <= 12; i++) {
    const t = i / 12;
    ctx.lineTo(cx + Math.sin(t * 1.5) * h * sway, by - t * h);
  }
  ctx.stroke();
}

/** Broad-leaf clump (like a low woodland weed cluster). */
function drawLeafClump(ctx: CanvasRenderingContext2D, cx: number, by: number, h: number) {
  const leaves = 14;
  for (let i = 0; i < leaves; i++) {
    const a = (i / leaves) * Math.PI * 2;
    const spread = h * (0.34 + Math.random() * 0.18);
    const ex = cx + Math.cos(a) * spread;
    const ey = by - Math.abs(Math.sin(a)) * h * 0.55 - h * 0.1;
    const g = ctx.createLinearGradient(cx, by, ex, ey);
    g.addColorStop(0, `hsl(${96 + Math.random() * 20}, 40%, 18%)`);
    g.addColorStop(1, `hsl(${100 + Math.random() * 22}, 46%, 34%)`);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(cx, by);
    ctx.quadraticCurveTo((cx + ex) / 2, ey - h * 0.1, ex, ey);
    ctx.quadraticCurveTo((cx + ex) / 2, ey + h * 0.05, cx, by);
    ctx.fill();
  }
}

/** Grass tuft: thin blades fanning from a point. */
function drawGrassTuft(
  ctx: CanvasRenderingContext2D,
  cx: number,
  by: number,
  h: number,
  hueBase: number,
  satBase: number,
  lightBase: number
) {
  const blades = 34;
  for (let i = 0; i < blades; i++) {
    const spread = (Math.random() - 0.5) * h * 0.7;
    const height = h * (0.45 + Math.random() * 0.55);
    const lean = spread * 0.5;
    ctx.strokeStyle = `hsl(${hueBase + Math.random() * 28}, ${satBase + Math.random() * 18}%, ${lightBase + Math.random() * 18}%)`;
    ctx.lineWidth = 1 + Math.random() * 1.8;
    ctx.beginPath();
    ctx.moveTo(cx, by);
    ctx.quadraticCurveTo(cx + lean * 0.4, by - height * 0.6, cx + lean, by - height);
    ctx.stroke();
  }
}

/** Dense leafy bush: many overlapping leaf ellipses in layered greens. */
function drawBush(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number) {
  for (let layer = 0; layer < 3; layer++) {
    const count = 46 - layer * 10;
    const rad = r * (1 - layer * 0.22);
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const d = Math.sqrt(Math.random()) * rad;
      const x = cx + Math.cos(a) * d;
      const y = cy + Math.sin(a) * d * 0.72;
      const lr = r * (0.16 + Math.random() * 0.14);
      const hue = 88 + Math.random() * 30;
      const light = 15 + layer * 6 + Math.random() * 10;
      ctx.fillStyle = `hsl(${hue}, ${34 + Math.random() * 14}%, ${light}%)`;
      ctx.beginPath();
      ctx.ellipse(x, y, lr, lr * 0.62, a, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

/** Dead / brown fern: same structure, autumn palette. */
function drawDeadFern(ctx: CanvasRenderingContext2D, cx: number, by: number, h: number) {
  const steps = 22;
  for (let i = 0; i < steps; i++) {
    const t = i / steps;
    const y = by - t * h;
    const x = cx + Math.sin(t * 1.3) * h * 0.06;
    const len = h * 0.26 * (1 - t * 0.8) * (0.8 + Math.random() * 0.4);
    for (const dir of [-1, 1]) {
      const ex = x + dir * len;
      const ey = y - len * 0.28;
      ctx.strokeStyle = `hsl(${28 + Math.random() * 18}, ${30 + Math.random() * 20}%, ${18 + Math.random() * 14}%)`;
      ctx.lineWidth = Math.max(0.7, (1 - t) * 2.6);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.quadraticCurveTo((x + ex) / 2, (y + ey) / 2 - len * 0.1, ex, ey);
      ctx.stroke();
    }
  }
}

/** Leaf litter: scattered leaf shapes + twigs on transparent ground. */
function drawLitter(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number) {
  for (let i = 0; i < 90; i++) {
    const a = Math.random() * Math.PI * 2;
    const d = Math.sqrt(Math.random()) * r;
    const x = cx + Math.cos(a) * d;
    const y = cy + Math.sin(a) * d;
    const lr = 5 + Math.random() * 11;
    const hue = 22 + Math.random() * 26;
    ctx.fillStyle = `hsla(${hue}, ${32 + Math.random() * 22}%, ${16 + Math.random() * 16}%, 0.92)`;
    ctx.beginPath();
    ctx.ellipse(x, y, lr, lr * 0.55, Math.random() * Math.PI, 0, Math.PI * 2);
    ctx.fill();
  }
  // A few twigs
  ctx.strokeStyle = 'rgba(46,32,18,0.9)';
  for (let i = 0; i < 8; i++) {
    const x = cx + (Math.random() - 0.5) * r * 1.6;
    const y = cy + (Math.random() - 0.5) * r * 1.6;
    const a = Math.random() * Math.PI;
    const l = 18 + Math.random() * 30;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l);
    ctx.stroke();
  }
}

/** Builds (once) the RGBA vegetation atlas. */
export function getVegetationAtlas(): THREE.Texture {
  if (atlasCache) return atlasCache;

  const c = document.createElement('canvas');
  c.width = ATLAS_CELL * ATLAS_COLS;
  c.height = ATLAS_CELL * ATLAS_ROWS;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, c.width, c.height);

  const cellXY = (cell: number) => ({ x: (cell % ATLAS_COLS) * ATLAS_CELL, y: Math.floor(cell / ATLAS_COLS) * ATLAS_CELL });

  const paint = (cell: number, fn: (ox: number, oy: number) => void) => {
    const { x, y } = cellXY(cell);
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, ATLAS_CELL, ATLAS_CELL);
    ctx.clip();
    fn(x, y);
    ctx.restore();
  };

  paint(VEG_CELL.FERN, (x, y) => drawFern(ctx, x + ATLAS_CELL * 0.5, y + ATLAS_CELL * 0.98, ATLAS_CELL * 0.9, 92));
  paint(VEG_CELL.FERN_ALT, (x, y) => drawFern(ctx, x + ATLAS_CELL * 0.5, y + ATLAS_CELL * 0.98, ATLAS_CELL * 0.82, 104));
  paint(VEG_CELL.GRASS, (x, y) => drawGrassTuft(ctx, x + ATLAS_CELL * 0.5, y + ATLAS_CELL * 0.98, ATLAS_CELL * 0.92, 84, 38, 20));
  paint(VEG_CELL.DRY_GRASS, (x, y) => drawGrassTuft(ctx, x + ATLAS_CELL * 0.5, y + ATLAS_CELL * 0.98, ATLAS_CELL * 0.85, 38, 42, 24));
  paint(VEG_CELL.BROADLEAF, (x, y) => drawLeafClump(ctx, x + ATLAS_CELL * 0.5, y + ATLAS_CELL * 0.97, ATLAS_CELL * 0.85));
  paint(VEG_CELL.BUSH, (x, y) => drawBush(ctx, x + ATLAS_CELL * 0.5, y + ATLAS_CELL * 0.62, ATLAS_CELL * 0.42));
  paint(VEG_CELL.DEAD_FERN, (x, y) => drawDeadFern(ctx, x + ATLAS_CELL * 0.5, y + ATLAS_CELL * 0.98, ATLAS_CELL * 0.8));
  paint(VEG_CELL.LITTER, (x, y) => drawLitter(ctx, x + ATLAS_CELL * 0.5, y + ATLAS_CELL * 0.5, ATLAS_CELL * 0.46));

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  atlasCache = tex;
  return tex;
}

/**
 * Shared vegetation material.
 *
 * `alphaTest` rather than `transparent: true` — cutout foliage should write depth, and
 * alpha-tested cards avoid the sorting artefacts that plague transparent foliage.
 */
const WIND_VERT_SHADER = /* glsl */ `
uniform float uWaterTime;
uniform float uWindStrength;
uniform vec3 uPlayerPosition;
uniform float uInteractionStrength;
void main() {
  #ifdef USE_INSTANCING
    vec4 wp = modelMatrix * instanceMatrix * vec4(csm_Position, 1.0);
  #else
    vec4 wp = modelMatrix * vec4(csm_Position, 1.0);
  #endif
  float heightWeight = clamp(csm_Position.y, 0.0, 1.5);
  float gust = sin(uWaterTime * 1.65 + wp.x * 0.42 + wp.z * 0.37)
             + 0.45 * cos(uWaterTime * 2.9 + wp.z * 0.85);
  float playerDistance = distance(wp.xz, uPlayerPosition.xz);
  float proximity = (1.0 - smoothstep(0.35, 1.45, playerDistance)) * uInteractionStrength;
  float rustle = sin(uWaterTime * 11.0 + wp.x * 5.1 + wp.z * 4.3);
  csm_Position.x += gust * uWindStrength * heightWeight + rustle * proximity * heightWeight;
  csm_Position.z += gust * (uWindStrength * 0.6) * heightWeight + cos(uWaterTime * 9.0 + wp.z * 5.7) * proximity * heightWeight * 0.65;
}
`;

function ensureVegetationInteractionUniforms(): void {
  vegetationPlayerUniform ??= { value: new THREE.Vector3(1e6, 0, 1e6) };
  vegetationInteractionUniform ??= { value: 0.12 };
}

export function getVegetationMaterial(): THREE.MeshStandardMaterial {
  if (materialCache) return materialCache;
  ensureVegetationInteractionUniforms();
  materialCache = new CustomShaderMaterial({
    baseMaterial: THREE.MeshStandardMaterial,
    map: getVegetationAtlas(),
    transparent: false,
    alphaTest: 0.42,
    side: THREE.DoubleSide,
    roughness: 0.92,
    metalness: 0,
    color: 0xffffff,
    vertexShader: WIND_VERT_SHADER,
    uniforms: {
      uWaterTime: waterSharedUniforms.uWaterTime,
      uWindStrength: { value: 0.032 },
      uPlayerPosition: vegetationPlayerUniform!,
      uInteractionStrength: vegetationInteractionUniform!,
    },
    cacheKey: () => 'veg-wind-csm-v2-player-rustle',
  }) as unknown as THREE.MeshStandardMaterial;
  return materialCache;
}

/** Move the subtle near-player rustle center with the player, not the follow camera. */
export function setVegetationInteractionCenter(position: THREE.Vector3): void {
  vegetationPlayerUniform?.value.copy(position);
}

/* ------------------------------------------------------------------ */
/* Needle atlas (conifer branches for the tree archetypes)             */
/* ------------------------------------------------------------------ */

const NEEDLE_CELL = 256;
const NEEDLE_COLS = 2;
const NEEDLE_ROWS = 2;

/**
 * Paints one conifer branch sprite: a twig with needle fascicles radiating from it.
 *
 * Pine needles grow in bundles (fascicles) of 2–5 from a point along the twig; spruce
 * needles are single and radiate in all directions. Both read as a dense, textured mass
 * at gameplay distance — far better than a flat green cone — while costing two triangles.
 */
function drawNeedleBranch(
  ctx: CanvasRenderingContext2D,
  cx: number,
  by: number,
  h: number,
  kind: 'pine' | 'spruce',
  hue: number
) {
  // Twig: slight S-curve from base to tip
  const tipX = cx + h * 0.06;
  const tipY = by - h;
  ctx.strokeStyle = '#3a2a18';
  ctx.lineWidth = 3.2;
  ctx.beginPath();
  ctx.moveTo(cx, by);
  ctx.quadraticCurveTo(cx - h * 0.05, by - h * 0.55, tipX, tipY);
  ctx.stroke();

  const fascicles = kind === 'pine' ? 16 : 22;
  for (let i = 0; i < fascicles; i++) {
    const t = i / (fascicles - 1);
    const y = by - t * h;
    const x = cx + Math.sin(t * 1.2) * h * 0.03 - t * h * 0.02;
    const spread = h * (kind === 'pine' ? 0.30 : 0.20) * (1 - t * 0.55);
    const needles = kind === 'pine' ? 5 : 4;
    for (let n = 0; n < needles; n++) {
      const side = n % 2 === 0 ? 1 : -1;
      const ang = side * (0.35 + Math.random() * 0.75);
      const len = spread * (0.6 + Math.random() * 0.7);
      const ex = x + Math.sin(ang) * len * side;
      const ey = y - Math.cos(ang) * len * 0.55 - len * 0.18;
      const light = 14 + t * 10 + Math.random() * 12;
      ctx.strokeStyle = `hsl(${hue + Math.random() * 14}, ${30 + Math.random() * 16}%, ${light}%)`;
      ctx.lineWidth = 1.1 + Math.random() * 1.1;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.quadraticCurveTo((x + ex) / 2, (y + ey) / 2 - len * 0.08, ex, ey);
      ctx.stroke();
    }
  }
}

/** Builds (once) the conifer needle atlas: 2 pine + 2 spruce branch sprites. */
export function getNeedleAtlas(): THREE.Texture {
  if (needleAtlasCache) return needleAtlasCache;

  const c = document.createElement('canvas');
  c.width = NEEDLE_CELL * NEEDLE_COLS;
  c.height = NEEDLE_CELL * NEEDLE_ROWS;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, c.width, c.height);

  const paint = (cell: number, fn: (ox: number, oy: number) => void) => {
    const x = (cell % NEEDLE_COLS) * NEEDLE_CELL;
    const y = Math.floor(cell / NEEDLE_COLS) * NEEDLE_CELL;
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, NEEDLE_CELL, NEEDLE_CELL);
    ctx.clip();
    fn(x, y);
    ctx.restore();
  };

  paint(0, (x, y) => drawNeedleBranch(ctx, x + NEEDLE_CELL * 0.5, y + NEEDLE_CELL * 0.98, NEEDLE_CELL * 0.92, 'pine', 96));
  paint(1, (x, y) => drawNeedleBranch(ctx, x + NEEDLE_CELL * 0.5, y + NEEDLE_CELL * 0.98, NEEDLE_CELL * 0.88, 'pine', 84));
  paint(2, (x, y) => drawNeedleBranch(ctx, x + NEEDLE_CELL * 0.5, y + NEEDLE_CELL * 0.98, NEEDLE_CELL * 0.9, 'spruce', 102));
  paint(3, (x, y) => drawNeedleBranch(ctx, x + NEEDLE_CELL * 0.5, y + NEEDLE_CELL * 0.98, NEEDLE_CELL * 0.85, 'spruce', 90));

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  needleAtlasCache = tex;
  return tex;
}

/** Shared needle-card material for tree crowns with subtle wind sway. */
export function getNeedleMaterial(): THREE.MeshStandardMaterial {
  if (needleMaterialCache) return needleMaterialCache;
  ensureVegetationInteractionUniforms();
  needleMaterialCache = new CustomShaderMaterial({
    baseMaterial: THREE.MeshStandardMaterial,
    map: getNeedleAtlas(),
    transparent: false,
    alphaTest: 0.4,
    side: THREE.DoubleSide,
    roughness: 0.95,
    metalness: 0,
    color: 0xffffff,
    vertexShader: WIND_VERT_SHADER,
    uniforms: {
      uWaterTime: waterSharedUniforms.uWaterTime,
      uWindStrength: { value: 0.008 },
      uPlayerPosition: vegetationPlayerUniform!,
      uInteractionStrength: vegetationInteractionUniform!,
    },
    cacheKey: () => 'needle-wind-csm-v2-player-rustle',
  }) as unknown as THREE.MeshStandardMaterial;
  return needleMaterialCache;
}

/* ------------------------------------------------------------------ */
/* UV helpers                                                          */
/* ------------------------------------------------------------------ */

/** Remaps a plane's UVs into one atlas cell (canvas rows are top-down, UV origin bottom-left). */
export function remapUVs(geo: THREE.BufferGeometry, cell: number, cols: number, rows: number) {
  const uv = geo.attributes.uv as THREE.BufferAttribute;
  const cx = cell % cols;
  const cy = Math.floor(cell / cols);
  for (let v = 0; v < uv.count; v++) {
    const u = uv.getX(v) / cols + cx / cols;
    const vv = 1 - (1 - uv.getY(v)) / rows - cy / rows;
    uv.setXY(v, u, vv);
  }
  uv.needsUpdate = true;
  return geo;
}

/* ------------------------------------------------------------------ */
/* Clump builder (near-field detail)                                   */
/* ------------------------------------------------------------------ */

/**
 * A vegetation cluster made of 2–3 intersecting cutout cards.
 *
 * Each card uses a different atlas cell so the cluster does not read as an obvious repeat,
 * and the whole cluster is randomly rotated. Returns a group whose cards share one material.
 */
export function createFoliageClump(opts: {
  size: number;
  rng: () => number;
  cards?: number;
}): THREE.Group {
  const { size, rng } = opts;
  const g = new THREE.Group();
  g.name = 'foliage-clump';
  const cards = opts.cards ?? (rng() > 0.6 ? 3 : 2);
  const mat = getVegetationMaterial();

  for (let i = 0; i < cards; i++) {
    const geo = new THREE.PlaneGeometry(size, size * 0.85);
    // Pick one of the eight atlas cells (skip litter — it is a flat decal, not a card)
    const cell = (rng() * 7) | 0;
    remapUVs(geo, cell, ATLAS_COLS, ATLAS_ROWS);

    const card = new THREE.Mesh(geo, mat);
    card.name = 'foliage-card';
    card.userData.kind = 'flora';
    card.position.y = size * 0.36;
    card.rotation.y = (i / cards) * Math.PI + rng() * 0.5;
    card.rotation.z = (rng() - 0.5) * 0.12;
    card.castShadow = false;
    card.receiveShadow = true;
    g.add(card);
  }

  // Occasional small ground rosette to hide the card bases
  if (rng() > 0.5) {
    const rosette = new THREE.Mesh(new THREE.PlaneGeometry(size * 0.9, size * 0.9), mat);
    rosette.name = 'foliage-litter-rosette';
    rosette.userData.kind = 'flora';
    remapUVs(rosette.geometry, VEG_CELL.LITTER, ATLAS_COLS, ATLAS_ROWS);
    rosette.rotation.x = -Math.PI / 2;
    rosette.position.y = 0.03;
    g.add(rosette);
  }

  return g;
}

/* ------------------------------------------------------------------ */
/* Instanced vegetation field                                          */
/* ------------------------------------------------------------------ */

export interface FieldInstance {
  x: number;
  z: number;
  /** World-space size of the card cluster. */
  size: number;
  rot: number;
  /** Tint multiplier (0.8–1.15) for per-instance colour variation. */
  tint?: number;
}

const _m4 = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();

/**
 * Builds an instanced vegetation field: one `InstancedMesh` per atlas cell, so thousands
 * of plants cost a handful of draw calls.
 *
 * Cards are crossed pairs (two planes at 90°) so the cluster reads from any angle.
 * `flat: true` builds single ground-hugging planes instead (leaf litter).
 */
export function createVegetationField(opts: {
  instances: FieldInstance[];
  cell: number;
  flat?: boolean;
  castShadow?: boolean;
}): THREE.InstancedMesh | null {
  const { instances, cell } = opts;
  if (instances.length === 0) return null;

  const mat = getVegetationMaterial();

  // Geometry: crossed pair, or a single flat plane for litter
  let geo: THREE.BufferGeometry;
  if (opts.flat) {
    geo = new THREE.PlaneGeometry(1, 1);
    geo.rotateX(-Math.PI / 2);
    geo.translate(0, 0.02, 0);
  } else {
    const a = new THREE.PlaneGeometry(1, 0.85);
    a.translate(0, 0.36, 0);
    const b = a.clone();
    b.rotateY(Math.PI / 2);
    // Merge the two crossed planes manually (avoid an addons import for one call)
    const merged = mergeGeometries([a, b]);
    geo = merged ?? a;
  }
  remapUVs(geo, cell, ATLAS_COLS, ATLAS_ROWS);

  const mesh = new THREE.InstancedMesh(geo, mat, instances.length);
  mesh.name = 'vegetation-field';
  mesh.userData.kind = 'flora';
  mesh.castShadow = opts.castShadow ?? false;
  mesh.receiveShadow = true;

  for (let i = 0; i < instances.length; i++) {
    const inst = instances[i];
    _e.set(0, inst.rot, 0);
    _q.setFromEuler(_e);
    _v.set(inst.x, 0, inst.z);
    _s.set(inst.size, inst.size, inst.size);
    _m4.compose(_v, _q, _s);
    mesh.setMatrixAt(i, _m4);
    const tint = inst.tint ?? 1;
    _c.setRGB(tint, tint, tint);
    mesh.setColorAt(i, _c);
  }
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  mesh.computeBoundingSphere();
  return mesh;
}

/** Minimal geometry merge (position/normal/uv/index) — avoids an addons dependency. */
export function mergeGeometries(geos: THREE.BufferGeometry[]): THREE.BufferGeometry | null {
  let totalVerts = 0;
  let totalIdx = 0;
  for (const g of geos) {
    totalVerts += g.attributes.position.count;
    totalIdx += g.index ? g.index.count : g.attributes.position.count;
  }
  const pos = new Float32Array(totalVerts * 3);
  const nor = new Float32Array(totalVerts * 3);
  const uv = new Float32Array(totalVerts * 2);
  const idx = new Uint32Array(totalIdx);
  let vOff = 0;
  let iOff = 0;
  for (const g of geos) {
    const p = g.attributes.position as THREE.BufferAttribute;
    const n = g.attributes.normal as THREE.BufferAttribute;
    const u = g.attributes.uv as THREE.BufferAttribute;
    pos.set(p.array as Float32Array, vOff * 3);
    if (n) nor.set(n.array as Float32Array, vOff * 3);
    if (u) uv.set(u.array as Float32Array, vOff * 2);
    const gi = g.index;
    if (gi) {
      const arr = gi.array as Uint32Array | Uint16Array;
      for (let i = 0; i < arr.length; i++) idx[iOff + i] = arr[i] + vOff;
      iOff += arr.length;
    } else {
      for (let i = 0; i < p.count; i++) idx[iOff + i] = i + vOff;
      iOff += p.count;
    }
    vOff += p.count;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  out.setIndex(new THREE.BufferAttribute(idx, 1));
  return out;
}

export function disposeVegetation() {
  atlasCache?.dispose();
  materialCache?.dispose();
  needleAtlasCache?.dispose();
  needleMaterialCache?.dispose();
  atlasCache = null;
  materialCache = null;
  needleAtlasCache = null;
  needleMaterialCache = null;
}
