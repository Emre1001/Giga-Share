// The microphone for calls and voice messages: echo cancelling, noise filter, voice polish, volume.
// Everything runs on this device; the filters are loaded only when they are switched on.
import { loadGtcrn, loadRnnoise, GtcrnWorkletNode, NoiseGateWorkletNode, RnnoiseWorkletNode } from "@sapphi-red/web-noise-suppressor";
import rnnoiseWorklet from "@sapphi-red/web-noise-suppressor/rnnoiseWorklet.js?url";
import gtcrnWorklet from "@sapphi-red/web-noise-suppressor/gtcrnWorklet.js?url";
import gateWorklet from "@sapphi-red/web-noise-suppressor/noiseGateWorklet.js?url";
import rnnoiseWasm from "@sapphi-red/web-noise-suppressor/rnnoise.wasm?url";
import rnnoiseSimdWasm from "@sapphi-red/web-noise-suppressor/rnnoise_simd.wasm?url";
import gtcrnWasm from "@sapphi-red/web-noise-suppressor/gtcrn.wasm?url";
import { store } from "./store";

/** off / the system's filter / RNNoise / voice only (speech model plus gate). */
export type Noise = "off" | "standard" | "strong" | "voice";

export interface AudioSettings {
  noise: Noise;
  echo: boolean;
  gain: boolean;
  /** Fuller, clearer voice: rumble cut, presence, compressor. */
  enhance: boolean;
  /** How loud our voice goes out, 0.5 – 2. */
  volume: number;
  mic: string;
  speaker: string;
  camera: string;
  /** Push to talk: the microphone is closed until the key or button is held. */
  ptt: boolean;
  pttKey: string;
  ringtone: boolean;
}

const DEFAULTS: AudioSettings = { noise: "strong", echo: true, gain: true, enhance: true, volume: 1, mic: "", speaker: "", camera: "", ptt: false, pttKey: "F8", ringtone: true };
const KEY = "gs-call";

export const audioSettings = (): AudioSettings => ({ ...DEFAULTS, ...store.get<Partial<AudioSettings>>(KEY, {}) });
export function saveAudioSettings(change: Partial<AudioSettings>): AudioSettings {
  const next = { ...audioSettings(), ...change };
  store.set(KEY, next);
  return next;
}

export interface Mic {
  stream: MediaStream;
  /** Loudness right now, 0 – 1. */
  level: () => number;
  setOpen: (open: boolean) => void;
  close: () => void;
}

async function capture(s: AudioSettings): Promise<MediaStream> {
  const audio: MediaTrackConstraints = {
    deviceId: s.mic ? { ideal: s.mic } : undefined,
    echoCancellation: s.echo,
    noiseSuppression: s.noise === "standard",
    autoGainControl: s.gain,
    channelCount: 1,
    sampleRate: 48_000,
  };
  return navigator.mediaDevices.getUserMedia({ audio });
}

async function filter(ctx: AudioContext, noise: Noise): Promise<AudioNode[]> {
  if (noise === "strong") {
    const wasmBinary = await loadRnnoise({ url: rnnoiseWasm, simdUrl: rnnoiseSimdWasm });
    await ctx.audioWorklet.addModule(rnnoiseWorklet);
    return [new RnnoiseWorkletNode(ctx, { wasmBinary, maxChannels: 1 })];
  }
  if (noise === "voice") {
    const wasmBinary = await loadGtcrn({ url: gtcrnWasm });
    await ctx.audioWorklet.addModule(gtcrnWorklet);
    await ctx.audioWorklet.addModule(gateWorklet);
    return [new GtcrnWorkletNode(ctx, { wasmBinary, maxChannels: 1 }), new NoiseGateWorkletNode(ctx, { openThreshold: -52, closeThreshold: -60, holdMs: 180, maxChannels: 1 })];
  }
  return [];
}

function polish(ctx: AudioContext): AudioNode[] {
  const rumble = new BiquadFilterNode(ctx, { type: "highpass", frequency: 85, Q: 0.7 });
  const presence = new BiquadFilterNode(ctx, { type: "peaking", frequency: 3200, Q: 0.9, gain: 3 });
  const even = new DynamicsCompressorNode(ctx, { threshold: -22, knee: 24, ratio: 3, attack: 0.006, release: 0.18 });
  return [rumble, presence, even];
}

export async function openMic(settings = audioSettings()): Promise<Mic> {
  const raw = await capture(settings);
  const ctx = new AudioContext({ sampleRate: 48_000, latencyHint: "interactive" });
  ctx.resume().catch(() => {});
  const nodes: AudioNode[] = [ctx.createMediaStreamSource(raw)];
  try {
    nodes.push(...(await filter(ctx, settings.noise)));
  } catch (e) {
    // An engine without worklets: the system's own filter stands in.
    console.warn("noise filter unavailable", e);
    await raw.getAudioTracks()[0]?.applyConstraints({ noiseSuppression: settings.noise !== "off" }).catch(() => {});
  }
  if (settings.enhance) nodes.push(...polish(ctx));
  const gate = new GainNode(ctx, { gain: settings.volume });
  const meter = new AnalyserNode(ctx, { fftSize: 512 });
  const out = new MediaStreamAudioDestinationNode(ctx, { channelCount: 1 });
  nodes.push(gate);
  nodes.reduce((from, to) => (from.connect(to), to));
  gate.connect(meter);
  gate.connect(out);
  const samples = new Float32Array(meter.fftSize);
  return {
    stream: out.stream,
    level: () => {
      meter.getFloatTimeDomainData(samples);
      let sum = 0;
      for (const v of samples) sum += v * v;
      return Math.min(1, Math.sqrt(sum / samples.length) * 3);
    },
    // A short ramp, so that opening and closing does not click.
    setOpen: open => gate.gain.setTargetAtTime(open ? settings.volume : 0, ctx.currentTime, 0.015),
    close: () => {
      raw.getTracks().forEach(t => t.stop());
      out.stream.getTracks().forEach(t => t.stop());
      ctx.close().catch(() => {});
    },
  };
}
