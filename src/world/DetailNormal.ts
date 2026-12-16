import * as THREE from 'three';
import CustomShaderMaterial from 'three-custom-shader-material/vanilla';

/**
 * High-frequency ground detail-normal + lush moss/grass/humus ground blending built on
 * `three-custom-shader-material/vanilla` (`MeshStandardMaterial`).
 *
 * Uses world-space XZ UVs (`vGroundWorldPos.xz`) so the ground transitions organically
 * from damp compound earth into lush mossy woodland floor and autumn humus.
 */

let detailNormalTex: THREE.Texture | null = null;
let fallbackGrassTex: THREE.DataTexture | null = null;
let fallbackMossTex: THREE.DataTexture | null = null;

const groundLushUniforms: {
  uGrassAlbedo: { value: THREE.Texture };
  uMossAlbedo: { value: THREE.Texture };
} = (() => {
  fallbackGrassTex = new THREE.DataTexture(new Uint8Array([54, 72, 36, 255]), 1, 1, THREE.RGBAFormat);
  fallbackGrassTex.wrapS = THREE.RepeatWrapping;
  fallbackGrassTex.wrapT = THREE.RepeatWrapping;
  fallbackGrassTex.colorSpace = THREE.SRGBColorSpace;
  fallbackGrassTex.needsUpdate = true;

  fallbackMossTex = new THREE.DataTexture(new Uint8Array([48, 76, 30, 180]), 1, 1, THREE.RGBAFormat);
  fallbackMossTex.wrapS = THREE.RepeatWrapping;
  fallbackMossTex.wrapT = THREE.RepeatWrapping;
  fallbackMossTex.colorSpace = THREE.SRGBColorSpace;
  fallbackMossTex.needsUpdate = true;

  return {
    uGrassAlbedo: { value: fallbackGrassTex },
    uMossAlbedo: { value: fallbackMossTex },
  };
})();

export function applyGroundLushTextures(maps: {
  grassAlbedo?: THREE.Texture;
  mossAlbedo?: THREE.Texture;
}): void {
  if (maps.grassAlbedo) {
    maps.grassAlbedo.wrapS = THREE.RepeatWrapping;
    maps.grassAlbedo.wrapT = THREE.RepeatWrapping;
    groundLushUniforms.uGrassAlbedo.value = maps.grassAlbedo;
  }
  if (maps.mossAlbedo) {
    maps.mossAlbedo.wrapS = THREE.RepeatWrapping;
    maps.mossAlbedo.wrapT = THREE.RepeatWrapping;
    groundLushUniforms.uMossAlbedo.value = maps.mossAlbedo;
  }
}

function buildDetailNormal(size = 256): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(size, size);

  const octave = (period: number, seed: number) => {
    const g: number[] = [];
    let s = seed;
    for (let i = 0; i < period * period; i++) {
      s = (s * 1664525 + 1013904223) >>> 0;
      g.push(s / 4294967296);
    }
    return (x: number, y: number) => {
      const fx = (x / size) * period;
      const fy = (y / size) * period;
      const x0 = Math.floor(fx) % period;
      const y0 = Math.floor(fy) % period;
      const x1 = (x0 + 1) % period;
      const y1 = (y0 + 1) % period;
      const tx = fx - Math.floor(fx);
      const ty = fy - Math.floor(fy);
      const sx = tx * tx * (3 - 2 * tx);
      const sy = ty * ty * (3 - 2 * ty);
      const a = g[y0 * period + x0];
      const b = g[y0 * period + x1];
      const cc = g[y1 * period + x0];
      const d = g[y1 * period + x1];
      const top = a + (b - a) * sx;
      const bot = cc + (d - cc) * sx;
      return top + (bot - top) * sy;
    };
  };

  const o1 = octave(8, 11);
  const o2 = octave(16, 97);
  const o3 = octave(32, 313);

  const height = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      height[y * size + x] = o1(x, y) * 0.55 + o2(x, y) * 0.3 + o3(x, y) * 0.15;
    }
  }

  const at = (x: number, y: number) => height[((y + size) % size) * size + ((x + size) % size)];
  const strength = 2.4;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (at(x + 1, y) - at(x - 1, y)) * strength;
      const dy = (at(x, y + 1) - at(x, y - 1)) * strength;
      const nx = -dx;
      const ny = -dy;
      const nz = 1;
      const len = Math.hypot(nx, ny, nz);
      const i = (y * size + x) * 4;
      img.data[i] = ((nx / len) * 0.5 + 0.5) * 255;
      img.data[i + 1] = ((ny / len) * 0.5 + 0.5) * 255;
      img.data[i + 2] = ((nz / len) * 0.5 + 0.5) * 255;
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.NoColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

export function getDetailNormal(): THREE.Texture {
  if (!detailNormalTex) detailNormalTex = buildDetailNormal();
  return detailNormalTex;
}

const DETAIL_GROUND_VERT = /* glsl */ `
varying vec3 vGroundWorldPos;
void main() {
  vec4 wp = modelMatrix * vec4(csm_Position, 1.0);
  vGroundWorldPos = wp.xyz;
}
`;

