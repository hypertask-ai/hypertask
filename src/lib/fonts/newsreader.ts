import localFont from "next/font/local";

export const newsreader = localFont({
  src: [
    { path: "./files/newsreader-latin-variable-normal.woff2", weight: "200 800", style: "normal" },
    { path: "./files/newsreader-latin-variable-italic.woff2", weight: "200 800", style: "italic" },
  ],
  variable: "--font-newsreader",
  display: "swap",
  preload: true,
});

export const loginNewsreader = localFont({
  src: [
    { path: "./files/newsreader-latin-variable-normal.woff2", weight: "400", style: "normal" },
    { path: "./files/newsreader-latin-variable-italic.woff2", weight: "400", style: "italic" },
    { path: "./files/newsreader-latin-variable-normal.woff2", weight: "500", style: "normal" },
    { path: "./files/newsreader-latin-variable-italic.woff2", weight: "500", style: "italic" },
  ],
  display: "swap",
  adjustFontFallback: false,
});
