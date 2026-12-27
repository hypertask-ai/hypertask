import { DEVICE_STORAGE_KEY } from "./audioRecordingHelpers";

export type DictationPhase =
  | "idle"
  | "starting"
  | "recording"
  | "stopping"
  | "transcribing"
  | "closed";

export interface DictationLifecycle {
  phase: DictationPhase;
  attempt: number;
  mounted: boolean;
}

export const createDictationLifecycle = (): DictationLifecycle => ({
  phase: "idle",
  attempt: 0,
  mounted: true,
});

export const isClosed = (lifecycle: DictationLifecycle) => lifecycle.phase === "closed";
export const isStarting = (lifecycle: DictationLifecycle) => lifecycle.phase === "starting";
export const isAttempt = (lifecycle: DictationLifecycle, attempt: number) => lifecycle.attempt === attempt;

export const resetToIdle = (lifecycle: DictationLifecycle) => {
  const open = lifecycle.phase !== "closed";
  if (open) lifecycle.phase = "idle";
  lifecycle.attempt += 1;
  return open;
};

export const beginAttempt = (lifecycle: DictationLifecycle) => {
  const attempt = lifecycle.attempt + 1;
  lifecycle.attempt = attempt;
  lifecycle.phase = "starting";
  return attempt;
};

export const isAttemptCurrent = (
  lifecycle: DictationLifecycle,
  attempt: number,
  active: boolean,
  ownsLease: boolean,
) =>
  lifecycle.attempt === attempt &&
  lifecycle.phase === "starting" &&
  lifecycle.mounted &&
  active &&
  ownsLease;

export const markRecording = (lifecycle: DictationLifecycle) => {
  lifecycle.phase = "recording";
};

export const requestStop = (lifecycle: DictationLifecycle, send: boolean): "ignore" | "reset" | "stop" => {
  if (lifecycle.phase === "starting") return "reset";
  if (lifecycle.phase !== "recording") return "ignore";
  lifecycle.phase = send ? "transcribing" : "stopping";
  return "stop";
};

export const finishTranscription = (lifecycle: DictationLifecycle) => {
  if (lifecycle.phase === "closed") return false;
  lifecycle.phase = "idle";
  return true;
};

export const mount = (lifecycle: DictationLifecycle) => {
  lifecycle.mounted = true;
  if (lifecycle.phase === "closed") lifecycle.phase = "idle";
};

export const unmount = (lifecycle: DictationLifecycle) => {
  const phase = lifecycle.phase;
  lifecycle.mounted = false;
  lifecycle.phase = "closed";
  lifecycle.attempt += 1;
  return phase;
};

export const discardStream = (stream: MediaStream, current: MediaStream | null, stopStream: () => void) => {
  if (current === stream) stopStream();
  else stream.getTracks().forEach((t) => t.stop());
};

export const stopRecorderQuietly = (recorder: MediaRecorder | null) => {
  if (!recorder) return;
  try {
    recorder.stop();
  } catch (error) {
    console.warn("[audio-dictation] Could not stop the recorder", error instanceof Error ? error.name : "unknown");
  }
};

export const stopRecorderSafely = (recorder: MediaRecorder, onStop: () => void, onError: () => void) => {
  try {
    recorder.stop();
  } catch (error) {
    recorder.removeEventListener("stop", onStop);
    console.error("dictation: could not stop recording", error);
    onError();
  }
};

export const flushRecorder = (recorder: MediaRecorder) => {
  try {
    recorder.requestData();
  } catch (error) {
    console.warn("[audio-dictation] Could not flush the recorder", error instanceof Error ? error.name : "unknown");
  }
};

export const closeAudioContext = (context: AudioContext | null) => {
  if (context && context.state !== "closed") {
    void context.close().catch((error: unknown) => {
      console.warn("[audio-dictation] Could not close the audio context", error instanceof Error ? error.name : "unknown");
    });
  }
};

export const storeDeviceId = (deviceId: string) => {
  try {
    localStorage.setItem(DEVICE_STORAGE_KEY, deviceId);
  } catch (error) {
    console.warn("[audio-dictation] Could not save the microphone choice", error instanceof Error ? error.name : "unknown");
  }
};

export const clearStoredDeviceId = () => {
  try {
    localStorage.removeItem(DEVICE_STORAGE_KEY);
  } catch (error) {
    console.warn("[audio-dictation] Could not clear the microphone choice", error instanceof Error ? error.name : "unknown");
  }
};
