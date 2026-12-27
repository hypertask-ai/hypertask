"use client";

import dynamic from "next/dynamic";
import { useState, type ComponentProps } from "react";
import type MobileTopBar from "./MobileTopBar";

let loadedMobileTopBar: typeof MobileTopBar | undefined;

export const loadMobileTopBar = () => import("./MobileTopBar").then((module) => {
  loadedMobileTopBar = module.default;
  return module;
});

const LaterMobileTopBar = dynamic(loadMobileTopBar);

export default function ReadyMobileTopBar(props: ComponentProps<typeof MobileTopBar>) {
  const [ReadyBar] = useState(() => loadedMobileTopBar ?? LaterMobileTopBar);
  return <ReadyBar {...props} />;
}
