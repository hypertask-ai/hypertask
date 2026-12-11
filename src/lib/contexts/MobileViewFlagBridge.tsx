import { useContext, useEffect } from "react";
import { SetMeasureLayoutWidthContext } from "./mobileContext";

export default function MobileViewFlagBridge() {
  const setMeasureLayoutWidth = useContext(SetMeasureLayoutWidthContext);
  useEffect(() => {
    setMeasureLayoutWidth(true);
  }, [setMeasureLayoutWidth]);
  return null;
}
