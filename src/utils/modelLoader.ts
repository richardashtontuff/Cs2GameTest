import * as THREE from 'three';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import {
  computeBoundsTree,
  disposeBoundsTree,
  acceleratedRaycast,
  computeBatchedBoundsTree,
  disposeBatchedBoundsTree,
} from 'three-mesh-bvh';
import { ModelAsset } from '../types';

let bvhRegistered = false;
export function ensureBvhRegistered(): void {
  if (bvhRegistered) return;
  THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
  THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;
  THREE.Mesh.prototype.raycast = acceleratedRaycast;
  if (THREE.BatchedMesh) {
    THREE.BatchedMesh.prototype.computeBoundsTree = computeBatchedBoundsTree;
    THREE.BatchedMesh.prototype.disposeBoundsTree = disposeBatchedBoundsTree;
  }
  bvhRegistered = true;
}

ensureBvhRegistered();

let sharedDracoLoader: DRACOLoader | null = null;
let sharedKtx2Loader: KTX2Loader | null = null;

export function initAssetDecoders(renderer?: THREE.WebGLRenderer): {
  draco: DRACOLoader;
  ktx2: KTX2Loader;
} {
  if (!sharedDracoLoader) {
    sharedDracoLoader = new DRACOLoader();
    sharedDracoLoader.setDecoderPath('/decoders/draco/');
  }
  if (!sharedKtx2Loader) {
    sharedKtx2Loader = new KTX2Loader();
    sharedKtx2Loader.setTranscoderPath('/decoders/basis/');
  }
  if (renderer) {
    sharedKtx2Loader.detectSupport(renderer);
  }
  return { draco: sharedDracoLoader, ktx2: sharedKtx2Loader };
}

export function disposeAssetDecoders(): void {
  sharedDracoLoader?.dispose();
  sharedDracoLoader = null;
  sharedKtx2Loader?.dispose();
  sharedKtx2Loader = null;
}

const TARGET_MODEL_HEIGHT = 2.4;

/**
 * Strips horizontal X/Z root motion from hip/root position tracks so Mixamo/FBX
 * clips play cleanly in-place, and fixes Jump/Climbing vertical hip alignment.
 */
function normalizeClipTracks(clip: THREE.AnimationClip): THREE.AnimationClip {
  let working = clip.clone();

  // For Jump.fbx: trim away the 0.6s crouch windup and 1.1s post-land recovery
  // so Spacebar immediately plays the takeoff -> apex -> landing arc (~0.90s).
  if (working.name === 'Jump' && working.duration > 2.0) {
    working = THREE.AnimationUtils.subclip(working, 'Jump', 18, 45, 30);
  }

  working.tracks = working.tracks.map((track) => {
    if (track.name.endsWith('.position') && /hips|root/i.test(track.name) && track.values.length >= 3) {
      const baseY = 44.5;
      const newValues = new Float32Array(track.values.length);

      for (let i = 0; i < track.values.length; i += 3) {
        newValues[i] = 0;
        newValues[i + 2] = 0;

        let yVal = track.values[i + 1];
        if (working.name === 'Jump') {
          yVal = Math.max(43.5, Math.min(58, yVal));
        } else if (working.name === 'Climbing') {
          yVal = baseY + (yVal - 60) * 0.14;
        } else if (working.name === 'Idle Crouching Aiming') {
          yVal += 3.55;
        }
        newValues[i + 1] = yVal;
      }

      const nextTrack = track.clone();
      nextTrack.values = newValues;
      return nextTrack;
    }
    return track;
  });

  return working;
}

/**
 * Computes an accurate world-space bounding box that respects current SkinnedMesh
 * bone transforms (unlike THREE.Box3.setFromObject, which measures unskinned bind pose).
 */
function computeSkinnedBoundingBox(root: THREE.Object3D): THREE.Box3 {
  root.updateMatrixWorld(true);
  const box = new THREE.Box3();
  const vertex = new THREE.Vector3();
  let hasSkinnedMesh = false;

  root.traverse((child) => {
    const skinned = child as THREE.SkinnedMesh;
    if (skinned.isSkinnedMesh && skinned.geometry?.attributes?.position) {
      hasSkinnedMesh = true;
      skinned.skeleton?.update();
      const posAttr = skinned.geometry.attributes.position;
      for (let i = 0; i < posAttr.count; i++) {
        vertex.fromBufferAttribute(posAttr, i);
        skinned.applyBoneTransform(i, vertex);
        vertex.applyMatrix4(skinned.matrixWorld);
        box.expandByPoint(vertex);
      }
    }
  });

  if (!hasSkinnedMesh || box.isEmpty()) {
    box.setFromObject(root);
  }
  return box;
}

