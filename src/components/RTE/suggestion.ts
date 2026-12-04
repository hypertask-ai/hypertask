import { ReactRenderer } from '@tiptap/react'
import tippy from 'tippy.js'
import { EmojiList, type EmojiListRef } from './EmojiList'
import { ensureEmojiData } from './Extensions/lazyEmojiData'
import { stableClientRect } from "./suggestionAnchor";
import type { EmojiItem } from "@tiptap/extension-emoji";
import type { SuggestionOptions, SuggestionProps } from "@tiptap/suggestion";

const emojiSuggestion: Omit<SuggestionOptions<EmojiItem, { name: string }>, "editor"> = {
  items: async ({ editor, query }) => {
    await ensureEmojiData().catch((error) => {
      console.warn("[emoji] emoji dataset failed to load", error);
    });
    return editor.storage.emoji.emojis
      .filter(({ shortcodes, tags }) => {
        return (
          shortcodes.find(shortcode => shortcode.startsWith(query.toLowerCase()))
          || tags.find(tag => tag.startsWith(query.toLowerCase()))
        )
      })
      .slice(0, 5)
  },

  allowSpaces: false,

  render: () => {
    let component: ReactRenderer<EmojiListRef> | null = null
    let popup: ReturnType<typeof tippy> | null = null
    let getClientRect: SuggestionProps<EmojiItem, { name: string }>["clientRect"] = null;
    const anchor = stableClientRect(() => getClientRect?.());

    return {
      onStart: props => {
        getClientRect = props.clientRect;
        component = new ReactRenderer(EmojiList, {
          props,
          editor: props.editor,
        })

        popup = tippy('body', {
          getReferenceClientRect: anchor,
          appendTo: () => document.body,
          content: component.element,
          showOnCreate: true,
          interactive: true,
          trigger: 'manual',
          placement: 'bottom-start',
        })
      },

      onUpdate(props) {

        getClientRect = props.clientRect;
        component?.updateProps(props)

        popup?.[0]?.setProps({
          getReferenceClientRect: anchor,
        })
      },

      onKeyDown(props) {
        if (props.event.key === 'Escape') {
          popup?.[0]?.hide()
          component?.destroy()

          return true
        }

        return component?.ref?.onKeyDown(props) ?? false
      },

      onExit() {
        popup?.[0]?.destroy();
        component?.destroy()
      },
    }
  },
}

export default emojiSuggestion
