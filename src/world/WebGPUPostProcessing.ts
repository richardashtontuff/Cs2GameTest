import type { Camera, Scene } from 'three';
import { RenderPipeline, type WebGPURenderer } from 'three/webgpu';
import { pass } from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';

/** WebGPU-native scene pass + bloom. The legacy EffectComposer/addons/postprocessing
 * chain is WebGL-specific; this uses Three's node post-processing graph instead. */
export function createWebGPUPostProcessing(
  renderer: WebGPURenderer,
  scene: Scene,
  camera: Camera
) {
  const scenePass = pass(scene, camera);
  const sceneColor = scenePass.getTextureNode('output');
  const bloomPass = bloom(sceneColor, 0.12, 0.22, 0.78);
  const pipeline = new RenderPipeline(renderer);
  pipeline.outputNode = sceneColor.add(bloomPass);
  pipeline.needsUpdate = true;

  return {
    render: () => pipeline.render(),
    dispose: () => pipeline.dispose(),
  };
}
