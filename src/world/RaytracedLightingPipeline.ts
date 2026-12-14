import * as THREE from 'three';
import {
  BlendFunction,
  BloomEffect,
  Effect,
  EffectAttribute,
  EffectComposer,
  EffectPass,
  RenderPass,
  SMAAEffect,
  SMAAPreset,
  ToneMappingEffect,
  ToneMappingMode,
  VignetteEffect,
} from 'postprocessing';
import { N8AOPostPass } from 'n8ao';
import { InspectPass, LightingDiagnostics, LightingMode, QualityTier } from '../types';
import { AtmosphereHandle } from './Atmosphere';

/**
 * Custom GLSL Hybrid Raytraced & Progressive Monte Carlo Path-Traced Lighting Pipeline
 * powered by pmndrs/postprocessing + N8AO Contact Ambient Occlusion.
 *
 * Stages:
 *  1. RenderPass -> Linear HDR HalfFloat Buffer + Stable DepthTexture
 *  2. N8AOPostPass -> High-performance Screen-Space Ambient Occlusion (Hardware GL)
 *  3. Offscreen GLSL3 Compute Passes:
 *     - SSGI + Contact Bounce
 *     - Screen-Space Glossy / Puddle Reflections + Rayleigh-Mie Sky Fallback
 *     - Temporal Reprojection + 3x3 Cross-Bilateral Denoiser
 *     - Volumetric Raymarched Sunbeams & Practical Fog Light (Shadow-map + Henyey-Greenstein)
 *     - Optional Progressive Monte Carlo Path Tracer (2-bounce MIS + Area Sun + Practicals)
 *  4. Merged pmndrs/postprocessing EffectPass:
 *     - HybridLightingEffect (final composite + diagnostic buffer inspector)
 *     - BloomEffect (mipmap blur on HDR highlights: muzzle flash, gems, drones, lanterns)
 *     - SMAAEffect (subpixel morphological antialiasing)
 *     - ToneMappingEffect (ACES Filmic + sRGB output)
 */

export interface PipelineRenderContext {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  atmosphere: AtmosphereHandle | null;
  mode: LightingMode;
  quality: QualityTier;
  inspectPass: InspectPass;
  isStudio: boolean;
  elapsed: number;
  subjectPosition: THREE.Vector3;
  muzzleFlashPos?: THREE.Vector3 | null;
  muzzleFlashIntensity?: number;
  isAnimatedMotion?: boolean;
}

interface TierSpec {
  scale: number;
  giDirs: number;
  giSteps: number;
  ssrSteps: number;
  volSteps: number;
  maxPathSamples: number;
}

const TIER_SPECS: Record<QualityTier, TierSpec> = {
  performance: { scale: 0.5, giDirs: 3, giSteps: 7, ssrSteps: 14, volSteps: 10, maxPathSamples: 48 },
  balanced: { scale: 0.75, giDirs: 4, giSteps: 11, ssrSteps: 22, volSteps: 16, maxPathSamples: 128 },
  ultra: { scale: 1.0, giDirs: 6, giSteps: 16, ssrSteps: 32, volSteps: 24, maxPathSamples: 256 },
};

const FULLSCREEN_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

// Shared GLSL3 math: depth -> view/world position, 5-tap edge-aware normal reconstruction,
// IGN noise, Rayleigh-Mie sky evaluation, and puddle/pond surface heuristic.
const COMMON_GLSL = /* glsl */ `
layout(location = 0) out highp vec4 fragColor;
uniform sampler2D tDepth;
uniform vec2 uResolution;
uniform mat4 uProjMatrix;
uniform mat4 uInvProj;
uniform mat4 uInvView;
uniform mat4 uViewMatrix;
uniform mat4 uPrevViewProj;
uniform vec3 uCameraPos;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSkyColor;
uniform vec3 uGroundColor;
uniform float uFogDensity;
uniform float uTime;
uniform float uFrameIndex;
uniform float uOvercastBlend;
uniform float uNightBlend;

float ignNoise(vec2 px, float frameIdx) {
  vec2 p = px + fract(frameIdx * 0.6180339887) * 64.0;
  vec3 magic = vec3(0.06711056, 0.00583715, 52.9829189);
  return fract(magic.z * fract(dot(p, magic.xy)));
}

vec3 viewPosFromDepth(vec2 uv, float depth) {
  vec4 ndc = vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
  vec4 vp = uInvProj * ndc;
  return vp.xyz / max(vp.w, 1e-5);
}

vec3 worldPosFromDepth(vec2 uv, float depth) {
  vec3 vp = viewPosFromDepth(uv, depth);
  return (uInvView * vec4(vp, 1.0)).xyz;
}

// 5-tap minimum-difference edge-aware view normal reconstruction (avoids silhouette halos)
vec3 reconstructViewNormal(vec2 uv, float depthC, vec3 posC) {
  vec2 texel = 1.0 / uResolution;
  float dL = texture2D(tDepth, uv - vec2(texel.x, 0.0)).r;
  float dR = texture2D(tDepth, uv + vec2(texel.x, 0.0)).r;
  float dD = texture2D(tDepth, uv - vec2(0.0, texel.y)).r;
  float dU = texture2D(tDepth, uv + vec2(0.0, texel.y)).r;

  vec3 pL = viewPosFromDepth(uv - vec2(texel.x, 0.0), dL);
  vec3 pR = viewPosFromDepth(uv + vec2(texel.x, 0.0), dR);
  vec3 pD = viewPosFromDepth(uv - vec2(0.0, texel.y), dD);
  vec3 pU = viewPosFromDepth(uv + vec2(0.0, texel.y), dU);

  vec3 ddx = (abs(dR - depthC) < abs(depthC - dL)) ? (pR - posC) : (posC - pL);
  vec3 ddy = (abs(dU - depthC) < abs(depthC - dD)) ? (pU - posC) : (posC - pD);
  vec3 n = cross(ddx, ddy);
  float len = length(n);
  return len > 1e-6 ? (n / len) : vec3(0.0, 0.0, 1.0);
}

vec3 evalSkyRadiance(vec3 dir) {
  vec3 d = normalize(dir);
  float elev = clamp(d.y, -0.35, 1.0);
  float zenith = pow(max(elev, 0.0), 0.55);
  vec3 zenithCol = uSkyColor * mix(0.76, 0.45, uNightBlend);
  vec3 horizonBase = mix(uSkyColor, uGroundColor, 0.28);
  vec3 sky = mix(horizonBase, zenithCol, zenith);
  float cosTheta = max(dot(d, normalize(uSunDir)), 0.0);
  float mieGlow = pow(cosTheta, mix(14.0, 5.0, uOvercastBlend)) * mix(0.55, 0.24, uOvercastBlend);
  float sunHalo = pow(cosTheta, 100.0) * (1.0 - uOvercastBlend * 0.7);
  sky += uSunColor * (mieGlow + sunHalo * 0.85) * mix(1.0, 0.55, uNightBlend);
  float below = smoothstep(0.03, -0.14, d.y);
  sky = mix(sky, mix(horizonBase, uGroundColor, 0.72), below);
  return sky;
}

// Identifies puddles, pond water, and glossy surfaces from world geometry & normal
float estimateWaterMask(vec3 worldPos, vec3 worldN) {
  float flatUp = smoothstep(0.92, 0.995, worldN.y);
  float nearWaterY = 1.0 - smoothstep(0.025, 0.085, abs(worldPos.y - 0.017));
  float pondDist = length(worldPos.xz - vec2(34.0, 24.0));
  float inPond = 1.0 - smoothstep(10.2, 11.4, pondDist);
  float puddleField = 0.0;
  puddleField = max(puddleField, 1.0 - smoothstep(1.2, 1.75, length(worldPos.xz - vec2(-8.0, 21.0))));
  puddleField = max(puddleField, 1.0 - smoothstep(0.9, 1.45, length(worldPos.xz - vec2(10.0, 22.0))));
  puddleField = max(puddleField, 1.0 - smoothstep(1.3, 1.9, length(worldPos.xz - vec2(22.0, 2.0))));
  puddleField = max(puddleField, 1.0 - smoothstep(1.0, 1.5, length(worldPos.xz - vec2(-22.0, -6.0))));
  puddleField = max(puddleField, 1.0 - smoothstep(1.1, 1.6, length(worldPos.xz - vec2(-3.0, 36.0))));
  puddleField = max(puddleField, 1.0 - smoothstep(1.5, 2.1, length(worldPos.xz - vec2(-24.0, -16.0))));
  puddleField = max(puddleField, 1.0 - smoothstep(0.8, 1.25, length(worldPos.xz - vec2(4.0, -18.0))));
  puddleField = max(puddleField, 1.0 - smoothstep(1.0, 1.5, length(worldPos.xz - vec2(30.0, 12.0))));
  puddleField = max(puddleField, 1.0 - smoothstep(1.2, 1.8, length(worldPos.xz - vec2(-14.0, 44.0))));
  return flatUp * nearWaterY * max(inPond, puddleField);
}
`;

