import React, { lazy, Suspense, useEffect, useState } from 'react';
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
} from './types';
import { Navbar } from './components/Navbar';
import { GuideModal } from './components/GuideModal';
import { ModelInspector } from './components/ModelInspector';
import { GameHUD } from './components/GameHUD';
import { lightingPresets, createProceduralRobotModel, createSciFiFighterModel } from './utils/proceduralModels';
import { soundManager } from './utils/audio';

const ThreeCanvas = lazy(() =>
  import('./components/ThreeCanvas').then((module) => ({ default: module.ThreeCanvas }))
);

class CanvasLoadBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean }
> {
  state = { hasError: false };

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(error: Error) {
    console.error('Failed to render the 3D view:', error);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="absolute inset-0 grid place-items-center bg-slate-950 p-6 text-center text-slate-200">
          <p>The 3D view failed to load. Check the browser console and refresh the page.</p>
        </div>
      );
    }
    return this.props.children;
  }
}

const INITIAL_GAME_STATE: GameState = {
  score: 0,
  health: 100,
  level: 1,
  isGameOver: false,
  isVictory: false,
  gemsCollected: 0,
  totalGems: 8,
  targetsDestroyed: 0,
  totalTargets: 6,
  activeAnimation: 'Idle',
  isAiming: false,
  isPointerLocked: false,
  nearLedge: false,
  hitMarkerTicks: 0,
  ammo: 30,
  maxAmmo: 30,
  isReloading: false,
};

