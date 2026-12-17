"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import type { IProject } from "@/models/model";
import { useSetRecoilState } from "@/lib/state";
import { showGuestLoginAtom } from "@/store";
import { hasGuestBoardProgress } from "@/lib/demo/guestBoardBuild";

type Step = "choose" | "build" | "connect" | "explore";

type Props = {
  project: IProject | null;
  onSend: (prompt: string) => Promise<boolean>;
  fallback: ReactNode;
};

const GUEST_STARTERS = [
  { label: "Build a SaaS MVP", prompt: "Fill this board with real tasks to build a SaaS MVP." },
  { label: "Plan a product launch", prompt: "Fill this board with real tasks to plan a product launch." },
  { label: "Run a weekly sprint", prompt: "Fill this board with real tasks to run a weekly sprint." },
];

export const GUEST_AGENT_PROMPT = "Read https://app.hypertask.ai/getting-started.md and connect yourself to my Hypertask board.";

const choiceClass =
  "flex w-full min-w-0 flex-col items-start gap-0.5 rounded-[4px] border-thin border-border-light-gray-thin bg-kanban-active-cardbg p-2 text-left hover:bg-hover-active focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-icon-dark-gray";
const chipClass = "w-fit max-w-full rounded-[4px] bg-kanban-active-cardbg p-2 text-left text-content text-white-black hover:bg-hover-active disabled:opacity-50";
const backClass = "self-start min-h-8 px-2 text-meta text-text-light-gray hover:text-white-black";

export function GuestOnboardingSidebarGuide({ project, onSend, fallback }: Props) {
  const setShowGuestLogin = useSetRecoilState(showGuestLoginAtom);
  const [step, setStep] = useState<Step>("choose");
  const [starterSent, setStarterSent] = useState(false);
  const [copied, setCopied] = useState(false);
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  const saveBar = hasGuestBoardProgress(project, starterSent) && (
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-[4px] border-thin border-border-light-gray-thin bg-kanban-active-cardbg p-2">
      <p className="min-w-0 text-meta text-white-black">Your board is ready. Save it free to keep every card.</p>
      <button type="button" aria-label="Save board free" className="min-h-8 rounded-[4px] px-2 text-meta text-white-black hover:bg-hover-active" onClick={() => setShowGuestLogin(true)}>
        Save board free
      </button>
    </div>
  );

  if (step === "explore")
    return (
      <div className="flex h-full min-w-0 flex-grow flex-col text-white-black">
        <div className="min-h-0 flex-grow">{fallback}</div>
        {saveBar && <div className="px-3 pb-2">{saveBar}</div>}
      </div>
    );

  const sendStarter = async (prompt: string) => {
    if (sendingRef.current) return;
    sendingRef.current = true;
    setSending(true);
    try {
      if (await onSend(prompt)) setStarterSent(true);
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  const copyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(GUEST_AGENT_PROMPT);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  const backToChoices = (
    <button type="button" aria-label="Back to choices" className={backClass} onClick={() => setStep("choose")}>
      ← Back to choices
    </button>
  );

  return (
    <div className="flex h-full min-w-0 flex-grow flex-col justify-end gap-2 overflow-y-auto px-3 pb-2 text-white-black">
      {saveBar}
      {step === "choose" && (
        <>
          <p className="px-2 text-content">Try your board live. What do you want to build?</p>
          <button type="button" aria-label="Build a board for my project" className={choiceClass} onClick={() => setStep("build")}>
            <span className="text-content text-white-black">Build a board for my project</span>
            <span className="text-meta text-text-light-gray">Pick a starter and watch the cards appear</span>
          </button>
          <button type="button" aria-label="See how coding agents connect" className={choiceClass} onClick={() => setStep("connect")}>
            <span className="text-content text-white-black">See how coding agents connect</span>
            <span className="text-meta text-text-light-gray">Claude Code, Cursor, or Codex with one prompt</span>
          </button>
          <button type="button" aria-label="Just explore the sample board" className={choiceClass} onClick={() => setStep("explore")}>
            <span className="text-content text-white-black">Just explore the sample board</span>
          </button>
        </>
      )}
      {step === "build" && (
        <>
          {backToChoices}
          <p className="px-2 text-content">What are you working on? Pick one or type below.</p>
          {GUEST_STARTERS.map((starter) => (
            <button key={starter.label} type="button" aria-label={starter.label} disabled={sending} className={chipClass} onClick={() => void sendStarter(starter.prompt)}>
              {starter.label}
            </button>
          ))}
        </>
      )}
      {step === "connect" && (
        <>
          {backToChoices}
          <p className="px-2 text-content">Paste this into your coding agent:</p>
          <p className="min-w-0 break-words rounded-[4px] border-thin border-border-light-gray-thin bg-kanban-active-cardbg p-2 text-meta text-text-light-gray">{GUEST_AGENT_PROMPT}</p>
          <button type="button" aria-label={copied ? "Copied" : "Copy agent prompt"} className={chipClass} onClick={() => void copyPrompt()}>
            {copied ? "Copied" : "Copy agent prompt"}
          </button>
        </>
      )}
    </div>
  );
}
