import { forwardRef, useEffect, useImperativeHandle, useState } from "react";
import type { EmojiItem } from "@tiptap/extension-emoji";
import type { SuggestionKeyDownProps } from "@tiptap/suggestion";

export type EmojiListProps = {
  items: EmojiItem[];
  command: (props: { name: string }) => void;
};

export type EmojiListRef = {
  onKeyDown: (props: SuggestionKeyDownProps) => boolean;
};

const fallbackImageAttributes = (item: EmojiItem) => ({
  alt: item.name,
  src: item.fallbackImage,
  align: "absmiddle",
  className: "h-[1em] w-[1em]",
});

export const EmojiList = forwardRef<EmojiListRef, EmojiListProps>(
  function EmojiList(props, ref) {
    const [selectedIndex, setSelectedIndex] = useState(0)

    const selectItem = (index: number) => {
      const item = props.items[index]

      if (item) {
        props.command({ name: item.name })
      }
    }

    const upHandler = (): void => {
      setSelectedIndex(((selectedIndex + props.items.length) - 1) % props.items.length)
    }

    const downHandler = (): void => {
      setSelectedIndex((selectedIndex + 1) % props.items.length)
    }

    const enterHandler = (): void => {
      selectItem(selectedIndex)
    }

    useEffect(() => setSelectedIndex(0), [props.items])

    useImperativeHandle(ref, () => {
      return {
        onKeyDown: (x: SuggestionKeyDownProps): boolean => {
          if (x.event.key === 'ArrowUp') {
            upHandler()
            return true
          }

          if (x.event.key === 'ArrowDown') {
            downHandler()
            return true
          }

          if (x.event.key === 'Enter') {
            enterHandler()
            return true
          }

          return false
        },
      }
    }, [upHandler, downHandler, enterHandler])

    return (

        props.items.length>0&&

        <div
          data-testid="rte-emoji-list"
          style={{ fontWeight:"600"}}
          className={`relative px-[9px] rounded-[4px] bg-containerBackground border-[1px] border-light-black-border-1  py-[15px] text-content`}>
          {props.items.map((item, index) => (
            <button
              className={`flex w-full items-center gap-[5px] rounded-[4px] border-0 px-2 py-1 text-left text-white-black ${index === selectedIndex ? 'bg-active-mentionList text-white' : ''}`}
              key={index}
              onClick={() => selectItem(index)}
            >
            { item.fallbackImage
                ? <img {...fallbackImageAttributes(item)} />
                : item.emoji
              }
              {item.name}
            </button>
          ))}
        </div>

    )
  },
)
