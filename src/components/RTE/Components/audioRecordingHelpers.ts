import type { RefObject, TouchEvent } from "react";
import type { Editor } from "@tiptap/react";
import { collectDictationTranscriptFromSse } from "@/lib/dictationSse";
import type { DictationCoordinator } from "@/lib/dictationCoordinator";
import type { MobileMicPresentation, MobileMicPrimaryTone } from "./mobileAudioButtonPresentation";

export interface AudioButtonBaseProps {
  callbackHandler: (text: string, setContent?: boolean) => void;
  toggleRecording: (val: boolean) => void;
  editor: Editor | null;
  defaultContent?: string;
  id: string;
  visualizerClassName?: string;
  globalRecording?: boolean;
  hasText?: boolean;
  onProcessingChange?: (processing: boolean) => void;
  className?: string;
  wrapperClassName?: string;
  idleLabel?: string;
  ariaLabel?: string;
  mobilePresentation?: MobileMicPresentation;
  mobilePrimaryTone?: MobileMicPrimaryTone;
  dictationCoordinator?: DictationCoordinator;
  disabled?: boolean;
  active?: boolean;
  projectId?: number | null;
  hideDevicePicker?: boolean;
  hoverTooltip?: { text: string; keyCombination: string[] };
  stopButtonId?: string;
  cancelButtonId?: string;
}

export const MIN_BLOB_BYTES = 1200;

export const DEVICE_STORAGE_KEY = "ht-dictation-deviceId";

export const readStoredDeviceId = (): string | null => {
  if (typeof window === "undefined") return null;
  return localStorage.getItem(DEVICE_STORAGE_KEY);
};

type MicModeInput = Pick<AudioButtonBaseProps, "id" | "ariaLabel" | "idleLabel"> & {
  isMobileView: boolean;
  isMobileTaskWriter: boolean;
  compactListeningPill: boolean;
  primaryMic: boolean;
};

export const resolveMicMode = ({
  id,
  isMobileView,
  isMobileTaskWriter,
  ariaLabel,
  idleLabel,
  compactListeningPill,
  primaryMic,
}: MicModeInput) => {
  const isAiChat = id === "ai-chat-audio-button" || id.startsWith("ai-chat-audio-button-");
  const isKeyboardAccessible = isMobileTaskWriter || Boolean(ariaLabel || idleLabel);
  const isDesktopAiMic =
    !isMobileView &&
    (isAiChat || [
      "create-comment-audio-button",
      "ai-writer-audio-button",
      "inline-draft-ai-audio-button",
    ].includes(id));
  return {
    isMobileCreateComment: isMobileView && id === "create-comment-audio-button",
    isMobileNewTask: isMobileView && id === "create-task-modal-audio-button",
    isAiChat,
    isMobileAiChat: isMobileView && isAiChat,
    isKeyboardAccessible,
    dictationAriaLabel: isKeyboardAccessible ? ariaLabel || idleLabel || "Start dictation" : undefined,
    isDesktopAiMic,
    primaryDesktopAiMic: !isMobileView && compactListeningPill && ((isDesktopAiMic && isAiChat) || primaryMic),
  };
};

export const stopTracks = (streams: (MediaStream | null)[]) => {
  const unique = new Set(streams.filter((item): item is MediaStream => Boolean(item)));
  unique.forEach((item) => item.getTracks().forEach((t) => t.stop()));
};

export const withFirstTouch = (event: TouchEvent, track: (x: number, y: number) => void) => {
  const touch = event.touches[0];
  if (touch) track(touch.clientX, touch.clientY);
};

export const startElapsedTicker = (onTick: (seconds: number) => void) => {
  const startedAt = Date.now();
  const ticker = setInterval(() => {
    onTick(Math.floor((Date.now() - startedAt) / 1000));
  }, 1000);
  return () => clearInterval(ticker);
};

export const onMouseDownOutside = (container: RefObject<HTMLElement | null>, onOutside: () => void) => {
  const onDocClick = (e: MouseEvent) => {
    if (container.current && !container.current.contains(e.target as Node)) onOutside();
  };
  document.addEventListener("mousedown", onDocClick);
  return () => document.removeEventListener("mousedown", onDocClick);
};

export const listMicrophones = async () => {
  const all = await navigator.mediaDevices.enumerateDevices();
  return all.filter((d) => d.kind === "audioinput");
};

