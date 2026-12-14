import * as THREE from 'three';

/**
 * Material + procedural texture library for the militia lumber-camp world.
 *
 * Everything here is generated on a canvas at load time, so the scene has real surface
 * detail (grain, moss, rust, mud) without shipping any image assets. Each material is
 * built once and shared, which keeps draw calls and GPU memory down compared to giving
 * every mesh its own material.
 *
 * Every material that is *intended* to be replaced by an authored texture carries a
 * `TEXTURE_SLOT` userData entry. See `TexturePlaceholders.ts` and `TEXTURE_MANIFEST.md`.
 */

/** Registry of materials that expect an authored texture, keyed by slot id. */
export const textureSlots = new Map<string, THREE.MeshStandardMaterial>();
export const derivedTextureSlots = new Map<string, THREE.MeshStandardMaterial[]>();

export function registerDerivedSlotMaterial(slot: SurfaceSlot, mat: THREE.MeshStandardMaterial) {
  const list = derivedTextureSlots.get(slot);
  if (list) {
    if (!list.includes(mat)) list.push(mat);
  } else {
    derivedTextureSlots.set(slot, [mat]);
  }
}

export type SurfaceSlot =
  | 'mud_ground'
  | 'dirt_road'
  | 'bark_pine'
  | 'grass_forest'
  | 'rock_granite'
  | 'wood_planks'
  | 'log_endgrain'
  | 'corrugated_metal'
  | 'sandbag_burlap'
  | 'canvas_tarp'
  | 'truck_paint'
  | 'roof_shingle'
  | 'moss_overlay';

let _rngSeed = 1337;
/** Deterministic RNG so the generated textures are identical on every reload. */
function rnd(): number {
  _rngSeed = (_rngSeed * 1664525 + 1013904223) % 4294967296;
  return _rngSeed / 4294967296;
}
function resetRng(seed = 1337) {
  _rngSeed = seed;
}

function makeCanvas(size: number): { c: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  return { c, ctx };
}

function finishTexture(canvas: HTMLCanvasElement, repeat = 1, colorSpace = true): THREE.Texture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeat, repeat);
  tex.anisotropy = 8;
  if (colorSpace) tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/* ------------------------------------------------------------------ *
 * Procedural surface generators
 * ------------------------------------------------------------------ */

