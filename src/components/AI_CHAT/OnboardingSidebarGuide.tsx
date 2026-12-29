"use client";

import { lazy, Suspense, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Check, Copy } from "lucide-react";
import { useConnectAgentOverlay } from "@/hooks/useConnectAgentOverlay";
import { useFlag } from "@/hooks/useFlag";
import { HTPR_10417_SIDEBAR_ONBOARDING_FLAG } from "@/lib/flags/definitions/htpr-10417-sidebar-onboarding";
import { AGENT_ONBOARDING_PROMPT, COPY_FEEDBACK_MS } from "@/lib/onboarding/agentPromptCopy";
import { writeTextToClipboard } from "@/lib/utils/clipboard";
import { clearSidebarOnboardingWelcome, hasSidebarOnboardingWelcome, subscribeSidebarOnboardingWelcome } from "@/lib/aiChat/guestAutoOpen";
import type { ProjectId } from "@/lib/ids";

const ConnectAIOnboardingScreen = lazy(() =>
  import("@/components/PageComponents/Onboarding/Screens/ConnectAIOnboardingScreen").then((module) => ({ default: module.ConnectAIOnboardingScreen })),
);

type Step = "choose" | "connect" | "build" | "connected";

type Props = {
  projectId: number;
  userId: number;
  onSend: (prompt: string) => Promise<boolean>;
  fallback: ReactNode;
};

const BOARD_STARTERS = [
  { label: "Build a SaaS MVP", prompt: "Fill this board with real tasks to build a SaaS MVP." },
  { label: "Manage a client CRO roadmap", prompt: "Fill this board with real tasks to manage a client CRO roadmap." },
  { label: "Run an engineering sprint", prompt: "Fill this board with real tasks to run an engineering sprint." },
];

const choiceClass =
  "flex w-full min-w-0 flex-col items-start gap-0.5 rounded-[4px] border-thin border-border-light-gray-thin bg-kanban-active-cardbg p-2 text-left hover:bg-hover-active focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-icon-dark-gray disabled:opacity-50";
const backClass = "self-start min-h-8 px-2 text-meta text-text-light-gray hover:text-white-black";
const cardClass = "flex min-w-0 flex-col gap-2 rounded-[4px] border-thin border-border-light-gray-thin bg-kanban-active-cardbg p-2";
const primaryClass =
  "flex min-h-8 w-full min-w-0 items-center justify-center gap-1.5 rounded-[4px] border-thin border-border-light-gray-thin px-2 text-content text-white-black hover:bg-hover-active focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-icon-dark-gray disabled:opacity-50";
const FIRST_TASK_PROMPT = "Show me my board and suggest my first task.";

function subscribeToVisibility(onChange: () => void) {
  document.addEventListener("visibilitychange", onChange);
  return () => document.removeEventListener("visibilitychange", onChange);
}

function usePageVisible() {
  return useSyncExternalStore(subscribeToVisibility, () => !document.hidden, () => true);
}

export function OnboardingSidebarGuide({ projectId, userId, onSend, fallback }: Props) {
  const sidebarOnboardingEnabled = useFlag(HTPR_10417_SIDEBAR_ONBOARDING_FLAG);
  const queryClient = useQueryClient();
  const connectOverlay = useConnectAgentOverlay(projectId, userId, sidebarOnboardingEnabled);
  const welcomeRequested = useSyncExternalStore(subscribeSidebarOnboardingWelcome, () => hasSidebarOnboardingWelcome(projectId as ProjectId), () => false);
  const [seen, setSeen] = useState(
    () => queryClient.getQueryData<{ eligible?: boolean }>(["connect-agent-overlay", userId, projectId])?.eligible === true,
  );
  if (connectOverlay.open && !seen) setSeen(true);
  const guideVisible = connectOverlay.open || welcomeRequested || (seen && connectOverlay.blocked);
  const closeGuide = async () => {
    clearSidebarOnboardingWelcome(projectId as ProjectId);
    await connectOverlay.close();
    setSeen(false);
  };
  return sidebarOnboardingEnabled && guideVisible ? <GuideSteps close={closeGuide} onSend={onSend} /> : <>{fallback}</>;
}

