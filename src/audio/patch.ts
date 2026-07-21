export type Wave = 'sawtooth' | 'square' | 'triangle' | 'sine' | 'pulse';
export type FilterKind = 'lowpass' | 'highpass' | 'bandpass';
export type LfoDest = 'off' | 'pitch' | 'cutoff' | 'amp';

export interface Patch {
  osc1Wave: Wave;
  osc2Wave: Wave;
  osc2Detune: number; // cents, -50..50
  oscMix: number; // 0 = osc1 only, 1 = osc2 only
  subLevel: number; // 0..1

  filterKind: FilterKind;
  cutoff: number; // Hz
  resonance: number; // Q, 0.1..20
  filterEnvAmount: number; // 0..1 -> up to 5 octaves
  keytrack: number; // 0..1

  ampAttack: number;
  ampDecay: number;
  ampSustain: number;
  ampRelease: number;

  filterAttack: number;
  filterDecay: number;
  filterSustain: number;
  filterRelease: number;

  lfoRate: number; // Hz
  lfoDepth: number; // 0..1
  lfoDest: LfoDest;

  drive: number; // 0..1
  delayTime: number; // seconds
  delayFeedback: number; // 0..0.95
  delayMix: number; // 0..1
  delaySync: boolean;
  reverbSize: number; // 0..1
  reverbMix: number; // 0..1
  width: number; // 0..2

  masterGain: number; // 0..1
  glide: boolean;
  glideTime: number; // seconds
  octave: number; // -2..2
}

export const DEFAULT_PATCH: Patch = {
  osc1Wave: 'sawtooth',
  osc2Wave: 'square',
  osc2Detune: 7,
  oscMix: 0.35,
  subLevel: 0.25,

  filterKind: 'lowpass',
  cutoff: 2200,
  resonance: 4,
  filterEnvAmount: 0.45,
  keytrack: 0.3,

  ampAttack: 0.01,
  ampDecay: 0.18,
  ampSustain: 0.7,
  ampRelease: 0.25,

  filterAttack: 0.005,
  filterDecay: 0.25,
  filterSustain: 0.4,
  filterRelease: 0.3,

  lfoRate: 5,
  lfoDepth: 0,
  lfoDest: 'off',

  drive: 0.15,
  delayTime: 0.25,
  delayFeedback: 0.3,
  delayMix: 0.15,
  delaySync: true,
  reverbSize: 0.4,
  reverbMix: 0.18,
  width: 1,

  masterGain: 0.75,
  glide: false,
  glideTime: 0.06,
  octave: 0,
};

export const PRESETS: Record<string, Partial<Patch>> = {
  BASS: {
    osc1Wave: 'sawtooth', osc2Wave: 'square', osc2Detune: 3, oscMix: 0.3, subLevel: 0.8,
    filterKind: 'lowpass', cutoff: 480, resonance: 6, filterEnvAmount: 0.5, keytrack: 0.2,
    ampAttack: 0.005, ampDecay: 0.2, ampSustain: 0.6, ampRelease: 0.12,
    filterAttack: 0.002, filterDecay: 0.18, filterSustain: 0.2, filterRelease: 0.15,
    lfoDepth: 0, lfoDest: 'off',
    drive: 0.35, delayMix: 0.05, reverbMix: 0.05, width: 0.6, octave: -1, glide: false,
  },
  LEAD: {
    osc1Wave: 'sawtooth', osc2Wave: 'sawtooth', osc2Detune: 12, oscMix: 0.5, subLevel: 0.15,
    filterKind: 'lowpass', cutoff: 3200, resonance: 3, filterEnvAmount: 0.35, keytrack: 0.5,
    ampAttack: 0.02, ampDecay: 0.15, ampSustain: 0.8, ampRelease: 0.3,
    filterAttack: 0.01, filterDecay: 0.3, filterSustain: 0.5, filterRelease: 0.3,
    lfoRate: 5.5, lfoDepth: 0.12, lfoDest: 'pitch',
    drive: 0.25, delayMix: 0.25, delayFeedback: 0.35, reverbMix: 0.2, width: 1.2, octave: 0, glide: false,
  },
  PAD: {
    osc1Wave: 'triangle', osc2Wave: 'sawtooth', osc2Detune: 9, oscMix: 0.45, subLevel: 0.3,
    filterKind: 'lowpass', cutoff: 1400, resonance: 1.5, filterEnvAmount: 0.3, keytrack: 0.4,
    ampAttack: 0.6, ampDecay: 0.8, ampSustain: 0.85, ampRelease: 1.6,
    filterAttack: 0.9, filterDecay: 1.2, filterSustain: 0.6, filterRelease: 1.4,
    lfoRate: 0.35, lfoDepth: 0.3, lfoDest: 'cutoff',
    drive: 0.05, delayMix: 0.2, delayFeedback: 0.4, reverbSize: 0.85, reverbMix: 0.5, width: 1.6, octave: 0, glide: false,
  },
  PLUCK: {
    osc1Wave: 'square', osc2Wave: 'triangle', osc2Detune: 5, oscMix: 0.3, subLevel: 0.2,
    filterKind: 'lowpass', cutoff: 2600, resonance: 7, filterEnvAmount: 0.7, keytrack: 0.6,
    ampAttack: 0.002, ampDecay: 0.16, ampSustain: 0.05, ampRelease: 0.14,
    filterAttack: 0.001, filterDecay: 0.12, filterSustain: 0.05, filterRelease: 0.12,
    lfoDepth: 0, lfoDest: 'off',
    drive: 0.2, delayMix: 0.28, delayFeedback: 0.32, reverbMix: 0.22, width: 1.3, octave: 0, glide: false,
  },
  ACID: {
    osc1Wave: 'sawtooth', osc2Wave: 'pulse', osc2Detune: 0, oscMix: 0.2, subLevel: 0.1,
    filterKind: 'lowpass', cutoff: 320, resonance: 18, filterEnvAmount: 0.9, keytrack: 0.35,
    ampAttack: 0.002, ampDecay: 0.25, ampSustain: 0.5, ampRelease: 0.1,
    filterAttack: 0.002, filterDecay: 0.22, filterSustain: 0.12, filterRelease: 0.18,
    lfoDepth: 0, lfoDest: 'off',
    drive: 0.7, delayMix: 0.2, delayFeedback: 0.45, reverbMix: 0.08, width: 0.8,
    octave: -1, glide: true, glideTime: 0.05,
  },
  DRONE: {
    osc1Wave: 'sawtooth', osc2Wave: 'triangle', osc2Detune: 22, oscMix: 0.5, subLevel: 0.6,
    filterKind: 'lowpass', cutoff: 900, resonance: 2.5, filterEnvAmount: 0.15, keytrack: 0.2,
    ampAttack: 1.2, ampDecay: 1.5, ampSustain: 0.95, ampRelease: 2.6,
    filterAttack: 1.5, filterDecay: 2, filterSustain: 0.8, filterRelease: 2.4,
    lfoRate: 0.15, lfoDepth: 0.45, lfoDest: 'cutoff',
    drive: 0.4, delayMix: 0.3, delayFeedback: 0.55, reverbSize: 1, reverbMix: 0.6, width: 1.8,
    octave: -1, glide: true, glideTime: 0.3,
  },
};