// 1. SSGI + Contact AO Shader
const SSGI_FRAG = /* glsl */ `
${COMMON_GLSL}
uniform sampler2D tBaseColor;
uniform vec3 uPracticalPos[5];
uniform vec3 uPracticalColor[5];
uniform float uPracticalIntensity[5];
uniform int uGiDirs;
uniform int uGiSteps;
uniform float uIsStudio;

varying vec2 vUv;

void main() {
  float depth = texture2D(tDepth, vUv).r;
  if (depth >= 0.9999) {
    fragColor = vec4(0.0, 0.0, 0.0, 1.0);
    return;
  }

  vec3 viewPos = viewPosFromDepth(vUv, depth);
  vec3 viewN = reconstructViewNormal(vUv, depth, viewPos);
  vec3 worldPos = (uInvView * vec4(viewPos, 1.0)).xyz;
  vec3 worldN = normalize((uInvView * vec4(viewN, 0.0)).xyz);

  vec3 upVec = abs(viewN.z) < 0.999 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0);
  vec3 tangent = normalize(cross(upVec, viewN));
  vec3 bitangent = cross(viewN, tangent);

  float noise = ignNoise(gl_FragCoord.xy, uFrameIndex);
  vec3 indirectGI = vec3(0.0);
  float aoSum = 0.0;

  float baseRadius = uIsStudio > 0.5 ? 1.8 : 3.6;

  for (int d = 0; d < 6; d++) {
    if (d >= uGiDirs) break;
    float phi = (float(d) + noise) * (6.2831853 / float(uGiDirs));
    float cosTheta = 0.32 + 0.58 * fract(noise * 1.73 + float(d) * 0.37);
    float sinTheta = sqrt(max(0.0, 1.0 - cosTheta * cosTheta));
    vec3 localDir = vec3(cos(phi) * sinTheta, sin(phi) * sinTheta, cosTheta);
    vec3 rayDirV = normalize(tangent * localDir.x + bitangent * localDir.y + viewN * localDir.z);

    float hitOcc = 0.0;
    vec3 hitBounce = vec3(0.0);

    for (int s = 1; s <= 16; s++) {
      if (s > uGiSteps) break;
      float frac = (float(s) - 0.35 + fract(noise + float(d) * 0.21)) / float(uGiSteps);
      float marchDist = baseRadius * (frac * frac);
      vec3 sampleView = viewPos + rayDirV * marchDist;
      vec4 clip = uProjMatrix * vec4(sampleView, 1.0);
      vec2 sampleUv = (clip.xy / max(clip.w, 1e-5)) * 0.5 + 0.5;
      if (sampleUv.x < 0.002 || sampleUv.x > 0.998 || sampleUv.y < 0.002 || sampleUv.y > 0.998) break;

      float sDepth = texture2D(tDepth, sampleUv).r;
      if (sDepth >= 0.9999) continue;
      vec3 hitView = viewPosFromDepth(sampleUv, sDepth);
      float dz = hitView.z - sampleView.z;

      if (dz > 0.03 && dz < 1.25) {
        float distFade = 1.0 - clamp(marchDist / baseRadius, 0.0, 1.0);
        hitOcc = max(hitOcc, distFade);
        vec3 sampleAlbedo = texture2D(tBaseColor, sampleUv).rgb;
        float nDotDir = max(dot(viewN, rayDirV), 0.12);
        hitBounce = sampleAlbedo * nDotDir * distFade;
        break;
      }
    }

    aoSum += (1.0 - hitOcc * 0.85);
    if (hitOcc > 0.01) {
      indirectGI += hitBounce;
    } else {
      vec3 rayDirW = normalize((uInvView * vec4(rayDirV, 0.0)).xyz);
      indirectGI += evalSkyRadiance(rayDirW) * 0.18;
    }
  }

  float dirCount = max(float(uGiDirs), 1.0);
  indirectGI /= dirCount;
  float ao = clamp(aoSum / dirCount, 0.22, 1.0);

  vec3 practicalBounce = vec3(0.0);
  for (int i = 0; i < 5; i++) {
    float pInt = uPracticalIntensity[i];
    if (pInt <= 0.001) continue;
    vec3 toLight = uPracticalPos[i] - worldPos;
    float d2 = dot(toLight, toLight);
    if (d2 < 256.0) {
      float d = sqrt(max(d2, 0.04));
      vec3 L = toLight / d;
      float wrapNdl = clamp(dot(worldN, L) * 0.5 + 0.5, 0.0, 1.0);
      float atten = pInt / (1.0 + d2 * 0.18);
      practicalBounce += uPracticalColor[i] * wrapNdl * atten * 0.22;
    }
  }

  vec3 totalGi = indirectGI * 0.72 + practicalBounce;
  fragColor = vec4(clamp(totalGi, vec3(0.0), vec3(4.0)), ao);
}
`;

// 2. SSR Glossy & Puddle Reflection Shader
const SSR_FRAG = /* glsl */ `
${COMMON_GLSL}
uniform sampler2D tBaseColor;
uniform int uSsrSteps;
uniform float uIsStudio;

varying vec2 vUv;

void main() {
  float depth = texture2D(tDepth, vUv).r;
  if (depth >= 0.9999) {
    fragColor = vec4(0.0);
    return;
  }

  vec3 viewPos = viewPosFromDepth(vUv, depth);
  vec3 viewN = reconstructViewNormal(vUv, depth, viewPos);
  vec3 worldPos = (uInvView * vec4(viewPos, 1.0)).xyz;
  vec3 worldN = normalize((uInvView * vec4(viewN, 0.0)).xyz);
  vec3 Vv = normalize(-viewPos);
  vec3 baseCol = texture2D(tBaseColor, vUv).rgb;

  float waterMask = uIsStudio > 0.5 ? 0.0 : estimateWaterMask(worldPos, worldN);
  float luma = dot(baseCol, vec3(0.299, 0.587, 0.114));
  float sat = max(max(baseCol.r, baseCol.g), baseCol.b) - min(min(baseCol.r, baseCol.g), baseCol.b);
  float glossyHint = clamp(smoothstep(0.18, 0.65, sat) * 0.35 + (1.0 - smoothstep(0.12, 0.45, luma)) * 0.16, 0.0, 0.45);
  float fresnel = pow(1.0 - clamp(dot(viewN, Vv), 0.0, 1.0), 4.2);
  float reflStrength = max(waterMask * (0.38 + 0.62 * fresnel), glossyHint * fresnel * 0.75);

  if (reflStrength < 0.025) {
    fragColor = vec4(0.0);
    return;
  }

  vec3 reflNormalV = viewN;
  if (waterMask > 0.1) {
    float r1 = sin(worldPos.x * 7.5 + uTime * 2.1 + cos(worldPos.z * 6.2 - uTime * 1.6));
    float r2 = cos(worldPos.z * 8.3 - uTime * 2.4 + sin(worldPos.x * 5.7 + uTime * 1.3));
    vec3 rippleW = normalize(worldN + vec3(r1 * 0.024, 0.0, r2 * 0.024));
    reflNormalV = normalize((uViewMatrix * vec4(rippleW, 0.0)).xyz);
  }

  vec3 R = reflect(-Vv, reflNormalV);
  float jitter = ignNoise(gl_FragCoord.xy, uFrameIndex);

  vec3 rayStart = viewPos + viewN * 0.05;
  float maxTrace = waterMask > 0.1 ? 36.0 : 18.0;
  float stepLen = maxTrace / float(uSsrSteps);

  vec3 hitColor = vec3(0.0);
  float hitConf = 0.0;

  vec3 prevSample = rayStart;
  for (int i = 1; i <= 32; i++) {
    if (i > uSsrSteps) break;
    float t = (float(i) - 0.5 + jitter * 0.65) * stepLen;
    vec3 sampleV = rayStart + R * t;
    vec4 clip = uProjMatrix * vec4(sampleV, 1.0);
    if (clip.w <= 0.001) break;
    vec2 suv = (clip.xy / clip.w) * 0.5 + 0.5;
    if (suv.x < 0.005 || suv.x > 0.995 || suv.y < 0.005 || suv.y > 0.995) break;

    float sDepth = texture2D(tDepth, suv).r;
    if (sDepth < 0.9999) {
      vec3 sceneV = viewPosFromDepth(suv, sDepth);
      float dz = sceneV.z - sampleV.z;
      float thickness = stepLen * 1.85 + 0.18;
      if (dz > 0.0 && dz < thickness) {
        vec3 lo = prevSample;
        vec3 hi = sampleV;
        vec2 refUv = suv;
        for (int b = 0; b < 3; b++) {
          vec3 mid = 0.5 * (lo + hi);
          vec4 mc = uProjMatrix * vec4(mid, 1.0);
          vec2 muv = (mc.xy / max(mc.w, 1e-4)) * 0.5 + 0.5;
          float md = texture2D(tDepth, clamp(muv, 0.002, 0.998)).r;
          vec3 msv = viewPosFromDepth(clamp(muv, 0.002, 0.998), md);
          if (msv.z - mid.z > 0.0) {
            hi = mid;
            refUv = muv;
          } else {
            lo = mid;
          }
        }
        hitColor = texture2D(tBaseColor, clamp(refUv, 0.002, 0.998)).rgb;
        float edgeFade = smoothstep(0.0, 0.12, refUv.x) * smoothstep(1.0, 0.88, refUv.x) *
                         smoothstep(0.0, 0.12, refUv.y) * smoothstep(1.0, 0.88, refUv.y);
        hitConf = edgeFade * (1.0 - float(i) / float(uSsrSteps) * 0.35);
        break;
      }
    }
    prevSample = sampleV;
  }

  vec3 worldR = normalize((uInvView * vec4(R, 0.0)).xyz);
  vec3 skyFallback = evalSkyRadiance(worldR);
  vec3 finalRefl = mix(skyFallback, hitColor, hitConf);

  fragColor = vec4(finalRefl, clamp(reflStrength, 0.0, 1.0));
}
`;

