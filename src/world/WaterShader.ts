import * as THREE from 'three';
import CustomShaderMaterial from 'three-custom-shader-material/vanilla';

/**
 * Animated GLSL water/puddle PBR surface built with `three-custom-shader-material/vanilla`.
 *
 * Modulates `csm_FragNormal`, `csm_Roughness`, and `csm_DiffuseColor` cleanly inside
 * Three.js's built-in `MeshStandardMaterial` PBR lighting, shadow, and environment pipeline.
 */

export const waterSharedUniforms = {
  uWaterTime: { value: 0 },
};

export function updateWaterShaderTime(elapsed: number): void {
  waterSharedUniforms.uWaterTime.value = elapsed;
}

const WATER_VERT = /* glsl */ `
varying vec3 vWaterWorldPos;
void main() {
  #ifdef USE_INSTANCING
    vec4 wp = modelMatrix * instanceMatrix * vec4(csm_Position, 1.0);
  #else
    vec4 wp = modelMatrix * vec4(csm_Position, 1.0);
  #endif
  vWaterWorldPos = wp.xyz;
}
`;

const WATER_FRAG = /* glsl */ `
uniform float uWaterTime;
uniform float uRippleStrength;
uniform float uRippleScale;
uniform float uIsPond;
varying vec3 vWaterWorldPos;

void main() {
  vec2 wp = vWaterWorldPos.xz * uRippleScale;
  float t = uWaterTime;

  float w1 = sin(wp.x * 2.1 + t * 1.45 + cos(wp.y * 1.7 - t * 1.1));
  float w2 = cos(wp.y * 2.9 - t * 1.85 + sin(wp.x * 2.3 + t * 0.9));
  float w3 = sin((wp.x + wp.y) * 4.3 + t * 2.3);

  vec2 grad = vec2(
    cos(wp.x * 2.1 + t * 1.45) * 0.55 + cos((wp.x + wp.y) * 4.3 + t * 2.3) * 0.35,
    -sin(wp.y * 2.9 - t * 1.85) * 0.55 + cos((wp.x + wp.y) * 4.3 + t * 2.3) * 0.35
  );
  grad += vec2(w1 - w2, w2 + w3) * 0.16;

  vec3 rippleView = (viewMatrix * vec4(grad.x * uRippleStrength, 0.0, grad.y * uRippleStrength, 0.0)).xyz;
  csm_FragNormal = normalize(csm_FragNormal + rippleView);

  vec3 viewDir = normalize(vViewPosition);
  float ndv = clamp(dot(csm_FragNormal, viewDir), 0.0, 1.0);
  float fresnel = pow(1.0 - ndv, 4.0);

  // Sharpen mirror grazing reflections while preserving shallow murk at steep angles
  csm_Roughness = clamp(mix(csm_Roughness, 0.016, fresnel * 0.88), 0.014, 1.0);

  if (uIsPond > 0.5) {
    float caustic = pow(max(0.0, 0.5 + 0.5 * (w1 * w2)), 4.0) * 0.06;
    csm_DiffuseColor.rgb += vec3(0.06, 0.11, 0.09) * caustic;
  }
}
`;

export function createWaterSurfaceMaterial(opts: {
  color?: number;
  roughness?: number;
  metalness?: number;
  transparent?: boolean;
  opacity?: number;
  isPond?: boolean;
  rippleStrength?: number;
} = {}): THREE.MeshStandardMaterial {
  const isPond = opts.isPond ?? false;
  const rippleStrength = opts.rippleStrength ?? (isPond ? 0.045 : 0.024);

  const csm = new CustomShaderMaterial({
    baseMaterial: THREE.MeshStandardMaterial,
    color: opts.color ?? (isPond ? 0x26352e : 0x232b26),
    roughness: opts.roughness ?? 0.05,
    metalness: opts.metalness ?? (isPond ? 0.78 : 0.62),
    transparent: opts.transparent ?? false,
    opacity: opts.opacity ?? 1.0,
    vertexShader: WATER_VERT,
    fragmentShader: WATER_FRAG,
    uniforms: {
      uWaterTime: waterSharedUniforms.uWaterTime,
      uRippleStrength: { value: rippleStrength },
      uRippleScale: { value: isPond ? 2.6 : 5.4 },
      uIsPond: { value: isPond ? 1.0 : 0.0 },
    },
    cacheKey: () => (isPond ? 'water-pond-csm-v2' : 'water-puddle-csm-v2'),
  });

  const mat = csm as unknown as THREE.MeshStandardMaterial;
  mat.userData.isWaterSurface = true;
  return mat;
}
