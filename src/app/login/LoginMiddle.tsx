"use client";

import { cn } from "@/utils/undoActions/helperFuncs";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  FormEvent,
  Suspense,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";
import EmailAuth, { EmailAuthStyleConfig } from "./EmailAuth";
import LoginButton from "./LoginButton";
import authConfig from "@/lib/configs/auth.config";
import { authClient } from "@/lib/auth/betterAuthClient";
import {
  parseSafeReturnTo,
  POST_LOGIN_REDIRECT_STORAGE_KEY,
} from "@/lib/auth/safeReturnTo";

export const emailAuthStyleConfig: EmailAuthStyleConfig = {
  container: "w-full",
  card: "rounded-lg border-2 border-[#4c5362] p-6",
  iconWrapper: "mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-white/20",
  icon: "h-8 w-8 text-white",
  input:
    "h-12 w-full rounded-full border-thin border-[#4c5362] bg-[#212429] px-[22px] py-0 text-base text-white placeholder:text-[#8e9093] transition-colors focus-visible:border-[#8e9093] focus-visible:outline-none sm:text-[15px]",
  buttonPrimary:
    "h-12 w-full rounded-lg bg-[#333B47] px-4 py-0 text-[15px] font-medium text-white transition-colors hover:bg-[#4f5766] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#8e9093] disabled:cursor-not-allowed disabled:opacity-50",
  buttonSecondary:
    "h-12 w-full rounded-lg bg-[#333B47] px-4 py-0 text-[15px] font-medium text-white transition-colors hover:bg-[#4f5766] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#8e9093] disabled:cursor-not-allowed disabled:opacity-50",
  error:
    "rounded-lg border-thin border-red-500/20 bg-red-900/20 p-3 text-left text-content text-red-400",
  text: "text-[#8e9093]",
  textSecondary: "text-[#8e9093] hover:text-white",
  heading: "text-white",
  emphasis: "font-semibold text-white",
  link: "inline-flex items-center gap-1.5 text-content text-[#8e9093] transition-colors hover:text-white",
};

export const boatEmailAuthStyleConfig: EmailAuthStyleConfig = {
  container: "w-full",
  card: "w-full",
};

interface LoginMiddleProps {
  invite?: boolean;
  serifClassName: string;
  boatDevModel?: boolean;
  agentCodeSignIn?: boolean;
  passkeyFromFirstPaint?: boolean;
}

