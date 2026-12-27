import type { BoardSortMode } from "@/lib/configs/boardSortMode.config";
import {
  orderTeamsForSwitcher,
  type LastUsedBoards,
} from "@/lib/teamSwitcherOrder";
import type { IFavorites, IProject, ITeam } from "@/models/model";

export type Tgroup = "Favs" | "Teams";

export interface ISidebarFavs {
  id?: string;
  googleAccountId?: string;
  title: string;
  indexes: number[];
  projects: IProject[];
  group: Tgroup;
}

export const sortOptions: { label: string; value: BoardSortMode }[] = [
  { label: "Teams", value: "teams" },
  { label: "Recent", value: "lastUsed" },
];

const favoriteSlotOrder = (index: number) => (index === 0 ? 10 : index);
const slotForPosition = (pos: number) => (pos >= 9 ? 0 : pos + 1);

export const sortFavorites = (favorites: IFavorites[] | undefined) =>
  [...(favorites ?? [])].sort(
    (a, b) => favoriteSlotOrder(a.index) - favoriteSlotOrder(b.index),
  );

export const toOptimisticFavorites = (projects: IProject[]) =>
  projects.map((project, pos) => ({
    id: `optimistic-${project.id}`,
    index: slotForPosition(pos),
    projectId: project.id,
    project,
  }));

const buildFavoritesGroup = (
  favorites: IFavorites[] | undefined,
): ISidebarFavs[] => {
  const sorted = sortFavorites(favorites);
  if (sorted.length === 0) return [];
  return [
    {
      title: "Favorite Boards",
      indexes: sorted.map((favorite) => favorite.index),
      projects: sorted.map((favorite) => favorite.project),
      group: "Favs",
    },
  ];
};

const buildBoardGroups = (
  teams: ITeam[],
  sortMode: BoardSortMode,
  lastUsedBoards: LastUsedBoards,
): ISidebarFavs[] => {
  if (sortMode !== "lastUsed") {
    return orderTeamsForSwitcher(teams, lastUsedBoards).map((team) => ({
      ...team,
      indexes: [],
      group: "Teams",
    }));
  }
  const projects = teams
    .flatMap((team) => team.projects || [])
    .sort((a, b) => (lastUsedBoards[b.id] || 0) - (lastUsedBoards[a.id] || 0));
  return projects.length > 0
    ? [{ title: "All Boards", indexes: [], projects, group: "Teams" }]
    : [];
};

export const buildSidebarGroups = (
  favorites: IFavorites[] | undefined,
  teams: ITeam[] | undefined,
  sortMode: BoardSortMode,
  lastUsedBoards: LastUsedBoards,
): ISidebarFavs[] => [
  ...buildFavoritesGroup(favorites),
  ...buildBoardGroups(teams ?? [], sortMode, lastUsedBoards),
];

export const filterSidebarGroups = (
  groups: ISidebarFavs[],
  keyword: string,
): ISidebarFavs[] =>
  groups
    .map((group) => ({
      ...group,
      projects: group.projects.filter((project) =>
        project.title?.toLowerCase().includes(keyword.toLowerCase()),
      ),
    }))
    .filter((group) => group.projects.length > 0);

export const splitSidebarGroups = (groups: ISidebarFavs[]) => {
  const favorites = groups[0]?.group === "Favs" ? groups[0] : null;
  const boardGroups = favorites ? groups.slice(1) : groups;
  return { favorites, projects: boardGroups.flatMap((group) => group.projects) };
};

export const findInitialSelection = (
  groups: ISidebarFavs[],
  currentProjectId: number | undefined,
) => {
  for (const { projects, group } of groups) {
    const project = projects.find((item) => item.id === currentProjectId);
    if (project) return { project, group };
  }
  return { project: groups[0].projects[0], group: groups[0].group };
};
