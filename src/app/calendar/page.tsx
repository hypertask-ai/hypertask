import { Suspense } from "react";
import { Metadata } from "next";
import CalenderView, { CalendarLoadingShell } from "@/components/PageComponents/Calendar";
import { CalendarProvider } from "@/lib/contexts/Calendar/calendar.context";
import { requireServerCookieUser } from "@/lib/auth/serverUser";
import type { UserId } from "@/lib/ids";
import type { IUser } from "@/models/model";
import CalendarHydrationBoundary from "@/components/PageComponents/Calendar/CalendarHydrationBoundary";

export const metadata: Metadata = {
  title: "Calender",
};

export default async function Page() {
  const userObj = await requireServerCookieUser() as IUser & { id: UserId };
  const loading = <CalendarLoadingShell currentUser={userObj} />;

  return (
    <>
      <h1 className="sr-only">Calendar</h1>
      <Suspense fallback={loading ?? <>Loading...</>}>
        <CalendarHydrationBoundary fallback={loading}>
          <CalendarProvider accountId={userObj.id}>
            <CalenderView currentUser={userObj} />
          </CalendarProvider>
        </CalendarHydrationBoundary>
      </Suspense>
    </>
  );
}
