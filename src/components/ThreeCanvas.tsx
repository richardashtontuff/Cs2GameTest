import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import {
  AppMode,
  CameraPerspective,
  ModelAsset,
  LightingPreset,
  GameState,
  LightingMode,
  QualityTier,
  TimeOfDay,
  InspectPass,
  LightingDiagnostics,
} from '../types';
import { soundManager } from '../utils/audio';
import { cloneModelObject } from '../utils/modelClone';
import type { CampCollisionBounds, CampResult } from '../world/LumberCamp';
import { buildCampCollisionBounds } from '../world/LumberCamp';
import { boundingBoxOverrides } from '../world/BoundingBoxOverrides';
import { BoundingBoxEditor } from '../world/BoundingBoxEditor';
import { createAtmosphere, ATMOSPHERE_PRESETS } from '../world/Atmosphere';
import { loadAuthoredTextures } from '../world/TextureLoader';
import { RaytracedLightingPipeline } from '../world/RaytracedLightingPipeline';
import { simplifyWorldObjects } from '../world/PrimitiveWorld';
import { GAMEPLAY_WORLD_HALF_EXTENT } from '../world/WorldBounds';
import type { PhysicsWorld } from '../world/PhysicsWorld';
import { useEngineStore } from '../store/useEngineStore';

interface ThreeCanvasProps {
  mode: AppMode;
  cameraPerspective: CameraPerspective;
  onTogglePerspective: () => void;
  currentModel: ModelAsset;
  onModelLoaded: (model: ModelAsset) => void;
  currentAnimationIndex: number;
  isPlayingAnimation: boolean;
  currentLighting: LightingPreset;
  lightingMode: LightingMode;
  qualityTier: QualityTier;
  timeOfDay: TimeOfDay;
  inspectPass: InspectPass;
  onUpdateDiagnostics?: (diag: LightingDiagnostics) => void;
  overrideMaterial: boolean;
  materialColor: string;
  roughness: number;
  metalness: number;
  wireframe: boolean;
  onUpdateGameState: (updater: (prev: GameState) => GameState) => void;
  gameState: GameState;
  gameResetNonce: number;
  initialLoadingProgress: number | null;
}

interface CrateBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  height: number;
  climbable: boolean;
}

interface LedgeMatch {
  crate: CrateBounds;
  wallNormalX: number;
  wallNormalZ: number;
  wallX: number;
  wallZ: number;
  topX: number;
  topZ: number;
}

interface MantleState {
  active: boolean;
  phase: 'unequip' | 'climb_wall' | 'ledge_mantle' | 'reequip';
  nextClimbPhase: 'climb_wall' | 'ledge_mantle';
  targetY: number;
  hangY: number;
  wallX: number;
  wallZ: number;
  targetX: number;
  targetZ: number;
  blendStartX: number;
  blendStartY: number;
  blendStartZ: number;
  faceAngle: number;
  mantleTime: number;
  mantleDuration: number;
  climbMantleDuration: number;
}

interface TargetDrone {
  group: THREE.Group;
  origin: THREE.Vector3;
  phase: number;
  speed: number;
  hp: number;
  alive: boolean;
  respawnTimer: number;
}

interface TracerBolt {
  mesh: THREE.Mesh;
  velocity: THREE.Vector3;
  life: number;
}

interface SparkParticle {
  mesh: THREE.Mesh;
  velocity: THREE.Vector3;
  life: number;
}

const _fwdVec = new THREE.Vector3();
const _rightVec = new THREE.Vector3();
const _lookDir = new THREE.Vector3();
const _pivotPos = new THREE.Vector3();
const _camDesiredPos = new THREE.Vector3();
const _camLookTarget = new THREE.Vector3();
const _camRayDir = new THREE.Vector3();
const _rayOrigin = new THREE.Vector3();
const _rayDir = new THREE.Vector3();
const _subjectPos = new THREE.Vector3();
const _muzzleFlashWorldPos = new THREE.Vector3();

const _ikRootPos = new THREE.Vector3();
const _ikMidPos = new THREE.Vector3();
const _ikEndPos = new THREE.Vector3();
const _ikToTarget = new THREE.Vector3();
const _ikDir = new THREE.Vector3();
const _ikPole = new THREE.Vector3();
const _ikElbow = new THREE.Vector3();
const _ikDesDir = new THREE.Vector3();
const _ikCurDir = new THREE.Vector3();
const _ikDeltaQ = new THREE.Quaternion();
const _ikWorldQ = new THREE.Quaternion();
const _ikNewWorldQ = new THREE.Quaternion();
const _ikParentWorldQ = new THREE.Quaternion();
const _ikDesiredQ = new THREE.Quaternion();
const _ikTempQ = new THREE.Quaternion();
const _ikMat4 = new THREE.Matrix4();
const _worldUp = new THREE.Vector3(0, 1, 0);
const _gripWorld = new THREE.Vector3();
const _guardWorld = new THREE.Vector3();
const _desiredFwd = new THREE.Vector3();
const _rightSide = new THREE.Vector3();
const _gunUp = new THREE.Vector3();
const _handX = new THREE.Vector3();
const _handY = new THREE.Vector3();
const _handZ = new THREE.Vector3();
const _wristTarget = new THREE.Vector3();
const _rArmPos = new THREE.Vector3();
const _spine2Pos = new THREE.Vector3();
const _rhFwd = new THREE.Vector3();
const _rhUp = new THREE.Vector3();
const _rhDesiredQ = new THREE.Quaternion();
const _desiredGrip = new THREE.Vector3();
const _wristOffset = new THREE.Vector3();
const _toGrip = new THREE.Vector3();
const _aimDir = new THREE.Vector3();
const _negRight = new THREE.Vector3();
const _poleHint = new THREE.Vector3();
const _boneAxis = new THREE.Vector3();
const _curSide = new THREE.Vector3();
const _desSide = new THREE.Vector3();
const _rhScale = new THREE.Vector3();
const _xAxis = new THREE.Vector3(1, 0, 0);
const _zAxis = new THREE.Vector3(0, 0, 1);
const _centerNdc = new THREE.Vector2(0, 0);

const DEFAULT_TPS_PIVOT_QUAT = new THREE.Quaternion()
  .setFromAxisAngle(new THREE.Vector3(1, 0, 0), 0.36)
  .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), 0.30))
  .multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(Math.PI, 0, -Math.PI / 2)));

// Mixamo Run Forward / Run Backward pitch RightHand ~0.34 rad higher than Rifle Idle;
// counter-tilting around pivot local Z keeps the wooden handguard cradling LeftHand cleanly instead of overlapping the magazine.
const RUN_TPS_PIVOT_QUAT = DEFAULT_TPS_PIVOT_QUAT.clone()
  .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -0.34));
const _basePivotQ = new THREE.Quaternion();

function shortestAngleLerp(current: number, target: number, t: number): number {
  const diff = THREE.MathUtils.euclideanModulo(target - current + Math.PI, Math.PI * 2) - Math.PI;
  return current + diff * t;
}

function slerpShortestLocal(bone: THREE.Bone, targetLocalQ: THREE.Quaternion, weight: number) {
  if (bone.quaternion.dot(targetLocalQ) < 0) {
    _ikTempQ.set(-targetLocalQ.x, -targetLocalQ.y, -targetLocalQ.z, -targetLocalQ.w);
    bone.quaternion.slerp(_ikTempQ, weight);
  } else {
    bone.quaternion.slerp(targetLocalQ, weight);
  }
}

/**
 * Analytic two-bone IK solver using an explicit anatomical pole vector so elbows
 * never flip or jitter when animated clips swing arms behind the torso.
 */
function solveTwoBoneArmIK(
  rootBone: THREE.Bone,
  midBone: THREE.Bone,
  endBone: THREE.Bone,
  targetWorldPos: THREE.Vector3,
  poleHintWorld: THREE.Vector3,
  blendWeight: number
) {
  if (blendWeight <= 0.005 || !rootBone.parent || !midBone.parent) return;

  rootBone.parent.updateMatrixWorld(true);
  rootBone.getWorldPosition(_ikRootPos);
  midBone.getWorldPosition(_ikMidPos);
  endBone.getWorldPosition(_ikEndPos);

  const l1 = _ikRootPos.distanceTo(_ikMidPos);
  const l2 = _ikMidPos.distanceTo(_ikEndPos);
  if (l1 < 1e-4 || l2 < 1e-4) return;

  _ikToTarget.copy(targetWorldPos).sub(_ikRootPos);
  const maxReach = (l1 + l2) * 0.965;
  const dist = THREE.MathUtils.clamp(_ikToTarget.length(), 0.08, maxReach);
  _ikDir.copy(_ikToTarget).normalize();

  _ikPole.copy(poleHintWorld).addScaledVector(_ikDir, -poleHintWorld.dot(_ikDir));
  if (_ikPole.lengthSq() < 1e-5) {
    _ikPole.set(0, -1, 0).addScaledVector(_ikDir, _ikDir.y);
  }
  if (_ikPole.lengthSq() < 1e-5) {
    _ikPole.set(1, 0, 0);
  } else {
    _ikPole.normalize();
  }

  const cosAlpha = THREE.MathUtils.clamp((l1 * l1 + dist * dist - l2 * l2) / (2 * l1 * dist), -1, 1);
  const sinAlpha = Math.sqrt(Math.max(0, 1 - cosAlpha * cosAlpha));

  const desiredMidX = _ikRootPos.x + _ikDir.x * (l1 * cosAlpha) + _ikPole.x * (l1 * sinAlpha);
  const desiredMidY = _ikRootPos.y + _ikDir.y * (l1 * cosAlpha) + _ikPole.y * (l1 * sinAlpha);
  const desiredMidZ = _ikRootPos.z + _ikDir.z * (l1 * cosAlpha) + _ikPole.z * (l1 * sinAlpha);

  _ikCurDir.copy(_ikMidPos).sub(_ikRootPos).normalize();
  _ikDesDir.set(desiredMidX - _ikRootPos.x, desiredMidY - _ikRootPos.y, desiredMidZ - _ikRootPos.z).normalize();

  _ikDeltaQ.setFromUnitVectors(_ikCurDir, _ikDesDir);
  rootBone.getWorldQuaternion(_ikWorldQ);
  _ikNewWorldQ.copy(_ikDeltaQ).multiply(_ikWorldQ);
  rootBone.parent.getWorldQuaternion(_ikParentWorldQ);
  _ikTempQ.copy(_ikParentWorldQ).invert().multiply(_ikNewWorldQ);
  if (blendWeight >= 0.995) {
    rootBone.quaternion.copy(_ikTempQ);
  } else {
    slerpShortestLocal(rootBone, _ikTempQ, blendWeight);
  }
  rootBone.updateMatrixWorld(true);

  midBone.getWorldPosition(_ikMidPos);
  endBone.getWorldPosition(_ikEndPos);
  _ikCurDir.copy(_ikEndPos).sub(_ikMidPos).normalize();
  _ikDesDir.copy(targetWorldPos).sub(_ikMidPos).normalize();

  _ikDeltaQ.setFromUnitVectors(_ikCurDir, _ikDesDir);
  midBone.getWorldQuaternion(_ikWorldQ);
  _ikNewWorldQ.copy(_ikDeltaQ).multiply(_ikWorldQ);
  midBone.parent.getWorldQuaternion(_ikParentWorldQ);
  _ikTempQ.copy(_ikParentWorldQ).invert().multiply(_ikNewWorldQ);
  if (blendWeight >= 0.995) {
    midBone.quaternion.copy(_ikTempQ);
  } else {
    slerpShortestLocal(midBone, _ikTempQ, blendWeight);
  }
  midBone.updateMatrixWorld(true);
}

/**
 * Aligns forearm axial roll around its bone axis toward the target hand's +Z axis
 * so the wrist skinning never twists 120-180deg into a candy-wrapper pinch.
 */
function alignForeArmRoll(
  midBone: THREE.Bone,
  endBone: THREE.Bone,
  desiredHandWorldQ: THREE.Quaternion,
  handLocalAxis: THREE.Vector3,
  weight: number
) {
  if (weight <= 0.01 || !midBone.parent) return;
  midBone.getWorldPosition(_ikMidPos);
  endBone.getWorldPosition(_ikEndPos);
  _boneAxis.copy(_ikEndPos).sub(_ikMidPos);
  if (_boneAxis.lengthSq() < 1e-6) return;
  _boneAxis.normalize();

  midBone.getWorldQuaternion(_ikWorldQ);
  _curSide.set(0, 0, 1).applyQuaternion(_ikWorldQ);
  _curSide.addScaledVector(_boneAxis, -_curSide.dot(_boneAxis));

  _desSide.copy(handLocalAxis).applyQuaternion(desiredHandWorldQ);
  _desSide.addScaledVector(_boneAxis, -_desSide.dot(_boneAxis));

  if (_curSide.lengthSq() < 1e-5 || _desSide.lengthSq() < 1e-5) return;
  _curSide.normalize();
  _desSide.normalize();

  _ikDeltaQ.setFromUnitVectors(_curSide, _desSide);
  _ikNewWorldQ.copy(_ikDeltaQ).multiply(_ikWorldQ);
  midBone.parent.getWorldQuaternion(_ikParentWorldQ);
  _ikTempQ.copy(_ikParentWorldQ).invert().multiply(_ikNewWorldQ);
  slerpShortestLocal(midBone, _ikTempQ, weight);
  midBone.updateMatrixWorld(true);
}

function buildAkFpsViewmodel(template: THREE.Object3D | null): { group: THREE.Group; muzzleFlash: THREE.Mesh } {
  const holder = new THREE.Group();
  if (template) {
    const ak = template.clone();
    // Raw AK47.fbx points muzzle along +X; rotateY(+90 deg) aims muzzle forward along -Z
    // Scale up length/height and add extra Z width so the rifle feels beefy in first-person view
    ak.scale.set(1.24, 1.24, 1.55);
    ak.rotation.y = Math.PI / 2;
    holder.add(ak);
  }

  const muzzleFlash = new THREE.Mesh(
    new THREE.SphereGeometry(0.06, 10, 10),
    new THREE.MeshBasicMaterial({ color: 0xfbbf24, transparent: true, opacity: 0.95 })
  );
  muzzleFlash.position.set(0, 0.115, -0.57);
  muzzleFlash.visible = false;
  holder.add(muzzleFlash);

  return { group: holder, muzzleFlash };
}

function buildAkTpsAttachment(template: THREE.Object3D | null): {
  pivot: THREE.Group;
  muzzleFlash: THREE.Mesh;
  handguardMarker: THREE.Object3D;
} {
  const pivot = new THREE.Group();
  // Position pivot origin inside RightHand palm cleanly above the forearm sleeve
  pivot.position.set(1.3, 2.2, 1.3);
  pivot.quaternion.copy(DEFAULT_TPS_PIVOT_QUAT);
  pivot.scale.set(40, 40, 54);

  if (template) {
    const ak = template.clone();
    // Offset AK47 mesh so its pistol grip sits at pivot origin without rear buttstock jutting into shoulder/chest
    ak.position.set(0.24, 0.035, 0.01);
    pivot.add(ak);
  }

  // Forward wooden handguard target ahead of the magazine well & charging handle
  const handguardMarker = new THREE.Object3D();
  handguardMarker.position.set(0.35, 0.08, -0.005);
  pivot.add(handguardMarker);

  const muzzleFlash = new THREE.Mesh(
    new THREE.SphereGeometry(0.06, 10, 10),
    new THREE.MeshBasicMaterial({ color: 0xfbbf24, transparent: true, opacity: 0.95 })
  );
  muzzleFlash.position.set(0.69, 0.125, 0.01);
  muzzleFlash.visible = false;
  pivot.add(muzzleFlash);

  return { pivot, muzzleFlash, handguardMarker };
}

