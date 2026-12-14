import React from 'react';
import { AppMode } from '../types';
import { Box, Gamepad2, BookOpen, Volume2, VolumeX, Upload } from 'lucide-react';

interface NavbarProps {
  currentMode: AppMode;
  setMode: (mode: AppMode) => void;
  soundEnabled: boolean;
  onToggleSound: () => void;
  onTriggerUpload: () => void;
}

export const Navbar: React.FC<NavbarProps> = ({
  currentMode,
  setMode,
  soundEnabled,
  onToggleSound,
  onTriggerUpload,
}) => {
  return (
    <header className="flex items-center justify-between gap-8 px-6 py-3.5 bg-slate-900 border-b border-slate-800 text-white sticky top-0 z-50">
      {/* Zone 1: Brand wordmark */}
      <div className="flex items-center gap-3 shrink-0">
        <div className="w-9 h-9 rounded-xl bg-gradient-to-tr from-indigo-600 to-cyan-500 flex items-center justify-center shadow-lg shadow-indigo-500/20">
          <Box className="w-5 h-5 text-white" />
        </div>
        <span className="text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0">
          PolyVerse 3D
        </span>
      </div>

      {/* Zone 2: Navigation Links */}
      <nav className="flex items-center gap-2 bg-slate-800/80 p-1 rounded-xl border border-slate-700/60">
        <button
          onClick={() => setMode('studio')}
          className={`flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
            currentMode === 'studio'
              ? 'bg-indigo-600 text-white shadow-sm'
              : 'text-slate-400 hover:text-white hover:bg-slate-700/50'
          }`}
        >
          <Box className="w-4 h-4" />
          <span>3D Studio</span>
        </button>

        <button
          onClick={() => setMode('game')}
          className={`flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
            currentMode === 'game'
              ? 'bg-indigo-600 text-white shadow-sm'
              : 'text-slate-400 hover:text-white hover:bg-slate-700/50'
          }`}
        >
          <Gamepad2 className="w-4 h-4" />
          <span>Game Arena</span>
        </button>

        <button
          onClick={() => setMode('guide')}
          className={`flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
            currentMode === 'guide'
              ? 'bg-indigo-600 text-white shadow-sm'
              : 'text-slate-400 hover:text-white hover:bg-slate-700/50'
          }`}
        >
          <BookOpen className="w-4 h-4" />
          <span>FBX Guide</span>
        </button>
      </nav>

      {/* Zone 3: Primary Action & Audio */}
      <div className="flex items-center gap-3 shrink-0">
        <button
          onClick={onToggleSound}
          aria-label={soundEnabled ? 'Mute Audio' : 'Unmute Audio'}
          className="p-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white transition-colors border border-slate-700/60"
        >
          {soundEnabled ? <Volume2 className="w-4 h-4 text-cyan-400" /> : <VolumeX className="w-4 h-4 text-slate-500" />}
        </button>

        <button
          onClick={onTriggerUpload}
          className="flex items-center gap-2 px-4 py-2.5 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold rounded-xl shadow-lg shadow-indigo-600/20 transition-colors whitespace-nowrap shrink-0"
        >
          <Upload className="w-4 h-4" />
          <span>Upload FBX / GLB</span>
        </button>
      </div>
    </header>
  );
};
