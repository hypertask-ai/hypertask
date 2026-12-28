import OAuthSuccessClient from "./OAuthSuccessClient";
import { isValidRedirectUri } from "@/lib/oauth/redirect-uri";
import { verifySuccessRedirectToken } from "@/lib/signedRedirectToken";
import { cookies } from "next/headers";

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
  const validFormat = rawRedirectUri && isValidRedirectUri(rawRedirectUri) ? rawRedirectUri : null;
  {
    const redirectUri = validFormat && verifySuccessRedirectToken(sig, validFormat) && matchesOAuthCode(validFormat, oauthCode) ? validFormat : null;
    return <OAuthSuccessClient redirectUri={redirectUri} oauthCode={oauthCode} />;
  }
}
