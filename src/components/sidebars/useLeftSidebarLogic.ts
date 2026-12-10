import { orderTeamsForSwitcher, type LastUsedBoards } from "@/lib/teamSwitcherOrder";
import type { BoardSortMode } from "@/lib/configs/boardSortMode.config";
import { IProject } from "@/models/model";

export type Tgroup = "Favs" | "Teams";

export interface ISidebarFavs {
  id?: string;
  googleAccountId?: string;
  title: string;
  indexes: number[];
  projects: IProject[];
  group: Tgroup;
}

export const favoriteSlotOrder = (index: number) => (index === 0 ? 10 : index);
export const slotForPosition = (pos: number) => (pos >= 9 ? 0 : pos + 1);

export const filterBoardGroups = (groups: any[], searchTerm: string): any[] =>
  groups
    .map((group) => {
      if (group.projects) {
        console.log("🚀 ~ filteredData ~ filteredProjects:", group.projects);
        const filteredProjects = group.projects.filter(
          (project: { title: string }) =>
            project.title?.toLowerCase().includes(searchTerm?.toLowerCase())
        );
        if (filteredProjects.length > 0) {
          return { ...group, projects: filteredProjects };
        }
        return null;
      }
      return group;
    })
    .filter(Boolean);

export function pickSelectedProject(groups: any[], currentProjectId?: number) {
  const match =
    currentProjectId &&
    groups.find((group) =>
      group.projects?.some((item: any) => item.id === currentProjectId)
    );
  if (match) {
    return {
      selectedProjectValue: match.projects.find(
        (item: any) => item.id === currentProjectId
      ) as IProject,
      foundGroup: match.group as Tgroup,
    };
  }
  const first = groups[0]?.projects?.[0];
  return {
    selectedProjectValue: (first ?? null) as IProject | null,
    foundGroup: first ? (groups[0].group as Tgroup) : undefined,
  };
}

export function splitGroups(groups: any[]) {
  if (groups[0].group === "Favs") {
    return {
      favorites: groups[0] as ISidebarFavs,
      allProjects: groups
        .slice(1)
        .map((item: { projects: IProject[] }) => item.projects)
        .flat() as IProject[],
    };
  }
  return {
    favorites: null,
    allProjects: groups
      .map((item: { projects: IProject[] }) => item.projects)
      .flat() as IProject[],
  };
}

export function buildBoardGroups(
  favoritesTQ: { index: number; project: IProject }[] | undefined,
  allTeamsTQ: { projects?: IProject[] }[] | undefined,
  boardSortMode: BoardSortMode,
  lastUsedBoards: LastUsedBoards
): any[] {
  const sortedFavorites =
    favoritesTQ && favoritesTQ.length > 0
      ? [...favoritesTQ].sort(
          (a: { index: number }, b: { index: number }) =>
            favoriteSlotOrder(a.index) - favoriteSlotOrder(b.index)
        )
      : [];
  const favs =
    sortedFavorites.length > 0
      ? {
          title: "Favorite Boards",
          indexes: sortedFavorites.map((favorite: { index: number }) => favorite.index),
          projects: sortedFavorites.map(
            (favorite: { project: IProject }) => favorite.project
          ) as IProject[],
          group: "Favs" as Tgroup,
        }
      : null;
  let teams: any[] = allTeamsTQ?.map((team: any) => ({ ...team, group: "Teams" })) || [];
  let newState: any[] = [favs];
  if (boardSortMode !== "lastUsed") {
    teams = orderTeamsForSwitcher(teams as any, lastUsedBoards);
    newState = [...newState, ...teams].filter(Boolean);
  } else {
    const allBoards: IProject[] = teams.map((team: any) => team.projects || []).flat();
    const sortedBoards = allBoards.sort((a: IProject, b: IProject) => {
      const timeA = lastUsedBoards[a.id] || 0;
      const timeB = lastUsedBoards[b.id] || 0;
      return timeB - timeA;
    });
    if (sortedBoards.length > 0) {
      newState.push({
        title: "All Boards",
        projects: sortedBoards,
        group: "Teams" as Tgroup,
      });
    }
    newState = newState.filter(Boolean);
  }
  return newState;
}

export function favoriteProjectsAfterDrop({
  source,
  destination,
  draggableId,
  favoritesTQ,
  allTeamsTQ,
  keyword,
}: {
  source: { droppableId: string; index: number };
  destination: { droppableId: string; index: number } | null;
  draggableId: string;
  favoritesTQ?: { index: number; project: IProject }[];
  allTeamsTQ?: { projects?: IProject[] }[];
  keyword: string;
}): IProject[] | null {
  if (!destination) return null;
  if (keyword) return null;
  const src = source.droppableId;
  const dst = destination.droppableId;
  if (src !== "favorites" && dst !== "favorites") return null;
  const projectId = Number(draggableId.replace(/^(fav|board)-/, ""));
  let favProjects: IProject[] = (favoritesTQ ?? [])
    .slice()
    .sort(
      (a: { index: number }, b: { index: number }) =>
        favoriteSlotOrder(a.index) - favoriteSlotOrder(b.index)
    )
    .map((f: { project: IProject }) => f.project);
  if (src === "favorites" && dst === "favorites") {
    if (source.index === destination.index) return null;
    const [moved] = favProjects.splice(source.index, 1);
    favProjects.splice(destination.index, 0, moved);
  } else if (src !== "favorites" && dst === "favorites") {
    if (favProjects.some((p) => p.id === projectId)) return null;
    if (favProjects.length >= 10) return null;
    const project = (allTeamsTQ ?? [])
      .flatMap((t: any) => t.projects as IProject[])
      .find((p: IProject) => p.id === projectId);
    if (!project) return null;
    favProjects.splice(destination.index, 0, project);
  } else {
    favProjects = favProjects.filter((p) => p.id !== projectId);
  }
  return favProjects;
}
