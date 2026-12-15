import OAuthSuccessClient from "./OAuthSuccessClient";
import { isValidRedirectUri } from "@/lib/oauth/redirect-uri";
import { verifySuccessRedirectToken } from "@/lib/signedRedirectToken";
import { cookies } from "next/headers";
import { SESSION_COOKIE, verifySession } from "@/lib/auth/session";
import { HTPR_10312_SIGN_OAUTH_SUCCESS_REDIRECT_FLAG } from "@/lib/flags/definitions/htpr-10312-sign-oauth-success-redirect";

type SearchParams = Promise<Record<string, string | string[] | undefined>> | Record<string, string | string[] | undefined>;

function first(value: string | string[] | undefined): string | null {
  const item = Array.isArray(value) ? value[0] : value;
  return typeof item === "string" ? item : null;
}

function matchesOAuthCode(redirectUri: string, oauthCode: string | null): boolean {
  if (!oauthCode) return true;
  try { return new URL(redirectUri).searchParams.get("code") === oauthCode; } catch { return false; }
}

export default async function OAuthSuccessPage({ searchParams }: { searchParams?: SearchParams }) {
  const params = (await searchParams) ?? {};
  const rawRedirectUri = first(params.redirect_uri);
  const sig = first(params.sig);
  const oauthCode = first(params.code);
  const cookieStore = await cookies();
  const session = verifySession(cookieStore.get(SESSION_COOKIE)?.value);
  const { isFeatureEnabled } = await import("@/lib/flags");
  const requireSigned = await isFeatureEnabled(HTPR_10312_SIGN_OAUTH_SUCCESS_REDIRECT_FLAG, session?.id ?? 0);
  const validFormat = rawRedirectUri && isValidRedirectUri(rawRedirectUri) ? rawRedirectUri : null;
  if (requireSigned) {
    const redirectUri = validFormat && verifySuccessRedirectToken(sig, validFormat) && matchesOAuthCode(validFormat, oauthCode) ? validFormat : null;
    return <OAuthSuccessClient redirectUri={redirectUri} oauthCode={oauthCode} />;
  }
  return <OAuthSuccessClient redirectUri={validFormat} oauthCode={oauthCode} />;
}
