import { atom, recoilPersist } from "@/lib/state";
import type { IAgent } from "@/models/model";
import {
    DEFAULT_CALENDAR_SETTINGS,
    DEFAULT_CALENDAR_TASK_FILTERS,
    type CalendarSettings,
    type CalendarSort,
    type CalendarTaskFilters,
} from "@/models/Calendar/model";

const { persistAtom } = recoilPersist()

export const currentViewAtom = atom<"month" | "week" | "day">({
    key: "currentViewAtom",
    default: "week",
    effects_UNSTABLE: [persistAtom],
});

export const calendarSettingsAtom = atom<CalendarSettings>({
    key: "calendarSettingsAtom",
    default: DEFAULT_CALENDAR_SETTINGS,
    effects_UNSTABLE: [persistAtom],
});

export const isFavoritesExpandedAtom = atom<boolean>({
    key: "isFavoritesExpandedAtom",
    default: false,
    effects_UNSTABLE: [persistAtom],
});

export const boardSortModeAtom = atom<"teams" | "lastUsed">({
    key: "boardSortModeAtom",
    default: "teams",
    effects_UNSTABLE: [persistAtom],
});

export const lastUsedBoardsAtom = atom<{ [projectId: number]: number }>({
    key: "lastUsedBoardsAtom",
    default: {},
    effects_UNSTABLE: [persistAtom],
});

export const agentChatTeamCycleAtom = atom<{ direction: 1 | -1; seq: number } | null>({
    key: "agentChatTeamCycle",
    default: null,
});

export const agentChatMobileFullscreenAtom = atom<boolean>({
    key: "agentChatMobileFullscreen",
    default: false,
});

export const calendarCheckedProjectsAtom = atom<Record<number, boolean>>({
    key: "calendarCheckedProjectsAtom",
    default: {},
    effects_UNSTABLE: [persistAtom],
});

export const calendarBoardsSidebarOpenAtom = atom<boolean>({
    key: "calendarBoardsSidebarOpenAtom",
    default: false,
});

export const calendarTaskFiltersAtom = atom<CalendarTaskFilters>({
    key: "calendarTaskFiltersAtom",
    default: DEFAULT_CALENDAR_TASK_FILTERS,
    effects_UNSTABLE: [persistAtom],
});

export const calendarSortAtom = atom<CalendarSort | null>({
    key: "calendarSortAtom",
    default: null,
    effects_UNSTABLE: [persistAtom],
});

export const agentToEditAtom = atom<IAgent | null>({
    key: "agentToEditAtom",
    default: null,
});

export const mobileTopBarTitleAtom = atom<string | null>({
    key: "mobileTopBarTitle",
    default: null,
});

export const phoneTicketBarSlotAtom = atom<{ title: HTMLElement | null; actions: HTMLElement | null }>({
    key: "phoneTicketBarSlot",
    default: { title: null, actions: null },
});

export const phoneTicketBackAtom = atom<{ run: () => void } | null>({
    key: "phoneTicketBack",
    default: null,
});

export const showAccountSwitcherAtom = atom<boolean>({
    key: "showAccountSwitcher",
    default: false,
});
