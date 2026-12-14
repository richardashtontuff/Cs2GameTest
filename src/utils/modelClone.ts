import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';

/** Clones a model while preserving SkinnedMesh skeleton bindings and source materials. */
export function cloneModelObject(object: THREE.Object3D): THREE.Object3D {
  let hasSkinned = false;
  object.traverse((child) => {
    if ((child as THREE.SkinnedMesh).isSkinnedMesh) hasSkinned = true;
  });
  const cloned = hasSkinned ? cloneSkinned(object) : object.clone();

  const originalMaterials: Array<THREE.Material | THREE.Material[] | undefined> = [];
  object.traverse((child) => {
    if ((child as THREE.Mesh).isMesh) {
      originalMaterials.push((child as THREE.Mesh).userData.originalMaterial);
    }
  });
  let index = 0;
  cloned.traverse((child) => {
    if ((child as THREE.Mesh).isMesh) {
      const original = originalMaterials[index++];
      if (original) (child as THREE.Mesh).userData.originalMaterial = original;
    }
  });

  return cloned;
}