function createTargetDroneMesh(): THREE.Group {
  const drone = new THREE.Group();

  const hullGeo = new THREE.OctahedronGeometry(0.62, 1);
  hullGeo.computeBoundsTree();
  const hull = new THREE.Mesh(
    hullGeo,
    new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.3, metalness: 0.85 })
  );
  hull.castShadow = true;
  drone.add(hull);

  const ringGeo = new THREE.TorusGeometry(0.78, 0.07, 10, 24);
  ringGeo.computeBoundsTree();
  const ring = new THREE.Mesh(
    ringGeo,
    new THREE.MeshStandardMaterial({ color: 0xf43f5e, roughness: 0.25, metalness: 0.8 })
  );
  ring.rotation.x = Math.PI / 2;
  drone.add(ring);

  const coreGeo = new THREE.SphereGeometry(0.28, 14, 14);
  coreGeo.computeBoundsTree();
  const core = new THREE.Mesh(
    coreGeo,
    new THREE.MeshStandardMaterial({
      color: 0xfb7185,
      emissive: 0xf43f5e,
      emissiveIntensity: 1.1,
      roughness: 0.15,
    })
  );
  core.position.z = 0.48;
  drone.add(core);

  return drone;
}

/**
 * Finds the nearest reachable ledge adjacent to (px, py, pz) for automatic or manual mantling.
 */
function findReachableLedge(px: number, py: number, pz: number, crates: CrateBounds[]): LedgeMatch | null {
  const reachDist = 0.95;
  for (const c of crates) {
    if (!c.climbable) continue;
    if (c.height <= py + 0.4 || c.height > py + 4.4) continue;

    const withinX = px >= c.minX - 0.35 && px <= c.maxX + 0.35;
    const withinZ = pz >= c.minZ - 0.35 && pz <= c.maxZ + 0.35;
    const clampedX = THREE.MathUtils.clamp(px, c.minX + 0.55, c.maxX - 0.55);
    const clampedZ = THREE.MathUtils.clamp(pz, c.minZ + 0.55, c.maxZ - 0.55);

    if (withinX && Math.abs(pz - c.maxZ) < reachDist && pz >= c.maxZ - 0.25) {
      return {
        crate: c,
        wallNormalX: 0,
        wallNormalZ: 1,
        wallX: clampedX,
        wallZ: c.maxZ + 0.62,
        topX: clampedX,
        topZ: c.maxZ - 0.55,
      };
    }
    if (withinX && Math.abs(pz - c.minZ) < reachDist && pz <= c.minZ + 0.25) {
      return {
        crate: c,
        wallNormalX: 0,
        wallNormalZ: -1,
        wallX: clampedX,
        wallZ: c.minZ - 0.62,
        topX: clampedX,
        topZ: c.minZ + 0.55,
      };
    }
    if (withinZ && Math.abs(px - c.maxX) < reachDist && px >= c.maxX - 0.25) {
      return {
        crate: c,
        wallNormalX: 1,
        wallNormalZ: 0,
        wallX: c.maxX + 0.62,
        wallZ: clampedZ,
        topX: c.maxX - 0.55,
        topZ: clampedZ,
      };
    }
    if (withinZ && Math.abs(px - c.minX) < reachDist && px <= c.minX + 0.25) {
      return {
        crate: c,
        wallNormalX: -1,
        wallNormalZ: 0,
        wallX: c.minX - 0.62,
        wallZ: clampedZ,
        topX: c.minX + 0.55,
        topZ: clampedZ,
      };
    }
  }
  return null;
}

