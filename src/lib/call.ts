// One call at a time. The backend rings and carries the packets (see call.rs); the webview does the media.
// WebRTC is told that the other side is our own local relay, so no address of anyone is ever exchanged and no
// third-party server is involved.
import { useSyncExternalStore } from "react";
import { listen } from "@tauri-apps/api/event";
import { api, type CallInfo, type Relay } from "./api";
import { audioSettings, openMic, type Mic } from "./audio";
import { ringer } from "./ringtone";

export type Phase = "idle" | "incoming" | "calling" | "ringing" | "connecting" | "active" | "ended";
export type EndReason = "ended" | "declined" | "busy" | "unreachable" | "failed" | "nomic";

export interface CallState {
  phase: Phase;
  id: string;
  peer: string;
  name: string;
  video: boolean;
  muted: boolean;
  camera: boolean;
  sharing: boolean;
  /** Push to talk: whether the key or button is held. */
  talking: boolean;
  ptt: boolean;
  remoteMuted: boolean;
  remoteCamera: boolean;
  /** The network hiccups; the picture and sound come back by themselves. */
  unsteady: boolean;
  since: number;
  reason?: EndReason;
  minimized: boolean;
  local?: MediaStream;
  remote?: MediaStream;
}

const IDLE: CallState = {
  phase: "idle", id: "", peer: "", name: "", video: false, muted: false, camera: false, sharing: false, talking: false,
  ptt: false, remoteMuted: false, remoteCamera: false, unsteady: false, since: 0, minimized: false,
};

let state = IDLE;
const listeners = new Set<() => void>();
function set(change: Partial<CallState>) {
  state = { ...state, ...change };
  listeners.forEach(f => f());
}
export const useCall = () => useSyncExternalStore(f => { listeners.add(f); return () => { listeners.delete(f); }; }, () => state);

let pc: RTCPeerConnection | null = null;
let mic: Mic | null = null;
let cam: MediaStreamTrack | null = null;
let screen: MediaStreamTrack | null = null;
let relay: Relay | null = null;
let waiting: unknown[] = [];
let facing: "user" | "environment" = "user";
let wake: { release: () => Promise<void> } | null = null;
let onError: (e: unknown) => void = () => {};

const level = () => mic?.level() ?? 0;

/** Opus at its best for speech: more bits, loss protection, no gaps in quiet moments. */
function betterVoice(sdp: string): string {
  const id = /a=rtpmap:(\d+) opus\/48000/i.exec(sdp)?.[1];
  if (!id) return sdp;
  return sdp.replace(new RegExp(`a=fmtp:${id} ([^\\r\\n]*)`), (_, have: string) => {
    const rest = have.split(";").filter(x => !/^(maxaveragebitrate|useinbandfec|usedtx|stereo)=/.test(x.trim()));
    return `a=fmtp:${id} ${[...rest, "maxaveragebitrate=96000", "useinbandfec=1", "usedtx=0", "stereo=0"].join(";")}`;
  });
}
/** Only the relay may be used: whatever the webview found out about itself stays here. */
const withoutAddresses = (sdp: string) => sdp.replace(/^a=(candidate|end-of-candidates).*\r?\n/gm, "");

async function pointAtRelay() {
  if (!pc || !relay) return;
  await pc.addIceCandidate({ candidate: `candidate:1 1 udp 2130706431 ${relay.ip} ${relay.port} typ host`, sdpMid: "0", sdpMLineIndex: 0 });
}

async function camera(): Promise<MediaStreamTrack> {
  const { camera: device } = audioSettings();
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { deviceId: device ? { ideal: device } : undefined, facingMode: facing, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } },
  });
  return stream.getVideoTracks()[0];
}

/** Microphone open or closed, from mute and push to talk. */
function applyVoice() {
  const open = !state.muted && (!state.ptt || state.talking);
  mic?.setOpen(open);
}

function tellState() {
  if (state.phase !== "active" && state.phase !== "connecting") return;
  api.callSignal(state.id, { type: "state", muted: state.muted, camera: state.camera || state.sharing }).catch(() => {});
}

const videoSender = () => pc?.getTransceivers().find(t => t.receiver.track.kind === "video")?.sender;

async function showVideo(track: MediaStreamTrack | null) {
  await videoSender()?.replaceTrack(track);
  set({ local: track ? new MediaStream([track]) : undefined });
}

