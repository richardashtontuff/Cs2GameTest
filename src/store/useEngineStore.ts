import { create } from 'zustand';
import { InspectPass, LightingDiagnostics, LightingMode, QualityTier, TimeOfDay } from '../types';

export interface EngineTelemetry {
  physicsBackend: 'rapier-wasm' | 'aabb-fallback';
  bvhReady: boolean;
  bvhColliderCount: number;
  batchedDrawCount: number;
  fps: number;
}

interface EngineStoreState {
  lightingMode: LightingMode;
  qualityTier: QualityTier;
  timeOfDay: TimeOfDay;
  inspectPass: InspectPass;
  lightingDiagnostics: LightingDiagnostics | null;
  telemetry: EngineTelemetry;
  setLightingMode: (mode: LightingMode) => void;
  setQualityTier: (tier: QualityTier) => void;
  setTimeOfDay: (tod: TimeOfDay) => void;
  setInspectPass: (pass: InspectPass) => void;
  setLightingDiagnostics: (diag: LightingDiagnostics | null) => void;
  updateTelemetry: (partial: Partial<EngineTelemetry>) => void;
}

export const useEngineStore = create<EngineStoreState>((set) => ({
  lightingMode: 'hybrid',
  qualityTier: 'balanced',
  timeOfDay: 'overcast',
  inspectPass: 'final',
  lightingDiagnostics: null,
  telemetry: {
    physicsBackend: 'aabb-fallback',
    bvhReady: false,
    bvhColliderCount: 0,
    batchedDrawCount: 0,
    fps: 60,
  },
  setLightingMode: (lightingMode) => set({ lightingMode }),
  setQualityTier: (qualityTier) => set({ qualityTier }),
  setTimeOfDay: (timeOfDay) => set({ timeOfDay }),
  setInspectPass: (inspectPass) => set({ inspectPass }),
  setLightingDiagnostics: (lightingDiagnostics) => set({ lightingDiagnostics }),
  updateTelemetry: (partial) =>
    set((state) => ({ telemetry: { ...state.telemetry, ...partial } })),
}));
