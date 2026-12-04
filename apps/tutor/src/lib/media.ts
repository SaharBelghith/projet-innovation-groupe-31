/** Browser media helpers. Audio/video are processed in memory only — never recorded or stored. */

export function toBase64(buf: ArrayBuffer): string {
  const b = new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

export function fromBase64(b64: string): ArrayBuffer {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out.buffer;
}

/** Microphone capture → PCM16 16 kHz chunks via AudioWorklet. */
export class Mic {
  private ctx?: AudioContext;
  private stream?: MediaStream;

  async start(onChunk: (b64: string, rms: number) => void) {
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    });
    this.ctx = new AudioContext();
    await this.ctx.audioWorklet.addModule("/pcm-capture.worklet.js");
    const src = this.ctx.createMediaStreamSource(this.stream);
    const node = new AudioWorkletNode(this.ctx, "pcm-capture");
    node.port.onmessage = (e: MessageEvent<{ pcm: ArrayBuffer; rms: number }>) => onChunk(toBase64(e.data.pcm), e.data.rms);
    src.connect(node);
  }

  stop() {
    this.stream?.getTracks().forEach((t) => t.stop());
    if (this.ctx && this.ctx.state !== "closed") this.ctx.close().catch(() => {});
    this.ctx = undefined;
    this.stream = undefined;
  }
}

/** Gapless playback of PCM16 24 kHz chunks with an analyser for avatar lip-sync. */
export class Player {
  readonly ctx = new AudioContext({ sampleRate: 24000 });
  private analyser = this.ctx.createAnalyser();
  private gain = this.ctx.createGain();
  private next = 0;
  private sources = new Set<AudioBufferSourceNode>();
  private data = new Float32Array(512);
  private freq = new Uint8Array(256);
  /** Timestamp of the last PCM chunk received (used to detect a silent video avatar). */
  lastChunkAt = 0;

  constructor() {
    this.analyser.fftSize = 512;
    this.analyser.smoothingTimeConstant = 0.6;
    // source → analyser → gain → speakers: muting keeps the analyser (waveform) truthful.
    this.analyser.connect(this.gain).connect(this.ctx.destination);
  }

  setMuted(muted: boolean) {
    this.gain.gain.value = muted ? 0 : 1;
  }

  /** Real spectrum of the tutor's voice (0..1 per band, speech range ≈ 0–4 kHz). */
  bands(n: number, out: Float32Array) {
    if (!this.playing) return out.fill(0);
    this.analyser.getByteFrequencyData(this.freq);
    const usable = 90; // 90 bins × 46.9 Hz ≈ 4.2 kHz at 24 kHz / fft 512
    const per = usable / n;
    for (let i = 0; i < n; i++) {
      let sum = 0;
      for (let k = Math.floor(i * per); k < Math.floor((i + 1) * per); k++) sum += this.freq[k];
      out[i] = Math.min(1, sum / Math.max(1, Math.floor((i + 1) * per) - Math.floor(i * per)) / 200);
    }
    return out;
  }

  resume() {
    return this.ctx.resume();
  }

  play(b64: string) {
    this.lastChunkAt = Date.now();
    const pcm = new Int16Array(fromBase64(b64));
    if (!pcm.length) return;
    const buf = this.ctx.createBuffer(1, pcm.length, 24000);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < pcm.length; i++) ch[i] = pcm[i] / 0x8000;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.connect(this.analyser);
    const t = Math.max(this.next, this.ctx.currentTime + 0.02);
    src.start(t);
    this.next = t + buf.duration;
    this.sources.add(src);
    src.onended = () => this.sources.delete(src);
  }

  /** Barge-in: stop everything immediately. */
  stop() {
    for (const s of this.sources) {
      try {
        s.stop();
      } catch {
        /* already stopped */
      }
    }
    this.sources.clear();
    this.next = 0;
  }

  get playing() {
    return this.sources.size > 0;
  }

  level(): number {
    if (!this.playing) return 0;
    this.analyser.getFloatTimeDomainData(this.data);
    let sum = 0;
    for (const v of this.data) sum += v * v;
    return Math.min(1, Math.sqrt(sum / this.data.length) * 4);
  }

  close() {
    this.stop();
    if (this.ctx.state !== "closed") this.ctx.close().catch(() => {}); // cleanup can run twice when a session ends
  }
}

