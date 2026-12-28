import { headers } from "next/headers";
import { getSessionUser } from "@/lib/auth/getSessionUser";

export default async function NotFound() {
  const sessionUser = await getSessionUser(new Headers(await headers())).catch((error: unknown) => {
    console.warn("[not-found] session lookup failed", error instanceof Error ? error.name : "unknown");
    return null;
  });

  return (
    <div className={`min-h-screen flex items-center justify-center px-4 ${"bg-pageBackground text-white-black"}`}>
      <h1 className="text-display font-semibold pr-6 mr-6 border-r border-border-light-gray-thin">404</h1>
      <h2 className="text-content">This page could not be found.</h2>
    </div>
  );
}
