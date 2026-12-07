import { Node, mergeAttributes } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';

import {
  buildFigmaEmbedSrc,
  extractFigmaUrlFromEmbedSrc,
} from '@/lib/figma/figmaCard';
import { createFigmaCardElement, type FigmaCardElement } from './figmaCardElement';

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    figma: {
      setFigma: (options: { src: string }) => ReturnType;
      unsetFigma: () => ReturnType;
    };
  }
}

const figmaRegex =
  /https:\/\/[\w\.-]+\.?figma.com\/([\w-]+)\/([0-9a-zA-Z]{22,128})(?:\/.*)?$/;

export const Figma = Node.create({
  name: 'figma',
  group: 'block',
  atom: true,

  addCommands() {
    return {
      setFigma:
        (options) =>
        ({ commands }) => {
          return commands.insertContent({
            type: this.name,
            attrs: options,
          });
        },

      unsetFigma:
        () =>
        ({ commands }) => {
          return commands.deleteRange({
            from: 0,
            to: -1,
          });
        },
    };
  },

  addAttributes() {
    return {
      src: {
        default: null,
      },
    };
  },

  // biome-ignore lint/style/useNamingConvention: "This is a TipTap extension property"
  parseHTML() {
    return [
      {
        tag: 'iframe[src*="figma.com"]',
      },
    ];
  },

  // biome-ignore lint/style/useNamingConvention: "This is a TipTap extension property"
  renderHTML({ HTMLAttributes }) {
    return [
      'iframe',
      mergeAttributes(this.options.HTMLAttributes, HTMLAttributes, {
        allowfullscreen: 'true',
      }),
    ];
  },

  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement('div');
      dom.setAttribute('contenteditable', 'false');
      let card: FigmaCardElement | null = null;

      const mount = (src: string) => {
        const figmaUrl = extractFigmaUrlFromEmbedSrc(src);
        if (!figmaUrl) {
          dom.replaceChildren();
          card = null;
          return;
        }
        const next = createFigmaCardElement({ figmaUrl });
        dom.replaceChildren(next);
        card = next;
      };

      mount(String(node.attrs.src ?? ''));

      return {
        dom,
        update: (updatedNode) => {
          if (updatedNode.type !== node.type) return false;
          if (updatedNode.attrs.src === node.attrs.src) return true;
          card?.destroy();
          mount(String(updatedNode.attrs.src ?? ''));
          return true;
        },
        ignoreMutation: () => true,
        stopEvent: (event) => {
          const target = event.target as globalThis.Node | null;
          return Boolean(target && dom.contains(target));
        },
        destroy: () => {
          card?.destroy();
          card = null;
        },
      };
    };
  },

  addProseMirrorPlugins() {
    let isShiftPressed = false;
    return [
      new Plugin({
        key: new PluginKey('figmaEmbedPlugin'),
        props: {
          handlePaste: (view, event) => {
            if (!isShiftPressed) {
              const text = event.clipboardData?.getData('text/plain');
              if (text && figmaRegex.test(text)) {
                const embedSrc = buildFigmaEmbedSrc(text);

                view.dispatch(
                  view.state.tr.replaceSelectionWith(
                    this.type.create({ src: embedSrc })
                  )
                );
                event.preventDefault();
                return true;
              }
            }

            isShiftPressed = false;
            return false;
          },
          handleKeyDown: (view, event) => {
            if (event.shiftKey) {
              isShiftPressed = true;
            }

            return false;
          },
          // biome-ignore lint/style/useNamingConvention: "This is a TipTap extension property"
          handleDOMEvents: {
            drop: (view, event) => {
              if (!view.editable) return false;
              const text = event.dataTransfer?.getData('text/plain');
              if (text && figmaRegex.test(text)) {
                const embedSrc = buildFigmaEmbedSrc(text);
                const coordinates = view.posAtCoords({
                  left: event.clientX,
                  top: event.clientY,
                });
                if (coordinates) {
                  view.dispatch(
                    view.state.tr.insert(
                      coordinates.pos,
                      this.type.create({ src: embedSrc })
                    )
                  );
                  return true;
                }
              }
              return false;
            },
          },
        },
      }),
    ];
  },
});