// 3. Volumetric Raymarched Sunbeams & Practical Fog Scattering Shader
const VOLUMETRIC_FRAG = /* glsl */ `
${COMMON_GLSL}
uniform sampler2D tShadowMap;
uniform mat4 uShadowMatrix;
uniform float uHasShadowMap;
uniform vec3 uPracticalPos[5];
uniform vec3 uPracticalColor[5];
uniform float uPracticalIntensity[5];
uniform float uGodRayStrength;
uniform int uVolSteps;
uniform float uIsStudio;

varying vec2 vUv;

float sampleSunShadow(vec3 worldPos) {
  if (uHasShadowMap < 0.5) {
    float r = length(worldPos.xz);
    float treeGate = smoothstep(18.0, 29.0, r);
    float dapple = 0.55 + 0.45 * sin(worldPos.x * 0.52 + worldPos.z * 0.41) * cos(worldPos.z * 0.48 - worldPos.x * 0.33);
    return mix(1.0, dapple, treeGate * 0.85);
  }
  vec4 sc = uShadowMatrix * vec4(worldPos, 1.0);
  vec3 proj = sc.xyz / max(sc.w, 1e-5);
  if (proj.x < 0.01 || proj.x > 0.99 || proj.y < 0.01 || proj.y > 0.99 || proj.z < 0.0 || proj.z > 0.999) {
    float r = length(worldPos.xz);
    float treeGate = smoothstep(22.0, 32.0, r);
    float dapple = 0.52 + 0.48 * sin(worldPos.x * 0.45) * cos(worldPos.z * 0.45);
    return mix(1.0, dapple, treeGate * 0.78);
  }
  float mapDepth = texture2D(tShadowMap, proj.xy).r;
  return step(proj.z - 0.0025, mapDepth);
}

float hgPhase(float cosTheta, float g) {
  float g2 = g * g;
  float denom = max(1.0 + g2 - 2.0 * g * cosTheta, 0.05);
  return (1.0 - g2) / (4.0 * 3.14159265 * pow(denom, 1.5));
}

void main() {
  if (uIsStudio > 0.5) {
    fragColor = vec4(0.0, 0.0, 0.0, 1.0);
    return;
  }

  float depth = texture2D(tDepth, vUv).r;
  vec3 worldEnd = worldPosFromDepth(vUv, min(depth, 0.9995));
  vec3 rayVec = worldEnd - uCameraPos;
  float rayDist = min(length(rayVec), 72.0);
  vec3 rayDir = rayVec / max(length(rayVec), 1e-4);

  float jitter = ignNoise(gl_FragCoord.xy, uFrameIndex);
  float stepDist = rayDist / float(uVolSteps);

  float sunCos = dot(rayDir, normalize(uSunDir));
  float sunPhase = hgPhase(sunCos, 0.64);
  vec3 accumBeam = vec3(0.0);

  for (int i = 0; i < 24; i++) {
    if (i >= uVolSteps) break;
    float t = (float(i) + jitter) * stepDist;
    vec3 p = uCameraPos + rayDir * t;

    float heightFog = exp(-max(p.y, 0.0) * 0.095);
    float localDensity = uFogDensity * (0.45 + 0.85 * heightFog);

    float vis = sampleSunShadow(p);
    accumBeam += uSunColor * vis * sunPhase * localDensity * uGodRayStrength * stepDist * 2.4;

    for (int k = 0; k < 5; k++) {
      float pInt = uPracticalIntensity[k];
      if (pInt <= 0.001) continue;
      vec3 lp = uPracticalPos[k] - p;
      float d2 = dot(lp, lp);
      if (d2 < 144.0) {
        float halo = pInt / (1.0 + d2 * 0.42);
        accumBeam += uPracticalColor[k] * halo * localDensity * stepDist * 1.15;
      }
    }
  }

  fragColor = vec4(clamp(accumBeam, vec3(0.0), vec3(1.8)), 1.0);
}
`;

// 4. Temporal Reprojection + Edge-Aware 3x3 Bilateral Denoiser
const DENOISE_FRAG = /* glsl */ `
${COMMON_GLSL}
uniform sampler2D tRaw;
uniform sampler2D tHistory;
uniform vec2 uRawResolution;
uniform float uHistoryBlend;
uniform float uHasHistory;

varying vec2 vUv;

void main() {
  float depthC = texture2D(tDepth, vUv).r;
  vec4 rawC = texture2D(tRaw, vUv);

  if (depthC >= 0.9999) {
    fragColor = rawC;
    return;
  }

  vec3 viewPosC = viewPosFromDepth(vUv, depthC);
  vec3 viewNC = reconstructViewNormal(vUv, depthC, viewPosC);
  vec3 worldPosC = (uInvView * vec4(viewPosC, 1.0)).xyz;

  vec2 texel = 1.0 / uRawResolution;
  vec4 sum = rawC;
  float wSum = 1.0;

  for (int dy = -1; dy <= 1; dy++) {
    for (int dx = -1; dx <= 1; dx++) {
      if (dx == 0 && dy == 0) continue;
      vec2 suv = clamp(vUv + vec2(float(dx), float(dy)) * texel, 0.002, 0.998);
      float sDepth = texture2D(tDepth, suv).r;
      if (sDepth >= 0.9999) continue;
      vec3 sViewPos = viewPosFromDepth(suv, sDepth);
      float depthDiff = abs(sViewPos.z - viewPosC.z);
      float wDepth = exp(-depthDiff * 1.6);
      vec3 sNormal = reconstructViewNormal(suv, sDepth, sViewPos);
      float wNorm = pow(max(dot(viewNC, sNormal), 0.0), 6.0);
      float w = wDepth * wNorm;
      sum += texture2D(tRaw, suv) * w;
      wSum += w;
    }
  }
  vec4 spatial = sum / max(wSum, 1e-4);

  if (uHasHistory < 0.5) {
    fragColor = spatial;
    return;
  }

  vec4 prevClip = uPrevViewProj * vec4(worldPosC, 1.0);
  vec2 prevUv = (prevClip.xy / max(prevClip.w, 1e-5)) * 0.5 + 0.5;
  if (prevUv.x < 0.002 || prevUv.x > 0.998 || prevUv.y < 0.002 || prevUv.y > 0.998 || prevClip.w <= 0.0) {
    fragColor = spatial;
    return;
  }

  vec4 hist = texture2D(tHistory, prevUv);
  vec4 clampedHist = mix(spatial, hist, 0.85);
  fragColor = mix(spatial, clampedHist, uHistoryBlend);
}
`;

