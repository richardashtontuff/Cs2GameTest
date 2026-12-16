import React, { useEffect, useState } from 'react';
import {
  CameraPerspective,
  GameState,
  InspectPass,
  LightingDiagnostics,
  LightingMode,
  QualityTier,
  TimeOfDay,
} from '../types';
import {
  Trophy,
  Heart,
  Sparkles,
  Crosshair,
  ChevronUp,
  ChevronDown,
  RotateCcw,
  Eye,
  User,
  Lock,
  ArrowUpFromLine,
  Zap,
  Sun,
} from 'lucide-react';

interface GameHUDProps {
  gameState: GameState;
  cameraPerspective: CameraPerspective;
  onTogglePerspective: () => void;
  onRestartGame: () => void;
  characterName: string;
  lightingMode: LightingMode;
  onChangeLightingMode: (mode: LightingMode) => void;
  qualityTier: QualityTier;
  onChangeQualityTier: (tier: QualityTier) => void;
  timeOfDay: TimeOfDay;
  onChangeTimeOfDay: (tod: TimeOfDay) => void;
  inspectPass: InspectPass;
  onChangeInspectPass: (pass: InspectPass) => void;
  lightingDiagnostics: LightingDiagnostics | null;
}

const MODE_OPTIONS: Array<{ id: LightingMode; label: string }> = [
  { id: 'standard', label: 'Standard' },
  { id: 'hybrid', label: 'Hybrid RT' },
  { id: 'pathtraced', label: 'Path Traced' },
];

const QUALITY_OPTIONS: Array<{ id: QualityTier; label: string }> = [
  { id: 'performance', label: 'Performance' },
  { id: 'balanced', label: 'Balanced' },
  { id: 'ultra', label: 'Ultra' },
];

const TOD_OPTIONS: Array<{ id: TimeOfDay; label: string }> = [
  { id: 'overcast', label: 'Overcast' },
  { id: 'dawn', label: 'Dawn' },
  { id: 'dusk', label: 'Dusk' },
  { id: 'night', label: 'Night' },
];

const PASS_OPTIONS: Array<{ id: InspectPass; label: string }> = [
  { id: 'final', label: 'Final Lit' },
  { id: 'gi', label: 'Indirect GI' },
  { id: 'reflections', label: 'Reflections' },
  { id: 'volumetrics', label: 'Volumetrics' },
  { id: 'normals', label: 'Normals' },
  { id: 'path', label: 'Path Buffer' },
];

