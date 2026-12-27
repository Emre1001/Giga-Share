// Ringing without sound files: a few soft tones from WebAudio.
let ctx: AudioContext | null = null;
let timer = 0;

function tone(at: number, freq: number, length: number, volume: number) {
  if (!ctx) return;
  const osc = new OscillatorNode(ctx, { type: "sine", frequency: freq });
  const gain = new GainNode(ctx, { gain: 0 });
  gain.gain.setTargetAtTime(volume, at, 0.015);
  gain.gain.setTargetAtTime(0, at + length, 0.05);
  osc.connect(gain).connect(ctx.destination);
  osc.start(at);
  osc.stop(at + length + 0.4);
}

function loop(every: number, play: (now: number) => void) {
  ringer.stop();
  ctx = new AudioContext();
  ctx.resume().catch(() => {});
  const beat = () => ctx && play(ctx.currentTime + 0.05);
  beat();
  timer = window.setInterval(beat, every);
}

export const ringer = {
  /** Someone calls us. */
  ring: () => loop(2400, t => [659, 784, 988, 784].forEach((f, i) => tone(t + i * 0.17, f, 0.13, 0.16))),
  /** We call and it rings over there. */
  ringback: () => loop(4000, t => tone(t, 425, 1, 0.06)),
  stop() {
    clearInterval(timer);
    ctx?.close().catch(() => {});
    ctx = null;
  },
};