// 5. Progressive Monte Carlo Path Tracer (Primary Hit + 2-Bounce MIS + Area Sun & Practicals)
const PATHTRACE_FRAG = /* glsl */ `
${COMMON_GLSL}
uniform sampler2D tBaseColor;
uniform sampler2D tPrevAccum;
uniform vec3 uPracticalPos[5];
uniform vec3 uPracticalColor[5];
uniform float uPracticalIntensity[5];
uniform vec3 uSubjectPos;
uniform int uProxyCount;
uniform vec3 uProxyMin[16];
uniform vec3 uProxyMax[16];
uniform vec3 uProxyColor[16];
uniform float uSampleCount;
uniform float uIsStudio;
uniform float uExposure;

varying vec2 vUv;

float pcgRand(inout uint state) {
  state = state * 747796405u + 2891336453u;
  uint word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
  word = (word >> 22u) ^ word;
  return float(word) / 4294967295.0;
}

vec3 sampleCosineHemisphere(vec3 N, float r1, float r2) {
  float phi = 6.2831853 * r1;
  float cosT = sqrt(max(0.0, 1.0 - r2));
  float sinT = sqrt(max(0.0, r2));
  vec3 up = abs(N.z) < 0.999 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0);
  vec3 T = normalize(cross(up, N));
  vec3 B = cross(N, T);
  return normalize(T * (cos(phi) * sinT) + B * (sin(phi) * sinT) + N * cosT);
}

vec3 sampleConeDir(vec3 axis, float cosAngle, float r1, float r2) {
  float cosT = mix(cosAngle, 1.0, r1);
  float sinT = sqrt(max(0.0, 1.0 - cosT * cosT));
  float phi = 6.2831853 * r2;
  vec3 up = abs(axis.z) < 0.999 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0);
  vec3 T = normalize(cross(up, axis));
  vec3 B = cross(axis, T);
  return normalize(T * (cos(phi) * sinT) + B * (sin(phi) * sinT) + axis * cosT);
}

struct HitInfo {
  float t;
  vec3 normal;
  vec3 albedo;
  float roughness;
};

void intersectBox(vec3 ro, vec3 rd, vec3 boxMin, vec3 boxMax, vec3 col, float rough, inout HitInfo best) {
  vec3 invD = 1.0 / (rd + sign(rd) * 1e-6);
  vec3 t0 = (boxMin - ro) * invD;
  vec3 t1 = (boxMax - ro) * invD;
  vec3 tmin = min(t0, t1);
  vec3 tmax = max(t0, t1);
  float tNear = max(max(tmin.x, tmin.y), tmin.z);
  float tFar = min(min(tmax.x, tmax.y), tmax.z);
  if (tNear > 0.02 && tNear < tFar && tNear < best.t) {
    best.t = tNear;
    vec3 p = ro + rd * tNear;
    vec3 c = (boxMin + boxMax) * 0.5;
    vec3 d = abs(p - c) / max((boxMax - boxMin) * 0.5, vec3(1e-4));
    vec3 n = vec3(0.0);
    if (d.x > d.y && d.x > d.z) n = vec3(sign(p.x - c.x), 0.0, 0.0);
    else if (d.y > d.z) n = vec3(0.0, sign(p.y - c.y), 0.0);
    else n = vec3(0.0, 0.0, sign(p.z - c.z));
    best.normal = n;
    best.albedo = col;
    best.roughness = rough;
  }
}

void intersectSphere(vec3 ro, vec3 rd, vec3 center, float rad, vec3 col, float rough, inout HitInfo best) {
  vec3 oc = ro - center;
  float b = dot(oc, rd);
  float c = dot(oc, oc) - rad * rad;
  float disc = b * b - c;
  if (disc > 0.0) {
    float t = -b - sqrt(disc);
    if (t > 0.02 && t < best.t) {
      best.t = t;
      best.normal = normalize((ro + rd * t) - center);
      best.albedo = col;
      best.roughness = rough;
    }
  }
}

HitInfo traceSceneProxy(vec3 ro, vec3 rd) {
  HitInfo best;
  best.t = 120.0;
  best.normal = vec3(0.0, 1.0, 0.0);
  best.albedo = vec3(0.0);
  best.roughness = 0.85;

  if (rd.y < -1e-4) {
    float tg = (-0.015 - ro.y) / rd.y;
    if (tg > 0.02 && tg < best.t) {
      vec3 gp = ro + rd * tg;
      best.t = tg;
      best.normal = vec3(0.0, 1.0, 0.0);
      float pondDist = length(gp.xz - vec2(34.0, 24.0));
      if (uIsStudio < 0.5 && pondDist < 11.2) {
        best.albedo = vec3(0.10, 0.16, 0.14);
        best.roughness = 0.06;
      } else {
        best.albedo = uIsStudio > 0.5 ? vec3(0.16, 0.19, 0.24) : vec3(0.24, 0.19, 0.13);
        best.roughness = 0.86;
      }
    }
  }

  intersectSphere(ro, rd, uSubjectPos + vec3(0.0, 0.95, 0.0), 0.52, vec3(0.26, 0.28, 0.22), 0.7, best);

  for (int i = 0; i < 16; i++) {
    if (i >= uProxyCount) break;
    intersectBox(ro, rd, uProxyMin[i], uProxyMax[i], uProxyColor[i], 0.72, best);
  }

  return best;
}

float traceShadowVisibility(vec3 ro, vec3 rd, float maxT) {
  HitInfo h = traceSceneProxy(ro, rd);
  return h.t < maxT ? 0.0 : 1.0;
}

void main() {
  vec4 baseSample = texture2D(tBaseColor, vUv);
  float depth = texture2D(tDepth, vUv).r;
  vec4 prevAccum = texture2D(tPrevAccum, vUv);

  if (depth >= 0.9999) {
    vec3 skyCol = baseSample.rgb;
    vec3 finalSky = mix(prevAccum.rgb, skyCol, 1.0 / max(uSampleCount, 1.0));
    fragColor = vec4(finalSky, 1.0);
    return;
  }

  uint rngState = uint(gl_FragCoord.x) * 1973u + uint(gl_FragCoord.y) * 9277u + uint(uSampleCount) * 26699u + 137u;

  vec3 viewPos = viewPosFromDepth(vUv, depth);
  vec3 viewN = reconstructViewNormal(vUv, depth, viewPos);
  vec3 worldPos = (uInvView * vec4(viewPos, 1.0)).xyz;
  vec3 worldN = normalize((uInvView * vec4(viewN, 0.0)).xyz);
  vec3 V = normalize(uCameraPos - worldPos);

  float waterMask = uIsStudio > 0.5 ? 0.0 : estimateWaterMask(worldPos, worldN);
  float surfRough = mix(0.68, 0.035, waterMask);
  vec3 albedo = clamp(baseSample.rgb, vec3(0.02), vec3(1.5));

  vec3 sunJitterDir = sampleConeDir(normalize(uSunDir), 0.994, pcgRand(rngState), pcgRand(rngState));
  float sunVis = traceShadowVisibility(worldPos + worldN * 0.03, sunJitterDir, 80.0);
  float sunNdl = max(dot(worldN, sunJitterDir), 0.0);

  vec3 radiance = albedo * (0.45 + 0.55 * sunVis) * mix(vec3(1.0), uSunColor * 0.35, sunNdl * 0.35);

  for (int k = 0; k < 5; k++) {
    float pInt = uPracticalIntensity[k];
    if (pInt <= 0.001) continue;
    vec3 toL = uPracticalPos[k] - worldPos;
    float d = length(toL);
    if (d < 18.0) {
      vec3 L = toL / max(d, 0.05);
      float ndl = max(dot(worldN, L), 0.0);
      if (ndl > 0.0) {
        float vis = traceShadowVisibility(worldPos + worldN * 0.03, L, d - 0.35);
        radiance += albedo * uPracticalColor[k] * (ndl * vis * pInt / (1.0 + d * d * 0.25)) * 0.22;
      }
    }
  }

  float fresnel = mix(0.04, 1.0, pow(1.0 - max(dot(worldN, V), 0.0), 5.0));
  bool doSpecular = (waterMask > 0.25) || (pcgRand(rngState) < fresnel * 0.65);

  vec3 bounceDir;
  vec3 throughput;
  if (doSpecular) {
    vec3 refl = reflect(-V, worldN);
    vec3 jitter = sampleCosineHemisphere(worldN, pcgRand(rngState), pcgRand(rngState));
    bounceDir = normalize(mix(refl, jitter, surfRough * surfRough));
    throughput = mix(vec3(0.85), albedo, 0.25) * (waterMask > 0.1 ? 0.92 : 0.55);
  } else {
    bounceDir = sampleCosineHemisphere(worldN, pcgRand(rngState), pcgRand(rngState));
    throughput = clamp(albedo, vec3(0.04), vec3(0.82)) * 0.72;
  }

  vec3 ro = worldPos + worldN * 0.03;
  vec3 indirect = vec3(0.0);

  for (int b = 0; b < 3; b++) {
    HitInfo h = traceSceneProxy(ro, bounceDir);
    if (h.t >= 119.0) {
      indirect += throughput * evalSkyRadiance(bounceDir) * 0.65;
      break;
    }
    vec3 hp = ro + bounceDir * h.t;
    vec3 sDir = sampleConeDir(normalize(uSunDir), 0.992, pcgRand(rngState), pcgRand(rngState));
    float sVis = traceShadowVisibility(hp + h.normal * 0.03, sDir, 65.0);
    float sNdl = max(dot(h.normal, sDir), 0.0);
    vec3 bounceDirect = uSunColor * sNdl * sVis * 0.75 + uSkyColor * (0.28 + 0.22 * max(h.normal.y, 0.0));
    indirect += throughput * h.albedo * bounceDirect;

    throughput *= clamp(h.albedo, vec3(0.05), vec3(0.75));
    ro = hp + h.normal * 0.03;
    bounceDir = sampleCosineHemisphere(h.normal, pcgRand(rngState), pcgRand(rngState));
  }

  vec3 sampleColor = radiance + indirect;
  float lum = dot(sampleColor, vec3(0.299, 0.587, 0.114));
  if (lum > 10.0) sampleColor *= 10.0 / lum;

  float w = 1.0 / max(uSampleCount, 1.0);
  vec3 accum = mix(prevAccum.rgb, sampleColor, w);
  fragColor = vec4(accum, 1.0);
}
`;

// 6. pmndrs/postprocessing Effect fragment shader (runs in EffectPass merged with Bloom, SMAA & ACES ToneMapping)
const HYBRID_EFFECT_FRAG = /* glsl */ `
uniform sampler2D tGi;
uniform sampler2D tRefl;
uniform sampler2D tVol;
uniform sampler2D tPathAccum;
uniform mat4 uInvProj;
uniform mat4 uInvView;
uniform vec2 uResolution;
uniform int uMode;
uniform int uInspectPass;
uniform float uExposure;
uniform float uPathBlend;
uniform float uSsgiAoWeight;

vec3 ppViewPosFromDepth(vec2 uv, float depth) {
  vec4 ndc = vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
  vec4 vp = uInvProj * ndc;
  return vp.xyz / max(vp.w, 1e-5);
}

vec3 ppReconstructNormal(vec2 uv, float depthC) {
  vec3 posC = ppViewPosFromDepth(uv, depthC);
  vec2 texel = 1.0 / max(uResolution, vec2(2.0));
  float dL = readDepth(uv - vec2(texel.x, 0.0));
  float dR = readDepth(uv + vec2(texel.x, 0.0));
  float dD = readDepth(uv - vec2(0.0, texel.y));
  float dU = readDepth(uv + vec2(0.0, texel.y));

  vec3 pL = ppViewPosFromDepth(uv - vec2(texel.x, 0.0), dL);
  vec3 pR = ppViewPosFromDepth(uv + vec2(texel.x, 0.0), dR);
  vec3 pD = ppViewPosFromDepth(uv - vec2(0.0, texel.y), dD);
  vec3 pU = ppViewPosFromDepth(uv + vec2(0.0, texel.y), dU);

  vec3 ddx = (abs(dR - depthC) < abs(depthC - dL)) ? (pR - posC) : (posC - pL);
  vec3 ddy = (abs(dU - depthC) < abs(depthC - dD)) ? (pU - posC) : (posC - pD);
  vec3 n = cross(ddx, ddy);
  float len = length(n);
  return len > 1e-6 ? (n / len) : vec3(0.0, 0.0, 1.0);
}

void mainImage(const in vec4 inputColor, const in vec2 uv, const in float depth, out vec4 outputColor) {
  vec3 base = inputColor.rgb;
  vec4 giSample = texture2D(tGi, uv);
  vec4 reflSample = texture2D(tRefl, uv);
  vec3 volSample = texture2D(tVol, uv).rgb;
  vec3 pathSample = texture2D(tPathAccum, uv).rgb;

  if (uInspectPass == 1) {
    outputColor = vec4((giSample.rgb * 1.4 + vec3(giSample.a * 0.08)) * uExposure, inputColor.a);
    return;
  }
  if (uInspectPass == 2) {
    outputColor = vec4(reflSample.rgb * max(reflSample.a, 0.25) * uExposure, inputColor.a);
    return;
  }
  if (uInspectPass == 3) {
    outputColor = vec4(volSample * 2.2 * uExposure, inputColor.a);
    return;
  }
  if (uInspectPass == 4) {
    if (depth >= 0.9999) {
      outputColor = vec4(0.06, 0.09, 0.14, 1.0);
      return;
    }
    vec3 vn = ppReconstructNormal(uv, depth);
    vec3 wn = normalize((uInvView * vec4(vn, 0.0)).xyz);
    outputColor = vec4(wn * 0.5 + 0.5, 1.0);
    return;
  }
  if (uInspectPass == 5) {
    outputColor = vec4(pathSample * uExposure, inputColor.a);
    return;
  }

  vec3 outColor = base;
  if (depth < 0.9999) {
    vec3 hybridColor = base * mix(1.0, giSample.a, uSsgiAoWeight) + giSample.rgb * mix(0.28, 0.55, 1.0 - reflSample.a);
    hybridColor = mix(hybridColor, reflSample.rgb, reflSample.a * 0.78);
    hybridColor += volSample;

    if (uMode == 2) {
      vec3 pathLit = pathSample + volSample * 0.65;
      outColor = mix(hybridColor, pathLit, uPathBlend);
    } else {
      outColor = hybridColor;
    }
  } else {
    outColor = base + volSample;
  }

  outputColor = vec4(outColor * uExposure, inputColor.a);
}
`;

/**
 * Custom pmndrs/postprocessing Effect that orchestrates our offscreen GLSL3 GI/SSR/Volumetric/PathTrace
 * buffers and merges final composite + diagnostic pass inspection directly into the shared EffectPass.
 */
class HybridLightingEffect extends Effect {
  public depthTex: THREE.Texture | null = null;
  public onUpdatePass: ((renderer: THREE.WebGLRenderer, inputBuffer: THREE.WebGLRenderTarget) => void) | null = null;