export const GameHUD: React.FC<GameHUDProps> = ({
  gameState,
  cameraPerspective,
  onTogglePerspective,
  onRestartGame,
  characterName,
  lightingMode,
  onChangeLightingMode,
  qualityTier,
  onChangeQualityTier,
  timeOfDay,
  onChangeTimeOfDay,
  inspectPass,
  onChangeInspectPass,
  lightingDiagnostics,
}) => {
  const [controlsCollapsed, setControlsCollapsed] = useState(false);
  const [lightingOpen, setLightingOpen] = useState(false);
  const [showHitMarker, setShowHitMarker] = useState(false);

  useEffect(() => {
    if (gameState.hitMarkerTicks <= 0) return;
    setShowHitMarker(true);
    const id = window.setTimeout(() => setShowHitMarker(false), 140);
    return () => window.clearTimeout(id);
  }, [gameState.hitMarkerTicks]);

  const gapPx = gameState.isAiming ? 4 : 8;

  return (
    <>
      {/* Center Crosshair Reticle */}
      {!gameState.isGameOver && !gameState.isVictory && (
        <div className="pointer-events-none fixed inset-0 flex items-center justify-center z-20">
          <div className="relative w-12 h-12 flex items-center justify-center">
            <div className="w-1 h-1 rounded-full bg-cyan-300" />
            <div
              className="absolute w-0.5 h-2.5 bg-white/90 rounded-full transition-all duration-100"
              style={{ transform: `translateY(-${gapPx + 5}px)` }}
            />
            <div
              className="absolute w-0.5 h-2.5 bg-white/90 rounded-full transition-all duration-100"
              style={{ transform: `translateY(${gapPx + 5}px)` }}
            />
            <div
              className="absolute h-0.5 w-2.5 bg-white/90 rounded-full transition-all duration-100"
              style={{ transform: `translateX(-${gapPx + 5}px)` }}
            />
            <div
              className="absolute h-0.5 w-2.5 bg-white/90 rounded-full transition-all duration-100"
              style={{ transform: `translateX(${gapPx + 5}px)` }}
            />

            {showHitMarker && (
              <svg className="absolute w-8 h-8 text-amber-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                <line x1="4" y1="4" x2="9" y2="9" />
                <line x1="20" y1="4" x2="15" y2="9" />
                <line x1="4" y1="20" x2="9" y2="15" />
                <line x1="20" y1="20" x2="15" y2="15" />
              </svg>
            )}
          </div>
        </div>
      )}

      {/* Cursor Lock & Ledge Climb Contextual Prompts */}
      <div className="pointer-events-none absolute top-20 left-1/2 -translate-x-1/2 z-30 flex flex-col items-center gap-2">
        {!gameState.isPointerLocked && !gameState.isGameOver && !gameState.isVictory && (
          <div className="bg-slate-900/95 border border-indigo-500/40 text-slate-100 px-4 py-1.5 rounded-xl shadow-lg text-xs font-medium flex items-center gap-2">
            <Lock className="w-3.5 h-3.5 text-cyan-400" />
            <span>Click viewport to lock cursor · ESC to unlock</span>
          </div>
        )}

        {gameState.nearLedge && !/Climb|Put Away|Pull Out/i.test(gameState.activeAnimation) && (
          <div className="bg-amber-950/95 border border-amber-400/50 text-amber-200 px-4 py-1.5 rounded-xl shadow-lg text-xs font-semibold flex items-center gap-2">
            <ArrowUpFromLine className="w-3.5 h-3.5 text-amber-400" />
            <span>Ledge reachable · Press W / Space / C to climb</span>
          </div>
        )}
      </div>

      {/* Top Stats & Camera Switch HUD */}
      <div className="absolute top-4 left-6 right-6 pointer-events-none flex flex-wrap justify-between items-center gap-3 z-30 max-w-7xl mx-auto">
        <div className="flex items-center gap-4 bg-slate-900/95 px-5 py-2.5 rounded-2xl border border-slate-700/60 shadow-xl pointer-events-auto">
          <div className="flex items-center gap-2">
            <Heart className="w-4 h-4 text-rose-500 fill-rose-500" />
            <div className="text-sm font-bold font-mono tabular-nums text-white">
              {gameState.health} <span className="text-xs font-normal text-slate-400">/ 100</span>
            </div>
          </div>
          <div className="h-4 w-[1px] bg-slate-700" />
          <div className="flex items-center gap-2">
            <Trophy className="w-4 h-4 text-amber-400" />
            <div className="text-sm font-bold font-mono tabular-nums text-white">
              {gameState.score} <span className="text-xs font-normal text-slate-400">Pts</span>
            </div>
          </div>
          <div className="h-4 w-[1px] bg-slate-700" />
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-cyan-400" />
            <div className="text-sm font-bold font-mono tabular-nums text-white">
              {gameState.gemsCollected}/{gameState.totalGems} <span className="text-xs font-normal text-slate-400">Gems</span>
            </div>
          </div>
          <div className="h-4 w-[1px] bg-slate-700" />
          <div className="flex items-center gap-2">
            <Crosshair className="w-4 h-4 text-rose-400" />
            <div className="text-sm font-bold font-mono tabular-nums text-white">
              {gameState.targetsDestroyed}/{gameState.totalTargets} <span className="text-xs font-normal text-slate-400">Drones</span>
            </div>
          </div>
          <div className="h-4 w-[1px] bg-slate-700" />
          <div className="flex items-center gap-2">
            <Zap className={`w-4 h-4 ${gameState.isReloading ? 'text-amber-400' : gameState.ammo <= 6 ? 'text-rose-400' : 'text-indigo-400'}`} />
            <div className="text-sm font-bold font-mono tabular-nums text-white">
              {gameState.isReloading ? (
                <span className="text-amber-300 text-xs uppercase tracking-wider">Reloading...</span>
              ) : (
                <>
                  {gameState.ammo} <span className="text-xs font-normal text-slate-400">/ {gameState.maxAmmo}</span>
                </>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2.5 pointer-events-auto relative">
          <div className="bg-slate-900/95 px-3.5 py-2.5 rounded-xl border border-slate-700/60 shadow-xl text-xs text-slate-300 font-medium hidden lg:block whitespace-nowrap shrink-0">
            {characterName} · <span className="text-cyan-400 font-mono">{gameState.activeAnimation}</span>
          </div>

          <button
            onClick={() => setLightingOpen((v) => !v)}
            className={`px-3.5 py-2.5 rounded-xl border shadow-xl text-xs font-semibold flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 ${
              lightingOpen
                ? 'bg-amber-500 text-slate-950 border-amber-400'
                : 'bg-slate-900/95 hover:bg-slate-800 text-slate-200 border-slate-700/60'
            }`}
            title="Lighting, Raytracing & Quality Settings"
          >
            <Sun className={`w-4 h-4 ${lightingOpen ? 'text-slate-950' : 'text-amber-400'}`} />
            <span>
              {lightingMode === 'pathtraced' ? 'Path Traced' : lightingMode === 'hybrid' ? 'Hybrid RT' : 'Standard'}
            </span>
          </button>

          <button
            onClick={onTogglePerspective}
            className="bg-indigo-600 hover:bg-indigo-500 px-4 py-2.5 rounded-xl border border-indigo-400/40 shadow-xl text-xs text-white font-semibold flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
            title="Switch Camera View (Key: V)"
          >
            {cameraPerspective === 'fps' ? <Eye className="w-4 h-4" /> : <User className="w-4 h-4" />}
            <span>{cameraPerspective === 'fps' ? 'First-Person (FPS)' : '3rd-Person (Fortnite)'}</span>
            <span className="px-1.5 py-0.5 rounded bg-indigo-900/70 font-mono text-[10px]">V</span>
          </button>

          <button
            onClick={onRestartGame}
            className="bg-slate-900/95 hover:bg-slate-800 px-3.5 py-2.5 rounded-xl border border-slate-700/60 shadow-xl text-xs text-slate-200 font-medium flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Reset</span>
          </button>

          {lightingOpen && (
            <div
              onMouseDown={(e) => e.stopPropagation()}
              className="absolute top-12 right-0 w-80 bg-slate-900 border border-slate-700/80 rounded-2xl p-4 shadow-2xl text-slate-200 z-40 space-y-3.5"
            >
              <div>
                <div className="text-xs font-semibold text-slate-300 mb-1.5">Lighting Mode</div>
                <div className="grid grid-cols-3 gap-1 bg-slate-950/70 p-1 rounded-xl border border-slate-800">
                  {MODE_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      onClick={() => onChangeLightingMode(opt.id)}
                      className={`px-2 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                        lightingMode === opt.id
                          ? 'bg-amber-500 text-slate-950 font-semibold'
                          : 'text-slate-300 hover:text-white hover:bg-slate-800/70'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <div className="text-xs font-semibold text-slate-300 mb-1.5">Quality Tier</div>
                <div className="grid grid-cols-3 gap-1 bg-slate-950/70 p-1 rounded-xl border border-slate-800">
                  {QUALITY_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      onClick={() => onChangeQualityTier(opt.id)}
                      className={`px-2 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                        qualityTier === opt.id
                          ? 'bg-cyan-500 text-slate-950 font-semibold'
                          : 'text-slate-300 hover:text-white hover:bg-slate-800/70'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <div className="text-xs font-semibold text-slate-300 mb-1.5">Time of Day</div>
                <div className="grid grid-cols-4 gap-1 bg-slate-950/70 p-1 rounded-xl border border-slate-800">
                  {TOD_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      onClick={() => onChangeTimeOfDay(opt.id)}
                      className={`px-2 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                        timeOfDay === opt.id
                          ? 'bg-indigo-600 text-white font-semibold'
                          : 'text-slate-300 hover:text-white hover:bg-slate-800/70'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <div className="text-xs font-semibold text-slate-300 mb-1.5">Shader Buffer View</div>
                <div className="grid grid-cols-3 gap-1">
                  {PASS_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      onClick={() => onChangeInspectPass(opt.id)}
                      className={`px-2 py-1.5 rounded-lg text-[11px] font-medium border transition-colors whitespace-nowrap shrink-0 ${
                        inspectPass === opt.id
                          ? 'bg-cyan-500/20 text-cyan-200 border-cyan-500/60'
                          : 'bg-slate-800/50 text-slate-400 border-slate-700/60 hover:text-white'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {lightingDiagnostics && (
                <div className="pt-2 border-t border-slate-800 text-[11px] text-slate-400 font-mono tabular-nums flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className={lightingDiagnostics.allShadersValid ? 'text-emerald-400' : 'text-rose-400'}>
                    GLSL {lightingDiagnostics.shadersCompiled}/{lightingDiagnostics.shadersTotal}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>{Math.round(lightingDiagnostics.renderScale * 100)}% scale</span>
                  <span aria-hidden="true">·</span>
                  <span>{lightingDiagnostics.frameMs.toFixed(1)} ms</span>
                  {lightingDiagnostics.activeMode === 'pathtraced' && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="text-amber-300">
                        {lightingDiagnostics.pathSamples}/{lightingDiagnostics.maxPathSamples} spp
                      </span>
                    </>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Game Over / Victory Modal */}
      {(gameState.isGameOver || gameState.isVictory) && (
        <div className="absolute inset-0 bg-slate-950/85 flex items-center justify-center z-50 p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-3xl p-8 max-w-md w-full text-center shadow-2xl">
            <div
              className={`w-16 h-16 rounded-2xl mx-auto flex items-center justify-center mb-6 shadow-xl ${
                gameState.isVictory ? 'bg-emerald-500/20 text-emerald-400' : 'bg-rose-500/20 text-rose-400'
              }`}
            >
              {gameState.isVictory ? <Trophy className="w-8 h-8" /> : <Heart className="w-8 h-8" />}
            </div>

            <h2 className="text-2xl font-extrabold text-white mb-2">
              {gameState.isVictory ? 'Arena Cleared!' : 'Game Over'}
            </h2>
            <p className="text-slate-400 text-sm mb-6">
              {gameState.isVictory
                ? `All gems collected and drones cleared! Final score: ${gameState.score} points.`
                : `You ran out of health. Score achieved: ${gameState.score} points.`}
            </p>

            <button
              onClick={onRestartGame}
              className="w-full py-3.5 bg-indigo-600 hover:bg-indigo-500 text-white font-semibold rounded-xl shadow-lg shadow-indigo-600/30 flex items-center justify-center gap-2 transition-colors"
            >
              <RotateCcw className="w-4 h-4" />
              <span>Play Again</span>
            </button>
          </div>
        </div>
      )}

      {/* Collapsible Bottom Dock Controls Guide */}
      <div className="absolute bottom-4 left-1/2 -translate-x-1/2 z-30 max-w-5xl w-full px-4 pointer-events-none">
        <div className="bg-slate-900/95 border border-slate-800 rounded-2xl shadow-2xl pointer-events-auto overflow-hidden">
          <div className="flex items-center justify-between px-4 py-2 bg-slate-800/80 border-b border-slate-700/60">
            <span className="text-xs font-semibold text-slate-300 tracking-wide">
              {gameState.isPointerLocked ? 'Cursor Locked · Pan mouse to aim' : 'Click viewport to lock cursor · Run at ledges to climb'}
            </span>
            <button
              onClick={() => setControlsCollapsed(!controlsCollapsed)}
              className="flex items-center gap-1 text-xs text-indigo-400 hover:text-indigo-300 font-medium"
            >
              <span>{controlsCollapsed ? 'Show Controls' : 'Hide Controls'}</span>
              {controlsCollapsed ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </button>
          </div>

          {!controlsCollapsed && (
            <div className="p-3 flex flex-wrap items-center justify-center gap-2 text-xs text-slate-300">
              <div className="bg-slate-800/60 px-2.5 py-2 rounded-xl border border-slate-700/40 flex items-center gap-1.5 whitespace-nowrap">
                <span className="px-1.5 py-0.5 bg-slate-700 rounded font-mono text-[10px]">WASD</span>
                <span>Move</span>
              </div>

              <div className="bg-slate-800/60 px-2.5 py-2 rounded-xl border border-slate-700/40 flex items-center gap-1.5 whitespace-nowrap">
                <span className="px-1.5 py-0.5 bg-slate-700 rounded font-mono text-[10px]">SPACE</span>
                <span>Jump</span>
              </div>

              <div className="bg-slate-800/60 px-2.5 py-2 rounded-xl border border-slate-700/40 flex items-center gap-1.5 whitespace-nowrap">
                <span className="px-1.5 py-0.5 bg-slate-700 rounded font-mono text-[10px]">W / C</span>
                <span>Climb</span>
              </div>

              <div className="bg-slate-800/60 px-2.5 py-2 rounded-xl border border-slate-700/40 flex items-center gap-1.5 whitespace-nowrap">
                <span className="px-1.5 py-0.5 bg-slate-700 rounded font-mono text-[10px]">Click/F</span>
                <span>Auto Fire</span>
              </div>

              <div className="bg-slate-800/60 px-2.5 py-2 rounded-xl border border-slate-700/40 flex items-center gap-1.5 whitespace-nowrap">
                <span className="px-1.5 py-0.5 bg-slate-700 rounded font-mono text-[10px]">R</span>
                <span>Reload</span>
              </div>

              <div className="bg-slate-800/60 px-2.5 py-2 rounded-xl border border-slate-700/40 flex items-center gap-1.5 whitespace-nowrap">
                <span className="px-1.5 py-0.5 bg-slate-700 rounded font-mono text-[10px]">Shift/Ctrl</span>
                <span>Aim/Crouch</span>
              </div>

              <div className="bg-slate-800/60 px-2.5 py-2 rounded-xl border border-slate-700/40 flex items-center gap-1.5 whitespace-nowrap">
                <span className="px-1.5 py-0.5 bg-slate-700 rounded font-mono text-[10px]">V</span>
                <span>FPS/TPS</span>
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  );
};
