import { PenLine } from "lucide-react";

export default function WriteWithAiMark() {
  return (
    <>
      <span className="in-data-phone-ticket-text:hidden">ai</span>
      <PenLine size={20} strokeWidth={1.75} aria-hidden="true" className="hidden text-text-light-gray in-data-phone-ticket-text:block" />
    </>
  );
}
