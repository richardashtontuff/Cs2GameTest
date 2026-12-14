import React from 'react';
import { Code, CheckCircle2, Cpu, Terminal, Zap, ArrowRight, FileText, GitBranch } from 'lucide-react';

interface GuideModalProps {
  onClose: () => void;
  onJumpToStudio: () => void;
}

export const GuideModal: React.FC<GuideModalProps> = ({ onClose, onJumpToStudio }) => {
  return (
    <div className="max-w-5xl mx-auto px-4 py-8 text-slate-100">
      {/* Pinned Repository Banner */}
      <div className="bg-gradient-to-r from-indigo-950/80 via-slate-900 to-cyan-950/80 border border-indigo-500/30 rounded-2xl p-8 mb-8 shadow-2xl relative overflow-hidden">
        <div className="relative z-10">
          <div className="flex items-center gap-2 text-indigo-400 text-xs font-semibold uppercase tracking-wider mb-3">
            <GitBranch className="w-4 h-4 text-cyan-400" />
            <span>Pinned GitHub Repository · README.md</span>
          </div>
          <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight mb-3 text-white">
            CS2Game FBX Rig & Animation Integration
          </h1>
          <p className="text-slate-300 text-base max-w-3xl leading-relaxed mb-4">
            Pinned Source:{' '}
            <a
              href="https://github.com/richardashtontuff/CS2Game/tree/main"
              target="_blank"
              rel="noreferrer"
              className="text-cyan-300 underline hover:text-cyan-200 font-mono text-sm"
            >
              https://github.com/richardashtontuff/CS2Game/tree/main
            </a>
          </p>
          <p className="text-slate-300 text-sm max-w-3xl leading-relaxed mb-6">
            All Mixamo FBX animations from <code className="text-cyan-300 bg-slate-800 px-1.5 py-0.5 rounded">CS2Game</code> (<code className="text-cyan-300 bg-slate-800 px-1.5 py-0.5 rounded">Idle</code>, <code className="text-cyan-300 bg-slate-800 px-1.5 py-0.5 rounded">Rifle Idle</code>, <code className="text-cyan-300 bg-slate-800 px-1.5 py-0.5 rounded">Rifle Aiming Idle</code>, <code className="text-cyan-300 bg-slate-800 px-1.5 py-0.5 rounded">Idle Crouching Aiming</code>, <code className="text-cyan-300 bg-slate-800 px-1.5 py-0.5 rounded">Run Forward</code>, <code className="text-cyan-300 bg-slate-800 px-1.5 py-0.5 rounded">Run Backward</code>, <code className="text-cyan-300 bg-slate-800 px-1.5 py-0.5 rounded">Crouched Run</code>, <code className="text-cyan-300 bg-slate-800 px-1.5 py-0.5 rounded">StrafeLeft</code>, <code className="text-cyan-300 bg-slate-800 px-1.5 py-0.5 rounded">StrafeRight</code>, <code className="text-cyan-300 bg-slate-800 px-1.5 py-0.5 rounded">Crouch Strafe Run Left</code>, <code className="text-cyan-300 bg-slate-800 px-1.5 py-0.5 rounded">Crouched Strafe Run Right</code>, <code className="text-cyan-300 bg-slate-800 px-1.5 py-0.5 rounded">Gunplay</code>, <code className="text-cyan-300 bg-slate-800 px-1.5 py-0.5 rounded">Reloading</code>, <code className="text-cyan-300 bg-slate-800 px-1.5 py-0.5 rounded">ReloadIdle</code>, <code className="text-cyan-300 bg-slate-800 px-1.5 py-0.5 rounded">Jump</code>, <code className="text-cyan-300 bg-slate-800 px-1.5 py-0.5 rounded">Climbing</code>, <code className="text-cyan-300 bg-slate-800 px-1.5 py-0.5 rounded">Rifle Put Away</code>, <code className="text-cyan-300 bg-slate-800 px-1.5 py-0.5 rounded">Rifle Pull Out</code>, and base <code className="text-cyan-300 bg-slate-800 px-1.5 py-0.5 rounded">Running</code>) are synced into the 33-bone character rig and drive the switchable FPS and Fortnite-style Third-Person arena.
          </p>
          <div className="flex flex-wrap gap-4">
            <button
              onClick={onJumpToStudio}
              className="flex items-center gap-2 px-6 py-3 bg-indigo-600 hover:bg-indigo-500 text-white font-semibold rounded-xl shadow-lg shadow-indigo-600/30 transition-colors"
            >
              <span>Upload Extra FBX / GLB</span>
              <ArrowRight className="w-4 h-4" />
            </button>
            <button
              onClick={onClose}
              className="px-6 py-3 bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold rounded-xl border border-slate-700 transition-colors"
            >
              Back to Viewport
            </button>
          </div>
        </div>
      </div>

      {/* Synced Assets Table */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-8">
        {[
          { title: 'Idle.fbx', detail: '1.97s handgun idle stance', tag: 'Handgun Idle' },
          { title: 'Rifle Idle.fbx', detail: '10.63s low-ready rifle idle stance', tag: 'Rifle Stationary' },
          { title: 'Rifle Aiming Idle.fbx', detail: '3.10s standing ADS aim stance', tag: 'Aim (Shift / RMB)' },
          { title: 'Idle Crouching Aiming.fbx', detail: '2.10s crouched aim stance', tag: 'Crouch (Ctrl)' },
          { title: 'Run Forward.fbx', detail: '0.50s armed rifle forward run', tag: 'W Move' },
          { title: 'Run Backward.fbx', detail: '0.50s tactical backward run', tag: 'S Retreat' },
          { title: 'Crouched Run.fbx', detail: '0.77s ADS/crouch forward run', tag: 'Aim / Ctrl + W' },
          { title: 'StrafeLeft.fbx', detail: '0.53s fast sprint-strafe left', tag: 'A Strafe' },
          { title: 'StrafeRight.fbx', detail: '0.67s fast sprint-strafe right', tag: 'D Strafe' },
          { title: 'Crouch Strafe Run Left.fbx', detail: '0.50s tactical crouch strafe left', tag: 'Aim / Ctrl + A' },
          { title: 'Crouched Strafe Run Right.fbx', detail: '0.60s tactical crouch strafe right', tag: 'Aim / Ctrl + D' },
          { title: 'Gunplay.fbx', detail: '0.20s muzzle recoil burst', tag: 'Click / F Fire' },
          { title: 'AK47.fbx', detail: 'Textured AK-47 rifle in FPS & TPS', tag: 'Equipped Weapon' },
          { title: 'Reloading.fbx', detail: '3.67s moving reload cycle', tag: 'R while moving' },
          { title: 'ReloadIdle.fbx', detail: '3.30s stationary reload cycle', tag: 'R while idle' },
          { title: 'Jump.fbx', detail: 'Aligned 0.90s takeoff-to-land arc', tag: 'Spacebar Jump' },
          { title: 'Climbing.fbx', detail: 'Wall climb + ledge hang & swing over', tag: 'W / Space / C at ledge' },
          { title: 'Rifle Put Away.fbx', detail: '2.30s back holster unequip transition', tag: 'Climb Start' },
          { title: 'Rifle Pull Out.fbx', detail: '2.03s draw rifle back to hands', tag: 'Climb Finish' },
        ].map((item) => (
          <div key={item.title} className="bg-slate-900 border border-slate-800 rounded-2xl p-5 flex flex-col justify-between">
            <div>
              <h3 className="text-sm font-bold text-white mb-1 font-mono">{item.title}</h3>
              <p className="text-slate-400 text-xs leading-relaxed">{item.detail}</p>
            </div>
            <div className="mt-4 pt-3 border-t border-slate-800 text-xs text-cyan-400 font-medium">
              {item.tag}
            </div>
          </div>
        ))}
      </div>

      {/* Pipeline Overview */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6 mb-8">
        <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-6 flex flex-col justify-between">
          <div>
            <div className="w-10 h-10 rounded-xl bg-indigo-500/20 text-indigo-400 flex items-center justify-center mb-4 font-bold text-lg">
              01
            </div>
            <h3 className="text-lg font-bold text-white mb-2">Pinned Repo Sync</h3>
            <p className="text-slate-400 text-sm leading-relaxed">
              The repository URL is pinned in <code className="text-indigo-300 font-mono text-xs">README.md</code> so any new FBX animations you push to <code className="text-indigo-300 font-mono text-xs">CS2Game</code> can be pulled and merged into the character rig.
            </p>
          </div>
          <div className="mt-6 pt-4 border-t border-slate-800/80 flex items-center gap-2 text-xs text-indigo-400 font-medium">
            <FileText className="w-4 h-4" />
            <span>Tracked in README.md</span>
          </div>
        </div>

        <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-6 flex flex-col justify-between">
          <div>
            <div className="w-10 h-10 rounded-xl bg-cyan-500/20 text-cyan-400 flex items-center justify-center mb-4 font-bold text-lg">
              02
            </div>
            <h3 className="text-lg font-bold text-white mb-2">Shared Skeleton Clips</h3>
            <p className="text-slate-400 text-sm leading-relaxed">
              Since every Mixamo FBX shares the same 33 <code className="text-cyan-300 font-mono text-xs">mixamorig</code> bone hierarchy, extra animations are extracted as lightweight JSON clips (~200 KB each) and crossfaded via <code className="text-cyan-300 font-mono text-xs">THREE.AnimationMixer</code>.
            </p>
          </div>
          <div className="mt-6 pt-4 border-t border-slate-800/80 flex items-center gap-2 text-xs text-cyan-400 font-medium">
            <Cpu className="w-4 h-4" />
            <span>Instant Crossfade Blending</span>
          </div>
        </div>

        <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-6 flex flex-col justify-between">
          <div>
            <div className="w-10 h-10 rounded-xl bg-emerald-500/20 text-emerald-400 flex items-center justify-center mb-4 font-bold text-lg">
              03
            </div>
            <h3 className="text-lg font-bold text-white mb-2">FPS & Fortnite TPS</h3>
            <p className="text-slate-400 text-sm leading-relaxed">
              Press <code className="text-emerald-300 font-mono text-xs">V</code> anytime to switch between First-Person viewmodel shooting and Fortnite-style over-the-shoulder Third-Person view with ADS zoom.
            </p>
          </div>
          <div className="mt-6 pt-4 border-t border-slate-800/80 flex items-center gap-2 text-xs text-emerald-400 font-medium">
            <CheckCircle2 className="w-4 h-4" />
            <span>Live Perspective Switch</span>
          </div>
        </div>
      </div>

      {/* Code Snippet */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 shadow-2xl">
        <div className="flex items-center justify-between mb-4 pb-3 border-b border-slate-800">
          <div className="flex items-center gap-2 text-white font-semibold">
            <Code className="w-5 h-5 text-indigo-400" />
            <span>Crossfading Repo FBX Clips in Three.js</span>
          </div>
          <span className="text-xs text-slate-400 font-mono">TypeScript</span>
        </div>
        <pre className="bg-slate-950 p-4 rounded-xl text-xs sm:text-sm font-mono text-slate-300 overflow-x-auto leading-relaxed border border-slate-800/60">
{`// Crossfade between Running, Strafe Right, Jump, and Climbing clips
const nextAction = mixer.clipAction(clipsByName[stateName]);
nextAction.reset().setEffectiveTimeScale(timeScale).play();
prevAction.crossFadeTo(nextAction, 0.18, false);`}
        </pre>
      </div>
    </div>
  );
};