/**
 * Derives two aligned climbing subclips from the raw Climbing clip:
 * 1) ClimbLoop (wall ascent cycle, frames 10..48)
 * 2) ClimbMantle (hanging off ledge -> grab -> swing over onto top, frames 50..115)
 *    with end pose aligned to standing Hips=(0, 44.5, 0) so the character starts
 *    hanging outside & below the ledge and finishes standing cleanly on top.
 */
function createClimbingSubclips(rawClimbClip: THREE.AnimationClip): THREE.AnimationClip[] {
  // Phase 1: Vertical wall climb loop (frames 12..46)
  const climbLoop = THREE.AnimationUtils.subclip(rawClimbClip, 'ClimbLoop', 12, 46, 30);
  climbLoop.tracks = climbLoop.tracks.map((track) => {
    if (track.name.endsWith('.position') && /hips|root/i.test(track.name) && track.values.length >= 3) {
      const firstY = track.values[1];
      const newValues = new Float32Array(track.values.length);
      for (let i = 0; i < track.values.length; i += 3) {
        newValues[i] = 0;
        newValues[i + 1] = 44.5 + (track.values[i + 1] - firstY) * 0.25;
        newValues[i + 2] = 0;
      }
      const next = track.clone();
      next.values = newValues;
      return next;
    }
    return track;
  });

  // Phase 2: Ledge hang -> grab -> swing over onto ledge top (frames 48..115, t=1.60s..3.83s).
  // At t=3.83s, raw feet are at Y≈126 and Z≈15. Subtracting 122 from Y puts the crouched feet
  // flush at Idle ankle height (~0.16m) on top of the ledge, while at t=2.25s the hands sit
  // squarely on top of the ledge lip (~0.08m inside) when topXZ is inset 0.55m.
  const climbMantle = THREE.AnimationUtils.subclip(rawClimbClip, 'ClimbMantle', 48, 115, 30);
  climbMantle.tracks = climbMantle.tracks.map((track) => {
    if (track.name.endsWith('.position') && /hips|root/i.test(track.name) && track.values.length >= 3) {
      const lastIdx = track.values.length - 3;
      const endX = track.values[lastIdx];
      const newValues = new Float32Array(track.values.length);
      for (let i = 0; i < track.values.length; i += 3) {
        newValues[i] = track.values[i] - endX;
        newValues[i + 1] = track.values[i + 1] - 122;
        newValues[i + 2] = track.values[i + 2] - 15.0;
      }
      const next = track.clone();
      next.values = newValues;
      return next;
    }
    return track;
  });

  return [climbLoop, climbMantle];
}

/**
 * Computes geometry stats, builds BVH on static meshes, and preserves original materials.
 */
function analyzeAndPrepareObject(root: THREE.Object3D): {
  polygonCount: number;
  meshCount: number;
  boneCount: number;
} {
  let polygonCount = 0;
  let meshCount = 0;
  let boneCount = 0;

  root.traverse((child) => {
    if ((child as THREE.Bone).isBone) {
      boneCount++;
    }
    if ((child as THREE.Mesh).isMesh) {
      meshCount++;
      const mesh = child as THREE.Mesh;
      mesh.castShadow = true;
      mesh.receiveShadow = true;

      if (mesh.geometry) {
        if (mesh.geometry.index) {
          polygonCount += mesh.geometry.index.count / 3;
        } else if (mesh.geometry.attributes.position) {
          polygonCount += mesh.geometry.attributes.position.count / 3;
        }
        if (!(mesh as THREE.SkinnedMesh).isSkinnedMesh && !mesh.geometry.boundsTree) {
          mesh.geometry.computeBoundsTree();
        }
      }

      if (mesh.material && !mesh.userData.originalMaterial) {
        mesh.userData.originalMaterial = Array.isArray(mesh.material)
          ? mesh.material.map((m) => m.clone())
          : mesh.material.clone();
      }
    }
  });

  return {
    polygonCount: Math.round(polygonCount),
    meshCount,
    boneCount,
  };
}

