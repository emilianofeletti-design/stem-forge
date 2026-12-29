/**
 * Lossless Stereo PCM Web Audio Recorder
 * Captures raw uncompressed 32-bit float Left & Right channels directly from a MediaStream
 * (avoiding Chromium's MediaRecorder Opus mono-downmix bug on getDisplayMedia tab audio).
 */

const WORKLET_CODE = `
class StereoPcmCaptureProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    const ch0 = input[0];
    const ch1 = input.length > 1 ? input[1] : input[0];
    if (!ch0 || ch0.length === 0) return true;
    const left = new Float32Array(ch0);
    const right = new Float32Array(ch1);
    this.port.postMessage({ left, right }, [left.buffer, right.buffer]);
    return true;
  }
}
registerProcessor('stereo-pcm-capture-processor', StereoPcmCaptureProcessor);
`;

export interface StereoLevelInfo {
  left: number;
  right: number;
  isStereo: boolean;
}

export class StereoPcmRecorder {
  private ctx: AudioContext | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private scriptNode: ScriptProcessorNode | null = null;
  private muteGain: GainNode | null = null;
  private workletUrl: string | null = null;

  private chunksL: Float32Array[] = [];
  private chunksR: Float32Array[] = [];
  private totalSamples = 0;
  private sampleRate = 48000;
  private stereoDiffAccum = 0;
  private stereoEnergyAccum = 0;
  private active = false;

  public async start(
    audioStream: MediaStream,
    onLevel?: (info: StereoLevelInfo) => void
  ): Promise<void> {
    this.chunksL = [];
    this.chunksR = [];
    this.totalSamples = 0;
    this.stereoDiffAccum = 0;
    this.stereoEnergyAccum = 0;

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const recCtx = new AudioCtx();
    if (recCtx.state === 'suspended') {
      await recCtx.resume();
    }
    this.ctx = recCtx;
    this.sampleRate = recCtx.sampleRate;

    const source = recCtx.createMediaStreamSource(audioStream);
    source.channelCount = 2;
    source.channelCountMode = 'explicit';
    this.source = source;

    // Silent sink keeps Web Audio rendering active without echoing audio back to speakers
    const muteGain = recCtx.createGain();
    muteGain.gain.value = 0;
    muteGain.connect(recCtx.destination);
    this.muteGain = muteGain;

    this.active = true;

    const handleBlock = (left: Float32Array, right: Float32Array) => {
      if (!this.active) return;
      this.chunksL.push(left);
      this.chunksR.push(right);
      this.totalSamples += left.length;

      if (onLevel) {
        let sumL = 0;
        let sumR = 0;
        let diff = 0;
        const step = Math.max(1, Math.floor(left.length / 64));
        let count = 0;
        for (let i = 0; i < left.length; i += step) {
          const l = left[i];
          const r = right[i];
          sumL += l * l;
          sumR += r * r;
          const d = l - r;
          diff += d * d;
          count++;
        }
        const rmsL = Math.sqrt(sumL / Math.max(1, count));
        const rmsR = Math.sqrt(sumR / Math.max(1, count));
        this.stereoDiffAccum = this.stereoDiffAccum * 0.92 + diff;
        this.stereoEnergyAccum = this.stereoEnergyAccum * 0.92 + sumL + sumR;
        const stereoRatio =
          this.stereoEnergyAccum > 1e-6
            ? this.stereoDiffAccum / (this.stereoEnergyAccum + 1e-9)
            : 0;
        onLevel({
          left: Math.min(1, rmsL * 3.2),
          right: Math.min(1, rmsR * 3.2),
          isStereo: stereoRatio > 0.002,
        });
      }
    };

    if (recCtx.audioWorklet) {
      try {
        const blob = new Blob([WORKLET_CODE], { type: 'application/javascript' });
        const url = URL.createObjectURL(blob);
        this.workletUrl = url;
        await recCtx.audioWorklet.addModule(url);
        const node = new AudioWorkletNode(recCtx, 'stereo-pcm-capture-processor', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          channelCount: 2,
          channelCountMode: 'explicit',
        });
        node.port.onmessage = (e: MessageEvent<{ left: Float32Array; right: Float32Array }>) => {
          handleBlock(e.data.left, e.data.right);
        };
        source.connect(node);
        node.connect(muteGain);
        this.workletNode = node;
        return;
      } catch {
        // Fall through cleanly to ScriptProcessorNode if worklet fails
      }
    }

    const scriptNode = recCtx.createScriptProcessor(4096, 2, 2);
    scriptNode.onaudioprocess = (ev) => {
      const inBuf = ev.inputBuffer;
      const ch0 = inBuf.getChannelData(0);
      const ch1 = inBuf.numberOfChannels > 1 ? inBuf.getChannelData(1) : ch0;
      handleBlock(new Float32Array(ch0), new Float32Array(ch1));
    };
    source.connect(scriptNode);
    scriptNode.connect(muteGain);
    this.scriptNode = scriptNode;
  }

  public stopAndBuildBuffer(targetCtx: BaseAudioContext): AudioBuffer | null {
    this.active = false;

    try {
      this.workletNode?.disconnect();
      this.scriptNode?.disconnect();
      this.source?.disconnect();
      this.muteGain?.disconnect();
    } catch {
      // Ignore disconnect errors
    }
    this.workletNode = null;
    this.scriptNode = null;
    this.source = null;
    this.muteGain = null;

    if (this.workletUrl) {
      URL.revokeObjectURL(this.workletUrl);
      this.workletUrl = null;
    }

    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }

    if (this.totalSamples < Math.floor(this.sampleRate * 0.5)) {
      return null;
    }

    const out = targetCtx.createBuffer(2, this.totalSamples, this.sampleRate);
    const dstL = out.getChannelData(0);
    const dstR = out.getChannelData(1);

    let offset = 0;
    for (let i = 0; i < this.chunksL.length; i++) {
      const cL = this.chunksL[i];
      const cR = this.chunksR[i];
      dstL.set(cL, offset);
      dstR.set(cR, offset);
      offset += cL.length;
    }

    this.chunksL = [];
    this.chunksR = [];
    return out;
  }

  public dispose(): void {
    this.active = false;
    try {
      this.workletNode?.disconnect();
      this.scriptNode?.disconnect();
      this.source?.disconnect();
      this.muteGain?.disconnect();
    } catch {
      // Ignore
    }
    if (this.workletUrl) {
      URL.revokeObjectURL(this.workletUrl);
      this.workletUrl = null;
    }
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
    this.chunksL = [];
    this.chunksR = [];
  }
}
