export type RecorderState = 'idle' | 'requesting' | 'ready' | 'recording' | 'denied' | 'unsupported';

export interface LiveFrame {
  waveform: Float32Array;
  level: number;
}

/**
 * Mic capture via ScriptProcessor-free path: we tap an AnalyserNode for the live
 * scope and accumulate raw blocks from a MediaRecorder-free manual buffer so the
 * analysis input is untouched float PCM rather than a decoded lossy codec.
 */
export class Recorder {
  state: RecorderState = 'idle';
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private analyser: AnalyserNode | null = null;
  private processor: ScriptProcessorNode | null = null;
  private mute: GainNode | null = null;
  private chunks: Float32Array[] = [];
  private recording = false;
  /** Full fftSize so the live readout can run real YIN, not a harmonic-fooled estimate. */
  private scopeBuffer = new Float32Array(2048);

  onState: ((state: RecorderState) => void) | null = null;

  private setState(state: RecorderState) {
    this.state = state;
    this.onState?.(state);
  }

  get context(): AudioContext | null {
    return this.ctx;
  }

  async arm(sharedContext: AudioContext): Promise<boolean> {
    if (!navigator.mediaDevices?.getUserMedia) {
      this.setState('unsupported');
      return false;
    }
    if (this.state === 'ready' || this.state === 'recording') return true;

    this.setState('requesting');
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          // All three off: they are tuned for speech intelligibility and actively
          // fight pitch tracking, gating quiet hums and pumping sustained tones.
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
    } catch {
      this.setState('denied');
      return false;
    }

    this.ctx = sharedContext;
    this.source = this.ctx.createMediaStreamSource(this.stream);
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 2048;
    this.analyser.smoothingTimeConstant = 0;

    const bufferSize = 4096;
    this.processor = this.ctx.createScriptProcessor(bufferSize, 1, 1);
    this.processor.onaudioprocess = (event) => {
      if (!this.recording) return;
      this.chunks.push(new Float32Array(event.inputBuffer.getChannelData(0)));
    };

    this.source.connect(this.analyser);
    this.source.connect(this.processor);
    // ScriptProcessor only pulls when connected to a destination; a zero gain keeps
    // the mic from feeding back into the speakers while still driving the callback.
    this.mute = this.ctx.createGain();
    this.mute.gain.value = 0;
    this.processor.connect(this.mute);
    this.mute.connect(this.ctx.destination);

    this.setState('ready');
    return true;
  }

  start() {
    this.chunks = [];
    this.recording = true;
    this.setState('recording');
  }

  stop(): { samples: Float32Array; sampleRate: number } | null {
    if (!this.recording || !this.ctx) return null;
    this.recording = false;

    const rate = this.ctx.sampleRate;
    const total = this.chunks.reduce((sum, chunk) => sum + chunk.length, 0);

    let result: { samples: Float32Array; sampleRate: number } | null = null;
    if (total > 0) {
      const samples = new Float32Array(total);
      let offset = 0;
      for (const chunk of this.chunks) {
        samples.set(chunk, offset);
        offset += chunk.length;
      }
      result = { samples, sampleRate: rate };
    }
    this.chunks = [];

    // Release the mic between takes. Holding the stream open would avoid re-arming,
    // but it also leaves the browser's recording indicator lit indefinitely, which is
    // indistinguishable from an app that is quietly still listening. The permission
    // grant is remembered, so re-arming does not re-prompt.
    this.release();
    return result;
  }

  private release() {
    this.stream?.getTracks().forEach((track) => track.stop());
    this.processor?.disconnect();
    this.mute?.disconnect();
    this.source?.disconnect();
    this.analyser?.disconnect();
    if (this.processor) this.processor.onaudioprocess = null;
    this.processor = null;
    this.mute = null;
    this.source = null;
    this.analyser = null;
    this.stream = null;
    this.setState('idle');
  }

  readScope(): LiveFrame | null {
    if (!this.analyser) return null;
    this.analyser.getFloatTimeDomainData(this.scopeBuffer);
    let peak = 0;
    for (let i = 0; i < this.scopeBuffer.length; i++) {
      const v = Math.abs(this.scopeBuffer[i]);
      if (v > peak) peak = v;
    }
    return { waveform: this.scopeBuffer, level: peak };
  }

  dispose() {
    this.recording = false;
    this.release();
  }
}