/**
 * Normalizes a loaded 3D object into a wrapper Group scaled to ~2.4 units tall
 * with its bottom-center resting flush at y = 0.
 */
export function buildNormalizedAsset(
  id: string,
  name: string,
  type: ModelAsset['type'],
  rawObject: THREE.Object3D,
  rawAnimations: THREE.AnimationClip[],
  options?: { sourceLabel?: string; fileSize?: string }
): ModelAsset {
  const animations: THREE.AnimationClip[] = [];
  for (const clip of rawAnimations || []) {
    if (clip.name === 'Climbing' && clip.duration > 3.0) {
      animations.push(normalizeClipTracks(clip));
      animations.push(...createClimbingSubclips(clip));
    } else {
      animations.push(normalizeClipTracks(clip));
    }
  }

  // Use Idle, Rifle Idle, or first clip at t=0.01 to measure true posed/skinned upright box
  const measureClip =
    animations.find((c) => c.name === 'Idle') ||
    animations.find((c) => c.name === 'Rifle Idle') ||
    animations[0];
  let tempMixer: THREE.AnimationMixer | null = null;
  if (measureClip) {
    tempMixer = new THREE.AnimationMixer(rawObject);
    const action = tempMixer.clipAction(measureClip);
    action.play();
    tempMixer.update(0.01);
  }

  const box = computeSkinnedBoundingBox(rawObject);
  if (tempMixer) {
    tempMixer.stopAllAction();
  }
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);

  const maxAxis = Math.max(size.y, size.x, size.z, 0.001);
  const scaleFactor = size.y > 0.001 ? TARGET_MODEL_HEIGHT / size.y : TARGET_MODEL_HEIGHT / maxAxis;

  const normalizedWrapper = new THREE.Group();
  rawObject.scale.multiplyScalar(scaleFactor);
  rawObject.position.set(
    -center.x * scaleFactor,
    -box.min.y * scaleFactor,
    -center.z * scaleFactor
  );
  normalizedWrapper.add(rawObject);

  const stats = analyzeAndPrepareObject(normalizedWrapper);

  return {
    id,
    name,
    sourceLabel: options?.sourceLabel,
    type,
    object: normalizedWrapper,
    animations,
    fileSize: options?.fileSize,
    polygonCount: stats.polygonCount,
    meshCount: stats.meshCount,
    boneCount: stats.boneCount,
  };
}

/**
 * Safely clones any ModelAsset object, preserving SkinnedMesh skeleton bindings.
 */
export function cloneModelObject(object: THREE.Object3D): THREE.Object3D {
  let hasSkinned = false;
  object.traverse((c) => {
    if ((c as THREE.SkinnedMesh).isSkinnedMesh) {
      hasSkinned = true;
    }
  });
  const cloned = hasSkinned ? cloneSkinned(object) : object.clone();

  const origMaterials: Array<THREE.Material | THREE.Material[] | undefined> = [];
  object.traverse((c) => {
    if ((c as THREE.Mesh).isMesh) {
      origMaterials.push((c as THREE.Mesh).userData.originalMaterial);
    }
  });
  let idx = 0;
  cloned.traverse((c) => {
    if ((c as THREE.Mesh).isMesh) {
      const orig = origMaterials[idx++];
      if (orig) {
        (c as THREE.Mesh).userData.originalMaterial = orig;
      }
    }
  });

  return cloned;
}

