import { ReactRenderer } from "@tiptap/react";
import {
  SuggestionPluginKey,
  type SuggestionKeyDownProps,
  type SuggestionOptions,
  type SuggestionProps,
} from "@tiptap/suggestion";
import tippy from "tippy.js";
import MentionList from "../../Components/AI_Chat/MentionList";
import { stableClientRect } from "../../suggestionAnchor";
import { mentionCommand } from "../../mentionCommand";
import type { MentionItem } from "@/models/model";
import type { MentionNodeAttrs } from "@tiptap/extension-mention";

type MentionSearchResult = {
  type: string;
  name: string;
};

type MentionListHandle = {
  onKeyDown: (props: SuggestionKeyDownProps) => boolean;
};

const createMentionData = (
  contextCallback: ((item: MentionItem) => void) | null,
  getProjectId?: () => number | null | undefined,
): Omit<SuggestionOptions<MentionSearchResult, MentionNodeAttrs>, "editor"> => {
  let closePicker = (): void => {};

  return {
    command: (commandProps) => {
      closePicker();
      return mentionCommand(commandProps);
    },
    shouldShow: ({ editor, transaction }) =>
      Boolean(SuggestionPluginKey.getState(editor.state)?.active) ||
      (Boolean(transaction?.docChanged) &&
        !transaction?.getMeta?.("preventUpdate")),
    items: async ({ query }) => {
      try {
        const projectId = getProjectId?.();
        const url = `/api/ai/chat/mention?param=${encodeURIComponent(
          query || "all"
        )}${projectId ? `&projectId=${projectId}` : ""}`;
        const response = await fetch(url);
        if (!response.ok) {
          throw new Error(`Mention search failed with ${response.status}`);
        }
        const results = (await response.json()) as MentionSearchResult[] | null;
        if (results && results.length > 0) return results;
        return [{ type: "no-results", name: "No results found" }];
      } catch {
        return [{ type: "error", name: "Error loading results" }];
      }
    },
    allowSpaces: true,

    render: () => {
      let component: ReactRenderer<MentionListHandle> | null = null;
      let popup: ReturnType<typeof tippy> | null = null;
      let getClientRect: SuggestionProps<MentionSearchResult, MentionNodeAttrs>["clientRect"] = null;
      const anchor = stableClientRect(() => getClientRect?.());
      closePicker = () => {
        if (popup && popup[0]) {
          popup[0].destroy();
          popup = null;
        }
      };

      return {
        onStart: (props) => {
          getClientRect = props.clientRect;
          if (popup && popup[0]) {
            popup[0].destroy();
          }
          if (component) {
            component.destroy();
          }

          component = new ReactRenderer(MentionList, {
            props: {
              ...props,
              contextCallback: contextCallback,
            },
            editor: props.editor,
          });

          popup = tippy("body", {
            getReferenceClientRect: anchor,
            appendTo: () => document.body,
            content: component.element,
            showOnCreate: true,
            interactive: true,
            trigger: "manual",
            placement: "bottom-start",
            zIndex: 10001,
          });
        },

        onUpdate(props) {

          getClientRect = props.clientRect;
          component?.updateProps(props);

          if (popup && popup[0]) {
            popup[0].setProps({
              getReferenceClientRect: anchor,
            });
          }
        },

        onKeyDown(props) {
          if (props.event.key === "Escape") {
            popup?.[0]?.hide();
            return true;
          }

          return component?.ref?.onKeyDown(props) ?? false;
        },

        onExit() {
          closePicker();
          if (component) {
            component.destroy();
          }
        },
      };
    },
  };
};

export { createMentionData };

export default createMentionData(null);