export const LoginMiddle = ({ serifClassName, boatDevModel = false, agentCodeSignIn = false, passkeyFromFirstPaint = false }: LoginMiddleProps) => {
  const [showEmailForm, setShowEmailForm] = useState(false);
  const [email, setEmail] = useState("");
  const [isAppShell, setIsAppShell] = useState(false);
  const [isPasskeySupported, setIsPasskeySupported] = useState(passkeyFromFirstPaint);
  const [isPasskeyLoading, setIsPasskeyLoading] = useState(false);
  const [passkeyError, setPasskeyError] = useState<string | null>(null);
  const [returnTo, setReturnTo] = useState<string | null>(null);
  const searchParams = useSearchParams();
  const router = useRouter();

  useEffect(() => {
    setIsPasskeySupported(
      typeof window !== "undefined" && !!window.PublicKeyCredential,
    );
  }, []);

  const oauthParams = useMemo(() => {
    const params = new URLSearchParams();
    const hasOAuthParams =
      searchParams?.has("client_id") && searchParams?.has("redirect_uri");
    if (hasOAuthParams) {
      searchParams?.forEach((value, key) => {
        params.set(key, value);
      });
    }
    return params;
  }, [searchParams]);

  const hasOAuthParams = oauthParams.toString().length > 0;

  const handlePasskeySignIn = async () => {
    setPasskeyError(null);
    setIsPasskeyLoading(true);

    try {
      const { error } = await authClient.signIn.passkey();
      if (error) {
        setPasskeyError(
          error.message || "Passkey sign-in failed. Please try again.",
        );
        return;
      }

      const bridge = await fetch("/api/auth/bridge-legacy-session", {
        method: "POST",
        credentials: "include",
      });
      if (!bridge.ok) {
        setPasskeyError("Unable to complete sign-in. Please try again.");
        return;
      }

      if (hasOAuthParams) {
        router.push(`/oauth/authorize?${oauthParams.toString()}`);
        return;
      }

      const { hasProjects } = await bridge
        .json()
        .catch(() => ({ hasProjects: true }));
      const storedRedirect = sessionStorage.getItem(
        POST_LOGIN_REDIRECT_STORAGE_KEY,
      );
      if (storedRedirect) {
        sessionStorage.removeItem(POST_LOGIN_REDIRECT_STORAGE_KEY);
      }
      window.location.assign(
        storedRedirect ??
          (hasProjects === false
            ? "/onboarding"
            : authConfig.redirect.afterLogin),
      );
    } catch (error) {
      setPasskeyError(
        error instanceof Error
          ? error.message
          : "Passkey sign-in failed. Please try again.",
      );
    } finally {
      setIsPasskeyLoading(false);
    }
  };

  useEffect(() => {
    if (hasOAuthParams) return;
    const safe = parseSafeReturnTo(searchParams?.get("returnTo"));
    if (safe) {
      sessionStorage.setItem(POST_LOGIN_REDIRECT_STORAGE_KEY, safe);
      setReturnTo(safe);
    }
  }, [hasOAuthParams, searchParams]);

  useEffect(() => {
    if (!hasOAuthParams) return;

    const checkAuth = () => {
      const cookies = document.cookie.split(";");
      const userCookie = cookies.find((cookie) =>
        cookie.trim().startsWith("nookies_user="),
      );

      if (userCookie) {
        try {
          const userData = JSON.parse(
            decodeURIComponent(userCookie.split("=")[1]),
          );
          if (userData?.id && userData?.email) {
            router.push(`/oauth/authorize?${oauthParams.toString()}`);
          }
        } catch {
        }
      }
    };

    checkAuth();

    const interval = setInterval(checkAuth, 500);
    return () => clearInterval(interval);
  }, [hasOAuthParams, oauthParams, router]);

  useEffect(() => {
    if (
      typeof navigator !== "undefined" &&
      navigator.userAgent.includes("HypertaskApp")
    ) {
      setIsAppShell(true);
      setShowEmailForm(true);
    }
  }, []);

  useLayoutEffect(() => {
    if (typeof window === "undefined") return;

    const urlParams = new URLSearchParams(window.location.search);
    const token = urlParams.get("token");

    console.log(
      "🔍 LoginMiddle useLayoutEffect - token:",
      token ? "found" : "not found",
    );
    console.log(
      "🔍 LoginMiddle useLayoutEffect - full URL:",
      window.location.href,
    );

    if (token || urlParams.get("authError") === "account_not_found") {
      console.log(
        "🔗 JWT email token detected in LoginMiddle, showing email form",
      );
      setShowEmailForm(true);
    }
  }, []);

  const openEmailForm = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setShowEmailForm(true);
  };

  if (boatDevModel) {
    return (
      <>
        <h1 className="mb-3 text-heading font-medium text-white-black">
          {hasOAuthParams ? "Authorize MCP Client" : "Sign in to Hypertask"}
        </h1>
        <p className="mb-6 text-content text-text-light-gray">
          {hasOAuthParams
            ? "Sign in to authorize access to your Hypertask account."
            : "For people. Choose how you sign in."}
        </p>

        {searchParams?.get("authError") === "google_signup_disabled" && (
          <p className="text-content text-destructive" role="alert">
            Google sign-in didn&apos;t work. Please try again, or sign in with your email.
          </p>
        )}

        {showEmailForm ? (
          <div className="w-full">
            <Suspense
              fallback={
                <div className="animate-pulse space-y-3">
                  <div className="h-12 rounded-sm bg-active-list-element" />
                  <div className="h-12 rounded-sm bg-shadcn-primary" />
                </div>
              }
            >
              <EmailAuth initialEmail={email} styleConfig={boatEmailAuthStyleConfig} />
            </Suspense>
            {!isAppShell && (
              <button type="button" onClick={() => setShowEmailForm(false)} className="mt-4 text-content text-text-light-gray transition-colors hover:text-white-black">
                ← Back to login options
              </button>
            )}
          </div>
        ) : (
          <>
            {!isAppShell && (
              <LoginButton
                size="small"
                label="Continue with Google"
                callbackURL={returnTo ?? undefined}
                className="!h-12 !w-full !gap-2.5 !rounded-sm !border !border-border-light-gray-thin !bg-cardBackground !p-0 !text-white-black transition-colors duration-150 hover:!bg-hover-active"
                iconClassName="!h-[18px] !w-[18px]"
                labelClassName="!text-[15px]"
              />
            )}

            <div aria-hidden="true" className="my-5 flex items-center gap-3 text-meta text-text-light-gray before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border">
              OR
            </div>

            <form onSubmit={openEmailForm}>
              <input
                type="email"
                inputMode="email"
                autoComplete="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="Enter your personal or work email"
                aria-label="Email address"
                className="mb-3 h-12 w-full rounded-sm border-0 bg-active-list-element px-4 text-base text-white-black sm:text-content outline-none transition-colors placeholder:text-text-light-gray focus-visible:ring-1 focus-visible:ring-border"
              />
              <button type="submit" className="flex h-12 w-full items-center justify-center rounded-sm bg-shadcn-primary text-content font-medium text-primary-foreground transition-colors hover:opacity-90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border">
                Continue with email
              </button>

              {isPasskeySupported && !isAppShell && (
                <button
                  type="button"
                  onClick={() => void handlePasskeySignIn()}
                  disabled={isPasskeyLoading}
                  className="mt-3 flex h-12 w-full items-center justify-center rounded-sm bg-active-list-element text-content font-medium text-white-black transition-colors hover:bg-hover-active focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {isPasskeyLoading ? "Signing in…" : "Sign in with a passkey"}
                </button>
              )}

              {passkeyError && (
                <p className="text-content text-destructive" role="alert">
                  {passkeyError}
                </p>
              )}
            </form>
          </>
        )}

        {agentCodeSignIn && (
          <div className="mt-6 border-t border-border-light-gray-thin pt-6">
            <Link href="/login/agent" className="flex min-h-12 w-full items-center justify-center rounded-sm border border-border-light-gray-thin text-content font-medium text-white-black transition-colors hover:bg-hover-active focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border">
              Sign in an agent
            </Link>
            <p className="mt-2 text-meta text-text-light-gray">Connect your agent with a sign-in code.</p>
          </div>
        )}

        <p className="mt-6 text-pretty text-center text-meta leading-relaxed text-text-light-gray">
          By continuing, you agree to Hypertask&rsquo;s{" "}
          <a href="https://hypertask.ai/terms" target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 transition-colors hover:text-white-black">Terms&nbsp;of&nbsp;Service</a>{" "}
          and acknowledge our{" "}
          <a href="https://hypertask.ai/privacy" target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 transition-colors hover:text-white-black">Privacy&nbsp;Policy</a>.
        </p>
      </>
    );
  }

  return (
    <>
      <h1
        className={cn(
          serifClassName,
          "mb-3.5 text-balance text-[clamp(2.5rem,3.2vw,3.25rem)] font-medium leading-[1.08] tracking-[-0.02em] text-white",
        )}
      >
        {hasOAuthParams ? (
          "Authorize MCP Client"
        ) : (
          <>
            Free collaborative project boards for the{" "}
            <em className="font-normal italic">agent&nbsp;era</em>
          </>
        )}
      </h1>
      <p className="mb-9 text-pretty text-[15px] leading-[1.55] text-[#8e9093]">
        {hasOAuthParams
          ? "Sign in to authorize access to your Hypertask account."
          : "AI-driven task management that keeps your team shipping. Free to join, seconds to start."}
      </p>

      {searchParams?.get("authError") === "google_signup_disabled" && (
        <p className="text-content text-destructive" role="alert">
          Google sign-in didn&apos;t work. Please try again, or sign in with your email.
        </p>
      )}

      {showEmailForm ? (
        <div className="w-full">
          <Suspense
            fallback={
              <div className="animate-pulse space-y-3">
                <div className="h-12 rounded-full bg-[#212429]" />
                <div className="h-12 rounded-lg bg-[#333B47]" />
              </div>
            }
          >
            <EmailAuth
              initialEmail={email}
              styleConfig={emailAuthStyleConfig}
            />
          </Suspense>
          {!isAppShell && (
            <button
              type="button"
              onClick={() => setShowEmailForm(false)}
              className="mt-4 text-[14px] text-[#8e9093] transition-colors hover:text-white"
            >
              ← Back to login options
            </button>
          )}
        </div>
      ) : (
        <>
          {!isAppShell && (
            <LoginButton
              size="small"
              label="Continue with Google"
              className="!h-12 !w-full !gap-2.5 !rounded-lg !bg-white !p-0 !text-[#0e0e0e] transition-colors duration-150 hover:!bg-[#d9d9d9]"
              iconClassName="!h-[18px] !w-[18px]"
              labelClassName="!text-[15px]"
            />
          )}

          <div
            aria-hidden="true"
            className="my-[22px] flex items-center gap-3.5 text-[11px] tracking-[0.12em] text-[#8e9093] before:h-px before:flex-1 before:bg-[rgba(76,83,98,0.55)] after:h-px after:flex-1 after:bg-[rgba(76,83,98,0.55)]"
          >
            OR
          </div>

          <form onSubmit={openEmailForm}>
            <input
              type="email"
              inputMode="email"
              autoComplete="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="Enter your personal or work email"
              aria-label="Email address"
              className="mb-3 h-12 w-full rounded-full border border-[#4c5362] bg-[#212429] px-[22px] text-[15px] text-white outline-none transition-colors placeholder:text-[#8e9093] focus:border-[#8e9093]"
            />
            <button
              type="submit"
              className="flex h-12 w-full items-center justify-center rounded-lg bg-[#333B47] text-[15px] font-medium text-white transition-colors duration-150 hover:bg-[#4f5766] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#8e9093]"
            >
              Continue with email
            </button>

            {isPasskeySupported && !isAppShell && (
              <button
                type="button"
                onClick={() => void handlePasskeySignIn()}
                disabled={isPasskeyLoading}
                className="mt-3 flex h-12 w-full items-center justify-center rounded-lg bg-[#333B47] text-[15px] font-medium text-white transition-colors duration-150 hover:bg-[#4f5766] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#8e9093] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {isPasskeyLoading ? "Signing in…" : "Sign in with a passkey"}
              </button>
            )}

            {passkeyError && (
              <p className="text-content text-red-400" role="alert">
                {passkeyError}
              </p>
            )}
          </form>
        </>
      )}

      <p className="mt-[26px] text-pretty text-center text-[12px] leading-[1.6] text-[#8e9093]">
        By continuing, you agree to Hypertask&rsquo;s{" "}
        <a
          href="https://hypertask.ai/terms"
          target="_blank"
          rel="noopener noreferrer"
          className="underline underline-offset-2 transition-colors hover:text-white"
        >
          Terms&nbsp;of&nbsp;Service
        </a>{" "}
        and acknowledge our{" "}
        <a
          href="https://hypertask.ai/privacy"
          target="_blank"
          rel="noopener noreferrer"
          className="underline underline-offset-2 transition-colors hover:text-white"
        >
          Privacy&nbsp;Policy
        </a>.
      </p>
    </>
  );
};