function CopyPromptButton() {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    if (!(await writeTextToClipboard(AGENT_ONBOARDING_PROMPT))) return;
    clearTimeout(timer.current);
    setCopied(true);
    timer.current = setTimeout(() => setCopied(false), COPY_FEEDBACK_MS);
  };
  const Icon = copied ? Check : Copy;
  return (
    <button type="button" aria-label="Copy agent prompt" className={primaryClass} onClick={() => void copy()}>
      <Icon className="size-4 shrink-0" aria-hidden />
      <span aria-live="polite">{copied ? "Copied" : "Copy prompt"}</span>
    </button>
  );
}

function GuideSteps({ close, onSend }: { close: () => Promise<void>; onSend: Props["onSend"] }) {
  const [step, setStep] = useState<Step>("choose");
  const [dismissing, setDismissing] = useState(false);
  const [error, setError] = useState("");
  const dismissingRef = useRef(false);
  const pageVisible = usePageVisible();

  const dismiss = async () => {
    if (dismissingRef.current) return;
    dismissingRef.current = true;
    setDismissing(true);
    setError("");
    try {
      const response = await fetch("/api/users/ai-connection-status?mode=overlay", { method: "POST" });
      if (!response.ok) throw new Error();
      await close();
    } catch {
      setError("Could not dismiss. Please try again.");
    } finally {
      dismissingRef.current = false;
      setDismissing(false);
    }
  };

  const sendStarter = async (prompt: string) => {
    if (await onSend(prompt)) await dismiss();
  };

  const backToChoices = (
    <button type="button" className={backClass} onClick={() => setStep("choose")}>
      ← Back to choices
    </button>
  );

  return (
    <div className="flex h-full min-w-0 flex-grow flex-col justify-end gap-2 overflow-y-auto px-3 pb-2 text-white-black">
      {step === "choose" && (
        <>
          <p className="px-2 text-content">Your board is live. How do you want to start?</p>
          <button type="button" aria-label="Connect my coding agent" className={choiceClass} onClick={() => setStep("connect")}>
            <span className="text-content text-white-black">Connect my coding agent</span>
            <span className="text-meta text-text-light-gray">Claude Code, Cursor, Codex, or ChatGPT in one command</span>
          </button>
          <button type="button" aria-label="Build a board for my project" className={choiceClass} onClick={() => setStep("build")}>
            <span className="text-content text-white-black">Build a board for my project</span>
            <span className="text-meta text-text-light-gray">Tell me one sentence and I will populate real tasks</span>
          </button>
          <button type="button" className={choiceClass} disabled={dismissing} onClick={() => void dismiss()}>
            <span className="text-content text-white-black">Just let me look around</span>
          </button>
        </>
      )}
      {step === "connect" && (
        <>
          {backToChoices}
          <div className={cardClass}>
            <div className="flex min-w-0 flex-col">
              <span className="text-content text-white-black">One-prompt setup</span>
              <span className="text-meta text-text-light-gray">Paste into Claude Code, Codex, or Cursor</span>
            </div>
            <CopyPromptButton />
          </div>
          <div className="min-w-0">
            <Suspense fallback={null}>
              <ConnectAIOnboardingScreen compact visible={pageVisible} overlay onConnected={() => setStep("connected")} onNextScreen={() => void dismiss()} />
            </Suspense>
          </div>
        </>
      )}
      {step === "connected" && (
        <>
          <p className="px-2 text-content">Agent connected</p>
          <details className={cardClass}>
            <summary className="cursor-pointer text-meta text-text-light-gray">Setup · connected</summary>
            <CopyPromptButton />
          </details>
          <button type="button" aria-label="Start first task" className={primaryClass} disabled={dismissing} onClick={() => void sendStarter(FIRST_TASK_PROMPT)}>
            Start first task
          </button>
          <button type="button" aria-label="Dismiss guide" className={backClass} disabled={dismissing} onClick={() => void dismiss()}>
            Dismiss guide
          </button>
        </>
      )}
      {step === "build" && (
        <>
          {backToChoices}
          <p className="px-2 text-content">What are you working on? Pick one or type below.</p>
          {BOARD_STARTERS.map((starter) => (
            <button
              key={starter.label}
              type="button"
              disabled={dismissing}
              className="w-fit max-w-full rounded-[4px] bg-kanban-active-cardbg p-2 text-left text-content text-white-black hover:bg-hover-active disabled:opacity-50"
              onClick={() => void sendStarter(starter.prompt)}
            >
              {starter.label}
            </button>
          ))}
        </>
      )}
      {error && <p role="alert" className="px-2 text-meta text-text-light-gray">{error}</p>}
    </div>
  );
}