function connection(): RTCPeerConnection {
  const next = new RTCPeerConnection({ iceServers: [], bundlePolicy: "max-bundle" });
  const remote = new MediaStream();
  next.ontrack = e => {
    remote.addTrack(e.track);
    set({ remote: new MediaStream(remote.getTracks()) });
  };
  next.onconnectionstatechange = () => {
    if (next !== pc) return;
    if (next.connectionState === "connected") {
      set({ phase: "active", unsteady: false, since: state.since || Date.now() });
      ringer.stop();
      tune();
      tellState();
    } else if (next.connectionState === "disconnected") {
      set({ unsteady: true });
    } else if (next.connectionState === "failed") {
      finish("failed", true);
    }
  };
  return next;
}

/** Generous bit rates: the path is our own. */
function tune() {
  for (const sender of pc?.getSenders() ?? []) {
    const p = sender.getParameters();
    if (!p.encodings?.length) continue;
    const kind = sender.track?.kind;
    p.encodings[0].maxBitrate = kind === "audio" ? 96_000 : 2_500_000;
    p.encodings[0].priority = kind === "audio" ? "high" : "medium";
    sender.setParameters(p).catch(() => {});
  }
}

async function media(video: boolean) {
  mic = await openMic();
  if (video) cam = await camera().catch(() => null);
  set({ camera: !!cam, local: cam ? new MediaStream([cam]) : undefined, ptt: audioSettings().ptt });
  applyVoice();
  window.GigaNative?.callActive?.(true, video);
  wake = await (navigator as Navigator & { wakeLock?: { request: (t: "screen") => Promise<{ release: () => Promise<void> }> } }).wakeLock?.request("screen").catch(() => null) ?? null;
}

function release() {
  ringer.stop();
  pc?.close();
  pc = null;
  mic?.close();
  mic = null;
  cam?.stop();
  cam = null;
  screen?.stop();
  screen = null;
  relay = null;
  waiting = [];
  facing = "user";
  wake?.release().catch(() => {});
  wake = null;
  window.GigaNative?.callActive?.(false, false);
}

let closing = 0;
function finish(reason: EndReason, tell: boolean) {
  if (state.phase === "idle" || state.phase === "ended") return;
  if (tell && state.id) api.callEnd(state.id).catch(() => {});
  release();
  set({ phase: "ended", reason, local: undefined, remote: undefined, talking: false, minimized: false });
  clearTimeout(closing);
  closing = window.setTimeout(() => set({ ...IDLE }), reason === "ended" ? 900 : 2400);
}

async function offer() {
  if (!relay || !mic) return;
  pc = connection();
  pc.addTransceiver(mic.stream.getAudioTracks()[0], { direction: "sendrecv" });
  pc.addTransceiver(cam ?? "video", { direction: "sendrecv" });
  const local = await pc.createOffer();
  await pc.setLocalDescription(local);
  await api.callSignal(state.id, { type: "offer", sdp: betterVoice(withoutAddresses(local.sdp ?? "")) });
}

async function signal(data: { type?: string; sdp?: string; muted?: boolean; camera?: boolean }) {
  if (data.type === "state") {
    set({ remoteMuted: !!data.muted, remoteCamera: !!data.camera });
  } else if (data.type === "offer" && data.sdp) {
    if (!mic || !relay) { waiting.push(data); return; }
    pc = connection();
    await pc.setRemoteDescription({ type: "offer", sdp: data.sdp });
    for (const t of pc.getTransceivers()) {
      t.direction = "sendrecv";
      await t.sender.replaceTrack(t.receiver.track.kind === "audio" ? mic.stream.getAudioTracks()[0] : cam);
    }
    await pointAtRelay();
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    await api.callSignal(state.id, { type: "answer", sdp: betterVoice(withoutAddresses(answer.sdp ?? "")) });
  } else if (data.type === "answer" && data.sdp && pc) {
    await pc.setRemoteDescription({ type: "answer", sdp: data.sdp });
    await pointAtRelay();
  }
}

const fail = (e: unknown) => {
  onError(e);
  finish("failed", true);
};

