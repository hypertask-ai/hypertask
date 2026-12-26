import { readThemeVisibility } from "@/lib/themeVisibilityServer";
import { HTPR_8054_GRAPHITE_2_FLAG } from "@/lib/flags/definitions/htpr-8054-graphite-2";
import { HTPR_9000_SQUARE_CORNERS_FLAG } from "@/lib/flags/definitions/htpr-9000-square-corners";
import "@/styles/globals.scss";
import "@/styles/tailwindThemes/rounded.css";
import "@/styles/tailwindThemes/graphite-2.css";
import "../../tokens.css";
import "@/styles/tiptap.module.scss";
import "@/styles/messageItem.scss";
import { cookies, headers } from "next/headers";
import Script from "next/script";
import Provider from "@/utils/Providers";
import { FeatureFlagProvider, SubscribedFeatureFlagProvider } from "@/hooks/useFlag";
import PostHogAnalytics from "@/components/Analytics/PostHogAnalytics";
import { SpeedInsights } from "@vercel/speed-insights/next";
import ClientErrorReporter from "@/components/ErrorBoundary/ClientErrorReporter";
import { AiChipEventRecorder } from "@/lib/ai/AiChipEventRecorder";
import DeploySkewGuard from "@/components/System/DeploySkewGuard";
import FilesImageFallback from "@/components/FilesImageFallback";
import { isMobileDevice } from "@/utils/serverActions";
import authConfig from "@/lib/configs/auth.config";
import { DIV_ID_CONSTANTS } from "@/lib/configs/general.config";
import { inter } from "@/lib/fonts/inter";
import { newsreader } from "@/lib/fonts/newsreader";
import { HTPR_9932_DEFER_STARTUP_EXTRAS_FLAG } from "@/lib/flags/keys";
import { isFeatureEnabled } from "@/lib/flags";
import { ibmPlexSans } from "@/lib/fonts/ibmPlexSans";
import { SESSION_COOKIE, verifySession } from "@/lib/auth/session";
import {
  normalizeThemePreference,
  availableThemePreference,
  resolvedThemeDomMetadata,
  resolveInitialThemeColor,
  resolveThemePreference,
} from "@/lib/themePreferences";
import { buildThemeBootScript } from "@/lib/themeBootScript";
import { buildEarlyAppShellBootstrapScript } from "@/lib/appShellBootstrap/client";
import { getServerBoardDocument } from "@/lib/firstScreen/serverBoardDocument";
import { getServerInboxDocument } from "@/lib/firstScreen/serverInboxDocument";
import { getServerTicketShell } from "@/lib/firstScreen/serverTicketShell";
import { getFirstVisitFlagSeed } from "@/lib/firstScreen/serverFlags";
import type { FirstScreenFlags } from "@/lib/firstScreen/contract";
import { HTPR_9919_BATCH_LAYOUT_FLAGS_FLAG } from "@/lib/flags/definitions/htpr-9919-batch-layout-flags";
import { resolveLayoutFlags } from "@/lib/firstScreen/layoutFlags";
import type { BoardDisplay } from "@/lib/firstScreen/boardDisplay";
import { buildTicketSidebarBootScript, TICKET_SIDEBAR_BOOT_CSS } from "@/lib/ticketSidebarBoot";

export async function generateViewport() {
  const device = await isMobileDevice();
  const phoneZoom = device.isMobile;

  return {
    width: "device-width",
    initialScale: 1,
    maximumScale: device.isMobile ? 1 : 5,
    userScalable: device.isMobile ? false : true,
    minimumScale: device.isMobile ? 1 : 0.5,
    viewportFit: "cover",
    height: "device-height",
    interactiveWidget: "resizes-content",
    ...(phoneZoom && { maximumScale: 5, userScalable: true }),
  };
}

