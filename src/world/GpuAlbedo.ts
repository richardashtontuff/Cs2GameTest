import * as THREE from 'three';
import { mat4 as glMat4 } from 'gl-matrix';
import { d, std, tgpu } from 'typegpu';
import { mat4 as wgpuMat4 } from 'wgpu-matrix';

const SIZE = 256;
const PIXEL_COUNT = SIZE * SIZE;
const WORKGROUP_SIZE = 8;

/**
 * WGSL-compatible uniform layout: a mat4 (64 bytes), followed by two vec4s (16 bytes
 * each). Total 96 bytes, with every member aligned to 16 bytes. These are WGSL layout
 * rules (compatible with this struct's std140/std430-style 16-byte packing), not a
 * promise that WebGPU uses GLSL's std140/std430 layouts verbatim.
 */
const AlbedoParams = d.struct({
  patternTransform: d.mat4x4f,
  extentSeed: d.vec4u,
  grain: d.vec4f,
});

/**
 * One-time GPU bake of a seamless, grayscale wood micro-roughness tile. The source
 * albedo and normal maps remain the authored files under public/textures; this is an
 * additional detail channel, not a substitute for those maps.
 *
 * The two compute passes ping-pong through storage buffers and only read the final
 * 256x256 result back once, avoiding per-frame CPU/GPU synchronization.
 */
export async function createGpuWoodRoughnessTile(): Promise<THREE.DataTexture | null> {
  if (typeof navigator === 'undefined' || !('gpu' in navigator) || !navigator.gpu) return null;

  let root: Awaited<ReturnType<typeof tgpu.init>> | null = null;
  try {
    root = await tgpu.init();

    // Use WebGPU's 0..1 clip/depth-friendly math library for the base pattern matrix,
    // then gl-matrix to compose the small authored tile offset in column-major memory.
    const rotation = wgpuMat4.rotationZ(-0.07);
    const patternTransform = glMat4.create();
    glMat4.copy(patternTransform, rotation as Float32Array);
    glMat4.translate(patternTransform, patternTransform, [0.125, 0.0, 0]);

    const params = root.createUniform(AlbedoParams, {
      patternTransform: new Float32Array(patternTransform),
      extentSeed: [SIZE, SIZE, 0x51a7, 0],
      grain: [0.62, 0.19, 0.065, 0.24],
    });
    const firstPass = root.createMutable(d.arrayOf(d.vec4u, PIXEL_COUNT));
    const firstPassRead = root.createReadonly(d.arrayOf(d.vec4u, PIXEL_COUNT), firstPass.buffer.buffer);
    const finalPixels = root.createMutable(d.arrayOf(d.vec4u, PIXEL_COUNT));

    const generateGrain = tgpu.computeFn({
      workgroupSize: [WORKGROUP_SIZE, WORKGROUP_SIZE],
      in: { gid: d.builtin.globalInvocationId },
    })(({ gid }) => {
      'use gpu';
      if (gid.x >= SIZE || gid.y >= SIZE) return;

      const p = std.mul(
        params.$.patternTransform,
        d.vec4f(d.f32(gid.x), d.f32(gid.y), 0, 1)
      );
      const fiber = std.abs(std.sin(p.y * 0.34 + std.sin(p.x * 0.028) * 3.4) * 0.68);
      const pores = std.abs(std.sin(p.x * 0.19 + p.y * 1.1) * 0.12);
      const edgeDistance = std.min(gid.y, SIZE - 1 - gid.y);
      const seam = 1 - std.step(3, edgeDistance);
      const value = std.clamp(
        params.$.grain.x + fiber * params.$.grain.y + pores - seam * params.$.grain.w,
        0.18,
        0.96
      );
      const index = gid.y * SIZE + gid.x;
      const shade = d.u32(value * 255);
      firstPass.$[index] = d.vec4u(shade, shade, shade, 255);
    });

    const softenCrossGrain = tgpu.computeFn({
      workgroupSize: [WORKGROUP_SIZE, WORKGROUP_SIZE],
      in: { gid: d.builtin.globalInvocationId },
    })(({ gid }) => {
      'use gpu';
      if (gid.x >= SIZE || gid.y >= SIZE) return;

      const row = gid.y * SIZE;
      const above = (gid.y + SIZE - 1) % SIZE;
      const below = (gid.y + 1) % SIZE;
      const center = firstPassRead.$[row + gid.x].x;
      const upper = firstPassRead.$[above * SIZE + gid.x].x;
      const lower = firstPassRead.$[below * SIZE + gid.x].x;
      const softened = d.u32((d.f32(center) * 0.6 + d.f32(upper + lower) * 0.2));
      const index = row + gid.x;
      finalPixels.$[index] = d.vec4u(softened, softened, softened, 255);
    });

    const firstPipeline = root.createComputePipeline({ compute: generateGrain });
    const secondPipeline = root.createComputePipeline({ compute: softenCrossGrain });
    await Promise.all([firstPipeline.initAsync(), secondPipeline.initAsync()]);

    const encoder = root.createCommandEncoder();
    const dispatchCount = Math.ceil(SIZE / WORKGROUP_SIZE);
    firstPipeline.with(encoder).dispatchWorkgroups(dispatchCount, dispatchCount, 1);
    secondPipeline.with(encoder).dispatchWorkgroups(dispatchCount, dispatchCount, 1);
    encoder.submit();

    const values = await finalPixels.read() as Array<{ x: number; y: number; z: number; w: number }>;
    const rgba = new Uint8Array(PIXEL_COUNT * 4);
    for (let i = 0; i < PIXEL_COUNT; i++) {
      const pixel = values[i];
      const offset = i * 4;
      rgba[offset] = pixel.x;
      rgba[offset + 1] = pixel.y;
      rgba[offset + 2] = pixel.z;
      rgba[offset + 3] = 255;
    }

    const texture = new THREE.DataTexture(rgba, SIZE, SIZE, THREE.RGBAFormat, THREE.UnsignedByteType);
    texture.name = 'webgpu-wood-micro-roughness';
    texture.colorSpace = THREE.NoColorSpace;
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.generateMipmaps = true;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.needsUpdate = true;
    return texture;
  } catch (error) {
    console.info('[webgpu] optional material-detail compute unavailable; keeping authored maps and scalar roughness.', error);
    return null;
  } finally {
    root?.destroy();
  }
}

export function getGpuAlbedoUniformLayoutBytes(): number {
  return d.sizeOf(AlbedoParams);
}
