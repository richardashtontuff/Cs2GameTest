import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { getGpuAlbedoUniformLayoutBytes } from '../src/world/GpuAlbedo';
import { getTexturedNodeMaterial } from '../src/world/SurfaceNodeMaterials';

test('GPU wood-detail uniforms obey 16-byte WGSL alignment', () => {
  assert.equal(getGpuAlbedoUniformLayoutBytes(), 96);
  assert.equal(getGpuAlbedoUniformLayoutBytes() % 16, 0);
});

test('GPU roughness generation degrades cleanly when WebGPU is absent', async () => {
  const hasWebGpu = typeof navigator !== 'undefined' && Boolean(navigator.gpu);
  if (!hasWebGpu) {
    const texture = await import('../src/world/GpuAlbedo').then(({ createGpuWoodRoughnessTile }) => createGpuWoodRoughnessTile());
    assert.equal(texture, null);
  }
});

test('wood and bark node materials preserve authored albedo maps and add a TSL roughness node', () => {
  const base = new THREE.MeshStandardMaterial({ map: new THREE.Texture(), roughness: 0.86 });
  base.userData.textureSlot = 'wood_planks';
  const material = getTexturedNodeMaterial('wood_planks', base);
  assert.equal(material.map, base.map);
  assert.equal(material.userData.textureSlot, 'wood_planks');
  assert.ok(material.roughnessNode, 'TSL graph adds subtle directional grain roughness');
});
