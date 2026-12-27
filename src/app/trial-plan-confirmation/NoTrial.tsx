import Link from "next/link";
import { getPricingSettingsPath } from "@/lib/pricingSettingsPaths";

const NoTrial = () => (
  <main className="min-h-screen flex flex-col gap-4 items-center justify-center px-4 text-center bg-pageBackground text-white-black">
    <h1 className="text-display font-semibold">No trial to set up</h1>
    <p className="text-content">Your account has no trial waiting here.</p>
    <Link href={getPricingSettingsPath()} className="text-content underline">
      See plans
    </Link>
  </main>
);

export default NoTrial;
