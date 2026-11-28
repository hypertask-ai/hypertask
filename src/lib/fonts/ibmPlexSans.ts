import localFont from "next/font/local";

export const ibmPlexSans = localFont({
  src: "./files/ibm-plex-sans-latin-variable-normal.woff2",
  weight: "100 700",
  style: "normal",
  variable: "--font-plex",
  display: "swap",
  preload: true,
});
