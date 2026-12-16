import * as THREE from 'three';
import CustomShaderMaterial from 'three-custom-shader-material/vanilla';
import { waterSharedUniforms } from './WaterShader';

/**
 * Vegetation atlas + alpha-card system.
 *
 * Draws splaying woodland grass/sedge tussocks, ferns, shrubs, and crisp lobed oak/maple
 * leaf-litter mats into a shared canvas atlas (enriched with authored grass & moss
 * textures once loaded), plus a dedicated 2-cell maple/oak leaf atlas for 3D ground
 * and falling leaves.
 */

let atlasCache: THREE.CanvasTexture | null = null;
let atlasCanvas: HTMLCanvasElement | null = null;
let materialCache: THREE.MeshStandardMaterial | null = null;
let vegetationPlayerUniform: { value: THREE.Vector3 } | null = null;
let vegetationVelocityUniform: { value: THREE.Vector3 } | null = null;
let vegetationInteractionUniform: { value: number } | null = null;
let needleAtlasCache: THREE.CanvasTexture | null = null;
let needleMaterialCache: THREE.MeshStandardMaterial | null = null;
let leafTextureCache: THREE.CanvasTexture | null = null;
let leafMaterialCache: THREE.MeshStandardMaterial | null = null;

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
/* Lobed maple & oak leaf painter                                      */
/* ------------------------------------------------------------------ */

function drawLobedLeaf(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  size: number,
  angle: number,
  species: 'maple' | 'oak',
  fill: string,
  vein: string
) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(angle);

  ctx.fillStyle = fill;
  ctx.beginPath();
  if (species === 'maple') {
    // Crisp 5-lobed sugar/red maple silhouette
    ctx.moveTo(0, size * 0.56);
    ctx.lineTo(0, size * 0.34);
    ctx.lineTo(size * 0.24, size * 0.38);
    ctx.lineTo(size * 0.16, size * 0.2);
    ctx.lineTo(size * 0.46, size * 0.14);
    ctx.lineTo(size * 0.28, -size * 0.04);
    ctx.lineTo(size * 0.4, -size * 0.18);
    ctx.lineTo(size * 0.18, -size * 0.18);
    ctx.lineTo(size * 0.22, -size * 0.36);
    ctx.lineTo(size * 0.08, -size * 0.3);
    ctx.lineTo(0, -size * 0.54);
    ctx.lineTo(-size * 0.08, -size * 0.3);
    ctx.lineTo(-size * 0.22, -size * 0.36);
    ctx.lineTo(-size * 0.18, -size * 0.18);
    ctx.lineTo(-size * 0.4, -size * 0.18);
    ctx.lineTo(-size * 0.28, -size * 0.04);
    ctx.lineTo(-size * 0.46, size * 0.14);
    ctx.lineTo(-size * 0.16, size * 0.2);
    ctx.lineTo(-size * 0.24, size * 0.38);
    ctx.lineTo(0, size * 0.34);
  } else {
    // Deeply lobed woodland oak silhouette
    ctx.moveTo(0, size * 0.56);
    ctx.lineTo(0, size * 0.36);
    ctx.bezierCurveTo(size * 0.26, size * 0.34, size * 0.28, size * 0.18, size * 0.14, size * 0.12);
    ctx.bezierCurveTo(size * 0.36, size * 0.1, size * 0.38, -size * 0.08, size * 0.18, -size * 0.12);
    ctx.bezierCurveTo(size * 0.34, -size * 0.2, size * 0.3, -size * 0.38, size * 0.12, -size * 0.36);
    ctx.bezierCurveTo(size * 0.14, -size * 0.5, 0, -size * 0.56, 0, -size * 0.56);
    ctx.bezierCurveTo(0, -size * 0.56, -size * 0.14, -size * 0.5, -size * 0.12, -size * 0.36);
    ctx.bezierCurveTo(-size * 0.3, -size * 0.38, -size * 0.34, -size * 0.2, -size * 0.18, -size * 0.12);
    ctx.bezierCurveTo(-size * 0.38, -size * 0.08, -size * 0.36, size * 0.1, -size * 0.14, size * 0.12);
    ctx.bezierCurveTo(-size * 0.28, size * 0.18, -size * 0.26, size * 0.34, 0, size * 0.36);
  }
  ctx.closePath();
  ctx.fill();

  // Subtle dark contact rim
  ctx.strokeStyle = 'rgba(28, 14, 6, 0.45)';
  ctx.lineWidth = Math.max(0.8, size * 0.025);
  ctx.stroke();

  // Midrib & primary lateral veins
  ctx.strokeStyle = vein;
  ctx.lineWidth = Math.max(0.8, size * 0.028);
  ctx.beginPath();
  ctx.moveTo(0, size * 0.52);
  ctx.lineTo(0, -size * 0.44);
  ctx.stroke();

  ctx.lineWidth = Math.max(0.6, size * 0.018);
  for (let v = -1; v <= 1; v++) {
    const vy = v * size * 0.15;
    const vx = size * (species === 'maple' ? 0.26 : 0.2);
    ctx.beginPath();
    ctx.moveTo(0, vy + size * 0.06);
    ctx.lineTo(vx, vy - size * 0.1);
    ctx.moveTo(0, vy + size * 0.06);
    ctx.lineTo(-vx, vy - size * 0.1);
    ctx.stroke();
  }

  ctx.restore();
}