/** Mottled mud with darker damp patches and small stones. */
function mudTexture(size = 512): THREE.Texture {
  resetRng(11);
  const { c, ctx } = makeCanvas(size);
  ctx.fillStyle = '#4a3a26';
  ctx.fillRect(0, 0, size, size);

  // Broad damp patches
  for (let i = 0; i < 90; i++) {
    const x = rnd() * size;
    const y = rnd() * size;
    const r = 18 + rnd() * 90;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    const dark = rnd() > 0.5;
    g.addColorStop(0, dark ? 'rgba(28,22,15,0.55)' : 'rgba(96,78,52,0.40)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  // Stones
  for (let i = 0; i < 260; i++) {
    const x = rnd() * size;
    const y = rnd() * size;
    const r = 1 + rnd() * 3.5;
    ctx.fillStyle = `rgba(${110 + rnd() * 50 | 0},${104 + rnd() * 45 | 0},${92 + rnd() * 40 | 0},0.75)`;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  // Fine grit
  const img = ctx.getImageData(0, 0, size, size);
  for (let i = 0; i < img.data.length; i += 4) {
    const n = (rnd() - 0.5) * 34;
    img.data[i] = Math.max(0, Math.min(255, img.data[i] + n));
    img.data[i + 1] = Math.max(0, Math.min(255, img.data[i + 1] + n));
    img.data[i + 2] = Math.max(0, Math.min(255, img.data[i + 2] + n));
  }
  ctx.putImageData(img, 0, 0);
  return finishTexture(c, 26);
}

/** Compacted dirt track with wheel ruts. */
function roadTexture(size = 512): THREE.Texture {
  resetRng(23);
  const { c, ctx } = makeCanvas(size);
  ctx.fillStyle = '#6b5638';
  ctx.fillRect(0, 0, size, size);

  // Ruts running along V
  for (const cx of [size * 0.3, size * 0.7]) {
    for (let i = 0; i < 26; i++) {
      const x = cx + (rnd() - 0.5) * 26;
      const g = ctx.createLinearGradient(x - 12, 0, x + 12, 0);
      g.addColorStop(0, 'rgba(0,0,0,0)');
      g.addColorStop(0.5, `rgba(52,40,24,${0.10 + rnd() * 0.16})`);
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.fillRect(x - 12, 0, 24, size);
    }
  }

  // Loose gravel
  for (let i = 0; i < 900; i++) {
    const x = rnd() * size;
    const y = rnd() * size;
    const r = 0.5 + rnd() * 1.8;
    ctx.fillStyle = `rgba(${92 + rnd() * 60 | 0},${82 + rnd() * 55 | 0},${64 + rnd() * 45 | 0},0.65)`;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  const img = ctx.getImageData(0, 0, size, size);
  for (let i = 0; i < img.data.length; i += 4) {
    const n = (rnd() - 0.5) * 26;
    img.data[i] += n; img.data[i + 1] += n; img.data[i + 2] += n;
  }
  ctx.putImageData(img, 0, 0);
  return finishTexture(c, 14);
}

/** Vertical pine bark fissures. */
function barkTexture(size = 512): THREE.Texture {
  resetRng(37);
  const { c, ctx } = makeCanvas(size);
  ctx.fillStyle = '#3b2b1e';
  ctx.fillRect(0, 0, size, size);

  for (let i = 0; i < 260; i++) {
    const x = rnd() * size;
    const w = 1 + rnd() * 7;
    const h = 40 + rnd() * size;
    const y = rnd() * size;
    ctx.fillStyle = rnd() > 0.45
      ? `rgba(24,17,12,${0.35 + rnd() * 0.45})`
      : `rgba(118,96,74,${0.12 + rnd() * 0.26})`;
    ctx.fillRect(x, y, w, h);
    // wrap for seamless tiling
    if (y + h > size) ctx.fillRect(x, y - size, w, h);
  }

  // Horizontal plate breaks
  for (let i = 0; i < 90; i++) {
    const y = rnd() * size;
    ctx.fillStyle = `rgba(18,13,9,${0.18 + rnd() * 0.3})`;
    ctx.fillRect(0, y, size, 0.6 + rnd() * 1.6);
  }
  return finishTexture(c, 3);
}

/** Loose forest floor: needles, moss, leaf litter. */
function grassTexture(size = 512): THREE.Texture {
  resetRng(53);
  const { c, ctx } = makeCanvas(size);
  ctx.fillStyle = '#2c3520';
  ctx.fillRect(0, 0, size, size);

  for (let i = 0; i < 3200; i++) {
    const x = rnd() * size;
    const y = rnd() * size;
    const len = 2 + rnd() * 7;
    const a = rnd() * Math.PI;
    const green = 60 + rnd() * 80;
    ctx.strokeStyle = `rgba(${green * 0.55 | 0},${green | 0},${green * 0.4 | 0},${0.25 + rnd() * 0.5})`;
    ctx.lineWidth = 0.7 + rnd() * 1.1;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + Math.cos(a) * len, y + Math.sin(a) * len);
    ctx.stroke();
  }

  // Brown needle litter
  for (let i = 0; i < 700; i++) {
    const x = rnd() * size;
    const y = rnd() * size;
    const len = 3 + rnd() * 6;
    const a = rnd() * Math.PI * 2;
    ctx.strokeStyle = `rgba(${96 + rnd() * 44 | 0},${64 + rnd() * 32 | 0},${34 + rnd() * 22 | 0},${0.2 + rnd() * 0.4})`;
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + Math.cos(a) * len, y + Math.sin(a) * len);
    ctx.stroke();
  }
  return finishTexture(c, 30);
}

/** Faceted granite with lichen speckle. */
function rockTexture(size = 512): THREE.Texture {
  resetRng(71);
  const { c, ctx } = makeCanvas(size);
  ctx.fillStyle = '#615f5a';
  ctx.fillRect(0, 0, size, size);

  // Blocky facets
  for (let i = 0; i < 200; i++) {
    const x = rnd() * size;
    const y = rnd() * size;
    const r = 14 + rnd() * 60;
    const shade = 74 + rnd() * 60;
    ctx.fillStyle = `rgba(${shade | 0},${shade - 3 | 0},${shade - 8 | 0},0.5)`;
    ctx.beginPath();
    const sides = 4 + (rnd() * 3 | 0);
    for (let s = 0; s < sides; s++) {
      const a = (s / sides) * Math.PI * 2 + rnd() * 0.5;
      const rr = r * (0.6 + rnd() * 0.6);
      const px = x + Math.cos(a) * rr;
      const py = y + Math.sin(a) * rr;
      s === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
  }

  // Lichen
  for (let i = 0; i < 420; i++) {
    const x = rnd() * size;
    const y = rnd() * size;
    const r = 1 + rnd() * 5;
    ctx.fillStyle = `rgba(${96 + rnd() * 50 | 0},${112 + rnd() * 50 | 0},${64 + rnd() * 30 | 0},${0.12 + rnd() * 0.3})`;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  return finishTexture(c, 2);
}

/** Weathered plank siding / decking with gaps and knots. */
function woodPlankTexture(size = 512): THREE.Texture {
  resetRng(97);
  const { c, ctx } = makeCanvas(size);
  ctx.fillStyle = '#5a4632';
  ctx.fillRect(0, 0, size, size);

  const planks = 9;
  const ph = size / planks;
  for (let i = 0; i < planks; i++) {
    const y = i * ph;
    const tone = 62 + rnd() * 46;
    ctx.fillStyle = `rgb(${tone | 0},${tone * 0.78 | 0},${tone * 0.56 | 0})`;
    ctx.fillRect(0, y + 1, size, ph - 2);

    // Grain lines
    for (let g = 0; g < 26; g++) {
      const gy = y + 2 + rnd() * (ph - 4);
      ctx.strokeStyle = `rgba(${28 + rnd() * 30 | 0},${20 + rnd() * 22 | 0},${12 + rnd() * 16 | 0},${0.12 + rnd() * 0.3})`;
      ctx.lineWidth = 0.6 + rnd() * 1.2;
      ctx.beginPath();
      ctx.moveTo(0, gy);
      for (let x = 0; x <= size; x += 32) {
        ctx.lineTo(x, gy + Math.sin(x * 0.05 + i) * 1.6 + (rnd() - 0.5));
      }
      ctx.stroke();
    }

    // Knot
    if (rnd() > 0.55) {
      const kx = rnd() * size;
      const ky = y + ph * 0.5;
      for (let k = 5; k > 0; k--) {
        ctx.strokeStyle = `rgba(38,26,16,${0.15 + k * 0.05})`;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.ellipse(kx, ky, k * 1.7, k * 1.1, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    // Dark gap between planks
    ctx.fillStyle = 'rgba(12,9,6,0.85)';
    ctx.fillRect(0, y, size, 1.6);
  }
  return finishTexture(c, 4);
}

/** End-grain disc for stacked logs (concentric rings). */
function logEndTexture(size = 256): THREE.Texture {
  resetRng(131);
  const { c, ctx } = makeCanvas(size);
  ctx.fillStyle = '#8a6f4c';
  ctx.fillRect(0, 0, size, size);
  const cx = size / 2;
  const cy = size / 2;
  for (let r = size * 0.47; r > 2; r -= 2 + rnd() * 5) {
    ctx.strokeStyle = `rgba(${88 + rnd() * 44 | 0},${64 + rnd() * 34 | 0},${40 + rnd() * 26 | 0},${0.35 + rnd() * 0.4})`;
    ctx.lineWidth = 1 + rnd() * 1.6;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.stroke();
  }
  // Radial checks
  for (let i = 0; i < 9; i++) {
    const a = rnd() * Math.PI * 2;
    ctx.strokeStyle = 'rgba(40,28,16,0.5)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(a) * size * 0.47, cy + Math.sin(a) * size * 0.47);
    ctx.stroke();
  }
  // Bark ring
  ctx.strokeStyle = 'rgba(38,28,18,0.9)';
  ctx.lineWidth = size * 0.045;
  ctx.beginPath();
  ctx.arc(cx, cy, size * 0.475, 0, Math.PI * 2);
  ctx.stroke();
  return finishTexture(c, 1);
}

/** Rusted corrugated sheet — horizontal ribs with rust runs. */
function corrugatedTexture(size = 512): THREE.Texture {
  resetRng(151);
  const { c, ctx } = makeCanvas(size);
  ctx.fillStyle = '#6b6f70';
  ctx.fillRect(0, 0, size, size);

  // Ribs
  const ribs = 16;
  for (let i = 0; i < ribs; i++) {
    const x = (i / ribs) * size;
    const g = ctx.createLinearGradient(x, 0, x + size / ribs, 0);
    g.addColorStop(0, 'rgba(255,255,255,0.16)');
    g.addColorStop(0.5, 'rgba(0,0,0,0.22)');
    g.addColorStop(1, 'rgba(255,255,255,0.10)');
    ctx.fillStyle = g;
    ctx.fillRect(x, 0, size / ribs, size);
  }

  // Rust blooms
  for (let i = 0; i < 140; i++) {
    const x = rnd() * size;
    const y = rnd() * size;
    const r = 4 + rnd() * 34;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, `rgba(${132 + rnd() * 40 | 0},${62 + rnd() * 30 | 0},${26 + rnd() * 18 | 0},${0.25 + rnd() * 0.45})`);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  // Streaks
  for (let i = 0; i < 60; i++) {
    const x = rnd() * size;
    ctx.fillStyle = `rgba(${110 + rnd() * 40 | 0},${54 + rnd() * 26 | 0},${24 + rnd() * 16 | 0},${0.1 + rnd() * 0.25})`;
    ctx.fillRect(x, rnd() * size, 1 + rnd() * 3, 20 + rnd() * 120);
  }
  return finishTexture(c, 2);
}

/** Coarse burlap weave for sandbags. */
function burlapTexture(size = 256): THREE.Texture {
  resetRng(173);
  const { c, ctx } = makeCanvas(size);
  ctx.fillStyle = '#8c7a56';
  ctx.fillRect(0, 0, size, size);

  for (let y = 0; y < size; y += 4) {
    for (let x = 0; x < size; x += 4) {
      const on = ((x / 4 + y / 4) | 0) % 2 === 0;
      ctx.fillStyle = on ? `rgba(255,240,200,${0.05 + rnd() * 0.10})` : `rgba(60,48,28,${0.06 + rnd() * 0.12})`;
      ctx.fillRect(x, y, 4, 4);
    }
  }
  for (let i = 0; i < 200; i++) {
    const x = rnd() * size;
    const y = rnd() * size;
    ctx.fillStyle = `rgba(${60 + rnd() * 40 | 0},${50 + rnd() * 30 | 0},${30 + rnd() * 20 | 0},0.18)`;
    ctx.beginPath();
    ctx.arc(x, y, 1 + rnd() * 3, 0, Math.PI * 2);
    ctx.fill();
  }
  return finishTexture(c, 3);
}

/** Woven canvas / tarp with stretched folds. */
function canvasTexture(size = 256): THREE.Texture {
  resetRng(191);
  const { c, ctx } = makeCanvas(size);
  ctx.fillStyle = '#6d6a55';
  ctx.fillRect(0, 0, size, size);
  for (let i = 0; i < 70; i++) {
    const x = rnd() * size;
    const g = ctx.createLinearGradient(x, 0, x + 26, 0);
    g.addColorStop(0, 'rgba(255,255,255,0.05)');
    g.addColorStop(0.5, 'rgba(0,0,0,0.10)');
    g.addColorStop(1, 'rgba(255,255,255,0.04)');
    ctx.fillStyle = g;
    ctx.fillRect(x, 0, 26, size);
  }
  for (let y = 0; y < size; y += 3) {
    ctx.fillStyle = `rgba(${40 + rnd() * 30 | 0},${38 + rnd() * 26 | 0},${28 + rnd() * 20 | 0},0.06)`;
    ctx.fillRect(0, y, size, 1);
  }
  return finishTexture(c, 2);
}

/** Faded olive truck paint with chipped rust. */
function truckPaintTexture(size = 256): THREE.Texture {
  resetRng(211);
  const { c, ctx } = makeCanvas(size);
  ctx.fillStyle = '#4a5138';
  ctx.fillRect(0, 0, size, size);
  for (let i = 0; i < 220; i++) {
    const x = rnd() * size;
    const y = rnd() * size;
    const r = 1 + rnd() * 9;
    ctx.fillStyle = rnd() > 0.5
      ? `rgba(${120 + rnd() * 40 | 0},${62 + rnd() * 26 | 0},${28 + rnd() * 16 | 0},${0.25 + rnd() * 0.4})`
      : `rgba(${70 + rnd() * 40 | 0},${78 + rnd() * 40 | 0},${54 + rnd() * 30 | 0},0.35)`;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  // Dirt band along the bottom
  const g = ctx.createLinearGradient(0, size * 0.6, 0, size);
  g.addColorStop(0, 'rgba(0,0,0,0)');
  g.addColorStop(1, 'rgba(52,42,26,0.55)');
  ctx.fillStyle = g;
  ctx.fillRect(0, size * 0.6, size, size * 0.4);
  return finishTexture(c, 2);
}

/** Mossy shingle / corrugated roof with green growth. */
function shingleTexture(size = 512): THREE.Texture {
  resetRng(233);
  const { c, ctx } = makeCanvas(size);
  ctx.fillStyle = '#4d4a42';
  ctx.fillRect(0, 0, size, size);
  const rows = 14;
  const rh = size / rows;
  for (let i = 0; i < rows; i++) {
    const y = i * rh;
    for (let x = -rh; x < size; x += rh * 1.6) {
      const tone = 58 + rnd() * 44;
      ctx.fillStyle = `rgb(${tone | 0},${tone * 0.96 | 0},${tone * 0.86 | 0})`;
      ctx.fillRect(x + (i % 2) * rh * 0.8, y, rh * 1.5, rh - 1);
    }
    ctx.fillStyle = 'rgba(10,10,8,0.6)';
    ctx.fillRect(0, y, size, 1.4);
  }
  // Moss
  for (let i = 0; i < 500; i++) {
    const x = rnd() * size;
    const y = rnd() * size;
    ctx.fillStyle = `rgba(${64 + rnd() * 40 | 0},${80 + rnd() * 44 | 0},${44 + rnd() * 26 | 0},${0.10 + rnd() * 0.28})`;
    ctx.beginPath();
    ctx.arc(x, y, 1 + rnd() * 7, 0, Math.PI * 2);
    ctx.fill();
  }
  return finishTexture(c, 3);
}

/** Soft moss overlay tint used to break up hard edges on rocks and logs. */
function mossOverlayTexture(size = 256): THREE.Texture {
  resetRng(251);
  const { c, ctx } = makeCanvas(size);
  ctx.clearRect(0, 0, size, size);
  for (let i = 0; i < 900; i++) {
    const x = rnd() * size;
    const y = rnd() * size;
    const r = 1 + rnd() * 6;
    ctx.fillStyle = `rgba(${52 + rnd() * 34 | 0},${78 + rnd() * 44 | 0},${36 + rnd() * 24 | 0},${0.10 + rnd() * 0.34})`;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  return finishTexture(c, 2);
}

/* ------------------------------------------------------------------ *
 * Material cache
 * ------------------------------------------------------------------ */

const cache = new Map<string, THREE.MeshStandardMaterial>();

function buildMaterial(
  slot: SurfaceSlot,
  opts: {
    map: THREE.Texture;
    color?: number;
    roughness?: number;
    metalness?: number;
    normalScale?: number;
    side?: THREE.Side;
  }
): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    map: opts.map,
    color: opts.color ?? 0xffffff,
    roughness: opts.roughness ?? 0.9,
    metalness: opts.metalness ?? 0.02,
    side: opts.side ?? THREE.FrontSide,
  });
  // Give every slot a sane default normal strength. Untextured, this is a no-op; once an
  // authored normal map lands it immediately reads as relief rather than flat.
  mat.normalScale = new THREE.Vector2(1, 1);
  // Mark this material as a placeholder target so the texture pipeline can find it.
  mat.userData.textureSlot = slot;
  mat.name = `slot:${slot}`;
  textureSlots.set(slot, mat);
  return mat;
}

/**
 * Returns a shared material for a surface type. Created once, reused everywhere.
 * Dispose via `disposeMaterialLibrary()` on scene teardown.
 */
export function getMaterial(slot: SurfaceSlot): THREE.MeshStandardMaterial {
  const hit = cache.get(slot);
  if (hit) return hit;

  let mat: THREE.MeshStandardMaterial;
  switch (slot) {
    case 'mud_ground':
      mat = buildMaterial(slot, { map: mudTexture(), roughness: 0.96 });
      break;
    case 'dirt_road':
      mat = buildMaterial(slot, { map: roadTexture(), roughness: 0.94 });
      break;
    case 'bark_pine':
      mat = buildMaterial(slot, { map: barkTexture(), roughness: 0.92 });
      break;
    case 'grass_forest':
      mat = buildMaterial(slot, { map: grassTexture(), roughness: 0.97 });
      break;
    case 'rock_granite':
      mat = buildMaterial(slot, { map: rockTexture(), roughness: 0.88, metalness: 0.04 });
      break;
    case 'wood_planks':
      mat = buildMaterial(slot, { map: woodPlankTexture(), roughness: 0.86 });
      break;
    case 'log_endgrain':
      mat = buildMaterial(slot, { map: logEndTexture(), roughness: 0.9 });
      break;
    case 'corrugated_metal':
      mat = buildMaterial(slot, { map: corrugatedTexture(), roughness: 0.62, metalness: 0.42 });
      break;
    case 'sandbag_burlap':
      mat = buildMaterial(slot, { map: burlapTexture(), roughness: 0.95 });
      break;
    case 'canvas_tarp':
      mat = buildMaterial(slot, { map: canvasTexture(), roughness: 0.9, side: THREE.DoubleSide });
      break;
    case 'truck_paint':
      mat = buildMaterial(slot, { map: truckPaintTexture(), roughness: 0.68, metalness: 0.28 });
      break;
    case 'roof_shingle':
      mat = buildMaterial(slot, { map: shingleTexture(), roughness: 0.88, metalness: 0.06 });
      break;
    case 'moss_overlay':
      mat = buildMaterial(slot, {
        map: mossOverlayTexture(),
        roughness: 1,
        side: THREE.DoubleSide,
      });
      // Decal layer: transparent, must not write depth or z-fight with the ground, and
      // must not be lit as a solid surface. The authored map is a scatter of patches on
      // black; the loader converts luminance to alpha so the gaps vanish.
      mat.transparent = true;
      mat.depthWrite = false;
      mat.alphaTest = 0.05;
      mat.polygonOffset = true;
      mat.polygonOffsetFactor = -2;
      mat.polygonOffsetUnits = -2;
      break;
    default:
      mat = buildMaterial(slot, { map: mudTexture() });
  }
  cache.set(slot, mat);
  return mat;
}

/** Frees every generated texture + material. Safe to call more than once. */
export function disposeMaterialLibrary() {
  for (const mat of cache.values()) {
    mat.map?.dispose();
    mat.dispose();
  }
  cache.clear();
  textureSlots.clear();
}

/** Simple untextured materials for small hardware where a texture would be wasted. */
/**
 * Shared plain (untextured) materials.
 *
 * These used to construct a fresh material on every call, which meant every rope, hinge
 * and bucket in the camp was its own shader program instance — over a hundred single-use
 * materials. They are now cached singletons: same look, one material each.
 */
const _plainCache = new Map<string, THREE.MeshStandardMaterial>();
function plain(key: string, make: () => THREE.MeshStandardMaterial): THREE.MeshStandardMaterial {
  let m = _plainCache.get(key);
  if (!m) {
    m = make();
    _plainCache.set(key, m);
  }
  return m;
}

export const plainMaterials = {
  rustyMetal: () =>
    plain('rustyMetal', () => new THREE.MeshStandardMaterial({ color: 0x5d4a38, roughness: 0.72, metalness: 0.55 })),
  darkMetal: () =>
    plain('darkMetal', () => new THREE.MeshStandardMaterial({ color: 0x2a2b2c, roughness: 0.5, metalness: 0.8 })),
  rope: () =>
    plain('rope', () => new THREE.MeshStandardMaterial({ color: 0x6b5a3c, roughness: 1 })),
  lanternGlow: () =>
    plain('lanternGlow', () =>
      new THREE.MeshStandardMaterial({
        color: 0xffcf87,
        emissive: 0xffa53a,
        emissiveIntensity: 3.2,
        roughness: 0.4,
      })
    ),
  water: () =>
    plain('water', () =>
      new THREE.MeshStandardMaterial({
        color: 0x2b3a34,
        roughness: 0.14,
        metalness: 0.62,
        transparent: true,
        opacity: 0.86,
      })
    ),
};
