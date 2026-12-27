import { lazy, Suspense } from 'react';
import type { ReactElement } from 'react';

export interface EmojiPickerSelection {
  id: string;
  name: string;
  native?: string;
  unified?: string;
}

export interface EmojiPickerProps {
  autoFocus?: boolean;
  data?: unknown;
  dynamicWidth?: boolean;
  emojiSize?: number;
  enableFrequentEmojiSort?: boolean;
  height?: number | string;
  navPosition?: 'top' | 'bottom' | 'none';
  onClickOutside?: (event: MouseEvent) => void;
  onEmojiSelect?: (emoji: EmojiPickerSelection, event: MouseEvent) => void;
  perLine?: number;
  previewPosition?: 'top' | 'bottom' | 'none';
  searchPosition?: 'top' | 'bottom' | 'sticky' | 'none';
  showCloseButton?: boolean;
  showPreview?: boolean;
  skinTonePosition?: 'preview' | 'search' | 'none';
  theme?: 'auto' | 'light' | 'dark';
  width?: number | string;
}

type EmojiPickerComponent = (props: EmojiPickerProps) => ReactElement | null;

let emojiDataPromise: Promise<unknown> | null = null;
let emojiPickerPromise: Promise<EmojiPickerComponent> | null = null;
let emojiSyncTimer: ReturnType<typeof setTimeout> | null = null;

const readDefaultExport = (module: unknown): unknown =>
  module && typeof module === 'object' && 'default' in module ? module.default : undefined;

const persistFrequentEmojis = () => {
  if (typeof window === 'undefined') return;
  if (emojiSyncTimer) clearTimeout(emojiSyncTimer);
  emojiSyncTimer = setTimeout(() => {
    try {
      const raw = window.localStorage.getItem('emoji-mart.frequently');
      if (!raw) return;
      const map: unknown = JSON.parse(raw);
      if (!map || typeof map !== 'object') return;
      fetch('/api/users/preferences', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ emojiFrequency: map }),
        keepalive: true,
      }).catch((error: unknown) => {
        console.warn('[emoji-loader] frequency sync failed', error instanceof Error ? error.message : 'unknown');
      });
    } catch (error) {
      console.warn('[emoji-loader] frequency read failed', error instanceof Error ? error.name : 'unknown');
    }
  }, 800);
};

export const loadEmojiData = (): Promise<unknown> => {
  if (!emojiDataPromise) {
    emojiDataPromise = import('@emoji-mart/data').then(readDefaultExport);
  }
  return emojiDataPromise;
};

export const loadEmojiPicker = (): Promise<EmojiPickerComponent> => {
  if (!emojiPickerPromise) {
    emojiPickerPromise = import('@emoji-mart/react').then(module => module.default);
  }
  return emojiPickerPromise;
};

export const preloadEmojiResources = () => {
  loadEmojiData();
  loadEmojiPicker();
};

const resolveAppTheme = (): 'dark' | 'light' =>
  typeof document !== 'undefined' &&
  document.documentElement.classList.contains('dark')
    ? 'dark'
    : 'light';

export const LazyEmojiPickerRaw = lazy((): Promise<{ default: EmojiPickerComponent }> =>
  Promise.all([loadEmojiPicker(), loadEmojiData()])
    .then(([Picker, data]) => ({
      default: (props: EmojiPickerProps) => {
        const handleSelect = (emoji: EmojiPickerSelection, e: MouseEvent) => {
          try {
            props.onEmojiSelect?.(emoji, e);
          } finally {
            persistFrequentEmojis();
          }
        };
        return (
          <Picker
            theme={resolveAppTheme()}
            {...props}
            data={data}
            onEmojiSelect={handleSelect}
          />
        );
      }
    }))
);

export const LazyEmojiPicker = (props: EmojiPickerProps) => (
  <Suspense fallback={null}>
    <LazyEmojiPickerRaw {...props} />
  </Suspense>
);