  constructor(initialTex: THREE.Texture, resolution: THREE.Vector2) {
    super('HybridLightingEffect', HYBRID_EFFECT_FRAG, {
      attributes: EffectAttribute.DEPTH,
      blendFunction: BlendFunction.NORMAL,
      uniforms: new Map<string, THREE.Uniform>([
        ['tGi', new THREE.Uniform(initialTex)],
        ['tRefl', new THREE.Uniform(initialTex)],
        ['tVol', new THREE.Uniform(initialTex)],
        ['tPathAccum', new THREE.Uniform(initialTex)],
        ['uInvProj', new THREE.Uniform(new THREE.Matrix4())],
        ['uInvView', new THREE.Uniform(new THREE.Matrix4())],
        ['uResolution', new THREE.Uniform(resolution.clone())],
        ['uMode', new THREE.Uniform(1)],
        ['uInspectPass', new THREE.Uniform(0)],
        ['uExposure', new THREE.Uniform(1.05)],
        ['uPathBlend', new THREE.Uniform(0)],
        ['uSsgiAoWeight', new THREE.Uniform(0.52)],
      ]),
    });
  }

  public override setDepthTexture(
    depthTexture: THREE.Texture,
    depthPacking?: THREE.DepthPackingStrategies
  ): void {
    this.depthTex = depthTexture;
    super.setDepthTexture(depthTexture, depthPacking);
  }

  public override update(
    renderer: THREE.WebGLRenderer,
    inputBuffer: THREE.WebGLRenderTarget
  ): void {
    this.onUpdatePass?.(renderer, inputBuffer);
  }
}

/**
 * Explicitly validates GLSL vertex + fragment shader compilation and program linking
 * against the active WebGL2/WebGL1 rendering context.
 */
function verifyGlslShaderStage(
  gl: WebGLRenderingContext | WebGL2RenderingContext,
  label: string,
  vertSource: string,
  fragSource: string,
  isGlsl3 = true
): string | null {
  const isWebGL2 = typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext;
  const useGlsl3 = isGlsl3 && isWebGL2;
  const vertHeader = useGlsl3
    ? `#version 300 es
       precision highp float;
       #define attribute in
       #define varying out
       uniform mat4 modelViewMatrix;
       uniform mat4 projectionMatrix;
       in vec3 position;
       in vec2 uv;\n`
    : `precision highp float;
       uniform mat4 modelViewMatrix;
       uniform mat4 projectionMatrix;
       attribute vec3 position;
       attribute vec2 uv;\n`;

  const fragHeader = useGlsl3
    ? `#version 300 es
       precision highp float;
       precision highp int;
       precision highp sampler2D;
       #define varying in
       #define texture2D texture\n`
    : `precision highp float;
       precision highp int;
       precision highp sampler2D;\n`;

  const compileStage = (type: number, src: string): { shader: WebGLShader | null; err: string | null } => {
    const sh = gl.createShader(type);
    if (!sh) return { shader: null, err: `${label}: createShader returned null` };
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(sh) || 'unknown compile error';
      gl.deleteShader(sh);
      return { shader: null, err: `${label} (${type === gl.VERTEX_SHADER ? 'VERT' : 'FRAG'}): ${log.trim()}` };
    }
    return { shader: sh, err: null };
  };

  const vs = compileStage(gl.VERTEX_SHADER, vertHeader + vertSource);
  if (vs.err || !vs.shader) return vs.err ?? `${label}: vertex compile failed`;

  const fs = compileStage(gl.FRAGMENT_SHADER, fragHeader + fragSource);
  if (fs.err || !fs.shader) {
    gl.deleteShader(vs.shader);
    return fs.err ?? `${label}: fragment compile failed`;
  }

  const prog = gl.createProgram();
  if (!prog) {
    gl.deleteShader(vs.shader);
    gl.deleteShader(fs.shader);
    return `${label}: createProgram returned null`;
  }

  gl.attachShader(prog, vs.shader);
  gl.attachShader(prog, fs.shader);
  gl.linkProgram(prog);
  const linked = gl.getProgramParameter(prog, gl.LINK_STATUS);
  const linkLog = linked ? null : `${label} (LINK): ${gl.getProgramInfoLog(prog) || 'link failed'}`;

  gl.deleteShader(vs.shader);
  gl.deleteShader(fs.shader);
  gl.deleteProgram(prog);
  return linkLog;
}

interface RaySceneProxy {
  min: THREE.Vector3;
  max: THREE.Vector3;
  center: THREE.Vector3;
  color: THREE.Color;
}

const RAY_PROXY_EXCLUSIONS = /ground|terrain|road|water|pond|lily|reed|vegetation|foliage|needle|leaf|grass|weed|litter|decal|shadow|marker|wire|rope|particle|spark|puddle|sawdust|debris|chip|sky|backdrop|character|weapon|activecharacter|drone|gem/i;
const MAX_RAY_PROXIES = 16;

export class RaytracedLightingPipeline {
  private renderer: THREE.WebGLRenderer;
  private width: number;
  private height: number;
  private isSoftwareGl: boolean;
  private textureType: THREE.TextureDataType;

  private quadScene = new THREE.Scene();
  private quadCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private quadGeo = new THREE.PlaneGeometry(2, 2);
  private quadMesh: THREE.Mesh;
  private dummyWhiteTex: THREE.DataTexture;

