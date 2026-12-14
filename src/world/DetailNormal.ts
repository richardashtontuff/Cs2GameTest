import * as THREE from 'three';
import CustomShaderMaterial from 'three-custom-shader-material/vanilla';

/**
 * High-frequency ground detail-normal + dampness roughness modulation built cleanly
 * on `three-custom-shader-material/vanilla` (`MeshStandardMaterial`).
 *
 * Uses world-space XZ UVs (`vGroundWorldPos.xz`) rather than `vNormalMapUv`, avoiding
 * Three.js preprocessor macro edge cases when base normal/color maps swap dynamically.
 */

let detailNormalTex: THREE.Texture | null = null;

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
  const strength = 2.2;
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

  // Subtle macro dampness patches lower roughness so wet mud catches sky speculars
  float dampPatch = sin(vGroundWorldPos.x * 0.23) * cos(vGroundWorldPos.z * 0.19) * 0.5 + 0.5;
  float wetness = smoothstep(0.58, 0.92, dampPatch) * 0.36;
  csm_Roughness = clamp(csm_Roughness * (1.0 - wetness), 0.18, 1.0);
}
`;

/**
 * Builds a unique `CustomShaderMaterial` cloned from `mud_ground` with crisp
 * world-space micro-normal relief and dampness roughness variation.
 */
export function createDetailGroundMaterial(
  baseSlotMat: THREE.MeshStandardMaterial,
  detailScale = 0.45,
  strength = 0.65
): THREE.MeshStandardMaterial {
  const clonedBase = baseSlotMat.clone();
  const detailTex = getDetailNormal();

  const csm = new CustomShaderMaterial({
    baseMaterial: clonedBase,
    vertexShader: DETAIL_GROUND_VERT,
    fragmentShader: DETAIL_GROUND_FRAG,
    uniforms: {
      uDetailNormal: { value: detailTex },
      uDetailScale: { value: detailScale },
      uDetailStrength: { value: strength },
    },
    cacheKey: () => `ground-detail-csm-v2-${detailScale}-${strength}`,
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
}
