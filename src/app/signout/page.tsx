import type { Metadata } from "next";
import SignOutScreen from "./SignOutScreen";

export const metadata: Metadata = {
  title: "Sign out",
};

export default function SignOutPage() {
  return <SignOutScreen />;
}
