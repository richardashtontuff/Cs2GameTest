import { MeshStandardNodeMaterial } from 'three/webgpu';
import { clamp, float, positionLocal, sin } from 'three/tsl';
import * as THREE from 'three';
import { registerDerivedSlotMaterial, type SurfaceSlot } from './MaterialLibrary';

const cache = new Map<SurfaceSlot, MeshStandardNodeMaterial>();

/**
 * Clone one authored surface into a TSL/NodeMaterial. Three can compile this node graph
 * for its WebGPU renderer and its WebGL fallback, while the normal/albedo/roughness maps
 * stay attached to the standard material slots and remain replaceable by TextureLoader.
 */
export function getTexturedNodeMaterial(
  slot: SurfaceSlot,
  source: THREE.MeshStandardMaterial
): MeshStandardNodeMaterial {
  const cached = cache.get(slot);
  if (cached) return cached;

  const material = new MeshStandardNodeMaterial();
  material.name = `tsl:${slot}`;
  material.color.copy(source.color);
  material.map = source.map;
  material.normalMap = source.normalMap;
  material.normalScale.copy(source.normalScale);
  material.roughnessMap = source.roughnessMap;
  material.metalnessMap = source.metalnessMap;
  material.aoMap = source.aoMap;
  material.aoMapIntensity = source.aoMapIntensity;
  material.roughness = source.roughness;
  material.metalness = source.metalness;
  material.side = source.side;
  material.alphaTest = source.alphaTest;
  material.transparent = source.transparent;
  material.flatShading = source.flatShading;
  material.userData = { ...source.userData, textureSlot: slot, nodeSurface: true };

  // A restrained directional grain changes micro-roughness, not the authored albedo.
  // Bark fibers run along local Y; plank/shingle variation follows local X.
  const grainAxis = slot === 'bark_pine' ? positionLocal.y : positionLocal.x;
  const crossGrain = slot === 'bark_pine' ? positionLocal.x : positionLocal.z;
  const frequency = slot === 'bark_pine' ? 92 : 58;
  const phase = grainAxis.mul(frequency).add(sin(crossGrain.mul(2.7)).mul(2.1));
  const grainWave = sin(phase);
  material.roughnessNode = clamp(float(source.roughness).add(grainWave.mul(0.055)), 0.42, 1.0);

  // The texture loader updates node materials through the same derived slot registry as
  // standard materials, so async albedo and normal-map arrivals stay in sync.
  registerDerivedSlotMaterial(slot, material as unknown as THREE.MeshStandardMaterial);
  cache.set(slot, material);
  return material;
}
