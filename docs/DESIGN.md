# Hypertask Design System

The canonical visual contract is [`.claude/skills/reuse-existing-ui/reference/style-guide.md`](../.claude/skills/reuse-existing-ui/reference/style-guide.md). This page keeps longer component and workflow examples. If an example here disagrees with the canonical guide or production code, follow the guide and update this page.

## The one rule

Hypertask is **minimal and keyboard-first, modeled on Superhuman.** The design is "invisible until you summon it." On-canvas chrome (buttons, pills, chips, banners, count badges, toggles, settings panels, and floating popover or dropdown menus) on task / board / feed / detail / rail surfaces **breaks the product** and is never acceptable. New affordances ship through keyboard shortcuts + the Ctrl+K command palette + existing centered modals + the `?` cheatsheet — never a floating popover menu or new visible dropdown. Any genuinely-new visible element needs a mockup approved by Valentin first.

**Never design from memory.** Open the live app or `~/projects/hypertasks-dev` and read the actual component before drawing. Generic "modern SaaS" mockups are rejected on sight.

## Real screenshots

Capture from the live app (logged in) via `zsb` and host on R2. Re-capture when the UI changes.

- Board (kanban, dark): https://yeoux.net/ht-cf-01
- Ticket detail rail: _TODO — re-capture (zsb pane was closed)_
- Ctrl+K command palette: _TODO_
- `?` cheatsheet: _TODO_

## Colors

Canonical theme surfaces are Light (`porcelain.css`), AMOLED (`amoled.css`), and Graphite 2 (`graphite-2.css`). Never use purple (`hypertasks-purple`, `hypertasks-ai-purple`, `#4455BB`, `#C668FF`) or sparkle icons on new or changed UI.

| Role | CSS var | Graphite 2 (primary dark) | Light | AMOLED |
|---|---|---|---|---|
| Page background | `--bg-pageBackground` | `#17181b` | `#ffffff` | `#000000` |
| Container / rail | `--bg-containerBackground` | `#17181b` | `#f5f5f6` | `#000000` |
| Card | `--bg-cardBackground` | `#1f2125` | `#ffffff` | `#1d1d1d` |
| **Ctrl+K / sub-menu modal** | `--bg-modalBackground` | `#1f2125` | `#ffffff` | `#141414` |
| Hover / selected row | `--bg-hover-active` | `#2b2e36` | `#ececef` | `#262626` |
| Thin border | `--border-light-gray-thin` | `#2a2c31` | `#e2e2e6` | `#333333` |
| Text primary | `--color-white-black` | `#ececed` | `#18181b` | `#ececec` |
| Text muted | `--color-text-light-gray` | `#9a9ca1` | `#727279` | `#8a8a8a` |

## Shape

- **Radius:** no custom scale. Codebase uses `rounded-[4px]` (containers/rail), `rounded-[5px]` (labels), `rounded-[2px]` (kbd badges), `rounded-full` (avatars), `rounded-sm`. Shadcn `--radius: 0.75rem` exists but is **not** wired to a tailwind token — don't use big radii.
- **Shadow:** `shadow-md` (Tailwind default) on the task info column. Custom heavy shadows exist (`customshadow-1/2/4`) but are for modals/overlays, e.g. `customshadow-2: 2px 2px 20px rgba(0,0,0,.35)`.
- **Fonts:** AMOLED, Graphite, and Porcelain use IBM Plex Sans through `--font-plex`. Dia uses italic Newsreader through `--font-newsreader` for board, column, modal, and `h1`–`h3` headings. Inter remains the `font-sans` default for surfaces without a core-theme override. Base body text is `text-[14px]`; the custom `modalSmall` size is 16px.
- **Heights:** `labelComponent: 22px`, `SVH-full: 100svh`.

## Component patterns

### Ticket-detail property (a "custom field" is one of these)

Right rail = sticky column, `bg-comment-description` (`#2F343C`), `shadow-md`, `rounded-[4px]`, `py-[10px] px-[16px]`, `max-w-[312px] min-w-[260px]`, rows `gap-7` (28px). Files under `src/components/PageComponents/TaskDetail/MainPageComponents/`.

Each property row:

