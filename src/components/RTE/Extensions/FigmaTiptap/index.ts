import { Node, mergeAttributes } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';

import {
  buildFigmaEmbedSrc,
  extractFigmaUrlFromEmbedSrc,
  loadFigmaPreview,
  normalizeFigmaCacheKeyUrl,
  type FigmaPreviewData,
} from '@/lib/figma/figmaCard';
import {
  createFigmaCardElement,
  readPreviewScope,
  type FigmaCardElement,
} from './figmaCardElement';

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    figma: {
      setFigma: (options: { src: string }) => ReturnType;
      unsetFigma: () => ReturnType;
      refreshFigmaCards: () => ReturnType;
    };
  }
}

type FigmaOptions = {
  HTMLAttributes: Record<string, string>;
  openFileLinks: boolean | (() => boolean);
};

const figmaRegex =
  /https:\/\/[\w\.-]+\.?figma.com\/([\w-]+)\/([0-9a-zA-Z]{22,128})(?:\/.*)?$/;

const oembedRequests = new Map<string, Promise<FigmaPreviewData>>();

const prefetchPreview = (src: string) => {
  const figmaUrl = extractFigmaUrlFromEmbedSrc(src);
  if (!figmaUrl) return;
  const cacheKey = normalizeFigmaCacheKeyUrl(figmaUrl);
  if (oembedRequests.has(cacheKey)) return;

  const request = loadFigmaPreview(figmaUrl, readPreviewScope(), readPreviewScope).catch(
    (error: unknown): FigmaPreviewData => {
      console.warn("[figma-embed] Could not prefetch the Figma preview", error instanceof Error ? error.name : "unknown");
      return {};
    },
  );
  oembedRequests.set(cacheKey, request);
  const clearSettled = () => {
    if (oembedRequests.get(cacheKey) === request) {
      oembedRequests.delete(cacheKey);
    }
  };
  void request.then(clearSettled, clearSettled);
};

export const Figma = Node.create<FigmaOptions>({
  name: 'figma',
  group: 'block',
  atom: true,

  addOptions() {
    return {
      HTMLAttributes: {},
      openFileLinks: false,
    };
  },

  addStorage() {
    return {
      listeners: new Set<() => void>(),
    };
  },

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

      refreshFigmaCards:
        () =>
        () => {
          this.storage.listeners.forEach((listener: () => void) => listener());
          return true;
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
      let currentSrc = String(node.attrs.src ?? '');
      const openFileLinks = () =>
        typeof this.options.openFileLinks === 'function'
          ? this.options.openFileLinks()
          : this.options.openFileLinks;

      const mount = (src: string) => {
        const figmaUrl = extractFigmaUrlFromEmbedSrc(src);
        if (!figmaUrl) {
          dom.replaceChildren();
          card = null;
          return;
        }
        const next = createFigmaCardElement({
          figmaUrl,
          openFileLinks: openFileLinks(),
        });
        dom.replaceChildren(next);
        card = next;
      };
      const refresh = () => {
        if (!card) return;
        card.destroy();
        mount(currentSrc);
      };

      this.storage.listeners.add(refresh);
      mount(currentSrc);

      return {
        dom,
        update: (updatedNode) => {
          if (updatedNode.type !== node.type) return false;
          const nextSrc = String(updatedNode.attrs.src ?? '');
          if (nextSrc === currentSrc) return true;
          currentSrc = nextSrc;
          card?.destroy();
          mount(nextSrc);
          return true;
        },
        ignoreMutation: () => true,
        stopEvent: (event) => {
          const target = event.target as globalThis.Node | null;
          return Boolean(target && dom.contains(target));
        },
        destroy: () => {
          this.storage.listeners.delete(refresh);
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
                prefetchPreview(embedSrc);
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
                  prefetchPreview(embedSrc);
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
