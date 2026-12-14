import * as THREE from 'three';

export type AppMode = 'studio' | 'game' | 'guide';

export type CameraPerspective = 'fps' | 'tps';

export interface ModelAsset {
  id: string;
  name: string;
  sourceLabel?: string;
  type: 'fbx' | 'gltf' | 'glb' | 'obj' | 'procedural';
  object: THREE.Object3D;
  animations: THREE.AnimationClip[];
  mixer?: THREE.AnimationMixer;
  fileSize?: string;
  polygonCount: number;
  meshCount: number;
  boneCount?: number;
}

export type LightingMode = 'standard' | 'hybrid' | 'pathtraced';

export type QualityTier = 'performance' | 'balanced' | 'ultra';

export type TimeOfDay = 'overcast' | 'dawn' | 'dusk' | 'night';

export type InspectPass = 'final' | 'gi' | 'reflections' | 'volumetrics' | 'normals' | 'path';

export interface LightingDiagnostics {
  shadersCompiled: number;
  shadersTotal: number;
  allShadersValid: boolean;
  compileErrors: string[];
  activeMode: LightingMode;
  effectiveTier: QualityTier;
  renderScale: number;
  pathSamples: number;
  maxPathSamples: number;
  isAccumulating: boolean;
  isSoftwareGl: boolean;
  frameMs: number;
}

export interface LightingPreset {
  id: string;
  name: string;
  keyColor: string;
  fillColor: string;
  groundColor: string;
  ambientIntensity: number;
  background: string;
}

export interface GameState {
  score: number;
  health: number;
  level: number;
  isGameOver: boolean;
  isVictory: boolean;
  gemsCollected: number;
  totalGems: number;
  targetsDestroyed: number;
  totalTargets: number;
  activeAnimation: string;
  isAiming: boolean;
  isPointerLocked: boolean;
  nearLedge: boolean;
  hitMarkerTicks: number;
  ammo: number;
  maxAmmo: number;
  isReloading: boolean;
}