/* ------------------------------------------------------------------ */
/* Ground-atlas painting                                               */
/* ------------------------------------------------------------------ */

/** Draws one fern frond into a canvas cell, pointing "up" from the base at (cx, by). */
function drawFern(ctx: CanvasRenderingContext2D, cx: number, by: number, h: number, hue: number) {
  const steps = 28;
  const sway = (Math.random() - 0.5) * 0.14;
  const dark = `hsl(${hue}, 36%, 15%)`;
  const mid = `hsl(${hue + 4}, 42%, 23%)`;
  const lite = `hsl(${hue + 8}, 46%, 34%)`;

  for (let i = 0; i < steps; i++) {
    const t = i / steps;
    const y = by - t * h;
    const x = cx + Math.sin(t * 1.5) * h * sway;
    const len = h * 0.32 * (1 - t * 0.82) * (0.85 + Math.random() * 0.3);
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

/** Broad-leaf clump (low woodland weed cluster). */
function drawLeafClump(ctx: CanvasRenderingContext2D, cx: number, by: number, h: number) {
  const leaves = 22;
  for (let i = 0; i < leaves; i++) {
    const a = (i / leaves) * Math.PI * 2;
    const spread = h * (0.36 + Math.random() * 0.24);
    const ex = cx + Math.cos(a) * spread;
    const ey = by - Math.abs(Math.sin(a)) * h * 0.56 - h * 0.08;
    const g = ctx.createLinearGradient(cx, by, ex, ey);
    g.addColorStop(0, `hsl(${94 + Math.random() * 22}, 42%, 17%)`);
    g.addColorStop(1, `hsl(${98 + Math.random() * 24}, 48%, 36%)`);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(cx, by);
    ctx.quadraticCurveTo((cx + ex) / 2, ey - h * 0.11, ex, ey);
    ctx.quadraticCurveTo((cx + ex) / 2, ey + h * 0.06, cx, by);
    ctx.fill();
  }
}

/** Splaying woodland grass/sedge tussock: fine arching blades radiating wide over leaf litter. */
function drawGrassTuft(
  ctx: CanvasRenderingContext2D,
  cx: number,
  by: number,
  h: number,
  hueBase: number,
  satBase: number,
  lightBase: number
) {
  const blades = 68;
  for (let i = 0; i < blades; i++) {
    const frac = (i / (blades - 1)) * 2 - 1; // -1 .. +1 wide fan
    const jitter = (Math.random() - 0.5) * 0.25;
    const dir = frac + jitter;
    const height = h * (0.32 + Math.random() * 0.62) * (1 - Math.abs(frac) * 0.25);
    const endX = cx + dir * h * (0.48 + Math.random() * 0.24);
    const endY = by - height + Math.abs(frac) * h * 0.14;
    const ctrlX = cx + dir * h * 0.22;
    const ctrlY = by - height * 0.88;

    // Mix occasional warm dry grass blades into green tussocks for natural forest floor realism
    const dryStrand = Math.random() > 0.82;
    const hue = dryStrand ? 36 + Math.random() * 14 : hueBase + Math.random() * 28;
    const sat = dryStrand ? 42 + Math.random() * 14 : satBase + Math.random() * 18;
    const light = dryStrand ? 28 + Math.random() * 18 : lightBase + Math.random() * 20;

    ctx.strokeStyle = `hsl(${hue}, ${sat}%, ${light}%)`;
    ctx.lineWidth = 0.9 + Math.random() * 1.7;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(cx + (Math.random() - 0.5) * h * 0.14, by);
    ctx.quadraticCurveTo(ctrlX, ctrlY, endX, endY);
    ctx.stroke();
  }
}

/** Dense leafy bush: overlapping foliage lobes in layered woodland greens. */
function drawBush(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number) {
  for (let layer = 0; layer < 3; layer++) {
    const count = 62 - layer * 10;
    const rad = r * (1.06 - layer * 0.22);
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const d = Math.sqrt(Math.random()) * rad;
      const x = cx + Math.cos(a) * d;
      const y = cy + Math.sin(a) * d * 0.74;
      const lr = r * (0.16 + Math.random() * 0.15);
      const hue = 84 + Math.random() * 34;
      const light = 14 + layer * 6 + Math.random() * 11;
      ctx.fillStyle = `hsl(${hue}, ${36 + Math.random() * 16}%, ${light}%)`;
      ctx.beginPath();
      ctx.ellipse(x, y, lr, lr * 0.64, a, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

/** Dead / brown fern: autumn woodland palette. */
function drawDeadFern(ctx: CanvasRenderingContext2D, cx: number, by: number, h: number) {
  const steps = 22;
  for (let i = 0; i < steps; i++) {
    const t = i / steps;
    const y = by - t * h;
    const x = cx + Math.sin(t * 1.3) * h * 0.06;
    const len = h * 0.27 * (1 - t * 0.8) * (0.8 + Math.random() * 0.4);
    for (const dir of [-1, 1]) {
      const ex = x + dir * len;
      const ey = y - len * 0.28;
      ctx.strokeStyle = `hsl(${26 + Math.random() * 18}, ${34 + Math.random() * 20}%, ${18 + Math.random() * 15}%)`;
      ctx.lineWidth = Math.max(0.7, (1 - t) * 2.6);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.quadraticCurveTo((x + ex) / 2, (y + ey) / 2 - len * 0.1, ex, ey);
      ctx.stroke();
    }
  }
}

/** Crisp overlapping autumn maple & oak leaf litter mat with fallen twigs. */
function drawLitter(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number) {
  // Soft humus & shadow under-bed so leaf overlaps look thick
  for (let i = 0; i < 18; i++) {
    const a = Math.random() * Math.PI * 2;
    const d = Math.sqrt(Math.random()) * r * 0.85;
    const x = cx + Math.cos(a) * d;
    const y = cy + Math.sin(a) * d;
    const gr = r * (0.18 + Math.random() * 0.16);
    ctx.fillStyle = Math.random() > 0.35 ? 'rgba(38, 25, 14, 0.55)' : 'rgba(54, 68, 28, 0.45)';
    ctx.beginPath();
    ctx.arc(x, y, gr, 0, Math.PI * 2);
    ctx.fill();
  }

  // Twigs nestled under & between leaves
  ctx.strokeStyle = 'rgba(48, 34, 21, 0.92)';
  for (let i = 0; i < 12; i++) {
    const x = cx + (Math.random() - 0.5) * r * 1.4;
    const y = cy + (Math.random() - 0.5) * r * 1.4;
    const a = Math.random() * Math.PI;
    const l = 20 + Math.random() * 38;
    ctx.lineWidth = 1.6 + Math.random() * 1.4;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.quadraticCurveTo(x + Math.cos(a + 0.15) * l * 0.5, y + Math.sin(a + 0.15) * l * 0.5, x + Math.cos(a) * l, y + Math.sin(a) * l);
    ctx.stroke();
  }

  // Overlapping lobed maple & oak leaves in copper, burnt amber, russet, tan & chestnut
  const leafPalette = [
    ['hsl(22, 62%, 34%)', 'rgba(58, 24, 10, 0.65)'],
    ['hsl(30, 68%, 42%)', 'rgba(72, 34, 12, 0.6)'],
    ['hsl(16, 54%, 28%)', 'rgba(42, 16, 8, 0.65)'],
    ['hsl(34, 42%, 48%)', 'rgba(78, 52, 28, 0.55)'],
    ['hsl(26, 48%, 24%)', 'rgba(38, 20, 10, 0.7)'],
    ['hsl(38, 58%, 44%)', 'rgba(78, 46, 16, 0.55)'],
  ];
  for (let i = 0; i < 58; i++) {
    const a = Math.random() * Math.PI * 2;
    const d = Math.sqrt(Math.random()) * r * 0.88;
    const x = cx + Math.cos(a) * d;
    const y = cy + Math.sin(a) * d;
    const size = 18 + Math.random() * 24;
    const [fill, vein] = leafPalette[(Math.random() * leafPalette.length) | 0];
    drawLobedLeaf(
      ctx,
      x,
      y,
      size,
      Math.random() * Math.PI * 2,
      Math.random() > 0.45 ? 'maple' : 'oak',
      fill,
      vein
    );
  }
}

/** Builds (once) the RGBA vegetation atlas. */
export function getVegetationAtlas(): THREE.Texture {
  if (atlasCache) return atlasCache;

  const c = document.createElement('canvas');
  c.width = ATLAS_CELL * ATLAS_COLS;
  c.height = ATLAS_CELL * ATLAS_ROWS;
  atlasCanvas = c;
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

  paint(VEG_CELL.FERN, (x, y) => drawFern(ctx, x + ATLAS_CELL * 0.5, y + ATLAS_CELL * 0.98, ATLAS_CELL * 0.92, 92));
  paint(VEG_CELL.FERN_ALT, (x, y) => drawFern(ctx, x + ATLAS_CELL * 0.5, y + ATLAS_CELL * 0.98, ATLAS_CELL * 0.85, 104));
  paint(VEG_CELL.GRASS, (x, y) => drawGrassTuft(ctx, x + ATLAS_CELL * 0.5, y + ATLAS_CELL * 0.98, ATLAS_CELL * 0.94, 84, 42, 22));
  paint(VEG_CELL.DRY_GRASS, (x, y) => drawGrassTuft(ctx, x + ATLAS_CELL * 0.5, y + ATLAS_CELL * 0.98, ATLAS_CELL * 0.88, 36, 44, 26));
  paint(VEG_CELL.BROADLEAF, (x, y) => drawLeafClump(ctx, x + ATLAS_CELL * 0.5, y + ATLAS_CELL * 0.97, ATLAS_CELL * 0.88));
  paint(VEG_CELL.BUSH, (x, y) => drawBush(ctx, x + ATLAS_CELL * 0.5, y + ATLAS_CELL * 0.62, ATLAS_CELL * 0.44));
  paint(VEG_CELL.DEAD_FERN, (x, y) => drawDeadFern(ctx, x + ATLAS_CELL * 0.5, y + ATLAS_CELL * 0.98, ATLAS_CELL * 0.82));
  paint(VEG_CELL.LITTER, (x, y) => drawLitter(ctx, x + ATLAS_CELL * 0.5, y + ATLAS_CELL * 0.5, ATLAS_CELL * 0.48));

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  atlasCache = tex;
  return tex;
}

/**
 * Shared vertex shader for reactive grass, ferns, shrubs, and swaying tree crowns.
 *
 * Computes multi-harmonic world-space wind sway plus radial & velocity-wake player push,
 * then projects the world offset into local instance/model space so rotated plants bend
 * consistently away from the player while staying rooted at their soil base.
 */
export const WIND_VERT_SHADER = /* glsl */ `
uniform float uWaterTime;
uniform float uWindStrength;
uniform vec3 uPlayerPosition;
uniform vec3 uPlayerVelocity;
uniform float uInteractionStrength;
uniform float uIsTree;

void main() {
  #ifdef USE_INSTANCING
    mat4 worldMat = modelMatrix * instanceMatrix;
  #else
    mat4 worldMat = modelMatrix;
  #endif
  vec4 wp = worldMat * vec4(csm_Position, 1.0);

  float hNorm = uIsTree > 0.5
    ? clamp(csm_Position.y, 0.0, 1.0)
    : clamp(max(csm_Position.y, 0.0) * 1.25, 0.0, 1.18);
  float bendCurve = hNorm * hNorm;

  float breeze = sin(uWaterTime * 1.45 + wp.x * 0.24 + wp.z * 0.21) * 0.65
               + cos(uWaterTime * 0.85 + wp.z * 0.14 - wp.x * 0.11) * 0.45
               + sin(uWaterTime * 2.85 + wp.x * 0.65 + wp.z * 0.55) * 0.28;
  float flutter = sin(uWaterTime * 5.2 + wp.x * 3.1 + wp.z * 2.7) * 0.18;

  vec3 worldOffset = vec3(
    (breeze + flutter) * uWindStrength * bendCurve,
    0.0,
    (breeze * 0.68 - flutter * 0.55) * uWindStrength * bendCurve
  );

  vec2 toPlant = wp.xz - uPlayerPosition.xz;
  float distXZ = length(toPlant);
  float playerMidY = uPlayerPosition.y + 0.9;
  float vGap = clamp(1.0 - abs(wp.y - playerMidY) / (uIsTree > 0.5 ? 1.85 : 2.3), 0.0, 1.0);
  float pushRadius = uIsTree > 0.5 ? 1.4 : 1.75;
  float radialMask = (1.0 - smoothstep(0.18, pushRadius, distXZ)) * vGap;

  if (radialMask > 0.001 && hNorm > 0.001) {
    float speedXZ = length(uPlayerVelocity.xz);
    float speedBoost = 1.0 + min(speedXZ / 8.2, 1.0) * 0.5;
    vec2 pushDir = distXZ > 0.001 ? toPlant / distXZ : vec2(0.0, 1.0);

    if (speedXZ > 0.25) {
      vec2 velDir = uPlayerVelocity.xz / speedXZ;
      pushDir = normalize(pushDir * 0.72 + velDir * 0.28);
    }

    float rustle = sin(uWaterTime * 13.5 + wp.x * 5.3 + wp.z * 4.7) * 0.14 * uInteractionStrength;
    float pushMag = radialMask * (uIsTree > 0.5 ? 0.36 : 0.58) * speedBoost * bendCurve;

    worldOffset.x += pushDir.x * pushMag + rustle * radialMask * hNorm;
    worldOffset.z += pushDir.y * pushMag + cos(uWaterTime * 11.2 + wp.z * 5.9) * 0.11 * uInteractionStrength * radialMask * hNorm;
    worldOffset.y -= pushMag * 0.28;
  }

  vec3 m0 = worldMat[0].xyz;
  vec3 m1 = worldMat[1].xyz;
  vec3 m2 = worldMat[2].xyz;
  vec3 localDelta = vec3(
    dot(worldOffset, m0) / max(dot(m0, m0), 1e-5),
    dot(worldOffset, m1) / max(dot(m1, m1), 1e-5),
    dot(worldOffset, m2) / max(dot(m2, m2), 1e-5)
  );
  csm_Position += localDelta;
}
`;

export function ensureVegetationInteractionUniforms() {
  vegetationPlayerUniform ??= { value: new THREE.Vector3(1e6, 0, 1e6) };
  vegetationVelocityUniform ??= { value: new THREE.Vector3(0, 0, 0) };
  vegetationInteractionUniform ??= { value: 0.45 };
  return {
    uPlayerPosition: vegetationPlayerUniform,
    uPlayerVelocity: vegetationVelocityUniform,
    uInteractionStrength: vegetationInteractionUniform,
  };
}

export function getVegetationMaterial(): THREE.MeshStandardMaterial {
  if (materialCache) return materialCache;
  const shared = ensureVegetationInteractionUniforms();
  materialCache = new CustomShaderMaterial({
    baseMaterial: THREE.MeshStandardMaterial,
    map: getVegetationAtlas(),
    transparent: false,
    alphaTest: 0.36,
    side: THREE.DoubleSide,
    roughness: 0.9,
    metalness: 0,
    color: 0xffffff,
    vertexShader: WIND_VERT_SHADER,
    uniforms: {
      uWaterTime: waterSharedUniforms.uWaterTime,
      uWindStrength: { value: 0.082 },
      uPlayerPosition: shared.uPlayerPosition,
      uPlayerVelocity: shared.uPlayerVelocity,
      uInteractionStrength: shared.uInteractionStrength,
      uIsTree: { value: 0.0 },
    },
    cacheKey: () => 'veg-wind-csm-v4-lush-splay',
  }) as unknown as THREE.MeshStandardMaterial;
  return materialCache;
}

/** Update player position and horizontal velocity driving vegetation bend & wake. */
export function setVegetationInteractionCenter(
  position: THREE.Vector3,
  velocity?: THREE.Vector3
): void {
  ensureVegetationInteractionUniforms();
  vegetationPlayerUniform!.value.copy(position);
  if (velocity) {
    vegetationVelocityUniform!.value.copy(velocity);
  } else {
    vegetationVelocityUniform!.value.set(0, 0, 0);
  }
}

/* ------------------------------------------------------------------ */
/* Individual maple & oak leaf sprite atlas (ground + falling)         */
/* ------------------------------------------------------------------ */

export const LEAF_ATLAS_COLS = 2;
export const LEAF_ATLAS_ROWS = 1;

function getLeafAtlasTexture(): THREE.CanvasTexture {
  if (leafTextureCache) return leafTextureCache;
  const cell = 128;
  const c = document.createElement('canvas');
  c.width = cell * LEAF_ATLAS_COLS;
  c.height = cell * LEAF_ATLAS_ROWS;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, c.width, c.height);

  // Cell 0: Crisp lobed maple leaf (greyscale-warm base so instanceColor tints cleanly)
  drawLobedLeaf(ctx, cell * 0.5, cell * 0.5, cell * 0.84, 0, 'maple', '#dfd0b8', 'rgba(62, 34, 16, 0.65)');
  // Cell 1: Crisp lobed oak leaf
  drawLobedLeaf(ctx, cell * 1.5, cell * 0.5, cell * 0.86, 0, 'oak', '#d8c7ab', 'rgba(58, 32, 14, 0.65)');

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  leafTextureCache = tex;
  return tex;
}

export function getGroundLeafMaterial(): THREE.MeshStandardMaterial {
  if (leafMaterialCache) return leafMaterialCache;
  leafMaterialCache = new THREE.MeshStandardMaterial({
    map: getLeafAtlasTexture(),
    color: 0xffffff,
    alphaTest: 0.35,
    side: THREE.DoubleSide,
    roughness: 0.84,
    metalness: 0,
  });
  return leafMaterialCache;
}

/**
 * Enriches foliage materials and atlases using authored textures from `public/textures/`
 * once `loadAuthoredTextures()` completes in the browser. Safe to skip in Node tests.
 */
export function applyVegetationRepoTextures(maps: {
  grassAlbedo?: THREE.Texture;
  grassNormal?: THREE.Texture;
  mossAlbedo?: THREE.Texture;
}): void {
  const vegMat = getVegetationMaterial();
  const needleMat = getNeedleMaterial();
  const leafMat = getGroundLeafMaterial();

  if (maps.grassNormal) {
    vegMat.normalMap = maps.grassNormal;
    vegMat.normalScale = new THREE.Vector2(0.45, 0.45);
    vegMat.needsUpdate = true;

    needleMat.normalMap = maps.grassNormal;
    needleMat.normalScale = new THREE.Vector2(0.35, 0.35);
    needleMat.needsUpdate = true;

    leafMat.normalMap = maps.grassNormal;
    leafMat.normalScale = new THREE.Vector2(0.32, 0.32);
    leafMat.needsUpdate = true;
  }

  // Blend subtle organic grain from the authored grass/moss images onto the green foliage cells
  if (typeof document !== 'undefined' && atlasCanvas && atlasCache && maps.grassAlbedo?.image) {
    try {
      const ctx = atlasCanvas.getContext('2d');
      const img = maps.grassAlbedo.image as CanvasImageSource & { width?: number; height?: number };
      if (ctx && (img.width ?? 0) > 0) {
        ctx.save();
        ctx.globalCompositeOperation = 'source-atop';
        ctx.globalAlpha = 0.22;
        for (let col = 0; col < ATLAS_COLS; col++) {
          for (let row = 0; row < ATLAS_ROWS; row++) {
            const cell = row * ATLAS_COLS + col;
            // Keep warm autumn leaf litter colors crisp without muting copper/orange hues
            if (cell === VEG_CELL.LITTER) continue;
            ctx.drawImage(img, col * ATLAS_CELL, row * ATLAS_CELL, ATLAS_CELL, ATLAS_CELL);
          }
        }
        if (maps.mossAlbedo?.image) {
          const mImg = maps.mossAlbedo.image as CanvasImageSource & { width?: number };
          if ((mImg.width ?? 0) > 0) {
            ctx.globalAlpha = 0.18;
            ctx.drawImage(mImg, 0, 0, atlasCanvas.width, atlasCanvas.height);
          }
        }
        ctx.restore();
        atlasCache.needsUpdate = true;
      }
    } catch {
      // Ignore cross-origin or canvas-stub errors gracefully
    }
  }
}

/* ------------------------------------------------------------------ */
/* Needle atlas (conifer branches for the tree archetypes)             */
/* ------------------------------------------------------------------ */

const NEEDLE_CELL = 256;
const NEEDLE_COLS = 2;
const NEEDLE_ROWS = 2;

function drawNeedleBranch(
  ctx: CanvasRenderingContext2D,
  cx: number,
  by: number,
  h: number,
  kind: 'pine' | 'spruce',
  hue: number
) {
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
    const spread = h * (kind === 'pine' ? 0.3 : 0.2) * (1 - t * 0.55);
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

/** Shared needle-card material for tree crowns with smooth height-scaled wind sway & player brush. */
export function getNeedleMaterial(): THREE.MeshStandardMaterial {
  if (needleMaterialCache) return needleMaterialCache;
  const shared = ensureVegetationInteractionUniforms();
  needleMaterialCache = new CustomShaderMaterial({
    baseMaterial: THREE.MeshStandardMaterial,
    map: getNeedleAtlas(),
    transparent: false,
    alphaTest: 0.4,
    side: THREE.DoubleSide,
    roughness: 0.94,
    metalness: 0,
    color: 0xffffff,
    vertexShader: WIND_VERT_SHADER,
    uniforms: {
      uWaterTime: waterSharedUniforms.uWaterTime,
      uWindStrength: { value: 0.34 },
      uPlayerPosition: shared.uPlayerPosition,
      uPlayerVelocity: shared.uPlayerVelocity,
      uInteractionStrength: shared.uInteractionStrength,
      uIsTree: { value: 1.0 },
    },
    cacheKey: () => 'needle-wind-csm-v3-tree-sway',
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

export function createFoliageClump(opts: {
  size: number;
  rng: () => number;
  cards?: number;
}): THREE.Group {
  const { size, rng } = opts;
  const g = new THREE.Group();
  g.name = 'foliage-clump';
  const cards = opts.cards ?? 3;
  const mat = getVegetationMaterial();

  for (let i = 0; i < cards; i++) {
    const geo = new THREE.PlaneGeometry(size * 1.2, size * 0.78, 1, 3);
    geo.translate(0, size * 0.35, 0);
    const cell = (rng() * 7) | 0;
    remapUVs(geo, cell, ATLAS_COLS, ATLAS_ROWS);

    const card = new THREE.Mesh(geo, mat);
    card.name = 'foliage-card';
    card.userData.kind = 'flora';
    card.rotation.y = (i / cards) * Math.PI + rng() * 0.4;
    card.rotation.x = (rng() - 0.5) * 0.16;
    card.rotation.z = (rng() - 0.5) * 0.14;
    card.castShadow = false;
    card.receiveShadow = true;
    g.add(card);
  }

  const rosette = new THREE.Mesh(new THREE.PlaneGeometry(size * 1.25, size * 1.25), mat);
  rosette.name = 'foliage-litter-rosette';
  rosette.userData.kind = 'flora';
  remapUVs(rosette.geometry, VEG_CELL.LITTER, ATLAS_COLS, ATLAS_ROWS);
  rosette.rotation.x = -Math.PI / 2;
  rosette.rotation.z = rng() * Math.PI * 2;
  rosette.position.y = 0.025;
  g.add(rosette);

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
 * Builds an instanced vegetation field: one `InstancedMesh` per atlas cell.
 * Upright plants use a 3-plane 60° splaying cluster with 3 vertical segments so blades
 * arch outward across the leaf carpet and curve smoothly away from the player.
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

  let geo: THREE.BufferGeometry;
  if (opts.flat) {
    geo = new THREE.PlaneGeometry(1, 1);
    geo.rotateX(-Math.PI / 2);
    geo.translate(0, 0.02, 0);
  } else {
    const a = new THREE.PlaneGeometry(1.22, 0.78, 1, 3);
    a.translate(0, 0.35, 0);
    a.rotateX(0.08);
    const b = new THREE.PlaneGeometry(1.22, 0.78, 1, 3);
    b.translate(0, 0.35, 0);
    b.rotateX(-0.08);
    b.rotateY(Math.PI / 3);
    const c = new THREE.PlaneGeometry(1.22, 0.78, 1, 3);
    c.translate(0, 0.35, 0);
    c.rotateX(0.07);
    c.rotateY((Math.PI * 2) / 3);
    const merged = mergeGeometries([a, b, c]);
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
  leafTextureCache?.dispose();
  leafMaterialCache?.dispose();
  atlasCache = null;
  atlasCanvas = null;
  materialCache = null;
  needleAtlasCache = null;
  needleMaterialCache = null;
  leafTextureCache = null;
  leafMaterialCache = null;
}
