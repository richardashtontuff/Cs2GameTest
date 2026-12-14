import * as THREE from 'three';
import { ModelAsset, LightingPreset } from '../types';

export const lightingPresets: LightingPreset[] = [
  {
    id: 'studio',
    name: 'Studio Softbox',
    keyColor: '#ffffff',
    fillColor: '#93c5fd',
    groundColor: '#1e293b',
    ambientIntensity: 0.8,
    background: '#090d16',
  },
  {
    id: 'cyberpunk',
    name: 'Cyberpunk Neon',
    keyColor: '#ec4899',
    fillColor: '#06b6d4',
    groundColor: '#312e81',
    ambientIntensity: 0.6,
    background: '#030712',
  },
  {
    id: 'sunset',
    name: 'Sunset Desert',
    keyColor: '#f59e0b',
    fillColor: '#f43f5e',
    groundColor: '#451a03',
    ambientIntensity: 0.7,
    background: '#0c0a09',
  },
  {
    id: 'arctic',
    name: 'Arctic Daylight',
    keyColor: '#e0f2fe',
    fillColor: '#bae6fd',
    groundColor: '#0f172a',
    ambientIntensity: 0.9,
    background: '#020617',
  },
];

function preserveOriginalMaterials(group: THREE.Group) {
  group.traverse((child) => {
    if ((child as THREE.Mesh).isMesh) {
      const mesh = child as THREE.Mesh;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      if (mesh.material && !mesh.userData.originalMaterial) {
        mesh.userData.originalMaterial = Array.isArray(mesh.material)
          ? mesh.material.map((m) => m.clone())
          : mesh.material.clone();
      }
    }
  });
}

export function createProceduralRobotModel(): ModelAsset {
  const group = new THREE.Group();

  const torsoGeo = new THREE.BoxGeometry(1.0, 1.3, 0.7);
  const torsoMat = new THREE.MeshStandardMaterial({ color: 0x4f46e5, roughness: 0.25, metalness: 0.8 });
  const torso = new THREE.Mesh(torsoGeo, torsoMat);
  torso.position.y = 1.35;
  group.add(torso);

  const headGeo = new THREE.BoxGeometry(0.65, 0.55, 0.65);
  const headMat = new THREE.MeshStandardMaterial({ color: 0x06b6d4, roughness: 0.12, metalness: 0.9 });
  const head = new THREE.Mesh(headGeo, headMat);
  head.position.set(0, 2.25, 0);
  group.add(head);

  const shoulderGeo = new THREE.SphereGeometry(0.3, 16, 16);
  const shoulderMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.45, metalness: 0.6 });
  const leftShoulder = new THREE.Mesh(shoulderGeo, shoulderMat);
  leftShoulder.position.set(-0.68, 1.8, 0);
  group.add(leftShoulder);

  const rightShoulder = leftShoulder.clone();
  rightShoulder.position.set(0.68, 1.8, 0);
  group.add(rightShoulder);

  const armGeo = new THREE.CylinderGeometry(0.16, 0.14, 0.95, 16);
  const armMat = new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.35, metalness: 0.7 });
  const leftArm = new THREE.Mesh(armGeo, armMat);
  leftArm.position.set(-0.75, 1.2, 0);
  group.add(leftArm);

  const rightArm = leftArm.clone();
  rightArm.position.set(0.75, 1.2, 0);
  group.add(rightArm);

  const legGeo = new THREE.CylinderGeometry(0.2, 0.16, 0.85, 16);
  const legMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.45, metalness: 0.75 });
  const leftLeg = new THREE.Mesh(legGeo, legMat);
  leftLeg.position.set(-0.28, 0.425, 0);
  group.add(leftLeg);

  const rightLeg = leftLeg.clone();
  rightLeg.position.set(0.28, 0.425, 0);
  group.add(rightLeg);

  const coreGeo = new THREE.CylinderGeometry(0.2, 0.2, 0.08, 16);
  const coreMat = new THREE.MeshStandardMaterial({ color: 0x22d3ee, emissive: 0x22d3ee, emissiveIntensity: 0.8 });
  const core = new THREE.Mesh(coreGeo, coreMat);
  core.rotation.x = Math.PI / 2;
  core.position.set(0, 1.38, 0.36);
  group.add(core);

  preserveOriginalMaterials(group);

  const times = [0, 1, 2];
  const values = [0, 0, 0, 0, 0.08, 0, 0, 0, 0];
  const positionKF = new THREE.VectorKeyframeTrack('.position', times, values);
  const clip = new THREE.AnimationClip('IdleHover', 2, [positionKF]);

  return {
    id: 'default_robot',
    name: 'CyberMech V1',
    sourceLabel: 'Built-in Procedural',
    type: 'procedural',
    object: group,
    animations: [clip],
    polygonCount: 1420,
    meshCount: 9,
    boneCount: 0,
    fileSize: 'Built-in',
  };
}

export function createSciFiFighterModel(): ModelAsset {
  const group = new THREE.Group();

  const hullGeo = new THREE.ConeGeometry(0.75, 2.8, 4);
  const hullMat = new THREE.MeshStandardMaterial({ color: 0x0284c7, roughness: 0.2, metalness: 0.85 });
  const hull = new THREE.Mesh(hullGeo, hullMat);
  hull.rotation.x = Math.PI / 2;
  hull.position.y = 0.9;
  group.add(hull);

  const wingGeo = new THREE.BoxGeometry(3.2, 0.08, 1.0);
  const wingMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.35, metalness: 0.7 });
  const wings = new THREE.Mesh(wingGeo, wingMat);
  wings.position.set(0, 0.9, 0.2);
  group.add(wings);

  const canopyGeo = new THREE.SphereGeometry(0.36, 16, 16);
  const canopyMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.1, metalness: 0.9 });
  const canopy = new THREE.Mesh(canopyGeo, canopyMat);
  canopy.position.set(0, 1.1, 0.25);
  group.add(canopy);

  const engineGeo = new THREE.CylinderGeometry(0.26, 0.26, 0.35, 16);
  const engineMat = new THREE.MeshStandardMaterial({ color: 0xf43f5e, emissive: 0xf43f5e, emissiveIntensity: 1.0 });
  const engine = new THREE.Mesh(engineGeo, engineMat);
  engine.rotation.x = Math.PI / 2;
  engine.position.set(0, 0.9, -1.2);
  group.add(engine);

  preserveOriginalMaterials(group);

  return {
    id: 'scifi_fighter',
    name: 'AeroInterceptor X',
    sourceLabel: 'Built-in Procedural',
    type: 'procedural',
    object: group,
    animations: [],
    polygonCount: 980,
    meshCount: 4,
    boneCount: 0,
    fileSize: 'Built-in',
  };
}