export const ThreeCanvas: React.FC<ThreeCanvasProps> = ({
  mode,
  cameraPerspective,
  onTogglePerspective,
  currentModel,
  onModelLoaded,
  currentAnimationIndex,
  isPlayingAnimation,
  currentLighting,
  lightingMode,
  qualityTier,
  timeOfDay,
  inspectPass,
  onUpdateDiagnostics,
  overrideMaterial,
  materialColor,
  roughness,
  metalness,
  wireframe,
  onUpdateGameState,
  gameState,
  gameResetNonce,
  initialLoadingProgress,
}) => {
  const showWorldBounds =
    typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('bounds') === '1';
  const containerRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [rendererError, setRendererError] = useState<string | null>(null);

  // Scene & light refs
  const sceneRef = useRef<THREE.Scene | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const ambientLightRef = useRef<THREE.AmbientLight | null>(null);
  const keyLightRef = useRef<THREE.DirectionalLight | null>(null);
  const fillLightRef = useRef<THREE.DirectionalLight | null>(null);
  const hemiLightRef = useRef<THREE.HemisphereLight | null>(null);

  // Active model & animation refs
  const characterGroupRef = useRef<THREE.Object3D | null>(null);
  const mixerRef = useRef<THREE.AnimationMixer | null>(null);
  const actionsMapRef = useRef<Record<string, THREE.AnimationAction>>({});
  const activeClipKeyRef = useRef<string>('');
  const studioActionRef = useRef<THREE.AnimationAction | null>(null);
  const clockRef = useRef<THREE.Clock>(new THREE.Clock());

  // Weapon & Recoil refs (AK47.fbx)
  const [akTemplate, setAkTemplate] = useState<THREE.Object3D | null>(null);
  const akTemplateRef = useRef<THREE.Object3D | null>(null);
  const fpsWeaponRef = useRef<THREE.Group | null>(null);
  const fpsMuzzleFlashRef = useRef<THREE.Mesh | null>(null);
  const tpsWeaponPivotRef = useRef<THREE.Group | null>(null);
  const tpsBackHolsterRef = useRef<THREE.Group | null>(null);
  const tpsHandguardRef = useRef<THREE.Object3D | null>(null);
  const rightArmBoneRef = useRef<THREE.Bone | null>(null);
  const rightForeArmBoneRef = useRef<THREE.Bone | null>(null);
  const rightHandBoneRef = useRef<THREE.Bone | null>(null);
  const leftArmBoneRef = useRef<THREE.Bone | null>(null);
  const leftForeArmBoneRef = useRef<THREE.Bone | null>(null);
  const leftHandBoneRef = useRef<THREE.Bone | null>(null);
  const rightFingerBonesRef = useRef<THREE.Bone[]>([]);
  const leftFingerBonesRef = useRef<THREE.Bone[]>([]);
  const spine1BoneRef = useRef<THREE.Bone | null>(null);
  const spine2BoneRef = useRef<THREE.Bone | null>(null);
  const tpsMuzzleFlashRef = useRef<THREE.Mesh | null>(null);
  const muzzleTimerRef = useRef<number>(0);
  const recoilRef = useRef<number>(0);
  const charRecoilRef = useRef<number>(0);
  const camRecoilPitchRef = useRef<number>(0);
  const camRecoilYawRef = useRef<number>(0);
  const walkBobPhaseRef = useRef<number>(0);
  const tpsArmLengthRef = useRef<number>(3.25);
  const tpsShoulderRef = useRef<number>(1.18);
  const tpsActualShoulderRef = useRef<number>(1.18);
  const tpsActualArmRef = useRef<number>(3.25);
  const tpsPivotHeightRef = useRef<number>(1.68);
  const aimWorldTargetRef = useRef<THREE.Vector3>(new THREE.Vector3(0, 1.6, -35));
  const ikBlendRef = useRef<number>(0);
  const gripBlendRef = useRef<number>(0);
  const runPivotBlendRef = useRef<number>(0);
  const isMovingRef = useRef<boolean>(false);
  const isWeaponHolsteredRef = useRef<boolean>(false);
  const pointerLockTimestampRef = useRef<number>(0);
  const equippedWeaponRef = useRef<'rifle' | 'handgun'>('rifle');

  // Live state refs for rAF loop
  const modeRef = useRef<AppMode>(mode);
  const perspectiveRef = useRef<CameraPerspective>(cameraPerspective);
  const isPlayingRef = useRef<boolean>(isPlayingAnimation);
  const lightingModeRef = useRef<LightingMode>(lightingMode);
  const qualityTierRef = useRef<QualityTier>(qualityTier);
  const inspectPassRef = useRef<InspectPass>(inspectPass);
  const gameStateRef = useRef<GameState>(gameState);
  const onUpdateGameStateRef = useRef(onUpdateGameState);
  const onTogglePerspectiveRef = useRef(onTogglePerspective);
  const onUpdateDiagnosticsRef = useRef(onUpdateDiagnostics);
  const pipelineRef = useRef<RaytracedLightingPipeline | null>(null);

  modeRef.current = mode;
  perspectiveRef.current = cameraPerspective;
  isPlayingRef.current = isPlayingAnimation;
  lightingModeRef.current = lightingMode;
  qualityTierRef.current = qualityTier;
  inspectPassRef.current = inspectPass;
  gameStateRef.current = gameState;
  onUpdateGameStateRef.current = onUpdateGameState;
  onTogglePerspectiveRef.current = onTogglePerspective;
  onUpdateDiagnosticsRef.current = onUpdateDiagnostics;

  // Player & Camera Aim state
  const playerPosRef = useRef<THREE.Vector3>(new THREE.Vector3(0, 0, 10));
  const playerVelYRef = useRef<number>(0);
  const isJumpingRef = useRef<boolean>(false);
  const isAimingRef = useRef<boolean>(false);
  const mantleRef = useRef<MantleState>({
    active: false,
    phase: 'climb_wall',
    nextClimbPhase: 'climb_wall',
    targetY: 0,
    hangY: 0,
    wallX: 0,
    wallZ: 0,
    targetX: 0,
    targetZ: 0,
    blendStartX: 0,
    blendStartY: 0,
    blendStartZ: 0,
    faceAngle: 0,
    mantleTime: 0,
    mantleDuration: 1.28,
    climbMantleDuration: 1.28,
  });
  const yawRef = useRef<number>(0);
  const pitchRef = useRef<number>(-0.06);
  const hitCooldownRef = useRef<number>(0);
  const fireCooldownRef = useRef<number>(0);
  const isFiringHeldRef = useRef<boolean>(false);
  const gunplayTimerRef = useRef<number>(0);
  const reloadTimerRef = useRef<number>(0);
  const keysPressedRef = useRef<{ [key: string]: boolean }>({});

  // Arena entities
  const arenaGroupRef = useRef<THREE.Group | null>(null);
  const ledgeBatchedRef = useRef<THREE.BatchedMesh | null>(null);
  const physicsWorldRef = useRef<PhysicsWorld | null>(null);
  const campRef = useRef<CampResult | null>(null);
  const campCollisionBoundsRef = useRef<CampCollisionBounds[]>([]);
  const boundsEditorRef = useRef<BoundingBoxEditor | null>(null);
  const [boundsEditEnabled, setBoundsEditEnabled] = useState(
    () => typeof window === 'undefined' || new URLSearchParams(window.location.search).get('editBounds') !== '0'
  );
  const [collisionBoxCount, setCollisionBoxCount] = useState(0);
  const boundsEditEnabledRef = useRef(boundsEditEnabled);
  boundsEditEnabledRef.current = boundsEditEnabled;
  const [selectedBoundsSource, setSelectedBoundsSource] = useState<string | null>(null);
  const [boundsEditMode, setBoundsEditMode] = useState<'translate' | 'rotate' | 'scale'>('translate');
  const boundsEditModeRef = useRef(boundsEditMode);
  boundsEditModeRef.current = boundsEditMode;
  const [boundsLogMessage, setBoundsLogMessage] = useState<string | null>(null);

  /**
   * Rebuild the Rapier static colliders from the current arena ledges plus camp prop
   * bounds (with any hand-edited bounding-box overrides applied). Called whenever the
   * world loads, the arena resets, or a box is edited in the Studio bounds editor.
   */
  const refreshStaticColliders = () => {
    const environment = boundingBoxOverrides.apply(campCollisionBoundsRef.current.map((bound) => ({
      center: bound.center.clone(),
      halfExtents: bound.halfExtents.clone(),
      rotation: bound.rotation.clone(),
      source: bound.source,
      kind: bound.kind,
    })));
    physicsWorldRef.current?.setStaticWorldColliders(cratesRef.current, environment);
    useEngineStore.getState().updateTelemetry({
      bvhColliderCount:
        physicsWorldRef.current?.getColliderCount() ?? cratesRef.current.length + environment.length + 2,
    });
  };
  const atmosphereRef = useRef<ReturnType<typeof createAtmosphere> | null>(null);
  const solidCollidersRef = useRef<THREE.Object3D[]>([]);
  const gemsRef = useRef<THREE.Mesh[]>([]);
  const cratesRef = useRef<CrateBounds[]>([]);
  const dronesRef = useRef<TargetDrone[]>([]);
  const boltsRef = useRef<TracerBolt[]>([]);
  const sparksRef = useRef<SparkParticle[]>([]);

  // 1. Initialize WebGL Scene once
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    // Detect the GPU on the actual renderer canvas instead of creating and forcibly
    // losing a throwaway WebGL context. Reusing this context avoids context churn (and
    // intermittent CONTEXT_LOST errors in constrained preview browsers).
    const rendererCanvas = document.createElement('canvas');
    const rendererContext = rendererCanvas.getContext('webgl2', {
      alpha: false,
      antialias: true,
      depth: true,
      stencil: false,
      premultipliedAlpha: true,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance',
    });
    const isSoftwareGl = (() => {
      try {
        if (!rendererContext) return true;
        const ext = rendererContext.getExtension('WEBGL_debug_renderer_info');
        const param = ext ? ext.UNMASKED_RENDERER_WEBGL : rendererContext.RENDERER;
        const gpu = String(rendererContext.getParameter(param));
        return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
      } catch {
        return false;
      }
    })();

    const scene = new THREE.Scene();
    sceneRef.current = scene;
    scene.background = new THREE.Color(currentLighting.background);
    scene.fog = new THREE.FogExp2(currentLighting.background, 0.011);

    const camera = new THREE.PerspectiveCamera(
      68,
      container.clientWidth / Math.max(container.clientHeight, 1),
      0.1,
      500
    );
    camera.rotation.order = 'YXZ';
    camera.position.set(0, 3.2, 7.5);
    cameraRef.current = camera;
    scene.add(camera);

    // FPS AK47 Viewmodel attached to camera
    const { group: fpsWeapon, muzzleFlash } = buildAkFpsViewmodel(akTemplateRef.current);
    fpsWeapon.position.set(0.24, -0.24, -0.46);
    fpsWeapon.visible = false;
    camera.add(fpsWeapon);
    fpsWeaponRef.current = fpsWeapon;
    fpsMuzzleFlashRef.current = muzzleFlash;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        canvas: rendererCanvas,
        context: rendererContext ?? undefined,
        antialias: true,
        powerPreference: 'high-performance',
      });
      setRendererError(null);
    } catch (error) {
      console.error('WebGL renderer initialization failed:', error);
      setRendererError('WebGL could not be initialized in this browser or preview. Try enabling hardware acceleration or using a browser with WebGL support.');
      return;
    }
    renderer.setSize(container.clientWidth, container.clientHeight);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.1;
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 1.5));
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(renderer.domElement);
    rendererRef.current = renderer;
    let assetLoaderModule: typeof import('../utils/modelLoader') | null = null;
    void import('../utils/modelLoader').then((module) => {
      assetLoaderModule = module;
      if (!disposed && rendererRef.current === renderer) module.initAssetDecoders(renderer);
      else module.disposeAssetDecoders();
    });

    try {
      const pmremGenerator = new THREE.PMREMGenerator(renderer);
      scene.environment = pmremGenerator.fromScene(new RoomEnvironment(), 0.04).texture;
      pmremGenerator.dispose();
    } catch {
      // Ignore if PMREM fails
    }

    // ---- Atmosphere ------------------------------------------------------
    const atmosphere = createAtmosphere(scene, {
      preset: ATMOSPHERE_PRESETS[timeOfDay],
      enableShadows: !isSoftwareGl,
    });
    atmosphereRef.current = atmosphere;

    try {
      const pipeline = new RaytracedLightingPipeline(
        renderer,
        scene,
        camera,
        container.clientWidth,
        Math.max(container.clientHeight, 1),
        isSoftwareGl
      );
      pipelineRef.current = pipeline;
      const initDiag = pipeline.getDiagnostics();
      onUpdateDiagnosticsRef.current?.(initDiag);
      useEngineStore.getState().setLightingDiagnostics(initDiag);
    } catch (error) {
      // Post-processing is an enhancement, not a boot requirement. Keep rendering the
      // game with Three's built-in ACES tone mapping if an extension/shader is unsupported.
      console.error('Post-processing initialization failed; using direct renderer:', error);
      pipelineRef.current = null;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      useEngineStore.getState().setLightingDiagnostics(null);
    }

    ambientLightRef.current = atmosphere.ambient;
    keyLightRef.current = atmosphere.key;
    fillLightRef.current = atmosphere.fill;
    hemiLightRef.current = atmosphere.hemi;

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.06;
    controls.target.set(0, 1.2, 0);
    controls.maxPolarAngle = Math.PI / 2 - 0.04;
    controls.minDistance = 2;
    controls.maxDistance = 45;
    controlsRef.current = controls;

    // Ground & Grid
    const gridHelper = new THREE.GridHelper(120, 60, 0x4f46e5, 0x1e293b);
    gridHelper.position.y = 0.005;
    scene.add(gridHelper);

    // Defer the procedural world builder so the renderer and UI can start before the
    // large prop/vegetation module is parsed. The world still builds locally in-browser.
    void import('../world/LumberCamp')
      .then(({ buildLumberCamp }) => {
        if (disposed) return;
        const camp = buildLumberCamp({
          playRadius: 22,
          worldRadius: 90,
          showTextureMarkers: false,
          showBounds: showWorldBounds,
        });
        scene.add(camp.root);
        campRef.current = camp;
        campCollisionBoundsRef.current = camp.collisionBounds;
        setCollisionBoxCount(camp.collisionBounds.length);
        refreshStaticColliders();
        if (modeRef.current === 'studio' && boundsEditEnabledRef.current) {
          const editor = new BoundingBoxEditor(scene, camera, renderer.domElement, controls, () => {
            refreshStaticColliders();
            setSelectedBoundsSource(boundsEditorRef.current?.getSelectedSource() ?? null);
          });
          editor.setBounds(camp.collisionBounds);
          editor.setMode(boundsEditModeRef.current);
          boundsEditorRef.current = editor;
        }
        void loadAuthoredTextures();
      })
      .catch((err) => console.error('Failed to build lumber camp:', err));

    const arenaGroup = new THREE.Group();
    scene.add(arenaGroup);
    arenaGroupRef.current = arenaGroup;

    // BVH-accelerated raycasters
    const shootRaycaster = new THREE.Raycaster();
    shootRaycaster.firstHitOnly = true;
    const camRaycaster = new THREE.Raycaster();
    camRaycaster.firstHitOnly = true;

    let physicsDisposed = false;
    void import('../world/PhysicsWorld')
      .then(({ PhysicsWorld }) => PhysicsWorld.create())
      .then((pw) => {
        if (physicsDisposed) {
          pw.dispose();
          return;
        }
        physicsWorldRef.current = pw;
        refreshStaticColliders();
        pw.syncPlayerPosition(playerPosRef.current);
        useEngineStore.getState().updateTelemetry({
          physicsBackend: 'rapier-wasm',
          bvhReady: true,
          bvhColliderCount: pw.getColliderCount(),
        });
      })
      .catch(() => {
        useEngineStore.getState().updateTelemetry({ physicsBackend: 'aabb-fallback' });
      });

    const spawnSparks = (pos: THREE.Vector3, colorHex: number) => {
      const sparkGeo = new THREE.BoxGeometry(0.1, 0.1, 0.1);
      const sparkMat = new THREE.MeshBasicMaterial({ color: colorHex });
      for (let i = 0; i < 8; i++) {
        const m = new THREE.Mesh(sparkGeo, sparkMat);
        m.position.copy(pos);
        scene.add(m);
        sparksRef.current.push({
          mesh: m,
          velocity: new THREE.Vector3(
            (Math.random() - 0.5) * 10,
            Math.random() * 6 + 1,
            (Math.random() - 0.5) * 10
          ),
          life: 0.38,
        });
      }
    };

    const startReload = () => {
      if (modeRef.current !== 'game') return;
      const gs = gameStateRef.current;
      if (gs.isGameOver || gs.isVictory || reloadTimerRef.current > 0 || gs.ammo >= gs.maxAmmo || mantleRef.current.active) {
        return;
      }
      reloadTimerRef.current = 1.65;
      onUpdateGameStateRef.current((prev) => ({ ...prev, isReloading: true }));
    };

    const fireWeapon = () => {
      if (modeRef.current !== 'game') return;
      const gs = gameStateRef.current;
      if (
        gs.isGameOver ||
        gs.isVictory ||
        fireCooldownRef.current > 0 ||
        reloadTimerRef.current > 0 ||
        isWeaponHolsteredRef.current ||
        // No firing mid-air. `isJumpingRef` is the same flag the Jump clip and the aerial
        // physics read, so it covers the whole arc from takeoff to landing, including a
        // jump that was started from a run.
        isJumpingRef.current ||
        (mantleRef.current.active && mantleRef.current.phase !== 'reequip')
      ) {
        return;
      }
      if (mantleRef.current.active && mantleRef.current.phase === 'reequip') {
        mantleRef.current.active = false;
      }
      if (gs.ammo <= 0) {
        startReload();
        return;
      }

      const isCrouchedShot = Boolean(
        keysPressedRef.current['ControlLeft'] || keysPressedRef.current['ControlRight']
      );
      fireCooldownRef.current = 0.105;
      gunplayTimerRef.current = 0.18;
      recoilRef.current = Math.min(0.095, recoilRef.current + 0.048);
      charRecoilRef.current = Math.min(0.24, charRecoilRef.current + (isCrouchedShot ? 0.08 : 0.12));
      camRecoilPitchRef.current = Math.min(0.14, camRecoilPitchRef.current + (isCrouchedShot ? 0.011 : 0.019));
      camRecoilYawRef.current = THREE.MathUtils.clamp(
        camRecoilYawRef.current + (Math.random() - 0.5) * 0.016,
        -0.05,
        0.05
      );
      muzzleTimerRef.current = 0.05;
      if (fpsMuzzleFlashRef.current) fpsMuzzleFlashRef.current.visible = true;
      if (tpsMuzzleFlashRef.current) tpsMuzzleFlashRef.current.visible = true;
      soundManager.playShoot();

      const nextAmmo = Math.max(0, gs.ammo - 1);
      onUpdateGameStateRef.current((prev) => ({ ...prev, ammo: Math.max(0, prev.ammo - 1) }));
      if (nextAmmo === 0) {
        reloadTimerRef.current = 1.65;
        onUpdateGameStateRef.current((prev) => ({ ...prev, isReloading: true }));
      }

      shootRaycaster.setFromCamera(new THREE.Vector2(0, 0), camera);
      _rayOrigin.copy(shootRaycaster.ray.origin);
      _rayDir.copy(shootRaycaster.ray.direction).normalize();

      const boltStart = new THREE.Vector3();
      if (perspectiveRef.current === 'fps' && fpsMuzzleFlashRef.current) {
        fpsMuzzleFlashRef.current.getWorldPosition(boltStart);
      } else if (tpsMuzzleFlashRef.current) {
        tpsMuzzleFlashRef.current.getWorldPosition(boltStart);
      } else {
        boltStart
          .copy(playerPosRef.current)
          .add(new THREE.Vector3(0, 1.4, 0))
          .addScaledVector(_rayDir, 0.8);
      }

      const boltMesh = new THREE.Mesh(
        new THREE.SphereGeometry(0.08, 8, 8),
        new THREE.MeshBasicMaterial({ color: 0x38bdf8 })
      );
      boltMesh.position.copy(boltStart);
      scene.add(boltMesh);
      boltsRef.current.push({
        mesh: boltMesh,
        velocity: _rayDir.clone().multiplyScalar(90),
        life: 0.45,
      });

      const aliveGroups = dronesRef.current.filter((d) => d.alive).map((d) => d.group);
      const hits = shootRaycaster.intersectObjects(aliveGroups, true);
      if (hits.length > 0) {
        const hitPoint = hits[0].point;
        let hitObj: THREE.Object3D | null = hits[0].object;
        while (hitObj && !aliveGroups.includes(hitObj as THREE.Group)) {
          hitObj = hitObj.parent;
        }
        const drone = dronesRef.current.find((d) => d.group === hitObj);
        if (drone && drone.alive) {
          drone.hp -= 1;
          soundManager.playTargetHit();
          spawnSparks(hitPoint, drone.hp <= 0 ? 0xf43f5e : 0x38bdf8);

          onUpdateGameStateRef.current((prev) => {
            let nextScore = prev.score + 50;
            let nextTargets = prev.targetsDestroyed;
            if (drone.hp <= 0) {
              drone.alive = false;
              drone.group.visible = false;
              drone.respawnTimer = 6.0;
              nextScore += 150;
              nextTargets += 1;
            }
            const isVic = prev.gemsCollected >= prev.totalGems && nextTargets >= prev.totalTargets;
            if (isVic) soundManager.playVictory();
            return {
              ...prev,
              score: nextScore,
              targetsDestroyed: nextTargets,
              isVictory: isVic,
              hitMarkerTicks: prev.hitMarkerTicks + 1,
            };
          });
        }
      }
    };

    // Cursor Lock & Mouse Look (works identically in FPS and Fortnite TPS)
    const canvas = renderer.domElement;

    const requestCursorLock = () => {
      if (document.pointerLockElement === canvas) return;
      try {
        const result = canvas.requestPointerLock?.() as unknown as Promise<void> | undefined;
        if (result && typeof result.catch === 'function') {
          result.catch(() => {});
        }
      } catch {
        // Fallback drag look still remains active
      }
    };

    const handlePointerLockChange = () => {
      const locked = document.pointerLockElement === canvas;
      pointerLockTimestampRef.current = performance.now();
      if (!locked) {
        isFiringHeldRef.current = false;
      }
      onUpdateGameStateRef.current((prev) => ({ ...prev, isPointerLocked: locked }));
    };

    const handleMouseDown = (e: MouseEvent) => {
      if (modeRef.current !== 'game') return;

      // Always request cursor lock on canvas click in game mode (for both FPS and TPS)
      const wasLocked = document.pointerLockElement === canvas;
      if (!wasLocked) {
        requestCursorLock();
      }

      if (e.button === 2) {
        isAimingRef.current = true;
        onUpdateGameStateRef.current((prev) => ({ ...prev, isAiming: true }));
        return;
      }

      // If already locked (or FPS first click), engage full-auto trigger
      if (e.button === 0 && (wasLocked || perspectiveRef.current === 'fps')) {
        isFiringHeldRef.current = true;
        fireWeapon();
      }
    };

    const handleMouseUp = (e: MouseEvent) => {
      if (e.button === 0) {
        isFiringHeldRef.current = false;
      }
      if (e.button === 2 && isAimingRef.current) {
        isAimingRef.current = false;
        onUpdateGameStateRef.current((prev) => ({ ...prev, isAiming: false }));
      }
    };

    const handleContextMenu = (e: MouseEvent) => {
      if (modeRef.current === 'game') e.preventDefault();
    };

    const handleMouseMove = (e: MouseEvent) => {
      if (modeRef.current !== 'game') return;
      const isLocked = document.pointerLockElement === canvas;
      const isDragging = (e.buttons & 1) !== 0 || (e.buttons & 2) !== 0;
      if (!isLocked && !isDragging) return;

      // Guard against Chromium/iframe pointer-lock transition spikes when turning or locking cursor
      if (isLocked && performance.now() - pointerLockTimestampRef.current < 65) return;
      if (Math.abs(e.movementX) > 180 || Math.abs(e.movementY) > 180) return;

      const dx = THREE.MathUtils.clamp(e.movementX, -70, 70);
      const dy = THREE.MathUtils.clamp(e.movementY, -70, 70);
      const sensitivity = isAimingRef.current ? 0.0016 : 0.0024;
      yawRef.current -= dx * sensitivity;
      const maxPitch = perspectiveRef.current === 'fps' ? 1.25 : 0.95;
      const minPitch = perspectiveRef.current === 'fps' ? -1.25 : -0.82;
      pitchRef.current = THREE.MathUtils.clamp(
        pitchRef.current - dy * sensitivity,
        minPitch,
        maxPitch
      );
    };

    const startMantle = (ledge: LedgeMatch) => {
      const hangY = Math.max(0, ledge.crate.height - 2.38);
      const startInHangPose = playerPosRef.current.y >= hangY - 0.15;
      const nextClimbPhase: 'climb_wall' | 'ledge_mantle' = startInHangPose ? 'ledge_mantle' : 'climb_wall';
      const hasPutAway = Boolean(actionsMapRef.current['Rifle Put Away']);
      const mantleClip = actionsMapRef.current['ClimbMantle']?.getClip();
      const climbMantleDuration = mantleClip ? mantleClip.duration / 1.75 : 1.28;
      const putAwayDuration = 0.72;

      if (reloadTimerRef.current > 0) {
        reloadTimerRef.current = 0;
        onUpdateGameStateRef.current((prev) => ({ ...prev, isReloading: false }));
      }
      isWeaponHolsteredRef.current = !hasPutAway;

      mantleRef.current = {
        active: true,
        phase: hasPutAway ? 'unequip' : nextClimbPhase,
        nextClimbPhase,
        targetY: ledge.crate.height,
        hangY,
        wallX: ledge.wallX,
        wallZ: ledge.wallZ,
        targetX: ledge.topX,
        targetZ: ledge.topZ,
        blendStartX: playerPosRef.current.x,
        blendStartY: playerPosRef.current.y,
        blendStartZ: playerPosRef.current.z,
        faceAngle: Math.atan2(-ledge.wallNormalX, -ledge.wallNormalZ),
        mantleTime: 0,
        mantleDuration: hasPutAway ? putAwayDuration : climbMantleDuration,
        climbMantleDuration,
      };
      isJumpingRef.current = false;
      playerVelYRef.current = 0;
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      keysPressedRef.current[e.code] = true;

      // Studio bounds-editor shortcuts (never active during gameplay).
      const editor = boundsEditorRef.current;
      if (modeRef.current === 'studio' && boundsEditEnabledRef.current && editor) {
        if (e.code === 'KeyT') editor.setMode('translate');
        else if (e.code === 'KeyY') editor.setMode('rotate');
        else if (e.code === 'KeyU') editor.setMode('scale');
        else if (e.code === 'KeyL') {
          // Save log: console output + clipboard copy of every box's dimensions.
          const report = editor.writeSaveLog();
          setBoundsLogMessage(`${report.split('\n')[0]} — full log copied to clipboard & console`);
          window.setTimeout(() => setBoundsLogMessage(null), 4000);
        } else if (e.code === 'Escape') {
          editor.select(null);
          setSelectedBoundsSource(null);
        }
      }

      if (modeRef.current !== 'game') return;

      if (e.code === 'KeyV') {
        onTogglePerspectiveRef.current();
      } else if (e.code === 'KeyF') {
        isFiringHeldRef.current = true;
        fireWeapon();
      } else if (e.code === 'KeyR') {
        startReload();
      } else if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
        if (!isAimingRef.current) {
          isAimingRef.current = true;
          onUpdateGameStateRef.current((prev) => ({ ...prev, isAiming: true }));
        }
      } else if (e.code === 'KeyC') {
        const ledge = findReachableLedge(
          playerPosRef.current.x,
          playerPosRef.current.y,
          playerPosRef.current.z,
          cratesRef.current
        );
        if (ledge && !mantleRef.current.active) {
          startMantle(ledge);
        }
      } else if (e.code === 'Space') {
        e.preventDefault();
        // If near a climbable ledge, Space triggers instant mantle just like Fortnite!
        const ledge = findReachableLedge(
          playerPosRef.current.x,
          playerPosRef.current.y,
          playerPosRef.current.z,
          cratesRef.current
        );
        if (ledge && !mantleRef.current.active && (isJumpingRef.current || ledge.crate.height > playerPosRef.current.y + 1.1)) {
          startMantle(ledge);
        } else if (!isJumpingRef.current && !mantleRef.current.active) {
          isJumpingRef.current = true;
          playerVelYRef.current = 10.2;
          soundManager.playJump();
        }
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      keysPressedRef.current[e.code] = false;
      if (e.code === 'KeyF') {
        isFiringHeldRef.current = false;
      }
      if ((e.code === 'ShiftLeft' || e.code === 'ShiftRight') && isAimingRef.current) {
        isAimingRef.current = false;
        onUpdateGameStateRef.current((prev) => ({ ...prev, isAiming: false }));
      }
    };

    const handleWindowBlur = () => {
      isFiringHeldRef.current = false;
      keysPressedRef.current = {};
      if (isAimingRef.current) {
        isAimingRef.current = false;
        onUpdateGameStateRef.current((prev) => ({ ...prev, isAiming: false }));
      }
    };

    document.addEventListener('pointerlockchange', handlePointerLockChange);
    canvas.addEventListener('mousedown', handleMouseDown);
    window.addEventListener('mouseup', handleMouseUp);
    canvas.addEventListener('contextmenu', handleContextMenu);
    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', handleWindowBlur);

    const handleResize = () => {
      if (!container || !renderer || !camera) return;
      const width = container.clientWidth;
      const height = Math.max(container.clientHeight, 1);
      if (width <= 0 || height <= 0) return;
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      renderer.setSize(width, height);
      pipelineRef.current?.resize(width, height);
    };
    window.addEventListener('resize', handleResize);
    const resizeObserver = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(handleResize) : null;
    resizeObserver?.observe(container);

    let contextLost = false;
    const handleContextLost = (ev: Event) => {
      ev.preventDefault();
      contextLost = true;
      setErrorMessage('Graphics context lost. Pausing rendering while the browser restores it…');
    };
    const handleContextRestored = () => {
      contextLost = false;
      // Come back at a conservative resolution after a GPU reset to avoid immediately
      // exhausting the same preview/device memory budget again.
      renderer.setPixelRatio(Math.min(renderer.getPixelRatio(), 1.0));
      renderer.setSize(container.clientWidth, container.clientHeight);
      pipelineRef.current?.resize(container.clientWidth, container.clientHeight);
      pipelineRef.current?.resetAccumulation();
      setErrorMessage(null);
    };
    renderer.domElement.addEventListener('webglcontextlost', handleContextLost);
    renderer.domElement.addEventListener('webglcontextrestored', handleContextRestored);

    // Helper to crossfade between named animation clips cleanly
    const switchClip = (targetKey: string, timeScale = 1.0, loopOnce = false, fadeDuration = 0.16) => {
      const actions = actionsMapRef.current;
      const nextAction = actions[targetKey];
      if (!nextAction) return;

      if (activeClipKeyRef.current !== targetKey) {
        const prevAction = actions[activeClipKeyRef.current];
        nextAction.reset();
        nextAction.paused = false;
        nextAction.loop = loopOnce ? THREE.LoopOnce : THREE.LoopRepeat;
        nextAction.clampWhenFinished = loopOnce;
        nextAction.setEffectiveWeight(1);
        nextAction.setEffectiveTimeScale(timeScale);
        nextAction.play();
        if (prevAction && prevAction !== nextAction) {
          prevAction.crossFadeTo(nextAction, fadeDuration, false);
        }
        activeClipKeyRef.current = targetKey;
      } else {
        nextAction.paused = false;
        nextAction.setEffectiveTimeScale(timeScale);
      }

      if (gameStateRef.current.activeAnimation !== targetKey) {
        onUpdateGameStateRef.current((prev) => ({ ...prev, activeAnimation: targetKey }));
      }
    };

    let frameId = 0;
    let disposed = false;

    const afterDraw = (cb: () => void) => {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync ? gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0) : null;
      if (!sync) {
        frameId = window.setTimeout(cb, 80);
        return;
      }
      gl.flush();
      const poll = () => {
        if (disposed) {
          gl.deleteSync(sync);
          return;
        }
        const state = gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (state === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 5);
    };

    const updateGameTick = (delta: number) => {
      const char = characterGroupRef.current;
      const gs = gameStateRef.current;
      const pos = playerPosRef.current;
      if (!char || gs.isGameOver || gs.isVictory) return;

      if (fireCooldownRef.current > 0) fireCooldownRef.current = Math.max(0, fireCooldownRef.current - delta);
      if (gunplayTimerRef.current > 0) gunplayTimerRef.current = Math.max(0, gunplayTimerRef.current - delta);
      if (reloadTimerRef.current > 0) {
        reloadTimerRef.current = Math.max(0, reloadTimerRef.current - delta);
        if (reloadTimerRef.current <= 0) {
          onUpdateGameStateRef.current((prev) => ({ ...prev, ammo: prev.maxAmmo, isReloading: false }));
        }
      }
      if (
        isFiringHeldRef.current &&
        fireCooldownRef.current <= 0 &&
        reloadTimerRef.current <= 0 &&
        !isWeaponHolsteredRef.current &&
        (!mantleRef.current.active || mantleRef.current.phase === 'reequip') &&
        gs.ammo > 0
      ) {
        fireWeapon();
      }
      if (hitCooldownRef.current > 0) hitCooldownRef.current = Math.max(0, hitCooldownRef.current - delta);
      if (muzzleTimerRef.current > 0) {
        muzzleTimerRef.current -= delta;
        if (muzzleTimerRef.current <= 0) {
          if (fpsMuzzleFlashRef.current) fpsMuzzleFlashRef.current.visible = false;
          if (tpsMuzzleFlashRef.current) tpsMuzzleFlashRef.current.visible = false;
        }
      }
      recoilRef.current = THREE.MathUtils.damp(recoilRef.current, 0, 16, delta);
      charRecoilRef.current = THREE.MathUtils.damp(charRecoilRef.current, 0, 13, delta);
      camRecoilPitchRef.current = THREE.MathUtils.damp(camRecoilPitchRef.current, 0, 10, delta);
      camRecoilYawRef.current = THREE.MathUtils.damp(camRecoilYawRef.current, 0, 10, delta);

      const keys = keysPressedRef.current;
      const isCrouching = Boolean(keys['ControlLeft'] || keys['ControlRight']);
      const isCrouchedOrAiming = isAimingRef.current || isCrouching;
      if (keys['ArrowLeft']) yawRef.current += 2.4 * delta;
      if (keys['ArrowRight']) yawRef.current -= 2.4 * delta;

      let forwardInput = 0;
      let strafeInput = 0;
      if (keys['KeyW'] || keys['ArrowUp']) forwardInput += 1;
      if (keys['KeyS'] || keys['ArrowDown']) forwardInput -= 1;
      if (keys['KeyD']) strafeInput += 1;
      if (keys['KeyA']) strafeInput -= 1;

      const yaw = yawRef.current;
      const pitch = pitchRef.current;

      _fwdVec.set(-Math.sin(yaw), 0, -Math.cos(yaw));
      _rightVec.set(Math.cos(yaw), 0, -Math.sin(yaw));

      const nearLedge = findReachableLedge(pos.x, pos.y, pos.z, cratesRef.current);
      if (Boolean(nearLedge) !== gs.nearLedge) {
        onUpdateGameStateRef.current((prev) => ({ ...prev, nearLedge: Boolean(nearLedge) }));
      }

      // Check automatic ledge climb when pushing forward into a climbable ledge
      if (!mantleRef.current.active && nearLedge && forwardInput > 0) {
        const pushingIntoWall =
          _fwdVec.x * -nearLedge.wallNormalX + _fwdVec.z * -nearLedge.wallNormalZ > 0.35;
        if (pushingIntoWall && (isJumpingRef.current || nearLedge.crate.height > pos.y + 0.5)) {
          startMantle(nearLedge);
        }
      }

      let isMoving = false;
      let camAnchorX = pos.x;
      let camAnchorY = pos.y;
      let camAnchorZ = pos.z;

      if (mantleRef.current.active) {
        const m = mantleRef.current;
        if (m.phase === 'unequip') {
          m.mantleTime += delta;
          pos.x = THREE.MathUtils.lerp(pos.x, m.wallX, 1 - Math.exp(-10 * delta));
          pos.z = THREE.MathUtils.lerp(pos.z, m.wallZ, 1 - Math.exp(-10 * delta));
          char.position.copy(pos);
          char.rotation.y = shortestAngleLerp(char.rotation.y, m.faceAngle, 1 - Math.exp(-18 * delta));
          camAnchorX = pos.x;
          camAnchorY = pos.y;
          camAnchorZ = pos.z;

          // At ~48% of Rifle Put Away (2.6x speed -> ~0.42s), move AK onto the character's back holster
          if (m.mantleTime >= 0.42) {
            isWeaponHolsteredRef.current = true;
          }
          if (m.mantleTime >= m.mantleDuration) {
            isWeaponHolsteredRef.current = true;
            m.phase = m.nextClimbPhase;
            m.mantleTime = 0;
            m.mantleDuration = m.climbMantleDuration;
            m.blendStartX = pos.x;
            m.blendStartY = pos.y;
            m.blendStartZ = pos.z;
          }
        } else if (m.phase === 'climb_wall') {
          isWeaponHolsteredRef.current = true;
          // Climb up the vertical wall face until reaching the ledge-hang height
          pos.x = THREE.MathUtils.lerp(pos.x, m.wallX, 1 - Math.exp(-16 * delta));
          pos.z = THREE.MathUtils.lerp(pos.z, m.wallZ, 1 - Math.exp(-16 * delta));
          pos.y = Math.min(m.hangY, pos.y + 3.6 * delta);
          char.position.copy(pos);
          char.rotation.y = shortestAngleLerp(char.rotation.y, m.faceAngle, 1 - Math.exp(-18 * delta));
          camAnchorX = pos.x;
          camAnchorY = pos.y;
          camAnchorZ = pos.z;

          if (pos.y >= m.hangY - 0.03) {
            m.phase = 'ledge_mantle';
            m.mantleTime = 0;
            m.mantleDuration = m.climbMantleDuration;
            m.blendStartX = pos.x;
            m.blendStartY = pos.y;
            m.blendStartZ = pos.z;
          }
        } else if (m.phase === 'ledge_mantle') {
          isWeaponHolsteredRef.current = true;
          // Hang off ledge -> grab -> swing over onto the top!
          // Linearly move char.position from blendStart -> target over the exact 0.14s crossfade
          // so the Hips root shift cancels out seamlessly with zero vertical teleport spike.
          const MANTLE_FADE = 0.14;
          m.mantleTime += delta;
          const blendU = THREE.MathUtils.clamp(m.mantleTime / MANTLE_FADE, 0, 1);
          const rawT = THREE.MathUtils.clamp(m.mantleTime / m.mantleDuration, 0, 1);
          const smoothT = rawT * rawT * (3 - 2 * rawT);

          char.position.set(
            THREE.MathUtils.lerp(m.blendStartX, m.targetX, blendU),
            THREE.MathUtils.lerp(m.blendStartY, m.targetY, blendU),
            THREE.MathUtils.lerp(m.blendStartZ, m.targetZ, blendU)
          );
          char.rotation.y = shortestAngleLerp(char.rotation.y, m.faceAngle, 1 - Math.exp(-18 * delta));

          camAnchorX = THREE.MathUtils.lerp(m.blendStartX, m.targetX, smoothT);
          camAnchorY = THREE.MathUtils.lerp(m.blendStartY, m.targetY, smoothT);
          camAnchorZ = THREE.MathUtils.lerp(m.blendStartZ, m.targetZ, smoothT);

          if (rawT >= 1) {
            pos.set(m.targetX, m.targetY, m.targetZ);
            char.position.copy(pos);
            physicsWorldRef.current?.syncPlayerPosition(pos);
            if (actionsMapRef.current['Rifle Pull Out']) {
              m.phase = 'reequip';
              m.mantleTime = 0;
              m.mantleDuration = 0.85;
            } else {
              isWeaponHolsteredRef.current = false;
              m.active = false;
            }
          }
        } else {
          // Phase 4: Reequip AK-47 from back after topping out onto the ledge
          m.mantleTime += delta;
          char.position.copy(pos);
          char.rotation.y = shortestAngleLerp(char.rotation.y, yaw + Math.PI, 1 - Math.exp(-12 * delta));
          camAnchorX = pos.x;
          camAnchorY = pos.y;
          camAnchorZ = pos.z;

          // At ~30% of Rifle Pull Out (2.4x speed -> ~0.25s), RightHand grabs AK off back
          if (m.mantleTime >= 0.25) {
            isWeaponHolsteredRef.current = false;
          }
          const wantsEarlyCancel = (forwardInput !== 0 || strafeInput !== 0 || isAimingRef.current) && m.mantleTime >= 0.36;
          if (wantsEarlyCancel || m.mantleTime >= m.mantleDuration) {
            isWeaponHolsteredRef.current = false;
            m.active = false;
          }
        }
      } else {
        isMoving = forwardInput !== 0 || strafeInput !== 0;
        let dx = 0;
        let dz = 0;
        if (isMoving) {
          const moveX = _fwdVec.x * forwardInput + _rightVec.x * strafeInput;
          const moveZ = _fwdVec.z * forwardInput + _rightVec.z * strafeInput;
          const len = Math.hypot(moveX, moveZ) || 1;
          const moveSpeed = (isCrouchedOrAiming ? 5.2 : 8.2) * delta;
          dx = (moveX / len) * moveSpeed;
          dz = (moveZ / len) * moveSpeed;
        }

        const pw = physicsWorldRef.current;
        if (pw) {
          const stepY = isJumpingRef.current || pos.y > 0.02 ? playerVelYRef.current * delta : -1.2 * delta;
          const moved = pw.movePlayer(pos, { x: dx, y: stepY, z: dz });
          pos.set(moved.x, moved.y, moved.z);
          if (moved.grounded && playerVelYRef.current <= 0) {
            isJumpingRef.current = false;
            playerVelYRef.current = 0;
          } else {
            playerVelYRef.current -= 23 * delta;
          }
        } else {
          if (isMoving) {
            const nextX = THREE.MathUtils.clamp(pos.x + dx, -GAMEPLAY_WORLD_HALF_EXTENT, GAMEPLAY_WORLD_HALF_EXTENT);
            const nextZ = THREE.MathUtils.clamp(pos.z + dz, -GAMEPLAY_WORLD_HALF_EXTENT, GAMEPLAY_WORLD_HALF_EXTENT);

            let blockedX = false;
            let blockedZ = false;
            for (const c of cratesRef.current) {
              if (pos.y < c.height - 0.35) {
                if (nextX > c.minX - 0.45 && nextX < c.maxX + 0.45 && pos.z > c.minZ - 0.45 && pos.z < c.maxZ + 0.45) {
                  blockedX = true;
                }
                if (pos.x > c.minX - 0.45 && pos.x < c.maxX + 0.45 && nextZ > c.minZ - 0.45 && nextZ < c.maxZ + 0.45) {
                  blockedZ = true;
                }
              }
            }
            if (!blockedX) pos.x = nextX;
            if (!blockedZ) pos.z = nextZ;
          }

          let supportY = 0;
          for (const c of cratesRef.current) {
            if (pos.x >= c.minX - 0.3 && pos.x <= c.maxX + 0.3 && pos.z >= c.minZ - 0.3 && pos.z <= c.maxZ + 0.3) {
              if (pos.y >= c.height - 0.45) {
                supportY = Math.max(supportY, c.height);
              }
            }
          }

          if (isJumpingRef.current || pos.y > supportY) {
            pos.y += playerVelYRef.current * delta;
            playerVelYRef.current -= 23 * delta;
            if (pos.y <= supportY) {
              pos.y = supportY;
              isJumpingRef.current = false;
              playerVelYRef.current = 0;
            }
          }
        }

        char.position.copy(pos);
        // Compensate Mixamo's bladed left-angled rifle stance so the character and gun face toward the crosshair
        let stanceYawOffset = 0;
        if (gunplayTimerRef.current > 0 || isAimingRef.current || isCrouching) {
          stanceYawOffset = isMoving ? -0.22 : -0.34;
        } else if (isMoving) {
          stanceYawOffset = -0.14;
        }
        char.rotation.y = shortestAngleLerp(char.rotation.y, yaw + Math.PI + stanceYawOffset, 1 - Math.exp(-18 * delta));
        camAnchorX = pos.x;
        camAnchorY = pos.y;
        camAnchorZ = pos.z;
      }
      isMovingRef.current = isMoving;

      // 12-Clip Animation Machine: ClimbLoop / ClimbMantle -> Jump -> Reloading -> Gunplay -> Strafe L/R -> Forward/Backward/Crouched Run -> Idle
      const actions = actionsMapRef.current;
      if (Object.keys(actions).length > 0) {
        const leaveMantleFade = activeClipKeyRef.current === 'ClimbMantle' || activeClipKeyRef.current === 'Rifle Pull Out' ? 0.24 : 0.16;
        if (mantleRef.current.active) {
          if (mantleRef.current.phase === 'unequip' && actions['Rifle Put Away']) {
            switchClip('Rifle Put Away', 2.6, true, 0.12);
          } else if (mantleRef.current.phase === 'climb_wall' && actions['ClimbLoop']) {
            switchClip('ClimbLoop', 1.45, false, 0.14);
          } else if (mantleRef.current.phase === 'reequip' && actions['Rifle Pull Out']) {
            switchClip('Rifle Pull Out', 2.4, true, 0.2);
          } else if (actions['ClimbMantle']) {
            switchClip('ClimbMantle', 1.75, true, 0.14);
          } else if (actions['Climbing']) {
            switchClip('Climbing', 1.8, false, 0.14);
          }
        } else if (isJumpingRef.current && actions['Jump']) {
          switchClip('Jump', 1.0, true, leaveMantleFade);
        } else if (reloadTimerRef.current > 0 && (actions['Reloading'] || actions['Reload Idle'])) {
          const reloadKey = !isMoving && actions['Reload Idle'] ? 'Reload Idle' : 'Reloading';
          const reloadRate = reloadKey === 'Reload Idle' ? 2.0 : 2.2;
          const prevKey = activeClipKeyRef.current;
          switchClip(reloadKey, reloadRate, true, 0.14);
          if ((prevKey === 'Reloading' || prevKey === 'Reload Idle') && prevKey !== reloadKey) {
            const elapsedFrac = THREE.MathUtils.clamp((1.65 - reloadTimerRef.current) / 1.65, 0, 0.98);
            const act = actions[reloadKey];
            if (act) {
              act.time = elapsedFrac * act.getClip().duration;
            }
          }
        } else if (gunplayTimerRef.current > 0 && !isMoving && !isCrouching && !isAimingRef.current && actions['Gunplay']) {
          switchClip('Gunplay', 1.15, false, 0.08);
        } else if (Math.abs(strafeInput) > Math.abs(forwardInput)) {
          if (strafeInput < 0) {
            if (isCrouchedOrAiming && actions['Crouch Strafe Run Left']) {
              switchClip('Crouch Strafe Run Left', 0.9, false, leaveMantleFade);
            } else if (actions['Strafe Left']) {
              switchClip('Strafe Left', 0.95, false, leaveMantleFade);
            }
          } else {
            if (isCrouchedOrAiming && actions['Crouched Strafe Run Right']) {
              switchClip('Crouched Strafe Run Right', 0.9, false, leaveMantleFade);
            } else if (actions['Strafe Right']) {
              switchClip('Strafe Right', 0.95, false, leaveMantleFade);
            } else if (actions['Strafe Left']) {
              switchClip('Strafe Left', -0.95, false, leaveMantleFade);
            }
          }
        } else if (isMoving) {
          if (forwardInput < 0 && actions['Run Backward']) {
            switchClip('Run Backward', 0.82, false, leaveMantleFade);
          } else if (isCrouchedOrAiming && actions['Crouched Run']) {
            switchClip('Crouched Run', 0.88, false, leaveMantleFade);
          } else if (actions['Run Forward']) {
            switchClip('Run Forward', 0.82, false, leaveMantleFade);
          } else if (actions['Running']) {
            switchClip('Running', forwardInput >= 0 ? 1.0 : -0.85, false, leaveMantleFade);
          }
        } else if (isCrouching && actions['Idle Crouching Aiming']) {
          switchClip('Idle Crouching Aiming', 1.0, false, leaveMantleFade);
        } else if (isAimingRef.current && actions['Rifle Aiming Idle']) {
          switchClip('Rifle Aiming Idle', 1.0, false, leaveMantleFade);
        } else if (equippedWeaponRef.current === 'rifle' && actions['Rifle Idle']) {
          switchClip('Rifle Idle', 1.0, false, leaveMantleFade);
        } else if (actions['Idle']) {
          switchClip('Idle', 1.0, false, leaveMantleFade);
        } else if (actions['Running']) {
          actions['Running'].paused = true;
        }
      }

      // Camera & Viewmodel (FPS vs Fortnite Locked Over-the-Shoulder TPS)
      const isFps = perspectiveRef.current === 'fps';
      char.visible = !isFps;

      if (fpsWeaponRef.current) {
        fpsWeaponRef.current.visible = isFps && !isWeaponHolsteredRef.current;
        if (isFps) {
          if (isMoving && !isJumpingRef.current) {
            walkBobPhaseRef.current += delta * 11;
          }
          const isReloadingNow = reloadTimerRef.current > 0;
          const bobX = isMoving ? Math.cos(walkBobPhaseRef.current * 0.5) * 0.012 : 0;
          const bobY = isMoving ? Math.sin(walkBobPhaseRef.current) * 0.014 : 0;
          const targetX = (isAimingRef.current && !isReloadingNow ? 0.0 : 0.23) + bobX;
          const targetY = (isReloadingNow ? -0.36 : isAimingRef.current ? -0.165 : -0.255) + bobY;
          const targetZ = (isAimingRef.current && !isReloadingNow ? -0.34 : -0.44) + recoilRef.current;
          const targetRotX = isReloadingNow ? -0.55 : recoilRef.current * 1.65;
          fpsWeaponRef.current.position.x = THREE.MathUtils.damp(fpsWeaponRef.current.position.x, targetX, 16, delta);
          fpsWeaponRef.current.position.y = THREE.MathUtils.damp(fpsWeaponRef.current.position.y, targetY, 16, delta);
          fpsWeaponRef.current.position.z = THREE.MathUtils.damp(fpsWeaponRef.current.position.z, targetZ, 24, delta);
          fpsWeaponRef.current.rotation.x = THREE.MathUtils.damp(fpsWeaponRef.current.rotation.x, targetRotX, 20, delta);
        }
      }

      const targetFov = isFps ? (isAimingRef.current ? 48 : 72) : isAimingRef.current ? 44 : 60;
      if (Math.abs(camera.fov - targetFov) > 0.05) {
        camera.fov = THREE.MathUtils.damp(camera.fov, targetFov, 15, delta);
        camera.updateProjectionMatrix();
      }

      const effectiveYaw = yaw + camRecoilYawRef.current;
      const effectivePitch = THREE.MathUtils.clamp(
        pitch + camRecoilPitchRef.current,
        isFps ? -1.25 : -0.82,
        isFps ? 1.25 : 0.95
      );
      const eyeOffsetY = isCrouching ? 1.48 : 1.92;
      if (isFps) {
        camera.position.set(camAnchorX, camAnchorY + eyeOffsetY, camAnchorZ);
        camera.rotation.set(effectivePitch, effectiveYaw, 0, 'YXZ');
      } else {
        const targetArm = isAimingRef.current ? 1.95 : 3.25;
        const targetShoulder = isAimingRef.current ? 0.86 : 1.18;
        const targetPivotY = isCrouching ? 1.22 : 1.68;
        tpsArmLengthRef.current = THREE.MathUtils.damp(tpsArmLengthRef.current, targetArm, 16, delta);
        tpsShoulderRef.current = THREE.MathUtils.damp(tpsShoulderRef.current, targetShoulder, 16, delta);
        tpsPivotHeightRef.current = THREE.MathUtils.damp(tpsPivotHeightRef.current, targetPivotY, 14, delta);

        const cosPitch = Math.cos(effectivePitch);
        _lookDir.set(-Math.sin(effectiveYaw) * cosPitch, Math.sin(effectivePitch), -Math.cos(effectiveYaw) * cosPitch).normalize();

        _pivotPos.set(camAnchorX, camAnchorY + tpsPivotHeightRef.current, camAnchorZ);
        let desiredShoulder = tpsShoulderRef.current;
        camRaycaster.set(_pivotPos, _rightVec);
        camRaycaster.far = desiredShoulder + 0.25;
        const shoulderHits = camRaycaster.intersectObjects(solidCollidersRef.current, false);
        if (shoulderHits.length > 0) {
          desiredShoulder = Math.max(0.25, shoulderHits[0].distance - 0.25);
        }
        const shoulderSpeed = desiredShoulder < tpsActualShoulderRef.current ? 24 : 10;
        tpsActualShoulderRef.current = THREE.MathUtils.damp(tpsActualShoulderRef.current, desiredShoulder, shoulderSpeed, delta);
        _pivotPos.addScaledVector(_rightVec, tpsActualShoulderRef.current);

        let desiredArm = tpsArmLengthRef.current;
        _camRayDir.copy(_lookDir).negate();
        camRaycaster.set(_pivotPos, _camRayDir);
        camRaycaster.far = desiredArm + 0.25;
        const camHits = camRaycaster.intersectObjects(solidCollidersRef.current, false);
        if (camHits.length > 0) {
          desiredArm = Math.max(0.65, camHits[0].distance - 0.25);
        }
        const armSpeed = desiredArm < tpsActualArmRef.current ? 24 : 10;
        tpsActualArmRef.current = THREE.MathUtils.damp(tpsActualArmRef.current, desiredArm, armSpeed, delta);

        _camDesiredPos.copy(_pivotPos).addScaledVector(_lookDir, -tpsActualArmRef.current);
        _camDesiredPos.y = Math.max(0.35, _camDesiredPos.y);

        _camLookTarget.copy(_pivotPos).addScaledVector(_lookDir, 35);

        camera.position.copy(_camDesiredPos);
        camera.lookAt(_camLookTarget);
        camera.updateMatrixWorld();

        // Find exact 3D world point under the center crosshair and smoothly track it so hands never jerk
        shootRaycaster.setFromCamera(_centerNdc, camera);
        const aimTargets: THREE.Object3D[] = [
          ...dronesRef.current.filter((d) => d.alive).map((d) => d.group),
          ...solidCollidersRef.current,
        ];
        const aimHits = shootRaycaster.intersectObjects(aimTargets, true);
        const rawAimPoint = aimHits.length > 0 && aimHits[0].distance >= 4.5 ? aimHits[0].point : _camLookTarget;
        const aimAlpha = 1 - Math.exp(-24 * delta);
        aimWorldTargetRef.current.lerp(rawAimPoint, aimAlpha);
      }

      // Gem Pickups
      for (const gem of gemsRef.current) {
        if (!gem.visible) continue;
        gem.rotation.y += delta * 2.2;
        const dx = gem.position.x - pos.x;
        const dz = gem.position.z - pos.z;
        const dy = gem.position.y - (pos.y + 1.1);
        if (dx * dx + dy * dy + dz * dz < 1.9 * 1.9) {
          gem.visible = false;
          soundManager.playCollect();
          onUpdateGameStateRef.current((prev) => {
            const nextCollected = prev.gemsCollected + 1;
            const isVic = nextCollected >= prev.totalGems && prev.targetsDestroyed >= prev.totalTargets;
            if (isVic) soundManager.playVictory();
            return {
              ...prev,
              gemsCollected: nextCollected,
              score: prev.score + 100,
              isVictory: isVic,
            };
          });
        }
      }

      // Patrol Target Drones
      const elapsed = clockRef.current.elapsedTime;
      for (const drone of dronesRef.current) {
        if (!drone.alive) {
          drone.respawnTimer -= delta;
          if (drone.respawnTimer <= 0 && gameStateRef.current.targetsDestroyed < gameStateRef.current.totalTargets) {
            drone.alive = true;
            drone.hp = 2;
            drone.group.visible = true;
          }
          continue;
        }
        drone.group.position.x = drone.origin.x + Math.sin(elapsed * drone.speed + drone.phase) * 3.5;
        drone.group.position.y = drone.origin.y + Math.sin(elapsed * 2.4 + drone.phase) * 0.35;
        drone.group.lookAt(pos.x, pos.y + 1.4, pos.z);

        const dx = drone.group.position.x - pos.x;
        const dz = drone.group.position.z - pos.z;
        const dy = drone.group.position.y - (pos.y + 1.1);
        if (hitCooldownRef.current <= 0 && dx * dx + dy * dy + dz * dz < 1.5 * 1.5) {
          hitCooldownRef.current = 0.9;
          soundManager.playHit();
          onUpdateGameStateRef.current((prev) => {
            const nextHealth = Math.max(0, prev.health - 20);
            return {
              ...prev,
              health: nextHealth,
              isGameOver: nextHealth <= 0,
            };
          });
        }
      }

      // Tracer Bolts & Sparks
      for (let i = boltsRef.current.length - 1; i >= 0; i--) {
        const b = boltsRef.current[i];
        b.mesh.position.addScaledVector(b.velocity, delta);
        b.life -= delta;
        if (b.life <= 0) {
          scene.remove(b.mesh);
          b.mesh.geometry.dispose();
          boltsRef.current.splice(i, 1);
        }
      }

      for (let i = sparksRef.current.length - 1; i >= 0; i--) {
        const s = sparksRef.current[i];
        s.mesh.position.addScaledVector(s.velocity, delta);
        s.velocity.y -= 18 * delta;
        s.life -= delta;
        s.mesh.scale.setScalar(Math.max(0.01, s.life / 0.38));
        if (s.life <= 0) {
          scene.remove(s.mesh);
          s.mesh.geometry.dispose();
          sparksRef.current.splice(i, 1);
        }
      }
    };

    const applyWeaponAndGripRig = (delta: number, isGame: boolean) => {
      const char = characterGroupRef.current;
      const pivot = tpsWeaponPivotRef.current;
      const holster = tpsBackHolsterRef.current;
      const guard = tpsHandguardRef.current;
      const ra = rightArmBoneRef.current;
      const rfa = rightForeArmBoneRef.current;
      const rh = rightHandBoneRef.current;
      const la = leftArmBoneRef.current;
      const lfa = leftForeArmBoneRef.current;
      const lh = leftHandBoneRef.current;
      if (!char || !pivot || !rh) return;

      const isHolstered = isGame && isWeaponHolsteredRef.current && Boolean(holster);
      if (isHolstered && holster) {
        if (pivot.parent !== holster) {
          holster.add(pivot);
        }
        pivot.position.set(-9.6, -1.4, -0.54);
        pivot.quaternion.identity();
        ikBlendRef.current = 0;
        gripBlendRef.current = 0;
        return;
      }

      if (pivot.parent !== rh) {
        rh.add(pivot);
      }

      const activeKey = activeClipKeyRef.current;
      const isRelaxedRifleIdle = /^Rifle Idle$/i.test(activeKey);
      const isAimIdlePose = /^(Rifle Aiming Idle|Idle Crouching Aiming|Gunplay)$/i.test(activeKey);
      const isStudioRiflePose = /^(Rifle Idle|Rifle Aiming Idle|Idle Crouching Aiming|Gunplay|Crouched Run|Run Forward|Run Backward|Strafe Left|Strafe Right|Crouch Strafe Run Left|Crouched Strafe Run Right)$/i.test(activeKey);
      const isUnarmedAction = /^(Idle|Jump|Climbing|ClimbLoop|ClimbMantle|Reloading|Reload Idle|Rifle Put Away)$/i.test(activeKey);
      const isRunClearPose = /^(Run Forward|Run Backward)$/i.test(activeKey);
      const isAimOrFiring = isGame && (isAimingRef.current || gunplayTimerRef.current > 0);
      const allowCombatAimIk = !isUnarmedAction && activeKey !== 'Rifle Pull Out' && (isGame ? (isAimOrFiring || isAimIdlePose) : (isAimIdlePose || /^Crouched Run$/i.test(activeKey)));

      if (isGame) {
        const targetGrip = !isUnarmedAction && activeKey !== 'Rifle Pull Out' ? 1 : 0;
        ikBlendRef.current = THREE.MathUtils.damp(ikBlendRef.current, allowCombatAimIk ? 1 : 0, 11, delta);
        gripBlendRef.current = THREE.MathUtils.damp(gripBlendRef.current, targetGrip, 14, delta);
        runPivotBlendRef.current = THREE.MathUtils.damp(runPivotBlendRef.current, isRunClearPose ? 1 : 0, 14, delta);
      } else {
        ikBlendRef.current = isStudioRiflePose && !isRelaxedRifleIdle && allowCombatAimIk ? 1 : 0;
        gripBlendRef.current = isStudioRiflePose ? 1 : 0;
        runPivotBlendRef.current = isRunClearPose ? 1 : 0;
      }
      const ikW = ikBlendRef.current;
      const gripW = gripBlendRef.current;
      _basePivotQ.copy(DEFAULT_TPS_PIVOT_QUAT).slerp(RUN_TPS_PIVOT_QUAT, runPivotBlendRef.current);

      // Reset default palm mount + recoil kickback along palm up/back
      const recoilDrop = isGame ? charRecoilRef.current * 3.2 : 0;
      pivot.position.set(1.3, 2.2 - recoilDrop, 1.3);

      if (gripW <= 0.01) {
        pivot.quaternion.copy(_basePivotQ);
        return;
      }

      let runLeftIkW = 0;

      if (isGame && ikW > 0.01) {
        // Upper-body spine twist (squares LeftShoulder toward crosshair while running/crouched) + pitch/recoil lean
        if (spine1BoneRef.current) {
          const isCrouchPose = /crouch/i.test(activeKey);
          const twistAngle = (isMovingRef.current || isCrouchPose ? -0.24 : -0.06) * ikW;
          if (Math.abs(twistAngle) > 0.002 && spine1BoneRef.current.parent) {
            char.updateMatrixWorld(true);
            spine1BoneRef.current.parent.getWorldQuaternion(_ikParentWorldQ);
            spine1BoneRef.current.getWorldQuaternion(_ikWorldQ);
            _ikDeltaQ.setFromAxisAngle(_worldUp, twistAngle);
            _ikNewWorldQ.copy(_ikDeltaQ).multiply(_ikWorldQ);
            spine1BoneRef.current.quaternion.copy(_ikParentWorldQ.invert().multiply(_ikNewWorldQ));
          }
        }
        if (spine2BoneRef.current) {
          const aimLean = THREE.MathUtils.clamp(-pitchRef.current * 0.42, -0.30, 0.30) * ikW;
          spine2BoneRef.current.rotateX(aimLean - charRecoilRef.current * 0.85);
        }

        // Compute shoulder-pocket RightArm grip placement so AK buttstock clears torso/vest in all aim & movement poses
        char.updateMatrixWorld(true);
        if (ra && rfa && spine2BoneRef.current) {
          ra.getWorldPosition(_rArmPos);
          spine2BoneRef.current.getWorldPosition(_spine2Pos);

          _aimDir.copy(aimWorldTargetRef.current).sub(_rArmPos).normalize();
          _aimDir.y = THREE.MathUtils.clamp(_aimDir.y + charRecoilRef.current * 0.30, -0.42, 0.42);
          _aimDir.normalize();

          _rightSide.crossVectors(_aimDir, _worldUp);
          if (_rightSide.lengthSq() < 1e-5) _rightSide.set(1, 0, 0);
          else _rightSide.normalize();
          _gunUp.crossVectors(_rightSide, _aimDir).normalize();

          const baseFwd = _rArmPos.dot(_aimDir) + 0.42;
          const baseRight = Math.max(_rArmPos.dot(_rightSide) + 0.20, _spine2Pos.dot(_rightSide) + 0.43);
          const baseUp = _rArmPos.dot(_gunUp) - 0.14;

          _desiredGrip
            .set(0, 0, 0)
            .addScaledVector(_aimDir, baseFwd)
            .addScaledVector(_rightSide, baseRight)
            .addScaledVector(_gunUp, baseUp);

          _toGrip.copy(_desiredGrip).sub(_rArmPos);
          if (_toGrip.length() > 0.62) {
            _desiredGrip.copy(_rArmPos).addScaledVector(_toGrip.normalize(), 0.62);
          }

          // Compute RightHand desired world quaternion and analytical palm offset (no double-slerp)
          _rhFwd.copy(_aimDir).multiplyScalar(0.88).addScaledVector(_gunUp, 0.47).normalize();
          _rhUp.crossVectors(_rightSide, _rhFwd).normalize();
          _negRight.copy(_rightSide).negate();
          _ikMat4.makeBasis(_rhUp, _rhFwd, _negRight);
          _rhDesiredQ.setFromRotationMatrix(_ikMat4);

          rh.getWorldScale(_rhScale);
          _wristOffset.copy(pivot.position).multiply(_rhScale).applyQuaternion(_rhDesiredQ);
          _wristTarget.copy(_desiredGrip).sub(_wristOffset);

          // Steady anatomical right elbow pole: outward right & downward
          _poleHint
            .copy(_rightSide)
            .multiplyScalar(0.75)
            .addScaledVector(_gunUp, -0.85)
            .addScaledVector(_aimDir, -0.25)
            .normalize();

          solveTwoBoneArmIK(ra, rfa, rh, _wristTarget, _poleHint, ikW);
          alignForeArmRoll(rfa, rh, _rhDesiredQ, _zAxis, 0.65 * ikW);

          if (rh.parent) {
            rh.parent.getWorldQuaternion(_ikParentWorldQ);
            _ikTempQ.copy(_ikParentWorldQ).invert().multiply(_rhDesiredQ);
            slerpShortestLocal(rh, _ikTempQ, ikW);
            rh.updateMatrixWorld(true);
          }
        }

        // Aim AK47 barrel (+X of pivot) directly from final Right Palm onto the exact 3D crosshair point
        pivot.getWorldPosition(_gripWorld);
        _desiredFwd.copy(aimWorldTargetRef.current).sub(_gripWorld).normalize();
        if (charRecoilRef.current > 0.001) {
          _desiredFwd.y += charRecoilRef.current * 0.34;
          _desiredFwd.normalize();
        }
        _rightSide.crossVectors(_desiredFwd, _worldUp);
        if (_rightSide.lengthSq() < 1e-5) {
          _rightSide.set(1, 0, 0);
        } else {
          _rightSide.normalize();
        }
        _gunUp.crossVectors(_rightSide, _desiredFwd).normalize();
        _ikMat4.makeBasis(_desiredFwd, _gunUp, _rightSide);
        _ikDesiredQ.setFromRotationMatrix(_ikMat4);

        rh.getWorldQuaternion(_ikWorldQ);
        _ikTempQ.copy(_ikWorldQ).invert().multiply(_ikDesiredQ);
        if (ikW >= 0.995) {
          pivot.quaternion.copy(_ikTempQ);
        } else {
          pivot.quaternion.copy(_basePivotQ);
          if (pivot.quaternion.dot(_ikTempQ) < 0) {
            _ikTempQ.set(-_ikTempQ.x, -_ikTempQ.y, -_ikTempQ.z, -_ikTempQ.w);
          }
          pivot.quaternion.slerp(_ikTempQ, ikW);
        }
      } else {
        pivot.quaternion.copy(_basePivotQ);
        // Chest-clearance nudge for Run Backward (minChestFwd = 0.295 avoids stretching LeftArm
        // while keeping the buttstock clear of the vest; Run Forward already clears 0.317..0.334m).
        const moveClearW = isRunClearPose ? (1 - ikW) * gripW : 0;
        if (moveClearW > 0.05 && ra && rfa && spine2BoneRef.current) {
          char.updateMatrixWorld(true);
          spine2BoneRef.current.getWorldPosition(_spine2Pos);
          spine2BoneRef.current.getWorldQuaternion(_ikWorldQ);
          rh.getWorldPosition(_gripWorld);
          _aimDir.copy(_zAxis).applyQuaternion(_ikWorldQ).normalize();
          _rightSide.copy(_xAxis).negate().applyQuaternion(_ikWorldQ).normalize();
          _gunUp.crossVectors(_rightSide, _aimDir).normalize();

          _toGrip.copy(_gripWorld).sub(_spine2Pos);
          const curChestFwd = _toGrip.dot(_aimDir);
          const minChestFwd = 0.295;
          const chestDeficit = minChestFwd - curChestFwd;
          const chestRamp = THREE.MathUtils.clamp(chestDeficit / 0.05, 0, 1) * moveClearW;
          if (chestDeficit > 0 && chestRamp > 0.01) {
            _wristTarget
              .copy(_gripWorld)
              .addScaledVector(_aimDir, chestDeficit)
              .addScaledVector(_rightSide, chestDeficit * 0.2);
            _poleHint
              .copy(_rightSide)
              .multiplyScalar(0.75)
              .addScaledVector(_gunUp, -0.85)
              .addScaledVector(_aimDir, -0.25)
              .normalize();
            solveTwoBoneArmIK(ra, rfa, rh, _wristTarget, _poleHint, chestRamp);
            // Bring LeftHand forward alongside RightHand so the rifle never slides into/past LeftHand
            runLeftIkW = chestRamp;
          }
        }
      }

      // Read weapon world basis after aiming & solve 2-bone LeftArm IK when aiming or when
      // Run Backward chest-clearance shifted RightHand forward so both hands stay aligned on the rifle.
      pivot.updateMatrixWorld(true);
      const leftArmIkWeight = ikW > 0.01 ? gripW : runLeftIkW;
      if (guard && la && lfa && lh && leftArmIkWeight > 0.01) {
        guard.getWorldPosition(_guardWorld);
        pivot.getWorldQuaternion(_ikTempQ);
        _ikMat4.makeRotationFromQuaternion(_ikTempQ);
        _desiredFwd.setFromMatrixColumn(_ikMat4, 0).normalize();
        _gunUp.setFromMatrixColumn(_ikMat4, 1).normalize();
        _rightSide.setFromMatrixColumn(_ikMat4, 2).normalize();

        // LeftHand palm direction (+Y): cradles underside/left of wooden handguard without clipping through it
        _handY.copy(_desiredFwd).multiplyScalar(0.68).addScaledVector(_rightSide, 0.73).normalize();
        _handZ.copy(_gunUp).normalize();
        _handX.crossVectors(_handY, _handZ).normalize();
        _ikMat4.makeBasis(_handX, _handY, _handZ);
        _ikDesiredQ.setFromRotationMatrix(_ikMat4);

        _wristTarget
          .copy(_guardWorld)
          .addScaledVector(_rightSide, -0.052)
          .addScaledVector(_gunUp, -0.048)
          .addScaledVector(_desiredFwd, -0.02);

        // Steady anatomical left elbow pole: downward, slightly left & slightly back
        _poleHint
          .copy(_rightSide)
          .multiplyScalar(-0.35)
          .addScaledVector(_gunUp, -0.90)
          .addScaledVector(_desiredFwd, -0.20)
          .normalize();

        solveTwoBoneArmIK(la, lfa, lh, _wristTarget, _poleHint, leftArmIkWeight);
        alignForeArmRoll(lfa, lh, _ikDesiredQ, _xAxis, 0.65 * leftArmIkWeight);

        if (lh.parent) {
          lh.parent.getWorldQuaternion(_ikParentWorldQ);
          _ikTempQ.copy(_ikParentWorldQ).invert().multiply(_ikDesiredQ);
          slerpShortestLocal(lh, _ikTempQ, 0.85 * leftArmIkWeight);
          lh.updateMatrixWorld(true);
        }
      }

      // Gently curl fingers only when open so already-curled Mixamo rifle poses don't clip through AK
      if (gripW > 0.05) {
        // Run Forward / Run Backward added below: their right index finger already sits
        // 10.5 deg from the Rifle Idle grip (measured), the same as the clips listed here,
        // so the procedural curl was stacking on an already-closed hand and driving the
        // fingers into the wooden handguard while running.
        const isAlreadyGrippingPose = /^(Rifle Idle|Rifle Aiming Idle|Idle Crouching Aiming|Gunplay|Crouched Run|Run Forward|Run Backward|Strafe Left|Strafe Right|Crouch Strafe Run Left|Crouched Strafe Run Right)$/i.test(activeKey);
        if (!isAlreadyGrippingPose) {
          for (let i = 0; i < rightFingerBonesRef.current.length; i++) {
            rightFingerBonesRef.current[i].rotateZ((i === 0 ? -0.08 : -0.14) * gripW);
          }
          for (let i = 0; i < leftFingerBonesRef.current.length; i++) {
            leftFingerBonesRef.current[i].rotateX((i === 0 ? 0.10 : 0.16) * gripW);
          }
        }
      }
    };

    let lastDiagPushMs = 0;
    let fpsFrameCounter = 0;
    let fpsLastSampleMs = performance.now();

    const tick = () => {
      if (disposed) return;
      if (contextLost) {
        frameId = isSoftwareGl
          ? window.setTimeout(tick, 100)
          : requestAnimationFrame(tick);
        return;
      }
      const delta = Math.min(clockRef.current.getDelta(), 0.05);
      const elapsed = clockRef.current.getElapsedTime();

      if (modeRef.current === 'studio') {
        isWeaponHolsteredRef.current = false;
        if (characterGroupRef.current) characterGroupRef.current.visible = true;
        if (fpsWeaponRef.current) fpsWeaponRef.current.visible = false;
        controls.enabled = !Boolean(boundsEditorRef.current?.isDragging);
        controls.update();

        if (mixerRef.current) {
          if (studioActionRef.current) {
            if (isPlayingRef.current) {
              studioActionRef.current.paused = false;
              mixerRef.current.update(delta);
            } else {
              studioActionRef.current.paused = false;
              mixerRef.current.update(0);
              studioActionRef.current.paused = true;
            }
          } else {
            mixerRef.current.update(delta);
          }
          applyWeaponAndGripRig(delta, false);
        }
      } else if (modeRef.current === 'game') {
        controls.enabled = false;
        updateGameTick(delta);
        if (mixerRef.current) {
          mixerRef.current.update(delta);
          applyWeaponAndGripRig(delta, true);
        }
      }

      atmosphereRef.current?.update(elapsed, camera.position);
      if (modeRef.current === 'game') {
        campRef.current?.update(elapsed, camera.position);
      }

      const activeMuzzle =
        muzzleTimerRef.current > 0
          ? perspectiveRef.current === 'fps'
            ? fpsMuzzleFlashRef.current
            : tpsMuzzleFlashRef.current
          : null;
      if (activeMuzzle) {
        activeMuzzle.getWorldPosition(_muzzleFlashWorldPos);
      }

      const subjectPos =
        modeRef.current === 'game' ? playerPosRef.current : _subjectPos.set(0, 0, 0);
      const isAnimatedMotion =
        modeRef.current === 'studio'
          ? isPlayingRef.current
          : isMovingRef.current || isJumpingRef.current || mantleRef.current.active || muzzleTimerRef.current > 0;

      if (pipelineRef.current) {
        try {
          pipelineRef.current.render({
            scene,
            camera,
            atmosphere: atmosphereRef.current,
            mode: lightingModeRef.current,
            quality: qualityTierRef.current,
            inspectPass: inspectPassRef.current,
            isStudio: modeRef.current === 'studio',
            elapsed,
            subjectPosition: subjectPos,
            muzzleFlashPos: activeMuzzle ? _muzzleFlashWorldPos : null,
            muzzleFlashIntensity: activeMuzzle ? 3.5 : 0,
            isAnimatedMotion,
          });
        } catch (error) {
          console.error('Post-processing render failed; switching to direct renderer:', error);
          try {
            pipelineRef.current.dispose();
          } catch (disposeError) {
            console.warn('Failed to dispose post-processing resources:', disposeError);
          }
          pipelineRef.current = null;
          renderer.toneMapping = THREE.ACESFilmicToneMapping;
          renderer.setRenderTarget(null);
          renderer.autoClear = true;
          renderer.render(scene, camera);
        }

        if (pipelineRef.current) {
        fpsFrameCounter++;
        const nowMs = performance.now();
        if (nowMs - lastDiagPushMs > 250) {
          const fpsSpan = Math.max(nowMs - fpsLastSampleMs, 1);
          const measuredFps = Math.round((fpsFrameCounter * 1000) / fpsSpan);
          fpsFrameCounter = 0;
          fpsLastSampleMs = nowMs;
          lastDiagPushMs = nowMs;

          const diag = pipelineRef.current.getDiagnostics();
          onUpdateDiagnosticsRef.current?.(diag);
          const store = useEngineStore.getState();
          store.setLightingDiagnostics(diag);
          store.updateTelemetry({ fps: measuredFps });
        }
        }
      } else {
        renderer.render(scene, camera);
      }

      if (isSoftwareGl) {
        afterDraw(tick);
      } else {
        frameId = requestAnimationFrame(tick);
      }
    };

    tick();

    return () => {
      disposed = true;
      physicsDisposed = true;
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      document.removeEventListener('pointerlockchange', handlePointerLockChange);
      canvas.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('mouseup', handleMouseUp);
      canvas.removeEventListener('contextmenu', handleContextMenu);
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', handleWindowBlur);
      window.removeEventListener('resize', handleResize);
      resizeObserver?.disconnect();
      renderer.domElement.removeEventListener('webglcontextlost', handleContextLost);
      renderer.domElement.removeEventListener('webglcontextrestored', handleContextRestored);
      boundsEditorRef.current?.dispose();
      boundsEditorRef.current = null;
      setSelectedBoundsSource(null);
      ledgeBatchedRef.current?.disposeBoundsTree?.();
      ledgeBatchedRef.current?.dispose();
      ledgeBatchedRef.current = null;
      physicsWorldRef.current?.dispose();
      physicsWorldRef.current = null;
      assetLoaderModule?.disposeAssetDecoders();
      pipelineRef.current?.dispose();
      pipelineRef.current = null;
      atmosphereRef.current?.dispose();
      atmosphereRef.current = null;
      controls.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, []);

  // 2. Update Lighting dynamically (TimeOfDay in Game Arena, Studio Rig in Studio Mode)
  useEffect(() => {
    const scene = sceneRef.current;
    const atmosphere = atmosphereRef.current;
    const renderer = rendererRef.current;
    if (!scene || !atmosphere) return;

    if (mode === 'game') {
      const p = ATMOSPHERE_PRESETS[timeOfDay];
      atmosphere.setPreset(p);
      if (renderer) renderer.toneMappingExposure = p.exposure;
    } else if (mode === 'studio') {
      scene.background = new THREE.Color(currentLighting.background);
      scene.fog = new THREE.FogExp2(currentLighting.background, 0.01);
      atmosphere.ambient.color.set(currentLighting.keyColor);
      atmosphere.ambient.intensity = currentLighting.ambientIntensity * 0.4;
      atmosphere.key.color.set(currentLighting.keyColor);
      atmosphere.key.intensity = 1.45;
      atmosphere.shadowSun.color.set(currentLighting.keyColor);
      atmosphere.shadowSun.intensity = 0.75;
      atmosphere.fill.color.set(currentLighting.fillColor);
      atmosphere.fill.intensity = 0.75;
      atmosphere.hemi.color.set(currentLighting.keyColor);
      atmosphere.hemi.groundColor.set(currentLighting.groundColor);
      atmosphere.hemi.intensity = 0.95;

      const skyU = atmosphere.skyMaterial.uniforms;
      skyU.uSkyColor.value.set(currentLighting.background).lerp(new THREE.Color(currentLighting.fillColor), 0.16);
      skyU.uGroundColor.value.set(currentLighting.groundColor);
      skyU.uSunColor.value.set(currentLighting.keyColor);
      skyU.uOvercastBlend.value = 0.25;
      skyU.uNightBlend.value = 0.72;
      if (renderer) renderer.toneMappingExposure = 1.08;
    }

    pipelineRef.current?.resetAccumulation();
  }, [currentLighting, timeOfDay, mode]);

  // 3. Setup or clear Arena Props when mode or reset nonce changes
  useEffect(() => {
    const arenaGroup = arenaGroupRef.current;
    const camera = cameraRef.current;
    const controls = controlsRef.current;
    if (!arenaGroup) return;

    if (ledgeBatchedRef.current) {
      arenaGroup.remove(ledgeBatchedRef.current);
      ledgeBatchedRef.current.disposeBoundsTree?.();
      ledgeBatchedRef.current.dispose();
      ledgeBatchedRef.current = null;
    }

    while (arenaGroup.children.length > 0) {
      const child = arenaGroup.children[0];
      child.traverse((object) => {
        const meshLike = object as THREE.Object3D & {
          geometry?: THREE.BufferGeometry & { disposeBoundsTree?: () => void };
          material?: THREE.Material | THREE.Material[];
        };
        const isBoxHelper = object.name === 'box-helper-lines' || object.name.startsWith('bounds:');
        const isOwnedPrimitive = Boolean(meshLike.userData.sourceGeometryType) || isBoxHelper;
        if (isOwnedPrimitive && meshLike.geometry) {
          meshLike.geometry.disposeBoundsTree?.();
          meshLike.geometry.dispose();
        }
        if (isBoxHelper && meshLike.material) {
          const materials = Array.isArray(meshLike.material) ? meshLike.material : [meshLike.material];
          materials.forEach((material) => material.dispose());
        }
      });
      arenaGroup.remove(child);
    }
    solidCollidersRef.current = [];
    gemsRef.current = [];
    cratesRef.current = [];
    dronesRef.current = [];

    playerPosRef.current.set(0, 0, 10);
    physicsWorldRef.current?.syncPlayerPosition(playerPosRef.current);
    playerVelYRef.current = 0;
    isJumpingRef.current = false;
    mantleRef.current.active = false;
    isWeaponHolsteredRef.current = false;
    hitCooldownRef.current = 0;
    fireCooldownRef.current = 0;
    isFiringHeldRef.current = false;
    gunplayTimerRef.current = 0;
    reloadTimerRef.current = 0;
    recoilRef.current = 0;
    charRecoilRef.current = 0;
    camRecoilPitchRef.current = 0;
    camRecoilYawRef.current = 0;
    tpsActualShoulderRef.current = 1.18;
    tpsActualArmRef.current = 3.25;
    ikBlendRef.current = 0;
    gripBlendRef.current = 0;
    runPivotBlendRef.current = 0;
    isMovingRef.current = false;
    aimWorldTargetRef.current.set(0, 1.6, -25);
    yawRef.current = 0;
    pitchRef.current = -0.06;

    if (mode === 'game') {
      // Multi-height Parkour Ledges, Walls & Sniper Towers
      const crateSpecs: Array<{ x: number; z: number; w: number; h: number; d: number; climbable: boolean }> = [
        { x: -6, z: 2, w: 2.8, h: 1.8, d: 2.8, climbable: true },
        { x: 6, z: 2, w: 2.8, h: 2.4, d: 2.8, climbable: true },
        { x: 0, z: -6, w: 5.0, h: 2.6, d: 3.4, climbable: true },
        { x: 0, z: -10.5, w: 4.2, h: 4.2, d: 3.6, climbable: true },
        { x: -12, z: -8, w: 3.4, h: 2.2, d: 3.4, climbable: true },
        { x: 12, z: -8, w: 3.4, h: 2.8, d: 3.4, climbable: true },
      ];

      const crateMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.6, metalness: 0.35 });
      const ledgeTrimMat = new THREE.MeshStandardMaterial({
        color: 0xf59e0b,
        emissive: 0xd97706,
        emissiveIntensity: 0.4,
        roughness: 0.3,
      });

      const climbableSpecs = crateSpecs.filter((s) => s.climbable);
      const ledgeBatch =
        climbableSpecs.length > 0
          ? new THREE.BatchedMesh(
              climbableSpecs.length,
              climbableSpecs.length * 32,
              climbableSpecs.length * 48,
              ledgeTrimMat
            )
          : null;
      const rimMatrix = new THREE.Matrix4();

      for (const spec of crateSpecs) {
        const crateGeo = new THREE.BoxGeometry(spec.w, spec.h, spec.d);
        const crate = new THREE.Mesh(crateGeo, crateMat);
        crate.position.set(spec.x, spec.h / 2, spec.z);
        crate.castShadow = true;
        crate.receiveShadow = true;
        arenaGroup.add(crate);
        solidCollidersRef.current.push(crate);

        if (spec.climbable && ledgeBatch) {
          const rimGeo = new THREE.BoxGeometry(spec.w + 0.06, 0.12, spec.d + 0.06);
          const geoId = ledgeBatch.addGeometry(rimGeo);
          const instId = ledgeBatch.addInstance(geoId);
          rimMatrix.makeTranslation(spec.x, spec.h - 0.06, spec.z);
          ledgeBatch.setMatrixAt(instId, rimMatrix);
          rimGeo.dispose();
        }

        cratesRef.current.push({
          minX: spec.x - spec.w / 2,
          maxX: spec.x + spec.w / 2,
          minZ: spec.z - spec.d / 2,
          maxZ: spec.z + spec.d / 2,
          height: spec.h,
          climbable: spec.climbable,
        });
      }

      if (ledgeBatch) {
        ledgeBatch.name = 'climbable-ledge-trims-batched';
        ledgeBatch.computeBoundingBox();
        ledgeBatch.computeBoundingSphere();
        ledgeBatch.computeBoundsTree();
        arenaGroup.add(ledgeBatch);
        ledgeBatchedRef.current = ledgeBatch;
      }

      refreshStaticColliders();
      physicsWorldRef.current?.syncPlayerPosition(playerPosRef.current);
      useEngineStore.getState().updateTelemetry({
        bvhReady: true,
        bvhColliderCount:
          physicsWorldRef.current?.getColliderCount() ??
          cratesRef.current.length + campCollisionBoundsRef.current.length + 2,
        batchedDrawCount: ledgeBatch ? 1 : 0,
      });

      // Collectible Energy Gems atop ledges and around courtyard
      const gemPositions: [number, number, number][] = [
        [-6, 2.7, 2],
        [6, 3.3, 2],
        [0, 3.5, -6],
        [0, 5.1, -10.5],
        [-12, 3.1, -8],
        [12, 3.7, -8],
        [-10, 1.0, 6],
        [10, 1.0, 6],
      ];

      const gemGeo = new THREE.OctahedronGeometry(0.45);
      const gemMat = new THREE.MeshStandardMaterial({
        color: 0x06b6d4,
        emissive: 0x0891b2,
        emissiveIntensity: 0.7,
        roughness: 0.15,
        metalness: 0.85,
      });

      for (const [gx, gy, gz] of gemPositions) {
        const gem = new THREE.Mesh(gemGeo, gemMat);
        gem.position.set(gx, gy, gz);
        gem.castShadow = true;
        arenaGroup.add(gem);
        gemsRef.current.push(gem);
      }

      // 6 Patrol Target Drones
      const droneOrigins: [number, number, number][] = [
        [-8, 2.2, -2],
        [8, 2.2, -2],
        [0, 3.2, -15],
        [-15, 2.4, -3],
        [15, 2.4, -3],
        [0, 4.8, -20],
      ];

      droneOrigins.forEach(([dx, dy, dz], idx) => {
        const group = createTargetDroneMesh();
        group.position.set(dx, dy, dz);
        arenaGroup.add(group);
        dronesRef.current.push({
          group,
          origin: new THREE.Vector3(dx, dy, dz),
          phase: idx * 1.3,
          speed: 1.2 + (idx % 3) * 0.4,
          hp: 2,
          alive: true,
          respawnTimer: 0,
        });
      });

      // The arena's gameplay objects use the same tagged low-poly blockout as camp props.
      // Imported character and AK models live outside this group and are deliberately untouched.
      simplifyWorldObjects(arenaGroup, {
        showBounds: showWorldBounds,
        buildBvh: true,
        disposeSourceResources: true,
      });

      if (camera) {
        camera.fov = perspectiveRef.current === 'fps' ? 72 : 60;
        camera.updateProjectionMatrix();
      }
    } else if (camera && controls) {
      if (document.pointerLockElement === rendererRef.current?.domElement) {
        document.exitPointerLock?.();
      }
      camera.fov = 55;
      camera.updateProjectionMatrix();
      camera.position.set(0, 2.5, 5.8);
      controls.target.set(0, 1.2, 0);
    }
  }, [mode, gameResetNonce]);

  // 3b. Keep the Studio bounds editor in sync with mode changes: it is available by
  // default in Studio (or can be hidden with ?editBounds=0), and never overlays gameplay.
  useEffect(() => {
    const scene = sceneRef.current;
    const camera = cameraRef.current;
    const controls = controlsRef.current;
    const renderer = rendererRef.current;
    if (!scene || !camera || !controls || !renderer) return;

    if (mode === 'studio' && boundsEditEnabled) {
      if (!boundsEditorRef.current) {
        const camp = campRef.current;
        if (!camp) return; // creation deferred to the camp-load callback
        const editor = new BoundingBoxEditor(scene, camera, renderer.domElement, controls, () => {
          refreshStaticColliders();
          setSelectedBoundsSource(boundsEditorRef.current?.getSelectedSource() ?? null);
        });
        editor.setBounds(camp.collisionBounds);
        editor.setMode(boundsEditMode);
        boundsEditorRef.current = editor;
      } else {
        boundsEditorRef.current.group.visible = true;
      }
    } else if (mode !== 'studio') {
      if (boundsEditorRef.current) {
        boundsEditorRef.current.dispose();
        boundsEditorRef.current = null;
        setSelectedBoundsSource(null);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, boundsEditEnabled]);

  // 3c. Gizmo mode follows the toolbar/keyboard selection.
  useEffect(() => {
    boundsEditorRef.current?.setMode(boundsEditMode);
  }, [boundsEditMode]);

  // 4. Mount / switch active 3D model, attach 3rd-person weapon to RightHand, and build animation action map
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;

    if (characterGroupRef.current) {
      scene.remove(characterGroupRef.current);
      characterGroupRef.current = null;
    }

    const modelObj = cloneModelObject(currentModel.object);
    modelObj.name = 'ActiveCharacter';
    modelObj.position.copy(modeRef.current === 'game' ? playerPosRef.current : new THREE.Vector3(0, 0, 0));
    scene.add(modelObj);
    characterGroupRef.current = modelObj;

    // Locate Spine, Arm, Hand, and Finger bones for AK47 grip, crosshair aiming, and 2-bone IK
    let rightArmBone: THREE.Bone | null = null;
    let rightForeArmBone: THREE.Bone | null = null;
    let rightHandBone: THREE.Bone | null = null;
    let leftArmBone: THREE.Bone | null = null;
    let leftForeArmBone: THREE.Bone | null = null;
    let leftHandBone: THREE.Bone | null = null;
    let spine1Bone: THREE.Bone | null = null;
    let spine2Bone: THREE.Bone | null = null;
    const rightFingers: THREE.Bone[] = [];
    const leftFingers: THREE.Bone[] = [];
    modelObj.traverse((child) => {
      if ((child as THREE.Bone).isBone) {
        const bone = child as THREE.Bone;
        if (/RightArm$/i.test(bone.name)) rightArmBone = bone;
        else if (/RightForeArm$/i.test(bone.name)) rightForeArmBone = bone;
        else if (/RightHand$/i.test(bone.name)) rightHandBone = bone;
        else if (/LeftArm$/i.test(bone.name)) leftArmBone = bone;
        else if (/LeftForeArm$/i.test(bone.name)) leftForeArmBone = bone;
        else if (/LeftHand$/i.test(bone.name)) leftHandBone = bone;
        else if (/Spine1$/i.test(bone.name)) spine1Bone = bone;
        else if (/Spine2$/i.test(bone.name)) spine2Bone = bone;
        else if (/RightHandIndex[123]$/i.test(bone.name)) rightFingers.push(bone);
        else if (/LeftHandIndex[123]$/i.test(bone.name)) leftFingers.push(bone);
      }
    });
    rightArmBoneRef.current = rightArmBone;
    rightForeArmBoneRef.current = rightForeArmBone;
    rightHandBoneRef.current = rightHandBone;
    leftArmBoneRef.current = leftArmBone;
    leftForeArmBoneRef.current = leftForeArmBone;
    leftHandBoneRef.current = leftHandBone;
    spine1BoneRef.current = spine1Bone;
    spine2BoneRef.current = spine2Bone;
    rightFingerBonesRef.current = rightFingers;
    leftFingerBonesRef.current = leftFingers;
    tpsMuzzleFlashRef.current = null;
    tpsWeaponPivotRef.current = null;
    tpsBackHolsterRef.current = null;
    tpsHandguardRef.current = null;
    if (spine2Bone) {
      const holster = new THREE.Group();
      holster.name = 'TpsBackHolster';
      holster.position.set(0.5, 2.0, -14.2);
      holster.rotation.set(0, 0, -0.78);
      (spine2Bone as THREE.Bone).add(holster);
      tpsBackHolsterRef.current = holster;
    }
    if (rightHandBone) {
      const { pivot, muzzleFlash: tpsMuzzle, handguardMarker } = buildAkTpsAttachment(akTemplateRef.current);
      (rightHandBone as THREE.Bone).add(pivot);
      tpsWeaponPivotRef.current = pivot;
      tpsHandguardRef.current = handguardMarker;
      tpsMuzzleFlashRef.current = tpsMuzzle;
    }

    actionsMapRef.current = {};
    activeClipKeyRef.current = '';
    studioActionRef.current = null;

    if (currentModel.animations && currentModel.animations.length > 0) {
      const mixer = new THREE.AnimationMixer(modelObj);
      mixerRef.current = mixer;

      currentModel.animations.forEach((clip) => {
        const key = clip.name || 'Clip';
        actionsMapRef.current[key] = mixer.clipAction(clip);
      });

      const clipIndex = Math.min(currentAnimationIndex, currentModel.animations.length - 1);
      const selectedClip = currentModel.animations[clipIndex];
      const action = mixer.clipAction(selectedClip);
      action.play();
      action.paused = modeRef.current === 'studio' ? !isPlayingAnimation : false;
      studioActionRef.current = action;
      activeClipKeyRef.current = selectedClip.name || '';
    } else {
      mixerRef.current = null;
    }
  }, [currentModel, currentAnimationIndex]);

  // 4b. Load AK47.fbx once from chunked binary parts and mount onto both FPS camera and TPS RightHand
  useEffect(() => {
    let cancelled = false;
    void import('../utils/modelLoader')
      .then(({ loadChunkedRawObject }) => loadChunkedRawObject([
        '/models/AK47_part0.bin',
        '/models/AK47_part1.bin',
        '/models/AK47_part2.bin',
        '/models/AK47_part3.bin',
      ]))
      .then((obj) => {
        if (cancelled) return;
        akTemplateRef.current = obj;
        setAkTemplate(obj);
      })
      .catch((err) => {
        console.error('Failed to load AK47.fbx chunks:', err);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!akTemplate) return;
    const camera = cameraRef.current;
    if (camera) {
      const prevFps = fpsWeaponRef.current;
      const wasVisible = prevFps?.visible ?? false;
      if (prevFps) camera.remove(prevFps);
      const { group: nextFps, muzzleFlash } = buildAkFpsViewmodel(akTemplate);
      nextFps.position.set(0.24, -0.24, -0.46);
      nextFps.visible = wasVisible;
      camera.add(nextFps);
      fpsWeaponRef.current = nextFps;
      fpsMuzzleFlashRef.current = muzzleFlash;
    }

    const rh = rightHandBoneRef.current;
    if (rh) {
      if (tpsWeaponPivotRef.current) {
        tpsWeaponPivotRef.current.parent?.remove(tpsWeaponPivotRef.current);
      }
      const { pivot, muzzleFlash, handguardMarker } = buildAkTpsAttachment(akTemplate);
      const mountParent = isWeaponHolsteredRef.current && tpsBackHolsterRef.current ? tpsBackHolsterRef.current : rh;
      mountParent.add(pivot);
      tpsWeaponPivotRef.current = pivot;
      tpsHandguardRef.current = handguardMarker;
      tpsMuzzleFlashRef.current = muzzleFlash;
    }
  }, [akTemplate]);

  // 5. Update Material Overrides & Wireframe dynamically
  useEffect(() => {
    const modelObj = characterGroupRef.current;
    if (!modelObj) return;

    modelObj.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        const mesh = child as THREE.Mesh;
        if (overrideMaterial) {
          mesh.material = new THREE.MeshStandardMaterial({
            color: new THREE.Color(materialColor),
            roughness,
            metalness,
            wireframe,
          });
        } else if (mesh.userData.originalMaterial) {
          const orig = mesh.userData.originalMaterial;
          if (Array.isArray(orig)) {
            mesh.material = orig.map((m: THREE.Material) => {
              const cloned = m.clone();
              if ('wireframe' in cloned) {
                (cloned as THREE.MeshStandardMaterial).wireframe = wireframe;
              }
              return cloned;
            });
          } else {
            const cloned = (orig as THREE.Material).clone();
            if ('wireframe' in cloned) {
              (cloned as THREE.MeshStandardMaterial).wireframe = wireframe;
            }
            mesh.material = cloned;
          }
        }
      }
    });
  }, [currentModel, overrideMaterial, materialColor, roughness, metalness, wireframe]);

  // Handle local runtime file upload (.fbx, .gltf, .glb)
  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    const file = files[0];
    const url = URL.createObjectURL(file);

    setUploadProgress(0);
    setErrorMessage(null);

    try {
      const { loadModelFromUrl } = await import('../utils/modelLoader');
      const newAsset = await loadModelFromUrl(url, file.name, {
        id: `uploaded_${Date.now()}`,
        sourceLabel: 'Local Upload',
        fileSize: `${(file.size / (1024 * 1024)).toFixed(1)} MB`,
        onProgress: (pct) => setUploadProgress(pct),
      });
      onModelLoaded(newAsset);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to load 3D model file.');
    } finally {
      URL.revokeObjectURL(url);
      setUploadProgress(null);
      e.target.value = '';
    }
  };

  const activeProgress = uploadProgress ?? initialLoadingProgress;

  return (
    <div className="relative w-full h-full flex-1 overflow-hidden">
      <div ref={containerRef} className="w-full h-full cursor-crosshair" />

      {/* The editor is directly discoverable in 3D Studio; no query-string setup required. */}
      {mode === 'studio' && (
        <button
          onClick={() => setBoundsEditEnabled((enabled) => !enabled)}
          className="absolute right-4 top-4 z-40 rounded-lg border border-cyan-400/40 bg-slate-950/90 px-4 py-2 text-xs font-semibold text-cyan-100 shadow-xl backdrop-blur transition-colors hover:bg-slate-800"
          title="Show or hide editable collision boxes for solid world objects"
        >
          {boundsEditEnabled ? `Collision Editor · ${collisionBoxCount} boxes` : 'Edit Collisions'}
        </button>
      )}

      {mode === 'studio' && boundsEditEnabled && (
        <div className="absolute bottom-6 left-1/2 z-40 -translate-x-1/2 rounded-xl border border-slate-700 bg-slate-900/90 px-4 py-3 text-xs text-slate-200 shadow-2xl backdrop-blur">
          <div className="mb-2 flex items-center gap-2 font-semibold uppercase tracking-wide text-slate-400">
            Bounding Box Editor
            <span className="font-mono normal-case text-cyan-300">{selectedBoundsSource ?? 'click a wireframe box'}</span>
          </div>
          <div className="mb-2 text-[10px] text-slate-400">
            {collisionBoxCount} solid-object boxes are editable here; terrain, foliage, and decorative non-colliders are omitted.
          </div>
          <div className="flex items-center gap-2">
            {(['translate', 'rotate', 'scale'] as const).map((m) => (
              <button
                key={m}
                onClick={() => setBoundsEditMode(m)}
                className={`rounded-md px-3 py-1 font-medium capitalize transition-colors ${
                  boundsEditMode === m ? 'bg-indigo-500 text-white' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                }`}
              >
                {m}
              </button>
            ))}
            <button
              onClick={() => {
                const report = boundsEditorRef.current?.writeSaveLog() ?? boundingBoxOverrides.writeSaveLog(campCollisionBoundsRef.current);
                setBoundsLogMessage(`${report.split('\n')[0]} — full log copied to clipboard & console`);
                window.setTimeout(() => setBoundsLogMessage(null), 4000);
              }}
              className="rounded-md bg-emerald-600 px-3 py-1 font-medium text-white transition-colors hover:bg-emerald-500"
              title="Log every bounding box's dimensions to the console and clipboard (shortcut: L)"
            >
              Save Log
            </button>
            <button
              onClick={() => {
                boundsEditorRef.current?.resetSelection();
                refreshStaticColliders();
                setSelectedBoundsSource(null);
              }}
              className="rounded-md bg-rose-700 px-3 py-1 font-medium text-white transition-colors hover:bg-rose-600"
            >
              Reset {selectedBoundsSource ? 'Box' : 'All'}
            </button>
          </div>
          <div className="mt-2 text-[10px] leading-relaxed text-slate-400">
            Drag empty space to orbit · right-drag to pan · scroll to zoom. Drag a gizmo handle to edit the selected box.
            <br />T/Y/U changes gizmo mode · L saves dimensions · Esc deselects. All solid-object boxes are cyan; selected is orange.
          </div>
        </div>
      )}

      {boundsLogMessage && (
        <div className="absolute top-20 left-1/2 z-50 -translate-x-1/2 rounded-lg border border-emerald-500/40 bg-slate-900/95 px-4 py-2 font-mono text-xs text-emerald-300 shadow-xl">
          {boundsLogMessage}
        </div>
      )}

      <input
        type="file"
        ref={fileInputRef}
        onChange={handleFileUpload}
        accept=".fbx,.glb,.gltf"
        className="hidden"
      />

      {/* Loading Progress Overlay */}
      {activeProgress !== null && (
        <div className="absolute inset-0 bg-slate-950/75 flex flex-col items-center justify-center z-50">
          <div className="bg-slate-900 border border-slate-800 p-6 rounded-2xl max-w-sm w-full text-center shadow-2xl">
            <div className="w-10 h-10 rounded-full border-4 border-indigo-500 border-t-transparent animate-spin mx-auto mb-4" />
            <h3 className="text-white font-semibold mb-2">Loading CS2Game Character & Animations...</h3>
            <div className="w-full bg-slate-800 h-2 rounded-full overflow-hidden">
              <div className="bg-indigo-500 h-full transition-all duration-200" style={{ width: `${activeProgress}%` }} />
            </div>
            <p className="text-xs text-slate-400 mt-2 font-mono tabular-nums">{activeProgress}% completed</p>
          </div>
        </div>
      )}

      {rendererError && (
        <div className="absolute inset-0 z-[60] grid place-items-center bg-slate-950 p-6 text-center">
          <div className="max-w-lg rounded-xl border border-amber-500/30 bg-slate-900 p-6 shadow-2xl">
            <h2 className="mb-2 text-lg font-semibold text-white">3D renderer unavailable</h2>
            <p className="text-sm leading-relaxed text-slate-300">{rendererError}</p>
          </div>
        </div>
      )}

      {/* Error Toast */}
      {errorMessage && (
        <div className="absolute top-6 left-1/2 -translate-x-1/2 z-50 bg-rose-950/95 border border-rose-500/50 text-rose-200 px-6 py-3 rounded-xl shadow-2xl flex items-center gap-3 text-sm">
          <span>{errorMessage}</span>
          <button onClick={() => setErrorMessage(null)} className="text-rose-400 hover:text-white font-bold ml-2">×</button>
        </div>
      )}
    </div>
  );
};
