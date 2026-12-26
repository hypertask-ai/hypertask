import type { ProjectId, SectionId } from "@/lib/ids";

export const DEFAULT_ERROR_BOARD_SECTION_TITLE = "Bugs";

export type ErrorBoardSection = {
  id: SectionId | number;
  section_title: string;
};

export function selectErrorBoardSection(
  projectId: ProjectId | number,
  sections: ErrorBoardSection[],
  configuredTitle?: string,
): ErrorBoardSection {
  const title = configuredTitle?.trim() || (
    projectId === 15 && sections.some((section) => section.section_title === "Backlog")
      ? "Backlog"
      : DEFAULT_ERROR_BOARD_SECTION_TITLE
  );
  const matches = sections.filter((section) => section.section_title === title);

  if (matches.length !== 1) {
    throw new Error(
      `Error board must have exactly one visible section named "${title}"; found ${matches.length}`,
    );
  }

  return matches[0];
}
