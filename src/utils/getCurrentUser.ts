import { parseClientCookies } from "@/lib/clientCookies";

const DEMO_USER = {
    id: 0,
    displayName: "Demo User",
    email: "demo@hypertask.ai",
    photoURL: "/default-avatar.png",
    UserSetting: {
        onboardingTutorialStatus: false,
    },
};

export function getCurrentUserFromCookies(pathname?: string) {
    const cookies = parseClientCookies();
    try {
        return cookies.nookies_user ? JSON.parse(cookies.nookies_user) : DEMO_USER;
    } catch {
        return DEMO_USER;
    }
}