  private giRawTarget: THREE.WebGLRenderTarget;
  private reflRawTarget: THREE.WebGLRenderTarget;
  private volTarget: THREE.WebGLRenderTarget;
  private giHistTargets: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];
  private reflHistTargets: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];
  private pathTargets: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];

  private ssgiMat: THREE.ShaderMaterial;
  private ssrMat: THREE.ShaderMaterial;
  private volMat: THREE.ShaderMaterial;
  private denoiseMat: THREE.ShaderMaterial;
  private pathMat: THREE.ShaderMaterial;

  private composer: EffectComposer;
  private renderPass: RenderPass;
  private n8aoPass: N8AOPostPass | null = null;
  private hybridEffect: HybridLightingEffect;
  private bloomEffect: BloomEffect;
  private smaaEffect: SMAAEffect;
  private toneMappingEffect: ToneMappingEffect;
  private vignetteEffect: VignetteEffect;
  private effectPass: EffectPass;

  private currentScale = 0.75;
  private histPing = 0;
  private pathPing = 0;
  private frameIndex = 0;
  private sampleCount = 1;
  private hasHistory = false;

  private prevViewProj = new THREE.Matrix4();
  private lastCamMatrix = new THREE.Matrix4();
  private invProj = new THREE.Matrix4();
  private invView = new THREE.Matrix4();
  private sunDir = new THREE.Vector3(0.4, 0.7, 0.5);
  private lastPresetKey = '';
  private lastInspectPass: InspectPass = 'final';
  private lastSubjectPos = new THREE.Vector3();
  private lastSceneRef: THREE.Scene | null = null;
  private lastCameraRef: THREE.Camera | null = null;
  private sceneProxyCandidates: RaySceneProxy[] = [];
  private lastProxyChildCount = -1;
  private selectedProxySignature = '';
  private proxyScanFrame = -1;
  private proxyCameraPosition = new THREE.Vector3();
  private proxyMinArray = Array.from({ length: MAX_RAY_PROXIES }, () => new THREE.Vector3());
  private proxyMaxArray = Array.from({ length: MAX_RAY_PROXIES }, () => new THREE.Vector3());
  private proxyColorArray = Array.from({ length: MAX_RAY_PROXIES }, () => new THREE.Vector3());

  private practicalPosArr = Array.from({ length: 5 }, () => new THREE.Vector3());
  private practicalColArr = Array.from({ length: 5 }, () => new THREE.Color(0xffb45e));
  private practicalIntArr = [0, 0, 0, 0, 0];

  private activeCtx: PipelineRenderContext | null = null;
  private activeSpec: TierSpec = TIER_SPECS.balanced;
  private activeEffectiveTier: QualityTier = 'balanced';
  private activeIsMoving = false;
  private activeRunPathPass = false;
  private activeN8aoEnabled = false;

  private shaderReport: {
    shadersCompiled: number;
    shadersTotal: number;
    allShadersValid: boolean;
    compileErrors: string[];
  };

  private lastDiagnostics: LightingDiagnostics;

  constructor(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    width: number,
    height: number,
    isSoftwareGl: boolean
  ) {
    this.renderer = renderer;
    this.width = Math.max(width, 1);
    this.height = Math.max(height, 1);
    this.isSoftwareGl = isSoftwareGl;
    this.lastSceneRef = scene;
    this.lastCameraRef = camera;

    const gl = renderer.getContext();
    const hasHalfFloatFbo =
      renderer.capabilities.isWebGL2
        ? Boolean(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'))
        : Boolean(gl.getExtension('EXT_color_buffer_half_float'));
    this.textureType = hasHalfFloatFbo ? THREE.HalfFloatType : THREE.UnsignedByteType;

    // 1x1 valid fallback texture so sampler2D uniforms are never bound to null
    this.dummyWhiteTex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, THREE.RGBAFormat);
    this.dummyWhiteTex.needsUpdate = true;

    const compositeVerifyStub = /* glsl */ `
uniform sampler2D depthBuffer;
varying vec2 vUv;
float readDepth(const in vec2 uv) { return texture2D(depthBuffer, uv).r; }
${HYBRID_EFFECT_FRAG}
void main() {
  vec4 outC = vec4(0.0);
  mainImage(vec4(1.0), vUv, readDepth(vUv), outC);
  gl_FragColor = outC;
}
`;

    // Verify all 6 GLSL stages explicitly against the live WebGL context
    const stages: Array<[string, string, string, boolean]> = [
      ['SSGI + Contact AO', FULLSCREEN_VERT, SSGI_FRAG, true],
      ['SSR + Sky Reflections', FULLSCREEN_VERT, SSR_FRAG, true],
      ['Volumetric Sunbeams', FULLSCREEN_VERT, VOLUMETRIC_FRAG, true],
      ['Temporal + Bilateral Denoiser', FULLSCREEN_VERT, DENOISE_FRAG, true],
      ['Monte Carlo Path Tracer', FULLSCREEN_VERT, PATHTRACE_FRAG, true],
      ['PostProcessing Effect Composite', FULLSCREEN_VERT, compositeVerifyStub, false],
    ];
    const compileErrors: string[] = [];
    for (const [label, v, f, glsl3] of stages) {
      const err = verifyGlslShaderStage(gl, label, v, f, glsl3);
      if (err) compileErrors.push(err);
    }
    this.shaderReport = {
      shadersCompiled: stages.length - compileErrors.length,
      shadersTotal: stages.length,
      allShadersValid: compileErrors.length === 0,
      compileErrors,
    };
    if (compileErrors.length > 0) {
      console.error('GLSL shader verification errors:', compileErrors);
    }

    const dpr = renderer.getPixelRatio();
    const fullW = Math.max(Math.floor(this.width * dpr), 2);
    const fullH = Math.max(Math.floor(this.height * dpr), 2);
    const scaledW = Math.max(Math.floor(fullW * this.currentScale), 2);
    const scaledH = Math.max(Math.floor(fullH * this.currentScale), 2);

    this.giRawTarget = this.createColorTarget(scaledW, scaledH);
    this.reflRawTarget = this.createColorTarget(scaledW, scaledH);
    this.volTarget = this.createColorTarget(scaledW, scaledH);
    this.giHistTargets = [
      this.createColorTarget(scaledW, scaledH),
      this.createColorTarget(scaledW, scaledH),
    ];
    this.reflHistTargets = [
      this.createColorTarget(scaledW, scaledH),
      this.createColorTarget(scaledW, scaledH),
    ];
    // Progressive samples are upscaled in the final composite; allocate at the selected
    // quality tier rather than full device resolution to keep path mode within GPU budgets.
    this.pathTargets = [
      this.createColorTarget(scaledW, scaledH),
      this.createColorTarget(scaledW, scaledH),
    ];

    const glslVersion = renderer.capabilities.isWebGL2 ? THREE.GLSL3 : THREE.GLSL1;

    const sharedUniforms = () => ({
      tDepth: { value: this.dummyWhiteTex },
      uResolution: { value: new THREE.Vector2(fullW, fullH) },
      uProjMatrix: { value: new THREE.Matrix4() },
      uInvProj: { value: new THREE.Matrix4() },
      uInvView: { value: new THREE.Matrix4() },
      uViewMatrix: { value: new THREE.Matrix4() },
      uPrevViewProj: { value: new THREE.Matrix4() },
      uCameraPos: { value: new THREE.Vector3() },
      uSunDir: { value: new THREE.Vector3(0.4, 0.7, 0.5) },
      uSunColor: { value: new THREE.Color(0xf2f0e6) },
      uSkyColor: { value: new THREE.Color(0xb9c4c4) },
      uGroundColor: { value: new THREE.Color(0x3b3527) },
      uFogDensity: { value: 0.034 },
      uTime: { value: 0 },
      uFrameIndex: { value: 0 },
      uOvercastBlend: { value: 0.78 },
      uNightBlend: { value: 0.0 },
    });

    this.ssgiMat = new THREE.ShaderMaterial({
      glslVersion,
      uniforms: {
        ...sharedUniforms(),
        tBaseColor: { value: this.dummyWhiteTex },
        uPracticalPos: { value: this.practicalPosArr },
        uPracticalColor: { value: this.practicalColArr },
        uPracticalIntensity: { value: this.practicalIntArr },
        uGiDirs: { value: 4 },
        uGiSteps: { value: 11 },
        uIsStudio: { value: 0 },
      },
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: SSGI_FRAG,
      depthTest: false,
      depthWrite: false,
    });

    this.ssrMat = new THREE.ShaderMaterial({
      glslVersion,
      uniforms: {
        ...sharedUniforms(),
        tBaseColor: { value: this.dummyWhiteTex },
        uSsrSteps: { value: 22 },
        uIsStudio: { value: 0 },
      },
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: SSR_FRAG,
      depthTest: false,
      depthWrite: false,
    });

    this.volMat = new THREE.ShaderMaterial({
      glslVersion,
      uniforms: {
        ...sharedUniforms(),
        tShadowMap: { value: this.dummyWhiteTex },
        uShadowMatrix: { value: new THREE.Matrix4() },
        uHasShadowMap: { value: 0 },
        uPracticalPos: { value: this.practicalPosArr },
        uPracticalColor: { value: this.practicalColArr },
        uPracticalIntensity: { value: this.practicalIntArr },
        uGodRayStrength: { value: 0.2 },
        uVolSteps: { value: 16 },
        uIsStudio: { value: 0 },
      },
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: VOLUMETRIC_FRAG,
      depthTest: false,
      depthWrite: false,
    });

    this.denoiseMat = new THREE.ShaderMaterial({
      glslVersion,
      uniforms: {
        ...sharedUniforms(),
        tRaw: { value: this.giRawTarget.texture },
        tHistory: { value: this.giHistTargets[0].texture },
        uRawResolution: { value: new THREE.Vector2(scaledW, scaledH) },
        uHistoryBlend: { value: 0.82 },
        uHasHistory: { value: 0 },
      },
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: DENOISE_FRAG,
      depthTest: false,
      depthWrite: false,
    });

    this.pathMat = new THREE.ShaderMaterial({
      glslVersion,
      uniforms: {
        ...sharedUniforms(),
        tBaseColor: { value: this.dummyWhiteTex },
        tPrevAccum: { value: this.pathTargets[0].texture },
        uPracticalPos: { value: this.practicalPosArr },
        uPracticalColor: { value: this.practicalColArr },
        uPracticalIntensity: { value: this.practicalIntArr },
        uSubjectPos: { value: new THREE.Vector3() },
        uProxyCount: { value: 0 },
        uProxyMin: { value: this.proxyMinArray },
        uProxyMax: { value: this.proxyMaxArray },
        uProxyColor: { value: this.proxyColorArray },
        uSampleCount: { value: 1 },
        uIsStudio: { value: 0 },
        uExposure: { value: 1.05 },
      },
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: PATHTRACE_FRAG,
      depthTest: false,
      depthWrite: false,
    });

    this.quadMesh = new THREE.Mesh(this.quadGeo, this.ssgiMat);
    this.quadMesh.frustumCulled = false;
    this.quadScene.add(this.quadMesh);

    // ---- pmndrs/postprocessing + N8AOPostPass setup -----------------------
    this.composer = new EffectComposer(renderer, {
      depthBuffer: true,
      stencilBuffer: false,
      multisampling: 0,
      frameBufferType: this.textureType,
    });
    this.composer.setSize(this.width, this.height, false);

    this.renderPass = new RenderPass(scene, camera);
    this.composer.addPass(this.renderPass);

    if (!isSoftwareGl) {
      this.n8aoPass = new N8AOPostPass(scene, camera, this.width, this.height);
      this.n8aoPass.setQualityMode('Medium');
      this.n8aoPass.configuration.gammaCorrection = false;
      this.n8aoPass.configuration.halfRes = true;
      this.n8aoPass.configuration.aoRadius = 1.65;
      this.n8aoPass.configuration.distanceFalloff = 1.1;
      this.n8aoPass.configuration.intensity = 1.85;
      this.composer.addPass(this.n8aoPass);
    }

    this.hybridEffect = new HybridLightingEffect(
      this.dummyWhiteTex,
      new THREE.Vector2(fullW, fullH)
    );
    this.hybridEffect.onUpdatePass = (ren, inputBuffer) => {
      this.executeComputePasses(ren, inputBuffer);
    };

    this.bloomEffect = new BloomEffect({
      mipmapBlur: true,
      luminanceThreshold: 1.08,
      luminanceSmoothing: 0.16,
      intensity: 0.42,
      radius: 0.72,
    });

    this.smaaEffect = new SMAAEffect({
      preset: isSoftwareGl ? SMAAPreset.LOW : SMAAPreset.HIGH,
    });

    this.toneMappingEffect = new ToneMappingEffect({
      mode: ToneMappingMode.ACES_FILMIC,
    });
    // A subtle lens falloff keeps the image grounded without stacking another full-screen
    // render pass: EffectPass merges this with the existing HDR composite and tone mapper.
    this.vignetteEffect = new VignetteEffect({ offset: 0.32, darkness: 0.16 });

    this.effectPass = new EffectPass(
      camera,
      this.hybridEffect,
      this.bloomEffect,
      this.smaaEffect,
      this.toneMappingEffect,
      this.vignetteEffect
    );
    this.composer.addPass(this.effectPass);

    this.lastDiagnostics = {
      ...this.shaderReport,
      activeMode: 'hybrid',
      effectiveTier: isSoftwareGl ? 'performance' : 'balanced',
      renderScale: this.currentScale,
      pathSamples: 0,
      maxPathSamples: TIER_SPECS.balanced.maxPathSamples,
      isAccumulating: false,
      isSoftwareGl,
      frameMs: 16.6,
    };
  }

  private createColorTarget(w: number, h: number): THREE.WebGLRenderTarget {
    return new THREE.WebGLRenderTarget(w, h, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
      type: this.textureType,
      depthBuffer: false,
      stencilBuffer: false,
    });
  }

  public resize(width: number, height: number): void {
    this.width = Math.max(width, 1);
    this.height = Math.max(height, 1);
    this.composer.setSize(this.width, this.height, false);
    this.applyTargetSizes();
  }

  private applyTargetSizes(): void {
    const dpr = this.renderer.getPixelRatio();
    const fullW = Math.max(Math.floor(this.width * dpr), 2);
    const fullH = Math.max(Math.floor(this.height * dpr), 2);
    const scaledW = Math.max(Math.floor(fullW * this.currentScale), 2);
    const scaledH = Math.max(Math.floor(fullH * this.currentScale), 2);

    this.pathTargets[0].setSize(scaledW, scaledH);
    this.pathTargets[1].setSize(scaledW, scaledH);
    this.giRawTarget.setSize(scaledW, scaledH);
    this.reflRawTarget.setSize(scaledW, scaledH);
    this.volTarget.setSize(scaledW, scaledH);
    this.giHistTargets[0].setSize(scaledW, scaledH);
    this.giHistTargets[1].setSize(scaledW, scaledH);
    this.reflHistTargets[0].setSize(scaledW, scaledH);
    this.reflHistTargets[1].setSize(scaledW, scaledH);

    for (const mat of [this.ssgiMat, this.ssrMat, this.volMat, this.denoiseMat, this.pathMat]) {
      mat.uniforms.uResolution.value.set(fullW, fullH);
    }
    this.denoiseMat.uniforms.uRawResolution.value.set(scaledW, scaledH);
    this.hybridEffect.uniforms.get('uResolution')!.value.set(fullW, fullH);
    this.hasHistory = false;
    this.sampleCount = 1;
  }

  public resetAccumulation(): void {
    this.sampleCount = 1;
    this.hasHistory = false;
  }

  public getDiagnostics(): LightingDiagnostics {
    return this.lastDiagnostics;
  }

  private syncSharedUniforms(mat: THREE.ShaderMaterial, ctx: PipelineRenderContext, depthTex: THREE.Texture): void {
    const u = mat.uniforms;
    u.tDepth.value = depthTex;
    u.uProjMatrix.value.copy(ctx.camera.projectionMatrix);
    u.uInvProj.value.copy(this.invProj);
    u.uInvView.value.copy(this.invView);
    u.uViewMatrix.value.copy(ctx.camera.matrixWorldInverse);
    u.uPrevViewProj.value.copy(this.prevViewProj);
    u.uCameraPos.value.copy(ctx.camera.position);
    u.uSunDir.value.copy(this.sunDir);
    u.uTime.value = ctx.elapsed;
    u.uFrameIndex.value = this.frameIndex;

    if (ctx.atmosphere) {
      const p = ctx.atmosphere.getCurrentPreset();
      u.uSunColor.value.set(p.keyColor);
      u.uSkyColor.value.set(p.skyColor);
      u.uGroundColor.value.set(p.groundColor);
      u.uFogDensity.value = ctx.isStudio ? 0.01 : p.fogDensity;
      u.uOvercastBlend.value = p.overcastBlend;
      u.uNightBlend.value = p.nightBlend;
    }
  }

  private syncPathSceneProxies(scene: THREE.Scene, camera: THREE.Camera): void {
    const rescan = this.lastProxyChildCount !== scene.children.length || this.frameIndex - this.proxyScanFrame >= 240;
    if (rescan) {
      const candidates: RaySceneProxy[] = [];
      const worldBox = new THREE.Box3();
      const instanceMatrix = new THREE.Matrix4();
      const combinedMatrix = new THREE.Matrix4();
      const addProxy = (geometry: THREE.BufferGeometry, matrix: THREE.Matrix4, color: THREE.Color) => {
        if (!geometry.boundingBox) geometry.computeBoundingBox();
        if (!geometry.boundingBox || geometry.boundingBox.isEmpty()) return;
        worldBox.copy(geometry.boundingBox).applyMatrix4(matrix);
        if (!Number.isFinite(worldBox.min.x + worldBox.min.y + worldBox.min.z + worldBox.max.x + worldBox.max.y + worldBox.max.z)) return;
        const size = worldBox.getSize(new THREE.Vector3());
        if (Math.max(size.x, size.y, size.z) > 22 || Math.max(size.x, size.y, size.z) < 0.12) return;
        if (Math.min(size.x, size.y, size.z) < 0.035) return;
        const half = size.multiplyScalar(0.5).max(new THREE.Vector3(0.06, 0.06, 0.06));
        const center = worldBox.getCenter(new THREE.Vector3());
        candidates.push({
          min: center.clone().sub(half),
          max: center.clone().add(half),
          center,
          color: color.clone(),
        });
      };

      scene.updateMatrixWorld(true);
      scene.traverse((object) => {
        if (!(object instanceof THREE.Mesh) || object instanceof THREE.SkinnedMesh || !object.visible) return;
        if (object.userData.raytraceExclude === true || object.userData.collisionExclude === true) return;
        for (let parent: THREE.Object3D | null = object; parent; parent = parent.parent) {
          if (RAY_PROXY_EXCLUSIONS.test(parent.name)) return;
        }
        const materials = Array.isArray(object.material) ? object.material : [object.material];
        if (materials.some((material) => material.transparent || material.opacity < 0.65)) return;
        const materialColor = materials.find((material) => 'color' in material) as THREE.Material & { color?: THREE.Color } | undefined;
        const color = materialColor?.color?.clone() ?? new THREE.Color(0.42, 0.38, 0.3);
        if (object instanceof THREE.InstancedMesh) {
          if (object.userData.collisionInstances !== true) return;
          for (let i = 0; i < object.count; i++) {
            object.getMatrixAt(i, instanceMatrix);
            combinedMatrix.multiplyMatrices(object.matrixWorld, instanceMatrix);
            addProxy(object.geometry, combinedMatrix, color);
          }
          return;
        }
        addProxy(object.geometry, object.matrixWorld, color);
      });
      this.sceneProxyCandidates = candidates;
      this.lastProxyChildCount = scene.children.length;
      this.proxyScanFrame = this.frameIndex;
    }

    if (this.frameIndex % 8 !== 0 && this.selectedProxySignature) return;
    camera.getWorldPosition(this.proxyCameraPosition);
    this.sceneProxyCandidates.sort(
      (a, b) => a.center.distanceToSquared(this.proxyCameraPosition) - b.center.distanceToSquared(this.proxyCameraPosition)
    );
    const selected = this.sceneProxyCandidates.slice(0, MAX_RAY_PROXIES);
    const signature = selected.map((proxy) => `${proxy.center.x.toFixed(1)},${proxy.center.y.toFixed(1)},${proxy.center.z.toFixed(1)}`).join('|');
    if (signature !== this.selectedProxySignature) {
      this.selectedProxySignature = signature;
      this.sampleCount = 1;
    }
    for (let i = 0; i < MAX_RAY_PROXIES; i++) {
      const proxy = selected[i];
      if (proxy) {
        this.proxyMinArray[i].copy(proxy.min);
        this.proxyMaxArray[i].copy(proxy.max);
        this.proxyColorArray[i].set(proxy.color.r, proxy.color.g, proxy.color.b);
      } else {
        this.proxyMinArray[i].set(0, 0, 0);
        this.proxyMaxArray[i].set(0, 0, 0);
        this.proxyColorArray[i].set(0, 0, 0);
      }
    }
    this.pathMat.uniforms.uProxyCount.value = selected.length;
  }

  private executeComputePasses(renderer: THREE.WebGLRenderer, inputBuffer: THREE.WebGLRenderTarget): void {
    const ctx = this.activeCtx;
    if (!ctx) return;

    const spec = this.activeSpec;
    const depthTex = this.hybridEffect.depthTex ?? inputBuffer.depthTexture ?? this.dummyWhiteTex;
    const baseTex = inputBuffer.texture ?? this.dummyWhiteTex;
    const { camera, atmosphere, mode, inspectPass } = ctx;

    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = false;

    const prevHistIdx = this.histPing;
    const currHistIdx = 1 - this.histPing;
    const prevPathIdx = this.pathPing;
    const currPathIdx = 1 - this.pathPing;

    // 1. SSGI + Contact Bounce
    this.syncSharedUniforms(this.ssgiMat, ctx, depthTex);
    this.ssgiMat.uniforms.tBaseColor.value = baseTex;
    this.ssgiMat.uniforms.uGiDirs.value = spec.giDirs;
    this.ssgiMat.uniforms.uGiSteps.value = spec.giSteps;
    this.ssgiMat.uniforms.uIsStudio.value = ctx.isStudio ? 1.0 : 0.0;
    this.runFullscreenPass(this.ssgiMat, this.giRawTarget);

    // 2. Temporal + Bilateral Denoise for GI
    this.syncSharedUniforms(this.denoiseMat, ctx, depthTex);
    this.denoiseMat.uniforms.tRaw.value = this.giRawTarget.texture;
    this.denoiseMat.uniforms.tHistory.value = this.giHistTargets[prevHistIdx].texture;
    this.denoiseMat.uniforms.uHistoryBlend.value = this.hasHistory ? 0.82 : 0.0;
    this.denoiseMat.uniforms.uHasHistory.value = this.hasHistory ? 1.0 : 0.0;
    this.runFullscreenPass(this.denoiseMat, this.giHistTargets[currHistIdx]);

    // 3. SSR + Sky Reflections
    this.syncSharedUniforms(this.ssrMat, ctx, depthTex);
    this.ssrMat.uniforms.tBaseColor.value = baseTex;
    this.ssrMat.uniforms.uSsrSteps.value = spec.ssrSteps;
    this.ssrMat.uniforms.uIsStudio.value = ctx.isStudio ? 1.0 : 0.0;
    this.runFullscreenPass(this.ssrMat, this.reflRawTarget);

    // 4. Temporal + Bilateral Denoise for Reflections
    this.denoiseMat.uniforms.tRaw.value = this.reflRawTarget.texture;
    this.denoiseMat.uniforms.tHistory.value = this.reflHistTargets[prevHistIdx].texture;
    this.denoiseMat.uniforms.uHistoryBlend.value = this.hasHistory ? 0.72 : 0.0;
    this.runFullscreenPass(this.denoiseMat, this.reflHistTargets[currHistIdx]);

    // 5. Volumetric Raymarched Sunbeams & Practical Fog
    this.syncSharedUniforms(this.volMat, ctx, depthTex);
    const shadowMap = atmosphere?.shadowSun.shadow.map;
    const shadowDepthTex = shadowMap?.depthTexture ?? null;
    this.volMat.uniforms.tShadowMap.value = shadowDepthTex ?? this.dummyWhiteTex;
    this.volMat.uniforms.uHasShadowMap.value = shadowDepthTex ? 1.0 : 0.0;
    if (atmosphere) {
      this.volMat.uniforms.uShadowMatrix.value.copy(atmosphere.shadowSun.shadow.matrix);
      this.volMat.uniforms.uGodRayStrength.value = Math.max(atmosphere.getCurrentPreset().godRayOpacity * 1.4, 0.08);
    }
    this.volMat.uniforms.uVolSteps.value = spec.volSteps;
    this.volMat.uniforms.uIsStudio.value = ctx.isStudio ? 1.0 : 0.0;
    this.runFullscreenPass(this.volMat, this.volTarget);

    // 6. Progressive Monte Carlo path tracing against nearby, geometry-derived scene proxies.
    if (this.activeRunPathPass) {
      this.syncPathSceneProxies(ctx.scene, ctx.camera);
      this.syncSharedUniforms(this.pathMat, ctx, depthTex);
      this.pathMat.uniforms.tBaseColor.value = baseTex;
      this.pathMat.uniforms.tPrevAccum.value = this.pathTargets[prevPathIdx].texture;
      this.pathMat.uniforms.uSubjectPos.value.copy(ctx.subjectPosition);
      this.pathMat.uniforms.uSampleCount.value = this.sampleCount;
      this.pathMat.uniforms.uIsStudio.value = ctx.isStudio ? 1.0 : 0.0;
      this.pathMat.uniforms.uExposure.value = atmosphere?.getCurrentPreset().exposure ?? 1.08;
      this.runFullscreenPass(this.pathMat, this.pathTargets[currPathIdx]);
    }

    // Bind final buffers into HybridLightingEffect for the merged EffectPass draw
    const eu = this.hybridEffect.uniforms;
    eu.get('tGi')!.value = this.giHistTargets[currHistIdx].texture;
    eu.get('tRefl')!.value = this.reflHistTargets[currHistIdx].texture;
    eu.get('tVol')!.value = this.volTarget.texture;
    eu.get('tPathAccum')!.value = this.pathTargets[currPathIdx].texture;
    eu.get('uInvProj')!.value.copy(this.invProj);
    eu.get('uInvView')!.value.copy(this.invView);
    eu.get('uMode')!.value = mode === 'pathtraced' ? 2 : 1;
    eu.get('uInspectPass')!.value =
      inspectPass === 'gi' ? 1 :
      inspectPass === 'reflections' ? 2 :
      inspectPass === 'volumetrics' ? 3 :
      inspectPass === 'normals' ? 4 :
      inspectPass === 'path' ? 5 : 0;
    eu.get('uExposure')!.value = ctx.isStudio ? 1.08 : (atmosphere?.getCurrentPreset().exposure ?? 1.05);
    eu.get('uPathBlend')!.value = mode === 'pathtraced' ? (this.activeIsMoving ? 0.45 : 1.0) : 0.0;
    eu.get('uSsgiAoWeight')!.value = this.activeN8aoEnabled ? 0.2 : 0.52;

    renderer.autoClear = prevAutoClear;
    renderer.setRenderTarget(prevTarget);

    this.prevViewProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.histPing = currHistIdx;
    if (this.activeRunPathPass) this.pathPing = currPathIdx;
    this.hasHistory = true;
    this.frameIndex = (this.frameIndex + 1) % 4096;
  }

  public render(ctx: PipelineRenderContext): void {
    const t0 = performance.now();
    const { scene, camera, atmosphere, mode, inspectPass } = ctx;

    const effectiveTier: QualityTier = this.isSoftwareGl ? 'performance' : ctx.quality;
    const spec = TIER_SPECS[effectiveTier];
    this.activeEffectiveTier = effectiveTier;
    this.activeSpec = spec;

    if (Math.abs(spec.scale - this.currentScale) > 0.01) {
      this.currentScale = spec.scale;
      this.applyTargetSizes();
    }

    // Standard fallback: render directly through Three.js ACES renderer
    if (mode === 'standard' && inspectPass === 'final') {
      atmosphere?.setVolumetricCardsVisible(!ctx.isStudio);
      this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
      this.renderer.setRenderTarget(null);
      this.renderer.render(scene, camera);
      this.lastDiagnostics = {
        ...this.shaderReport,
        activeMode: 'standard',
        effectiveTier,
        renderScale: 1,
        pathSamples: 0,
        maxPathSamples: spec.maxPathSamples,
        isAccumulating: false,
        isSoftwareGl: this.isSoftwareGl,
        frameMs: Math.max(0.1, performance.now() - t0),
      };
      return;
    }

    // GLSL volumetric raymarcher replaces legacy cone cards in Hybrid / Path Traced modes
    atmosphere?.setVolumetricCardsVisible(false);

    if (this.lastSceneRef !== scene || this.lastCameraRef !== camera) {
      this.renderPass.mainScene = scene;
      this.renderPass.mainCamera = camera;
      if (this.n8aoPass) {
        this.n8aoPass.mainScene = scene;
        this.n8aoPass.mainCamera = camera;
      }
      this.effectPass.mainCamera = camera;
      this.lastSceneRef = scene;
      this.lastCameraRef = camera;
    }

    camera.updateMatrixWorld();
    this.invProj.copy(camera.projectionMatrixInverse);
    this.invView.copy(camera.matrixWorld);
    if (atmosphere) {
      atmosphere.getSunDirection(this.sunDir);
    } else {
      this.sunDir.set(0.4, 0.75, 0.5).normalize();
    }

    // Practicals + optional muzzle flash emitter
    const practicals = atmosphere?.practicals ?? [];
    for (let i = 0; i < 4; i++) {
      const l = practicals[i];
      if (l && !ctx.isStudio) {
        this.practicalPosArr[i].copy(l.position);
        this.practicalColArr[i].copy(l.color);
        this.practicalIntArr[i] = l.intensity;
      } else {
        this.practicalIntArr[i] = 0;
      }
    }
    if (ctx.muzzleFlashPos && (ctx.muzzleFlashIntensity ?? 0) > 0.05) {
      this.practicalPosArr[4].copy(ctx.muzzleFlashPos);
      this.practicalColArr[4].setHex(0xffa938);
      this.practicalIntArr[4] = ctx.muzzleFlashIntensity ?? 2.5;
    } else {
      this.practicalIntArr[4] = 0;
    }

    let camDelta = 0;
    for (let i = 0; i < 16; i++) {
      camDelta += Math.abs(camera.matrixWorld.elements[i] - this.lastCamMatrix.elements[i]);
    }
    const presetKey = `${atmosphere?.getCurrentPreset().name ?? 'studio'}:${mode}:${ctx.isStudio}`;
    const subjectDelta = this.lastSubjectPos.distanceToSquared(ctx.subjectPosition);
    const isMoving =
      camDelta > 1e-4 ||
      presetKey !== this.lastPresetKey ||
      inspectPass !== this.lastInspectPass ||
      subjectDelta > 1e-4 ||
      Boolean(ctx.isAnimatedMotion);

    this.lastCamMatrix.copy(camera.matrixWorld);
    this.lastPresetKey = presetKey;
    this.lastInspectPass = inspectPass;
    this.lastSubjectPos.copy(ctx.subjectPosition);

    const wantsPathTrace = (mode === 'pathtraced' && inspectPass === 'final') || inspectPass === 'path';
    if (!wantsPathTrace || isMoving) {
      this.sampleCount = 1;
    } else if (this.sampleCount < spec.maxPathSamples) {
      this.sampleCount++;
    }

    // Once a stationary path-traced frame has converged, leave the resolved image on the
    // canvas instead of rerunning GI, AO, volumetrics, and the path pass every RAF tick.
    if (wantsPathTrace && !isMoving && this.sampleCount >= spec.maxPathSamples) {
      this.lastDiagnostics = {
        ...this.shaderReport,
        activeMode: mode,
        effectiveTier: this.activeEffectiveTier,
        renderScale: this.currentScale,
        pathSamples: this.sampleCount,
        maxPathSamples: spec.maxPathSamples,
        isAccumulating: false,
        isSoftwareGl: this.isSoftwareGl,
        frameMs: Math.max(0.1, performance.now() - t0),
      };
      return;
    }

    // Configure N8AOPostPass & EffectPass state for this frame
    const useN8ao =
      Boolean(this.n8aoPass) &&
      !this.isSoftwareGl &&
      effectiveTier !== 'performance' &&
      inspectPass === 'final';
    if (this.n8aoPass) {
      this.n8aoPass.enabled = useN8ao;
      if (useN8ao) {
        this.n8aoPass.configuration.halfRes = effectiveTier !== 'ultra';
        this.n8aoPass.configuration.aoRadius = effectiveTier === 'ultra' ? 1.15 : 0.85;
        this.n8aoPass.configuration.intensity = effectiveTier === 'ultra' ? 1.35 : 1.1;
        this.n8aoPass.setQualityMode(effectiveTier === 'ultra' ? 'High' : 'Medium');
      }
    }

    this.bloomEffect.blendMode.opacity.value = inspectPass === 'final' ? 1.0 : 0.0;
    this.vignetteEffect.blendMode.opacity.value = inspectPass === 'final' ? 1.0 : 0.0;
    this.toneMappingEffect.blendMode.opacity.value = inspectPass === 'normals' ? 0.0 : 1.0;

    this.activeCtx = ctx;
    this.activeIsMoving = isMoving;
    this.activeRunPathPass = wantsPathTrace;
    this.activeN8aoEnabled = useN8ao;

    // Keep base scene render in linear HDR so BloomEffect + ToneMappingEffect handle HDR cleanly
    const prevToneMapping = this.renderer.toneMapping;
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.composer.render();
    this.renderer.toneMapping = prevToneMapping;

    this.lastDiagnostics = {
      ...this.shaderReport,
      activeMode: mode,
      effectiveTier: this.activeEffectiveTier,
      renderScale: this.currentScale,
      pathSamples: this.activeRunPathPass ? this.sampleCount : 0,
      maxPathSamples: spec.maxPathSamples,
      isAccumulating: this.activeRunPathPass && !isMoving && this.sampleCount < spec.maxPathSamples,
      isSoftwareGl: this.isSoftwareGl,
      frameMs: Math.max(0.1, performance.now() - t0),
    };
  }

  private runFullscreenPass(mat: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget | null): void {
    this.quadMesh.material = mat;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.quadScene, this.quadCamera);
  }

  public dispose(): void {
    this.quadGeo.dispose();
    this.dummyWhiteTex.dispose();
    this.ssgiMat.dispose();
    this.ssrMat.dispose();
    this.volMat.dispose();
    this.denoiseMat.dispose();
    this.pathMat.dispose();
    this.giRawTarget.dispose();
    this.reflRawTarget.dispose();
    this.volTarget.dispose();
    this.giHistTargets[0].dispose();
    this.giHistTargets[1].dispose();
    this.reflHistTargets[0].dispose();
    this.reflHistTargets[1].dispose();
    this.pathTargets[0].dispose();
    this.pathTargets[1].dispose();
    this.composer.dispose();
  }
}
