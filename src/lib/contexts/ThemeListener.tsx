"use client";
import { HTPR_8054_GRAPHITE_2_FLAG } from "@/lib/flags/definitions/htpr-8054-graphite-2";
import { HTPR_9000_SQUARE_CORNERS_FLAG } from "@/lib/flags/definitions/htpr-9000-square-corners";

import { useThemeVisibility } from "@/hooks/useThemeVisibility";
import { useEffect } from "react";
import { useFlag, useFlagLoaded } from "@/hooks/useFlag";
import { HTPR_7328_ROUNDED_THEME_FLAG } from "@/lib/flags/keys";
import {
  normalizeThemePreference,
  availableThemePreference,
  resolvedThemeDomMetadata,
  resolveThemePreference,
  SQUARE_CORNERS_CLASS,
  usesSquareCorners,
} from "@/lib/themePreferences";

const ThemeListener = () => {
  const visibility = useThemeVisibility();
  const roundedEnabled = useFlag(HTPR_7328_ROUNDED_THEME_FLAG);
  const graphite2Enabled = useFlag(HTPR_8054_GRAPHITE_2_FLAG);
  const squareCorners = useFlag(HTPR_9000_SQUARE_CORNERS_FLAG);
  const roundedLoaded = useFlagLoaded(HTPR_7328_ROUNDED_THEME_FLAG);
  const graphite2Loaded = useFlagLoaded(HTPR_8054_GRAPHITE_2_FLAG);
  useEffect(() => {
    const match = window.matchMedia("(prefers-color-scheme: dark)");
    const desktop = window.matchMedia("(min-width: 768px)");
    const applyTheme = () => {
      const stored =
        document.cookie
          .split("; ")
          .find((row) => row.startsWith("theme="))
          ?.split("=")[1] || "system";

      if (!visibility.loaded) return;
      if (stored === "rounded" && !roundedLoaded) return;
      if (["graphite-2", "graphite", "dark", "dia", "rounded"].includes(stored) && !graphite2Loaded) return;
      const theme = availableThemePreference(normalizeThemePreference(stored, roundedEnabled, graphite2Enabled, visibility.restore), roundedEnabled, graphite2Enabled, visibility);
      const resolved = resolveThemePreference(
        theme === "rounded" && !desktop.matches ? "system" : theme,
        match.matches ? "dark" : "light"
      );

      const root = document.documentElement;
      root.classList.toggle(SQUARE_CORNERS_CLASS, usesSquareCorners(squareCorners, resolved));
      const wanted = resolvedThemeDomMetadata[resolved].classes;
      const themeClasses = new Set(["system", ...Object.values(resolvedThemeDomMetadata).flatMap(({ classes }) => classes)]);
      const present = [...root.classList].filter((name) => themeClasses.has(name));
      const alreadyApplied =
        root.getAttribute("data-theme") === resolved &&
        present.length === wanted.length &&
        wanted.every((name) => root.classList.contains(name));
      if (alreadyApplied) return;

      document.documentElement.classList.remove(
        "system",
        ...new Set(Object.values(resolvedThemeDomMetadata).flatMap(({ classes }) => classes)),
      );
      document.documentElement.classList.add(...resolvedThemeDomMetadata[resolved].classes);
      document.documentElement.setAttribute("data-theme", resolved);

      document
        .querySelector<HTMLMetaElement>('meta[name="theme-color"]')
        ?.setAttribute(
          "content",
          resolvedThemeDomMetadata[resolved].themeColor,
        );
    };

    applyTheme();
    match.addEventListener("change", applyTheme);
    desktop.addEventListener("change", applyTheme);
    const serverRenderedThemeObserver = new MutationObserver(applyTheme);
    serverRenderedThemeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-theme"],
    });

    return () => {
      match.removeEventListener("change", applyTheme);
      desktop.removeEventListener("change", applyTheme);
      serverRenderedThemeObserver.disconnect();
    };
  }, [roundedEnabled, roundedLoaded, graphite2Enabled, graphite2Loaded, squareCorners, visibility]);

  return null;
};

export default ThemeListener;