export const calls = {
  level,

  async start(peer: string, video: boolean, name = "") {
    if (state.phase !== "idle" && state.phase !== "ended") return;
    clearTimeout(closing);
    set({ ...IDLE, phase: "calling", peer, name, video });
    try {
      await media(video);
    } catch (e) {
      onError(e);
      return finish("nomic", false);
    }
    try {
      const started = await api.callStart(peer, video);
      relay = started.relay;
      set({ id: started.id });
    } catch (e) {
      fail(e);
    }
  },

  async accept(video: boolean) {
    if (state.phase !== "incoming") return;
    ringer.stop();
    set({ phase: "connecting" });
    try {
      await media(video);
    } catch (e) {
      onError(e);
      return finish("nomic", true);
    }
    try {
      relay = await api.callAccept(state.id);
      const early = waiting;
      waiting = [];
      for (const data of early) await signal(data as Parameters<typeof signal>[0]);
    } catch (e) {
      fail(e);
    }
  },

  end() {
    finish("ended", true);
  },

  toggleMute() {
    set({ muted: !state.muted });
    applyVoice();
    tellState();
  },

  setTalking(talking: boolean) {
    if (!state.ptt || state.talking === talking) return;
    set({ talking });
    applyVoice();
  },

  async toggleCamera() {
    try {
      if (cam) {
        cam.stop();
        cam = null;
        set({ camera: false });
        if (!screen) await showVideo(null);
      } else {
        cam = await camera();
        screen?.stop();
        screen = null;
        set({ camera: true, sharing: false });
        await showVideo(cam);
      }
      tellState();
    } catch (e) {
      onError(e);
    }
  },

  async flipCamera() {
    if (!cam) return;
    facing = facing === "user" ? "environment" : "user";
    cam.stop();
    try {
      cam = await camera();
      await showVideo(cam);
    } catch (e) {
      onError(e);
    }
  },

  async toggleShare() {
    try {
      if (screen) {
        screen.stop();
        screen = null;
        set({ sharing: false });
        await showVideo(cam);
      } else {
        const stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 30 } }, audio: false });
        screen = stream.getVideoTracks()[0];
        screen.onended = () => { if (screen) calls.toggleShare(); };
        set({ sharing: true });
        await showVideo(screen);
      }
      tellState();
    } catch (e) {
      // Closing the picker is not an error.
      if ((e as DOMException).name !== "NotAllowedError") onError(e);
    }
  },

  minimize(minimized: boolean) {
    set({ minimized });
  },

  /** Listens to the backend for as long as the app is open. */
  init(errors: (e: unknown) => void, running: CallInfo | null | undefined) {
    onError = errors;
    const incoming = (c: CallInfo) => {
      if (state.phase !== "idle" && state.phase !== "ended") return;
      clearTimeout(closing);
      set({ ...IDLE, phase: "incoming", id: c.id, peer: c.peer, name: c.name, video: c.video });
      if (audioSettings().ringtone) ringer.ring();
      answeredInNotification();
    };
    const answeredInNotification = () => {
      const id = window.GigaNative?.takeAnswer?.();
      if (id && state.phase === "incoming" && state.id === id) calls.accept(state.video);
    };
    const subs = [
      listen<CallInfo>("call_incoming", e => incoming(e.payload)),
      listen<{ id: string; state: string }>("call_state", ({ payload: p }) => {
        // The first news can overtake the answer to call_start.
        if (!state.id && state.phase === "calling") set({ id: p.id });
        if (p.id !== state.id) return;
        if (p.state === "ringing") {
          set({ phase: "ringing" });
          ringer.ringback();
        } else if (p.state === "accepted") {
          ringer.stop();
          set({ phase: "connecting" });
          const go = () => (relay ? offer().catch(fail) : setTimeout(go, 40));
          go();
        } else {
          finish(p.state === "declined" || p.state === "busy" || p.state === "unreachable" ? p.state : "ended", false);
        }
      }),
      listen<{ id: string; data: Parameters<typeof signal>[0] }>("call_signal", ({ payload: p }) => {
        if (p.id === state.id) signal(p.data).catch(fail);
      }),
    ];
    if (running?.incoming) incoming(running);
    // A call that was ringing out when the window closed cannot be taken over.
    else if (running) api.callEnd(running.id).catch(() => {});
    window.addEventListener("gs-answer-call", answeredInNotification);
    return () => {
      window.removeEventListener("gs-answer-call", answeredInNotification);
      subs.forEach(p => p.then(un => un()));
    };
  },
};
