import rawEmojiData from "./emojiData.json";

export type EmojiEntry = {
  n: string[];
  u: string;
  a?: string;
  v?: string[];
};

export type EmojiCategoryMap = Record<string, EmojiEntry[]>;

export const allEmojis: EmojiCategoryMap = rawEmojiData;