type AudioCtor = typeof AudioContext;
export const getAudioContextCtor = (): AudioCtor | undefined =>
  window.AudioContext ||
  (window as typeof window & { webkitAudioContext?: AudioCtor }).webkitAudioContext;

export const openMicrophone = async (deviceId: string | null) => {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: deviceId ? { deviceId: { exact: deviceId } } : true,
    });
    return { stream, usedFallback: false };
  } catch (error) {
    if (!deviceId) throw error;
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    return { stream, usedFallback: true };
  }
};

export const createRecorder = (stream: MediaStream) => {
  const mimeType = ["audio/webm", "audio/mp4", "audio/m4a"].find((t) => MediaRecorder.isTypeSupported(t));
  return new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
};

export const sampleLevel = (analyser: AnalyserNode | null, gain: number) => {
  if (!analyser) return { level: 0, gain };
  const buf = new Uint8Array(analyser.fftSize);
  analyser.getByteTimeDomainData(buf);
  let sum = 0;
  for (let i = 0; i < buf.length; i++) {
    const v = (buf[i] - 128) / 128;
    sum += v * v;
  }
  const rms = Math.sqrt(sum / buf.length);
  const target = 0.6;
  const adjusted = rms > 0.02 ? gain * 0.92 + (target / Math.max(rms, 0.04)) * 0.08 : gain;
  const nextGain = Math.min(adjusted, 6);
  return { level: Math.min(1, rms * nextGain), gain: nextGain };
};

export const appendLevel = (bars: number[], level: number) => {
  bars.push(level);
  return bars.length > 2000 ? bars.slice(-1500) : bars;
};

export const drawBars = (canvas: HTMLCanvasElement, bars: number[]) => {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const rect = canvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  if (canvas.width !== Math.round(rect.width * dpr) ||
      canvas.height !== Math.round(rect.height * dpr)) {
    canvas.width = rect.width * dpr;
    canvas.height = rect.height * dpr;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, rect.width, rect.height);
  ctx.fillStyle = getComputedStyle(canvas).color || "#999a9d";

  if (canvas.hasAttribute("data-level-dots")) {
    const dots = 6;
    const latest = bars[bars.length - 1] ?? 0;
    const lit = Math.max(1, Math.min(dots, Math.ceil(latest * dots)));
    const litColor = ctx.fillStyle;
    const muted = getComputedStyle(document.documentElement).getPropertyValue("--color-text-light-gray").trim() || "#8e9093";
    for (let i = 0; i < dots; i++) {
      ctx.fillStyle = i < lit ? litColor : muted;
      ctx.fillRect(i * 4, 0, 2, 2);
    }
    return;
  }

  const bw = 3;
  const gap = 2;
  const step = bw + gap;
  const n = Math.max(1, Math.floor(rect.width / step));
  const mid = rect.height / 2;
  for (let i = 0; i < n; i++) {
    const idx = bars.length - n + i;
    const val = idx >= 0 ? bars[idx] || 0 : 0;
    const h = Math.max(2, val * (rect.height - 4));
    const x = i * step;
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x, mid - h / 2, bw, h, 1.5);
    else ctx.rect(x, mid - h / 2, bw, h);
    ctx.fill();
  }
};

export const readBlobAsBase64 = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.readAsDataURL(blob);
    reader.onloadend = () => resolve(reader.result as string);
    reader.onerror = reject;
  });

export const readTranscript = async (response: Response) => {
  const decoder = new TextDecoder();
  const streamReader = response.body?.getReader();
  const sseChunks: string[] = [];
  while (streamReader) {
    const result = await streamReader.read();
    if (!result) break;
    const { done, value } = result;
    if (done) break;
    sseChunks.push(decoder.decode(value, { stream: true }));
  }
  sseChunks.push(decoder.decode());
  return collectDictationTranscriptFromSse(sseChunks);
};

export const micColorClass = (prominent: boolean, hasText: boolean | undefined, tone: MobileMicPrimaryTone) => {
  if (!prominent) return "text-icon-dark-gray hover:text-white-black";
  if (hasText) return "text-icon-dark-gray";
  if (tone === "ai") return "text-white";
  return tone === "primary" ? "text-primary-foreground" : "text-white-black-inverted";
};
