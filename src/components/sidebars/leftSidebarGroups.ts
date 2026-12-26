import type { IFavorites, IProject, ITeam } from "@/models/model";
import type { BoardSortMode } from "@/lib/configs/boardSortMode.config";
import {
  orderTeamsForSwitcher,
  type LastUsedBoards,
} from "@/lib/teamSwitcherOrder";

export type Tgroup = "Favs" | "Teams";

export interface ISidebarGroup {
  id?: string;
  googleAccountId?: string;
  title: string;
  indexes?: number[];
  projects: IProject[];
  group: Tgroup;
}

export interface ISidebarFavs extends ISidebarGroup {
  indexes: number[];
}

const favoriteSlotOrder = (index: number) => (index === 0 ? 10 : index);

const sortFavorites = (favorites: IFavorites[] | undefined) =>
  [...(favorites ?? [])].sort(
    (a, b) => favoriteSlotOrder(a.index) - favoriteSlotOrder(b.index),
  );

function buildFavoriteGroups(
  favorites: IFavorites[] | undefined,
): ISidebarGroup[] {
  const sorted = sortFavorites(favorites);
  if (sorted.length === 0) return [];
  return [
    {
      title: "Favorite Boards",
      indexes: sorted.map(({ index }) => index),
      projects: sorted.map(({ project }) => project),
      group: "Favs",
    },
  ];
}

function buildBoardGroups(
  teams: ITeam[],
  sortMode: BoardSortMode,
  lastUsedBoards: LastUsedBoards,
): ISidebarGroup[] {
  if (sortMode !== "lastUsed") {
    return orderTeamsForSwitcher(teams, lastUsedBoards).map(
      (team): ISidebarGroup => ({ ...team, group: "Teams" }),
    );
  }

  const boards = teams
    .flatMap((team) => team.projects || [])
    .sort((a, b) => (lastUsedBoards[b.id] || 0) - (lastUsedBoards[a.id] || 0));
  if (boards.length === 0) return [];
  return [{ title: "All Boards", projects: boards, group: "Teams" }];
}

export const buildSidebarGroups = (
  favorites: IFavorites[] | undefined,
  teams: ITeam[] | undefined,
  sortMode: BoardSortMode,
  lastUsedBoards: LastUsedBoards,
): ISidebarGroup[] => [
  ...buildFavoriteGroups(favorites),
  ...buildBoardGroups(teams ?? [], sortMode, lastUsedBoards),
];

export const filterSidebarGroups = (
  groups: ISidebarGroup[],
  searchTerm: string,
): ISidebarGroup[] =>
  groups.flatMap((group) => {
    const projects = group.projects.filter((project) =>
      project.title?.toLowerCase().includes(searchTerm.toLowerCase()),
    );
    return projects.length > 0 ? [{ ...group, projects }] : [];
  });

export function splitSidebarGroups(groups: ISidebarGroup[]): {
  favorites: ISidebarGroup | null;
  boards: IProject[];
} {
  const favorites = groups[0]?.group === "Favs" ? groups[0] : null;
  const boardGroups = favorites ? groups.slice(1) : groups;
  return {
    favorites,
    boards: boardGroups.flatMap(({ projects }) => projects),
  };
}

export function findInitialSelection(
  groups: ISidebarGroup[],
  currentBoardId: IProject["id"] | undefined,
): { project: IProject; group: Tgroup } | null {
  if (currentBoardId) {
    for (const { projects, group } of groups) {
      const project = projects.find(({ id }) => id === currentBoardId);
      if (project) return { project, group };
    }
  }

  const first = groups[0];
  return first?.projects.length
    ? { project: first.projects[0], group: first.group }
    : null;
}