export function loadModelFromUrl(
  url: string,
  fileName: string,
  options?: {
    id?: string;
    sourceLabel?: string;
    fileSize?: string;
    onProgress?: (pct: number) => void;
  }
): Promise<ModelAsset> {
  const lower = fileName.toLowerCase();
  const id = options?.id || `model_${Date.now()}`;

  return new Promise((resolve, reject) => {
    const handleProgress = (xhr: ProgressEvent<EventTarget>) => {
      if (xhr.total > 0 && options?.onProgress) {
        options.onProgress(Math.round((xhr.loaded / xhr.total) * 100));
      }
    };

    if (lower.endsWith('.fbx')) {
      const loader = new FBXLoader();
      loader.load(
        url,
        (object) => {
          resolve(
            buildNormalizedAsset(id, fileName, 'fbx', object, object.animations || [], {
              sourceLabel: options?.sourceLabel,
              fileSize: options?.fileSize,
            })
          );
        },
        handleProgress,
        reject
      );
    } else if (lower.endsWith('.glb') || lower.endsWith('.gltf')) {
      const { draco, ktx2 } = initAssetDecoders();
      const loader = new GLTFLoader();
      loader.setDRACOLoader(draco);
      loader.setKTX2Loader(ktx2);
      loader.setMeshoptDecoder(MeshoptDecoder);
      loader.load(
        url,
        (gltf) => {
          resolve(
            buildNormalizedAsset(
              id,
              fileName,
              lower.endsWith('.glb') ? 'glb' : 'gltf',
              gltf.scene,
              gltf.animations || [],
              {
                sourceLabel: options?.sourceLabel,
                fileSize: options?.fileSize,
              }
            )
          );
        },
        handleProgress,
        reject
      );
    } else {
      reject(new Error('Unsupported format. Please use .fbx, .glb, or .gltf.'));
    }
  });
}

export async function loadChunkedFbxFromUrls(
  partUrls: string[],
  fileName: string,
  options?: {
    id?: string;
    sourceLabel?: string;
    fileSize?: string;
    baseClipName?: string;
    extraClips?: Array<{ url: string; name: string }>;
    onProgress?: (pct: number) => void;
  }
): Promise<ModelAsset> {
  const buffers: Uint8Array[] = [];
  let totalBytes = 0;

  for (let i = 0; i < partUrls.length; i++) {
    const res = await fetch(partUrls[i]);
    if (!res.ok) {
      throw new Error(`Failed to fetch model chunk ${i + 1}/${partUrls.length} (${res.status})`);
    }
    const ab = await res.arrayBuffer();
    const u8 = new Uint8Array(ab);
    buffers.push(u8);
    totalBytes += u8.byteLength;
    options?.onProgress?.(Math.round(((i + 1) / partUrls.length) * 80));
  }

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of buffers) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  const loader = new FBXLoader();
  const object = loader.parse(merged.buffer, '/models/');

  const allClips: THREE.AnimationClip[] = [...(object.animations || [])];
  if (allClips[0] && options?.baseClipName) {
    allClips[0].name = options.baseClipName;
  }

  if (options?.extraClips && options.extraClips.length > 0) {
    const extraLoaded = await Promise.all(
      options.extraClips.map(async (item) => {
        const res = await fetch(item.url);
        if (!res.ok) return null;
        const json = await res.json();
        const clip = THREE.AnimationClip.parse(json);
        clip.name = item.name;
        return clip;
      })
    );
    for (const clip of extraLoaded) {
      if (clip) allClips.push(clip);
    }
  }

  options?.onProgress?.(100);

  return buildNormalizedAsset(
    options?.id || `model_${Date.now()}`,
    fileName,
    'fbx',
    object,
    allClips,
    {
      sourceLabel: options?.sourceLabel,
      fileSize: options?.fileSize,
    }
  );
}

/**
 * Fetches and reassembles a multi-part binary FBX prop (such as AK47.fbx)
 * without normalizing its real-world meter scale or orientation.
 */
export async function loadChunkedRawObject(partUrls: string[]): Promise<THREE.Object3D> {
  const buffers: Uint8Array[] = [];
  let totalBytes = 0;

  for (let i = 0; i < partUrls.length; i++) {
    const res = await fetch(partUrls[i]);
    if (!res.ok) {
      throw new Error(`Failed to fetch prop chunk ${i + 1}/${partUrls.length} (${res.status})`);
    }
    const u8 = new Uint8Array(await res.arrayBuffer());
    buffers.push(u8);
    totalBytes += u8.byteLength;
  }

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of buffers) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  const loader = new FBXLoader();
  const object = loader.parse(merged.buffer, '/models/');
  object.traverse((child) => {
    if ((child as THREE.Mesh).isMesh) {
      const m = child as THREE.Mesh;
      m.castShadow = true;
      m.receiveShadow = true;
      if (m.geometry && !m.geometry.boundsTree) {
        m.geometry.computeBoundsTree();
      }
    }
  });
  return object;
}

