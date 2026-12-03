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
          style={{ fontWeight:"600"}}
          className={`relative px-[9px] rounded-[4px] bg-containerBackground border-[1px] border-light-black-border-1  py-[15px] text-content`}>
          {props.items.map((item, index) => (
            <button
              className={`text-white-black item ${index === selectedIndex ? 'bg-[#363A40] text-white' : ''}`}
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
