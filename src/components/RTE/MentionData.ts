import { ReactRenderer } from "@tiptap/react";
import tippy from "tippy.js";
import MentionList, {
  type MentionListRef,
  type MentionSearchItem,
} from "./MentionList";
import { stableClientRect } from "./suggestionAnchor";
import { mentionCommand } from "./mentionCommand";
import { resolveMentionProjectId } from "@/utils/helperFunctions/mentionSearch";
import type { MentionNodeAttrs } from "@tiptap/extension-mention";
import type { SuggestionOptions, SuggestionProps } from "@tiptap/suggestion";

export const createMentionData = (
  mentionProjectId?: number | null,
): Omit<SuggestionOptions<MentionSearchItem, MentionNodeAttrs>, "editor"> => ({
  command: mentionCommand,
  items: async ({ query }) => {
    const getAllTasks = async (data: string) => {
      try {
        if(data.startsWith(" ")) {
          return [{ type: "hide", name: "hiding mention list" }];
        }
        const projectId = resolveMentionProjectId(
          mentionProjectId,
          localStorage.getItem("MENTION_PROJECT_ID"),
        );
        const url = `/api/tasks/searchByParam?param=${data}&projectId=${projectId}`;
        const response = await fetch(url);
        if (!response.ok) {
          throw new Error(`Mention search failed with ${response.status}`);
        }
        const result = (await response.json()) as MentionSearchItem[] | null;
        if (result) {
          return result;
        }
        console.log("🤔 ~ @Mention: No results found");
        return [];
      } catch (error) {
        console.error("Error fetching tasks:", error);
        return [];
      }
    };

    try {
      const result = await getAllTasks(query ? query : "all");
      if (result && result.length > 0) {
        return result;
      } else {
        return [{ type: "no-results", name: "No results found" }];
      }
    } catch (error) {
      return [{ type: "error", name: "Error loading results" }];
    }
  },

  allowSpaces: true,

  render: () => {
    let component: ReactRenderer<MentionListRef> | null = null;
    let popup: ReturnType<typeof tippy> | null = null;
    let getClientRect: SuggestionProps<MentionSearchItem, MentionNodeAttrs>["clientRect"] = null;
    const anchor = stableClientRect(() => getClientRect?.());

    return {
      onStart: (props) => {
        if (popup && popup[0]) {
          popup[0].destroy();
        }
        if (component) {
          component.destroy();
        }

        component = new ReactRenderer(MentionList, {
          props,
          editor: props.editor,
        });

        getClientRect = props.clientRect;

        popup = tippy("body", {
          getReferenceClientRect: anchor,
          appendTo: () => document.body,
          content: component.element,
          showOnCreate: true,
          interactive: true,
          trigger: "manual",
          placement: "auto-start",
          zIndex: 10001,
          popperOptions: {
            strategy: "fixed",
            modifiers: [
              {
                name: "flip",
                options: {
                  allowedAutoPlacements: ["bottom-start", "top-start"],
                  fallbackPlacements: ["bottom-start", "top-start"],
                  padding: 12,
                },
              },
              {
                name: "preventOverflow",
                options: { padding: 12, altAxis: true },
              },
            ],
          },
        });
      },

      onUpdate(props) {
        component?.updateProps(props);
        getClientRect = props.clientRect;
      },

      onKeyDown(props) {
        if (props.event.key === "Escape") {
          popup?.[0]?.hide();
          return true;
        }

        return component?.ref?.onKeyDown(props) ?? false;
      },

      onExit() {
        if (popup && popup[0]) {
          popup[0].destroy();
        }
        if (component) {
          component.destroy();
        }
      },
    };
  },
});

export default createMentionData();
