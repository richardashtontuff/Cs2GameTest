declare module 'n8ao' {
  import * as THREE from 'three';
  import { Pass } from 'postprocessing';

  export enum DepthType {
    Default = 1,
    Log = 2,
    Reverse = 3,
  }

  export interface N8AOConfiguration {
    aoSamples: number;
    aoRadius: number;
    aoTones: number;
    denoiseSamples: number;
    denoiseRadius: number;
    distanceFalloff: number;
    intensity: number;
    denoiseIterations: number;
    renderMode: 0 | 1 | 2 | 3 | 4;
    biasOffset: number;
    biasMultiplier: number;
    color: THREE.Color;
    gammaCorrection: boolean;
    depthBufferType: DepthType;
    screenSpaceRadius: boolean;
    halfRes: boolean;
    depthAwareUpsampling: boolean;
    colorMultiply: boolean;
    transparencyAware: boolean;
    accumulate: boolean;
    neuralDenoise: boolean;
    depthMips: boolean;
  }

  export class N8AOPostPass extends Pass {
    constructor(scene: THREE.Scene, camera: THREE.Camera, width?: number, height?: number);
    configuration: N8AOConfiguration;
    setDisplayMode(mode: 'Combined' | 'AO' | 'No AO' | 'Split' | 'Split AO'): void;
    setQualityMode(
      mode:
        | 'Performance'
        | 'Low'
        | 'Medium'
        | 'High'
        | 'Ultra'
        | 'Neural-Performance'
        | 'Neural-Low'
        | 'Neural-Medium'
        | 'Neural-High'
    ): void;
  }

  export class N8AOPass extends N8AOPostPass {}
}