const DETAIL_GROUND_FRAG = /* glsl */ `
uniform sampler2D uDetailNormal;
uniform sampler2D uGrassAlbedo;
uniform sampler2D uMossAlbedo;
uniform float uDetailScale;
uniform float uDetailStrength;
varying vec3 vGroundWorldPos;

void main() {
  vec2 detailUv = vGroundWorldPos.xz * uDetailScale;
  vec3 dN = texture2D(uDetailNormal, detailUv).xyz * 2.0 - 1.0;
  dN.xy *= uDetailStrength;

  // Map horizontal micro-relief (x, z) from world space into view space safely
  vec3 perturbView = (viewMatrix * vec4(dN.x, 0.0, dN.y, 0.0)).xyz;
  csm_FragNormal = normalize(csm_FragNormal + perturbView);

  // Rich organic woodland floor blend: dark humus + grass turf + moss cushions + autumn leaf tint
  vec3 grassCol = texture2D(uGrassAlbedo, vGroundWorldPos.xz / 4.2).rgb;
  vec4 mossSample = texture2D(uMossAlbedo, vGroundWorldPos.xz / 3.4);

  float macroA = sin(vGroundWorldPos.x * 0.27 + cos(vGroundWorldPos.z * 0.23)) * 0.5 + 0.5;
  float macroB = cos(vGroundWorldPos.z * 0.58 - vGroundWorldPos.x * 0.49) * 0.5 + 0.5;
  float micro = sin(vGroundWorldPos.x * 2.1 + vGroundWorldPos.z * 1.7) * 0.5 + 0.5;
  float distCenter = length(vGroundWorldPos.xz);
  float centerLush = mix(0.32, 0.96, smoothstep(2.5, 13.0, distCenter));

  // Darken bare mud toward damp forest humus before layering lush moss & grass turf
  vec3 humusBase = csm_DiffuseColor.rgb * vec3(0.68, 0.62, 0.54);
  float grassMask = clamp((macroA * 0.65 + macroB * 0.35) * centerLush, 0.14, 0.92);
  vec3 lushFloor = mix(humusBase, grassCol * vec3(0.95, 1.04, 0.86), grassMask);

  // Moss cushions in damp pockets
  float mossPocket = smoothstep(0.36, 0.82, macroB * 0.7 + micro * 0.3) * clamp(mossSample.a * 1.15, 0.25, 0.95) * centerLush;
  vec3 mossTint = max(mossSample.rgb, vec3(0.14, 0.24, 0.08)) * vec3(0.82, 1.08, 0.66);
  lushFloor = mix(lushFloor, mossTint, mossPocket * 0.65);

  // Subtle warm fallen-leaf humus mottling matching the autumn leaf carpet
  float leafBed = smoothstep(0.55, 0.92, macroA * 0.5 + (1.0 - macroB) * 0.5) * centerLush;
  lushFloor = mix(lushFloor, vec3(0.31, 0.19, 0.10), leafBed * 0.26);

  csm_DiffuseColor.rgb = lushFloor;

  // Damp humus & mossy pockets modulate roughness naturally
  float dampPatch = sin(vGroundWorldPos.x * 0.23) * cos(vGroundWorldPos.z * 0.19) * 0.5 + 0.5;
  float wetness = smoothstep(0.54, 0.9, dampPatch) * 0.38;
  csm_Roughness = clamp(csm_Roughness * (1.0 - wetness), 0.22, 1.0);
}
`;

/**
 * Builds a unique `CustomShaderMaterial` cloned from `mud_ground` with crisp
 * world-space micro-normal relief and lush moss/grass/humus floor blending.
 */
export function createDetailGroundMaterial(
  baseSlotMat: THREE.MeshStandardMaterial,
  detailScale = 0.45,
  strength = 0.42
): THREE.MeshStandardMaterial {
  const clonedBase = baseSlotMat.clone();
  const detailTex = getDetailNormal();

  const csm = new CustomShaderMaterial({
    baseMaterial: clonedBase,
    vertexShader: DETAIL_GROUND_VERT,
    fragmentShader: DETAIL_GROUND_FRAG,
    uniforms: {
      uDetailNormal: { value: detailTex },
      uGrassAlbedo: groundLushUniforms.uGrassAlbedo,
      uMossAlbedo: groundLushUniforms.uMossAlbedo,
      uDetailScale: { value: detailScale },
      uDetailStrength: { value: strength },
    },
    cacheKey: () => `ground-detail-lush-csm-v3-${detailScale}-${strength}`,
  });

  const out = csm as unknown as THREE.MeshStandardMaterial;
  out.name = 'ground-mud-detail';
  out.userData.detailNormal = detailTex;
  out.userData.detailStrength = strength;
  return out;
}

export function disposeDetailNormals() {
  detailNormalTex?.dispose();
  detailNormalTex = null;
  fallbackGrassTex?.dispose();
  fallbackGrassTex = null;
  fallbackMossTex?.dispose();
  fallbackMossTex = null;
}