export default async function RootLayout(
  {
    children,
  }: {
    children: React.ReactNode;
  }
) {
  const cookieStore = await cookies();
  const analyticsSession = verifySession(
    cookieStore.get(SESSION_COOKIE)?.value,
  );
  const firstScreenPromise = Promise.all([isMobileDevice(), getServerBoardDocument(), getServerInboxDocument(), getServerTicketShell()]);
  const identifyEventIds = Boolean(analyticsSession);
  const [batchLayoutFlags, squareCorners] = await Promise.all([
    isFeatureEnabled(HTPR_9919_BATCH_LAYOUT_FLAGS_FLAG, analyticsSession?.id ?? -1),
    isFeatureEnabled(HTPR_9000_SQUARE_CORNERS_FLAG, analyticsSession?.id ?? -1),
  ]);
  const [device, boardDocument, inboxDocument, ticketShellCandidate] = await firstScreenPromise;
  const batched = batchLayoutFlags
    ? await resolveLayoutFlags(analyticsSession?.id ?? null, device.isMobile, [boardDocument, inboxDocument, ticketShellCandidate])
    : null;
  const phoneZoom = batched ? batched.phoneZoom : device.isMobile;
  const ticketShellEnabled = batched ? batched.ticketShellEnabled : true;
  const shellSeed = !ticketShellEnabled ? null : batched ? ticketShellCandidate : await getServerTicketShell();
  const firstScreen = boardDocument ?? inboxDocument;
  let flagSeed: FirstScreenFlags | null = null;
  if (analyticsSession && !firstScreen && !shellSeed) {
    try {
      const requestHeaders = await headers();
      if (requestHeaders.get("rsc") !== "1" && (batched ? batched.firstVisitFlagSeedFlag : true)) {
        flagSeed = await getFirstVisitFlagSeed(analyticsSession.id);
      }
    } catch {}
  }
  const analyticsIsGuest =
    analyticsSession?.email?.endsWith("@demo.hypertask.ai") ?? false;
  const chipEventsFlag = batched ? batched.chipEventsFlag : true;
  const seededDeferStartupExtras =
    firstScreen?.flags?.values?.[HTPR_9932_DEFER_STARTUP_EXTRAS_FLAG]
    ?? shellSeed?.flags?.values?.[HTPR_9932_DEFER_STARTUP_EXTRAS_FLAG]
    ?? flagSeed?.values?.[HTPR_9932_DEFER_STARTUP_EXTRAS_FLAG];
  const deferStartupExtras = typeof seededDeferStartupExtras === "boolean"
    ? seededDeferStartupExtras
    : batched
      ? false
      : await isFeatureEnabled(HTPR_9932_DEFER_STARTUP_EXTRAS_FLAG, analyticsSession?.id ?? -1);

  const sidebarFirstPaint = batched ? batched.sidebarFirstPaint : analyticsSession ? true : false;
  const sidebarFlags = !analyticsSession || !sidebarFirstPaint ? null : batched ? [batched.keepAiChatClosed, batched.manualChat] : await Promise.all([
    Promise.resolve(true),
    Promise.resolve(true),
  ]);
  const [keepAiChatClosed = false, manualChat = false] = sidebarFlags ?? [];
  let autoOpenSwitchesUserId: number | null = null;
  if (analyticsSession && sidebarFlags && (batched ? batched.autoOpenSwitches : true)) {
    autoOpenSwitchesUserId = analyticsSession.id;
  }

  const theme = cookieStore.get(authConfig.cookies.theme) ?? {
    value: authConfig.cookies.defaultTheme,
    name: authConfig.cookies.theme,
  };
  const themeUserId = analyticsSession?.id ?? -1;
  const [roundedEnabled, graphite2Enabled, visibility] = batched ? [batched.roundedEnabled, batched.graphite2Enabled, batched.visibility] as const : await Promise.all([
    Promise.resolve(false),
    isFeatureEnabled(HTPR_8054_GRAPHITE_2_FLAG, themeUserId),
    readThemeVisibility(themeUserId),
  ]);
  const flagReaderSubscribe = batched ? batched.flagReaderSubscribe : true;
  const themeValue = availableThemePreference(normalizeThemePreference(theme.value, roundedEnabled, graphite2Enabled, visibility.restore), roundedEnabled, graphite2Enabled, visibility);
  const systemLightTheme = resolveThemePreference("system", "light");
  const systemDarkTheme = resolveThemePreference("system", "dark");
  const initialThemeColor = resolveInitialThemeColor(themeValue);
  const initialResolvedTheme = resolveThemePreference(themeValue, "dark");
  const themeClassName = themeValue === "system"
    ? "system"
    : resolvedThemeDomMetadata[initialResolvedTheme].classes.join(" ");

  return (
    <html
      lang="en"
      data-phone-zoom={phoneZoom ? "true" : undefined}
      data-task-box-outlines="1"
      suppressHydrationWarning
      className={`${themeClassName} ${inter.variable} ${newsreader.variable} ${ibmPlexSans.variable} ${inter.className}`}
      data-theme={themeValue === "rounded" ? initialResolvedTheme : themeValue}
    >
      <head>
        <script
          id="ht-cached-task-history"
          dangerouslySetInnerHTML={{
            __html: "window.addEventListener('popstate',function(event){window.dispatchEvent(new CustomEvent('cached-task-detail-popstate',{detail:event}));},true);",
          }}
        />
        <meta
          name="theme-color"
          content={initialThemeColor}
          suppressHydrationWarning
        />
        <script
          dangerouslySetInnerHTML={{
            __html: buildThemeBootScript(
              authConfig.cookies.theme,
              systemLightTheme,
              systemDarkTheme,
              roundedEnabled,
              graphite2Enabled,
              visibility,
              squareCorners,
            ),
          }}
        />
        <script
          dangerouslySetInnerHTML={{
            __html:
              "(function(){try{var s=JSON.parse(localStorage.getItem('recoil-persist')||'{}');var el=document.documentElement;if(s.appShellRail===false){el.style.setProperty('--app-shell-rail-w','0px');el.setAttribute('data-rail','off');}else if(s.appShellRailExpanded===true){el.style.setProperty('--app-shell-rail-w','130px');el.setAttribute('data-rail','wide');}}catch(e){}})();",
          }}
        />
        {sidebarFlags && (
          <>
            <style dangerouslySetInnerHTML={{ __html: TICKET_SIDEBAR_BOOT_CSS }} />
            <script
              dangerouslySetInnerHTML={{
                __html: buildTicketSidebarBootScript({
                  keepClosed: keepAiChatClosed,
                  overlayTicket: true,
                  autoOpenSwitches: autoOpenSwitchesUserId !== null,
                  manualChat,
                  userId: autoOpenSwitchesUserId,
                }),
              }}
            />
          </>
        )}
        <meta
          name="description"
          content="Hypertask - AI-powered Project Boards"
        />
      </head>
      <body style={{fontFamily:"inherit !important"}} id={DIV_ID_CONSTANTS.bodyLayout}>
        <div id="portal-root"></div>
        {analyticsSession ? (
          <script
            id="ht-early-app-shell-bootstrap"
            dangerouslySetInnerHTML={{
              __html: buildEarlyAppShellBootstrapScript({
                accountId: analyticsSession.id,
                betterAuthEnabled: process.env.BETTER_AUTH_ENABLED === "1",
              }),
            }}
          />
        ) : null}
        <FilesImageFallback />
        <ClientErrorReporter />
        {chipEventsFlag && analyticsSession && !analyticsIsGuest ? <AiChipEventRecorder /> : null}
        <PostHogAnalytics
          authenticatedUserId={analyticsSession?.id ?? null}
          authenticatedIsGuest={analyticsIsGuest}
          identifyEventIds={identifyEventIds}
          trackingPersistence="memory"
          deferStartupExtras={deferStartupExtras}
        />
        <DeploySkewGuard />
        <SpeedInsights />
        <Script src="https://cdn.usefathom.com/script.js" data-site="SSBYTYUQ" data-auto="false" data-included-domains="app.hypertask.ai" strategy="afterInteractive" />
        <Provider
          initialIsMobile={firstScreen ? (firstScreen.display as BoardDisplay).isMobile : device.isMobile}
          initialIsApple={device.isApple}
          authenticatedUserId={analyticsSession?.id ?? null}
          firstScreen={firstScreen}
          shellSeed={shellSeed}
          flagSeed={flagSeed}
          flagProvider={flagReaderSubscribe ? SubscribedFeatureFlagProvider : FeatureFlagProvider}
        >
          {children}
        </Provider>
      </body>
    </html>
  );
}