export default function App() {
  const [mode, setMode] = useState<AppMode>('game');
  const [cameraPerspective, setCameraPerspective] = useState<CameraPerspective>('fps');
  const [soundEnabled, setSoundEnabled] = useState<boolean>(true);

  const [availableModels, setAvailableModels] = useState<ModelAsset[]>(() => [
    createProceduralRobotModel(),
    createSciFiFighterModel(),
  ]);
  const [currentModel, setCurrentModel] = useState<ModelAsset>(() => availableModels[0]);
  const [initialLoadingProgress, setInitialLoadingProgress] = useState<number | null>(0);

  // Animation states (Studio mode)
  const [currentAnimationIndex, setCurrentAnimationIndex] = useState<number>(0);
  const [isPlayingAnimation, setIsPlayingAnimation] = useState<boolean>(true);

  // Material tuning states
  const [overrideMaterial, setOverrideMaterial] = useState<boolean>(false);
  const [materialColor, setMaterialColor] = useState<string>('#4f46e5');
  const [roughness, setRoughness] = useState<number>(0.25);
  const [metalness, setMetalness] = useState<number>(0.75);
  const [wireframe, setWireframe] = useState<boolean>(false);

  // Lighting preset & GLSL pipeline settings
  const [currentLighting, setCurrentLighting] = useState<LightingPreset>(lightingPresets[0]);
  const [lightingMode, setLightingMode] = useState<LightingMode>('hybrid');
  const [qualityTier, setQualityTier] = useState<QualityTier>('balanced');
  const [timeOfDay, setTimeOfDay] = useState<TimeOfDay>('overcast');
  const [inspectPass, setInspectPass] = useState<InspectPass>('final');
  const [lightingDiagnostics, setLightingDiagnostics] = useState<LightingDiagnostics | null>(null);

  // Game state
  const [gameResetNonce, setGameResetNonce] = useState<number>(0);
  const [gameState, setGameState] = useState<GameState>(INITIAL_GAME_STATE);

  // Auto-load Running.fbx + Idle/Climbing/Jump/Strafe Right clips synced from github.com/richardashtontuff/CS2Game
  useEffect(() => {
    let cancelled = false;
    void import('./utils/modelLoader').then(({ loadChunkedFbxFromUrls }) => {
      if (cancelled) return;
      return loadChunkedFbxFromUrls(
      ['/models/Running_part0.bin', '/models/Running_part1.bin', '/models/Running_part2.bin'],
      'Running.fbx',
      {
        id: 'cs2game_running_fbx',
        sourceLabel: 'github.com/richardashtontuff/CS2Game',
        fileSize: '39.0 MB',
        baseClipName: 'Running',
        extraClips: [
          { url: '/models/animations/idle.json', name: 'Idle' },
          { url: '/models/animations/rifle_idle.json', name: 'Rifle Idle' },
          { url: '/models/animations/rifle_aiming_idle.json', name: 'Rifle Aiming Idle' },
          { url: '/models/animations/idle_crouching_aiming.json', name: 'Idle Crouching Aiming' },
          { url: '/models/animations/run_forward.json', name: 'Run Forward' },
          { url: '/models/animations/run_backward.json', name: 'Run Backward' },
          { url: '/models/animations/crouched_run.json', name: 'Crouched Run' },
          { url: '/models/animations/strafe_left.json', name: 'Strafe Left' },
          { url: '/models/animations/strafe_right.json', name: 'Strafe Right' },
          { url: '/models/animations/strafe_run_left.json', name: 'Crouch Strafe Run Left' },
          { url: '/models/animations/strafe_run_right.json', name: 'Crouched Strafe Run Right' },
          { url: '/models/animations/gunplay.json', name: 'Gunplay' },
          { url: '/models/animations/reloading.json', name: 'Reloading' },
          { url: '/models/animations/reload_idle.json', name: 'Reload Idle' },
          { url: '/models/animations/jump.json', name: 'Jump' },
          { url: '/models/animations/climbing.json', name: 'Climbing' },
          { url: '/models/animations/rifle_put_away.json', name: 'Rifle Put Away' },
          { url: '/models/animations/rifle_pull_out.json', name: 'Rifle Pull Out' },
        ],
        onProgress: (pct) => {
          if (!cancelled) setInitialLoadingProgress(pct);
        },
      }
    )
      .then((asset) => {
        if (cancelled) return;
        setAvailableModels((prev) => [asset, ...prev.filter((m) => m.id !== asset.id)]);
        setCurrentModel(asset);
        setCurrentAnimationIndex(0);
        setIsPlayingAnimation(true);
        setInitialLoadingProgress(null);
      })
      .catch((err) => {
        console.warn('Optional repo FBX unavailable; using built-in CyberMech V1 avatar:', err);
        if (!cancelled) setInitialLoadingProgress(null);
      });
    }).catch((err) => {
      console.error('Failed to load model-loader module:', err);
      if (!cancelled) setInitialLoadingProgress(null);
    });

    return () => {
      cancelled = true;
    };
  }, []);

  const handleToggleSound = () => {
    const newState = soundManager.toggleSound();
    setSoundEnabled(newState);
  };

  const handleTogglePerspective = () => {
    setCameraPerspective((prev) => (prev === 'fps' ? 'tps' : 'fps'));
  };

  const handleTriggerUpload = () => {
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    if (fileInput) {
      fileInput.click();
    }
  };

  const handleModelLoaded = (newModel: ModelAsset) => {
    setAvailableModels((prev) => [newModel, ...prev]);
    setCurrentModel(newModel);
    setCurrentAnimationIndex(0);
    setIsPlayingAnimation(true);
    setOverrideMaterial(false);
  };

  const handleRestartGame = () => {
    setGameState(INITIAL_GAME_STATE);
    setGameResetNonce((n) => n + 1);
  };

  return (
    <div className="flex flex-col h-screen w-screen overflow-hidden bg-slate-950 font-sans select-none">
      {/* Top Navbar */}
      <Navbar
        currentMode={mode}
        setMode={setMode}
        soundEnabled={soundEnabled}
        onToggleSound={handleToggleSound}
        onTriggerUpload={handleTriggerUpload}
      />

      {/* Main Content Area */}
      <div className="flex-1 relative flex overflow-hidden">
        {mode === 'guide' ? (
          <div className="flex-1 overflow-y-auto bg-slate-950 p-6">
            <GuideModal
              onClose={() => setMode('game')}
              onJumpToStudio={() => {
                setMode('studio');
                handleTriggerUpload();
              }}
            />
          </div>
        ) : (
          <>
            {/* Load the renderer as a separate chunk so app/UI startup is not blocked by the 3D engine. */}
            <CanvasLoadBoundary>
              <Suspense fallback={<div className="absolute inset-0 grid place-items-center bg-slate-950 text-slate-300">Preparing 3D scene…</div>}>
                <ThreeCanvas
              mode={mode}
              cameraPerspective={cameraPerspective}
              onTogglePerspective={handleTogglePerspective}
              currentModel={currentModel}
              onModelLoaded={handleModelLoaded}
              currentAnimationIndex={currentAnimationIndex}
              isPlayingAnimation={isPlayingAnimation}
              currentLighting={currentLighting}
              lightingMode={lightingMode}
              qualityTier={qualityTier}
              timeOfDay={timeOfDay}
              inspectPass={inspectPass}
              onUpdateDiagnostics={setLightingDiagnostics}
              overrideMaterial={overrideMaterial}
              materialColor={materialColor}
              roughness={roughness}
              metalness={metalness}
              wireframe={wireframe}
              onUpdateGameState={setGameState}
              gameState={gameState}
              gameResetNonce={gameResetNonce}
              initialLoadingProgress={initialLoadingProgress}
                />
              </Suspense>
            </CanvasLoadBoundary>

            {/* Studio Mode Inspector Sidebar */}
            {mode === 'studio' && (
              <ModelInspector
                currentModel={currentModel}
                availableModels={availableModels}
                onSelectModel={(m) => {
                  setCurrentModel(m);
                  setCurrentAnimationIndex(0);
                  setOverrideMaterial(false);
                }}
                currentAnimationIndex={currentAnimationIndex}
                onSelectAnimation={setCurrentAnimationIndex}
                isPlayingAnimation={isPlayingAnimation}
                onToggleAnimationPlay={() => setIsPlayingAnimation(!isPlayingAnimation)}
                lightingPresets={lightingPresets}
                currentLighting={currentLighting}
                onSelectLighting={setCurrentLighting}
                lightingMode={lightingMode}
                onChangeLightingMode={setLightingMode}
                qualityTier={qualityTier}
                onChangeQualityTier={setQualityTier}
                inspectPass={inspectPass}
                onChangeInspectPass={setInspectPass}
                lightingDiagnostics={lightingDiagnostics}
                overrideMaterial={overrideMaterial}
                onToggleOverrideMaterial={() => setOverrideMaterial(!overrideMaterial)}
                materialColor={materialColor}
                onChangeColor={setMaterialColor}
                roughness={roughness}
                onChangeRoughness={setRoughness}
                metalness={metalness}
                onChangeMetalness={setMetalness}
                wireframe={wireframe}
                onToggleWireframe={() => setWireframe(!wireframe)}
              />
            )}

            {/* Game Arena HUD */}
            {mode === 'game' && (
              <GameHUD
                gameState={gameState}
                cameraPerspective={cameraPerspective}
                onTogglePerspective={handleTogglePerspective}
                onRestartGame={handleRestartGame}
                characterName={currentModel.name}
                lightingMode={lightingMode}
                onChangeLightingMode={setLightingMode}
                qualityTier={qualityTier}
                onChangeQualityTier={setQualityTier}
                timeOfDay={timeOfDay}
                onChangeTimeOfDay={setTimeOfDay}
                inspectPass={inspectPass}
                onChangeInspectPass={setInspectPass}
                lightingDiagnostics={lightingDiagnostics}
              />
            )}
          </>
        )}
      </div>
    </div>
  );
}