/** Screen share → downscaled JPEG frames at ~1 fps. */
export class ScreenShare {
  private stream?: MediaStream;
  private timer?: number;
  readonly video = document.createElement("video");

  async start(onFrame: (b64: string) => void, onEnded: () => void) {
    this.stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 5 }, audio: false });
    this.video.srcObject = this.stream;
    this.video.muted = true;
    await this.video.play();
    this.stream.getVideoTracks()[0].addEventListener("ended", () => {
      this.stop();
      onEnded();
    });
    const canvas = document.createElement("canvas");
    this.timer = window.setInterval(() => {
      const w = this.video.videoWidth;
      const h = this.video.videoHeight;
      if (!w || !h) return;
      const scale = Math.min(1, 1024 / w);
      canvas.width = Math.round(w * scale);
      canvas.height = Math.round(h * scale);
      canvas.getContext("2d")!.drawImage(this.video, 0, 0, canvas.width, canvas.height);
      const b64 = canvas.toDataURL("image/jpeg", 0.6).split(",")[1];
      if (b64) onFrame(b64);
    }, 1000);
    return this.stream;
  }

  stop() {
    clearInterval(this.timer);
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = undefined;
    this.video.srcObject = null;
  }
}

/** Webcam → downscaled JPEG frames at ~1 fps (only when the host enabled the camera). Never recorded. */
export class Camera {
  private stream?: MediaStream;
  private timer?: number;
  private video = document.createElement("video");

  static supported() {
    return typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia;
  }

  async start(onFrame: (b64: string) => void) {
    this.stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 15 } }, audio: false });
    this.video.srcObject = this.stream;
    this.video.muted = true;
    this.video.playsInline = true;
    await this.video.play();
    const canvas = document.createElement("canvas");
    this.timer = window.setInterval(() => {
      const w = this.video.videoWidth;
      const h = this.video.videoHeight;
      if (!w || !h) return;
      const scale = Math.min(1, 640 / w);
      canvas.width = Math.round(w * scale);
      canvas.height = Math.round(h * scale);
      canvas.getContext("2d")!.drawImage(this.video, 0, 0, canvas.width, canvas.height);
      const b64 = canvas.toDataURL("image/jpeg", 0.6).split(",")[1];
      if (b64) onFrame(b64);
    }, 1000);
    return this.stream;
  }

  stop() {
    clearInterval(this.timer);
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = undefined;
    this.video.srcObject = null;
  }
}

/* ── Web Speech API (demo-mode fallback only) ───────────────────────────── */
type SR = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start(): void;
  stop(): void;
  onresult: ((e: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onend: (() => void) | null;
  onerror: ((e: { error: string }) => void) | null;
};

export const speechRecognitionSupported = () =>
  typeof window !== "undefined" && !!((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition);

export class Recognizer {
  private sr?: SR;
  private active = false;
  constructor(private lang: string, private onFinal: (text: string) => void, private onInterim: (text: string) => void) {}

  start() {
    const Ctor = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!Ctor) throw new Error("unsupported");
    this.active = true;
    const sr: SR = new Ctor();
    sr.lang = this.lang;
    sr.continuous = true;
    sr.interimResults = true;
    sr.onresult = (e) => {
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) this.onFinal(r[0].transcript.trim());
        else this.onInterim(r[0].transcript);
      }
    };
    sr.onend = () => this.active && sr.start(); // keep listening
    sr.onerror = (e) => {
      if (e.error === "not-allowed") this.active = false;
    };
    sr.start();
    this.sr = sr;
  }

  stop() {
    this.active = false;
    this.sr?.stop();
  }
}

export function speak(text: string, lang: string, onStart: () => void, onEnd: () => void, volume = 1) {
  const u = new SpeechSynthesisUtterance(text);
  u.lang = lang;
  u.volume = volume;
  u.rate = 1.02;
  const voice = speechSynthesis.getVoices().find((v) => v.lang === lang) ?? speechSynthesis.getVoices().find((v) => v.lang.startsWith(lang.slice(0, 2)));
  if (voice) u.voice = voice;
  u.onstart = onStart;
  u.onend = onEnd;
  u.onerror = onEnd;
  speechSynthesis.speak(u);
}