```jsx
<TaskInfoRow>                                   {/* flex w-full text-[#8E9093] items-baseline */}
  <LocalRightSideInfo title="Priority" .../>    {/* label: w-[25%] @sm:w-1/2 text-[#8E9093] font-medium */}
  <TaskInfoValue onClick={...} className="cursor-pointer group">  {/* value: ml-[20px] w-full min-w-0 */}
    {/* a label component, a pill, or a <ClickableSpan title="No Priority"/> when empty */}
  </TaskInfoValue>
</TaskInfoRow>
```

Empty value = `ClickableSpan` → `text-text-light-gray cursor-pointer` (e.g. "No Priority", "No due date"). Existing values render as dedicated components: `PriorityLabelComponent` (pill), `AssigneesContainer` (avatar `w-4 h-4 rounded-full` + name), `DueDateLabel`, etc. **A new field is the same row — do not invent a different layout.**

### Ctrl+K command palette and sub-menus (how every action and sub-menu looks)

Files: `src/components/Modals/commands/HTC/AllCommands.ts` (data), `HTCTypes.ts` (types), `commands.tsx` (modal).

- **Width and position:** `560px` wide (`sm:min-w-[560px]`), `top-[24%]`, `4px` corners (`rounded-[4px]`), deep elevation (`12px 12px 80px`), no outer border. Never shrink a sub-menu to a cramped 380px/420px dialog that truncates emails or rows.
- **No bottom footer bar:** Ctrl+K and its sub-menus have **no keyboard-shortcuts footer bar** at the bottom (`HTPR-8947`).
- **Surface and rows:** Theme-aware `--bg-modalBackground` (`#1F2125` Graphite 2, `#FFFFFF` Light, `#141414` AMOLED). Integrated top tabs (`Search` / `New Task` or clean sub-menu header), recessed search input (`Type a command or search`), quiet uppercase section label (`11px`), crisp full-bleed rows (`h-[38px]`–`h-[44px]`), right-aligned `2px` kbd chips, and zero purple accents.
- **Elevate legacy violations:** If an existing modal on production violates this standard (for example the legacy `380px` purple-check `SwitchAccountModal`), wireframes and redesigns must upgrade it to this `560px` Ctrl+K shell rather than copying the broken layout.

```ts
// ICommandList
{ key: "createCustomField", name: "Create custom field…", commandMode: CommandMode.CreateField,
  keyboard: ["F"], keywords: "custom field property add" }
```

Add the entry to a group in `AllCommands.ts`, add the `CommandMode` enum value, handle it in the `handleAction` switch.

### `?` cheatsheet shortcut

Files: `src/lib/constants/shortcuts.ts` (`getKeyboardShortcuts`), `src/components/sidebars/keyboardShortcuts.tsx`. Panel `fixed bg-sidebar text-white-black right-0 w-[26vw]`, fontSize 14. Section header `text-[#8E9093] text-[14px] font-medium`. Key badge `<kbd>` `px-[6px] py-[4px] rounded-[2px] bg-[#4F5765] text-white`. `null` in `pressKey` renders as "then" (chord separator).

```ts
// IShortcut sub-entry
{ shortTitle: "Set ICE", pressKey: ["I"] }
{ shortTitle: "Go to task board", pressKey: ["G", null, "T"] }  // G then T
```

Register the entry, wire the actual listener in the relevant keyboard hook, optionally mirror as a command.

## Wireframe checklist

Before sharing any HTML mockup or prototype, run `node scripts/check-wireframe-hypertask.mjs <file.html>` and compare it visually against a live screenshot of the real app (`Graphite 2` `#17181b` + `Light` `#ffffff`, `4px` corners, zero purple, `560px` Ctrl+K shell with no bottom keyboard-shortcuts footer bar, zero popovers). Wireframes must improve on legacy live defects, never start worse than the live app. If it could be a Slack, Linear, or Notion screenshot, it is wrong.

## Confirm dialogs

All confirm-style modals use `src/components/Modals/Common Modals/ConfirmDialog.tsx`.
The archive-board dialog defines the canonical layout and behavior.

- Never use blue, red, or reactstrap buttons in a confirm dialog.
- Present confirm and cancel as action rows with `ENTER` and `ESC` kbd chips.
- Include the footer hint strip for confirm and cancel shortcuts.
- Use the optional body slot for a confirmation input or textarea.
- Use `ctrl-enter` for multiline input so plain Enter creates a newline.
- This matches the create-task modal's Ctrl+Enter submit convention.

Every new confirm-style modal must use `ConfirmDialog`.
