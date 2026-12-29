# Task detail and description

## Sub-features

- `ctrl-o-ticket-link-labels` Ctrl+O ticket link labels.
- `background-smart-labels` Background smart labels.
- `description-ai-draft-review` Description AI draft review (`src/components/RTE/useTaskDetailEditorWriter.tsx`).
- `time-reports` Signed-in `/time` (`src/app/time/page.tsx`) is the Time reports screen. Scope by team, board, date range, and user when the report allows other people. Group by day, task, or user. Export CSV, add a time entry, and pause, resume, or stop a running timer.
- `local-writing-assistance` A lowercase letter typed at a paragraph start or after sentence punctuation is capitalized in an editable editor when the browser does not do it.
- `auto-task-descriptions` Retired OFF (`htpr-6177-auto-task-descriptions`): the Settings toggle was removed and the `auto-description` request kind is rejected.
- `autocap-undo` With local writing assistance on, Backspace, Ctrl+Z, or Cmd+Z right after that automatic capital restores the lowercase letter. The changed letter stays underlined for 1800ms.
- `unread-ticket-opens-top` A ticket with no deep link opens at the description when it was never read, at the first unread comment when one exists, and at the newest comment otherwise.
- `steady-info-card` The phone ticket keeps one info card pinned above the comments while the label query settles, so the card and the rows below it do not jump between paints. The detail route area `src/app/detail` reads the ticket's own labels at first paint (`src/app/detail/[...slug]/useTaskDetailState.tsx`, `src/components/PageComponents/TaskDetail/CommentAndDescription/index.tsx`; `htpr-9890-task-detail-layout-stability` retired in Bulk Sweep 17; always on).
- `steady-ticket-rows` The first paint of a ticket already holds its attachments, reactions row and Add sub-tasks row, so the description keeps its height and nothing below it is pushed down. Add page shows while the page list loads. The rows are drawn in `src/components/PageComponents/TaskDetail/CommentAndDescription/index.tsx` and `src/components/PageComponents/TaskDetail/CommentAndDescription/DescriptionContainer/DescriptionSubTasks/DescriptionSubTasks.tsx`.
- `ticket-arrives-in-place` A reload draws the ticket at once. No "Loading..." text shows before it, because `src/components/Common/ServerDrawnBoundary.tsx` only uses a loading text for tickets opened from inside the app. Proof: reload a ticket and record the first frames; the page never holds two title fields.
- `ticket-starts-in-place` A reload of a ticket with at most 40 comments draws the comments in the first paint and is already at its start position: the newest comment, or a third of a screen above the first unread one. A script in `src/app/detail/[...slug]/TicketStartScript.tsx` (`src/lib/taskDetail/holdTicketStart.ts`) holds that position while the page loads and stops at the first touch, wheel, click or key. A link to one comment keeps its own position. The rows come from `src/components/PageComponents/TaskDetail/CommentAndDescription/useFirstPaintThread.ts`; the signed-in person comes from the `useTicketViewer` hook in `src/components/PageComponents/TaskDetail/CommentAndDescription/CommentContainer/CommentsContainer.tsx`, `src/components/PageComponents/TaskDetail/CommentAndDescription/CommentContainer/CommentCreatedBy.tsx`, `src/components/PageComponents/TaskDetail/CommentAndDescription/CommentContainer/CommentOptions.tsx` and `src/components/PageComponents/TaskDetail/CommentAndDescription/CommentContainer/CommentReactions.tsx`; collapsed text is in `src/components/PageComponents/TaskDetail/CommentAndDescription/CommentContainer/CollapsedCommentPreview.tsx`, bottom room in `src/components/PageComponents/TaskDetail/CommentAndDescription/BaseCommentAndDescriptionContainer.tsx` and `src/components/PageComponents/TaskDetail/CommentAndDescription/CommentContainer/NewCommentComponent.tsx`, first unread state in `src/lib/contexts/TaskDetail/TaskProvider.tsx`.
- `ticket-first-picture-parts` On a reload the desktop details panel sits 16px under the title area from the first picture (`src/lib/taskDetail/holdTicketStart.ts` measures the title area before the ticket's own code runs). On phone the top bar belongs to the page and scrolls away with it, so it never covers the ticket's title (`src/components/Global/MobileTopBar.tsx`). A collapsed desktop comment reads the same words in the first picture and afterwards (`CollapsedCommentPreview.tsx`). With `htpr-10911-phone-ticket-page` on, the phone bar stays and the title scrolls away (see `phone-ticket-page` in the mobile page).
- `ticket-shown-once-read` Chrome, Edge and Android wait with the first picture until the whole ticket is read (`src/app/detail/[...slug]/TicketStartScript.tsx`: a `rel="expect"` link in the head, and a marker after the ticket). Without it a slow phone shows half a ticket and then jumps to the last comment. Safari and Firefox ignore the link. Check: slow the processor 4 times, reload a ticket with eight comments, and compare all text positions from the first picture on.
- `linked-comment-from-first-picture` A link to one comment (`#comment-<id>` or `?commentId=comment-<id>`) opens the ticket with that comment in the middle of the first picture, on desktop and phone, for tickets with up to 40 comments. `src/lib/taskDetail/holdTicketStart.ts` places it, and the app then only marks the comment. Longer tickets, and links opened inside the app, scroll to it after loading, as before. Check: open such a link and follow the text in every frame, then go to the board and open the same link again.
- `comment-box-from-first-picture` The comment box is in the first picture of a ticket. On phone it is fixed to the bottom; on desktop it follows the last comment when all comments are drawn by the server (up to 40). Only a longer desktop ticket still holds the box back until the comments stop moving (`src/components/PageComponents/TaskDetail/CommentAndDescription/SettledComposerSlot.tsx`).
- `ticket-chat-reminder` Above the comments the viewer sees You chatted about this ticket and Only you see this, then that viewer's three newest chats on this ticket that already have messages (flag retired; always on). A row opens the AI sidebar and resumes that chat.
- `cached-static-first` A cached ticket paints the saved description before the rich editor loads, then mounts the editor after paint. A warm editor keeps the immediate path (flag retired; always on). The paint path is `src/components/PageComponents/TaskDetail/CommentAndDescription/DescriptionContainer/DescriptonBody.tsx` and `src/components/RTE/TaskDetailEditorPanels.tsx`, and the route wrapper that settles the editor is `src/app/detail/[...slug]/useTaskDetailInitialScroll.tsx`.
- `inline-agent-images` An agent image write embeds the image in the description or comment (flag retired in HTPR-10290; always on). Attachment only, link only, or inline_images false keeps the file or link. It lives in `src/lib/media`, `src/lib/mcp/operations/comments`, `src/lib/mcp/operations/tasks/attachments`, `src/lib/mcp-server/tools`, `src/lib/ai/chatStream`, `src/app/api/ai/_lib`, and `src/components/Modals/commands/HTC`.
- `ticket-first-screen` A full ticket page seeds that account's flags and board display preferences into the HTML before the first client render. An RSC request or a missing display cookie skips the seed (flag retired in HTPR-9261; always on). The seed is read in `src/lib/firstScreen/serverTicketShell.ts` and validated in `src/lib/firstScreen/ticketShell.ts`.
- `summary-on-view` A ticket change only marks the AI summary out of date. Opening the ticket schedules one refresh, at most once a minute, five seconds later. Stripe checkout marks that team's tickets out of date instead of generating summaries (flag retired in HTPR-10355; always on). It lives in `src/app/api/ai/_lib/taskSummaryFreshness.ts` and `src/app/detail/[...slug]/page.tsx`.
- `empty-field-labels` An empty Due date shows No due date and an empty Task size shows No size, in the ticket side panel and the new task window (flag retired; always on). The labels live in `src/components/PageComponents/TaskDetail/TaskInfoColumn/TaskInfo.tsx`, `src/lib/taskDetail/taskInfoRail.ts` and `src/components/Modals/CreateTaskGloballyModal/TaskInfoColumnGloballyCreate.tsx`.
- `new-subtask-button` The sub-task modal always starts with + Create new sub-task, or Create sub-task plus the typed name (flag retired; always on). It lives in `src/components/Modals/SubtaskLinkingModal/SubtaskLinking.tsx`.
- `agent-automatic-ai` An agent-authored ticket change skips the automatic ticket summary, comment summary, and smart labels (flag retired in HTPR-10359; always on). A person's edit on the same board still runs them. It lives in `src/lib/queues/generateSummary.ts`, `src/utils/controllers/comments/scheduleCommentSummary.ts`, and `src/lib/ai/labelClassifier.ts`.
- `dedupe-api-storms-retired` Ticket detail reads share links on demand and the eager share-link prefetch stays off (`htpr-9921-dedupe-api-storms` retired in HTPR-10620; always on). It lives in `src/app/detail/[...slug]/useTaskDetailState.tsx`.
- `ctrl-j-write-with-ai` Ctrl+J or Cmd+J in an editable ticket comment, comment edit, or description skips the compose palette and runs the editor's Write with AI toggle. The inline box uses the comment well, the comment-row mic, and a text Rewrite button instead of the purple arrow. The panel is `src/components/RTE/Components/InlineDraftAiFloat.tsx`; reading the selection, paste, drop and Tab focus live in `src/lib/inlineDraftAiDom.ts`; review state, labels and range replacement live in `src/components/RTE/Components/inlineDraftAi.ts`.
- `comment-slash-sidebar` Picking a slash skill in a comment draft removes only the slash command range, keeps the draft unposted, and sends the skill name and instructions, comment draft and ticket title, number and description to the AI chat sidebar. It does not open the inline Write with AI writer. It lives in `src/components/RTE/Extensions/SlashCommands/CommandsList.tsx`, `src/components/RTE/useTaskDetailEditorEvents.tsx`, `src/hooks/MultiPages/AIChat/useCommentToAiChat.ts`, `src/lib/skills/slashSkills.ts` and `src/lib/skills/commentSlashPrompt.ts`.
- `assignees-agents-first` The ticket side panel and phone property list show Assignees first and Agents second, then ID, Status, Project, Due date, Cycle, Priority, Task size, Tags, custom fields, and Followers in their previous order. The order lives in `src/components/PageComponents/TaskDetail/TaskInfoColumn/TaskInfo.tsx`.
- `right-column` The ticket side panel keeps Status and Project, shows the other fields only when they have a value, and adds Add field. Add field opens the command list of the empty fields. The ticket ID sits in that panel under ID and copies on click (flag retired; always on).
- `sticky-title` The ticket title bar stays put and, once the page is scrolled, draws a 1px line under it. On a phone that line uses the border token that stays visible in dark themes. The bar is `src/components/PageComponents/TaskDetail/TopRow/BaseTitleContainer.tsx` and `src/components/PageComponents/TaskDetail/TopRow/CreateSummaryButton.tsx`. With `htpr-10911-phone-ticket-page` on, this does not apply to a phone ticket.
- `ai-box-outline` Always on (`htpr-9025-ai-box-outline` retired ON): the Write with AI box in the description and comment editors gets a 1px outline in the editor border colour. Size and corners stay the same.
- `jump-to-top` A long ticket shows a minimalist Jump to top button in `src/components/PageComponents/TaskDetail/JumpToTopButton.tsx` once scrolled past 320px. Clicking it or pressing G twice scrolls back to the top, and hovering shows the GG tooltip. On phones it sits 12px left of Create task, level with it, and rises with the comment box, so no button covers another. It mounts from `src/app/detail/[...slug]/TaskDetailPanels.tsx`. With `htpr-10911-phone-ticket-page` on, a phone ticket has no such button; a tap on the ticket ID does the same.
- `editor-media-view` An image or video in the description or comment editor renders at its saved width and height. In an editable editor, dragging the handle on its side resizes it and saves the new size. An image the browser cannot show becomes a download link marked preview unavailable. The view is `src/components/RTE/Extensions/resizableMedia/ResizableMediaNodeView.tsx`. The first drawing gives a picture the same size and the same empty lines, so nothing below it moves when the editor takes over.
- `loose-description-text` A description can hold text outside any paragraph, for example a last word an agent added. The first picture (`src/components/PageComponents/TaskDetail/CommentAndDescription/DescriptionContainer/staticDescriptionHtml.ts`) puts it in a paragraph, as the editor does. Check: reload such a ticket; the comments below the description do not move.
- `linked-pages-from-the-start` A ticket's linked pages load together with the ticket (`src/utils/controllers/taskDetail/linkedPages.ts`), so the list under the description (`src/components/PageComponents/TaskDetail/CommentAndDescription/DescriptionContainer/DescriptionSubTasks/DescriptionPages.tsx`) is in the first picture. It refreshes in the background from `src/components/PageComponents/TaskDetail/CommentAndDescription/DescriptionContainer/DescriptionSubTasks/TaskPagesContext.tsx`. Check: reload a ticket with linked pages; the comments below the list do not move.
- `empty-description-hint` An empty description shows Add Description and its tip from the first picture. `src/components/PageComponents/TaskDetail/CommentAndDescription/DescriptionContainer/StaticDescriptionShell.tsx` and the editor in `src/components/RTE/Components/TiptapEditor.tsx` draw the same `src/components/RTE/Components/EmptyDescriptionHint.tsx`. Check: reload a ticket without a description on phone and desktop.
- `phone-inbox-buttons-room` On a phone ticket that is in your inbox, Snooze and Remove notification sit in the comment box. `src/components/PageComponents/TaskDetail/CommentAndDescription/CommentContainer/NewCommentComponent.tsx` keeps room for them from the first picture. With `htpr-10923-thumb-buttons` on, that room is 126px on an inbox ticket and 74px on any other, in this file and in `src/components/PageComponents/TaskDetail/InstantTicketShell.tsx`, because Ask AI and New task sit beside the box and take no row (`tests/htpr-10738-comments-first-picture.test.cjs`, `tests/htpr-10899-ticket-frame.test.cjs`). Check: reload such a ticket on a phone; the page does not move up.
- `outlines-and-reactions-from-the-start` The thin outline of the ticket boxes is part of the page itself (`data-task-box-outlines` in `src/app/layout.tsx`; `src/components/ProviderGlobal/GloablProviders.tsx` no longer adds it later). The reaction button loads with the ticket (`src/components/PageComponents/TaskDetail/CommentAndDescription/index.tsx`), so it does not appear, vanish and return. Check: film a reload of a ticket; the first picture has both.
- `phone-comment-field-at-bottom` On phone the comment field of a ticket opened from the inbox sits at the bottom of the screen from its first picture, not a tab bar's height above it (`src/components/PageComponents/TaskDetail/CommentAndDescription/CommentContainer/NewCommentComponent.tsx`). Covered by `tests/htpr-10738-comments-first-picture.test.cjs`.
- `picture-keeps-its-margins` A picture, YouTube or Loom frame has its margins on the element itself (`src/components/RTE/Extensions/resizableMedia/ResizableMediaNodeView.tsx`), not only in the editor's late styles, and nothing on it is animated. Text under a picture stays in place while the editor takes over. Check: reload a ticket with a picture and record the height of its paragraph in every frame.
- `open-from-card` A click on a board card first draws the page from what the board already knows: `src/components/PageComponents/TaskDetail/InstantTicketShell.tsx`, loaded once the board is idle and swapped for the real page in `src/components/PageComponents/TaskDetail/CachedTaskDetailNavigation.tsx`. If it has not loaded yet, the board stays on screen. The real title bar in `src/components/PageComponents/TaskDetail/TopRow/TaskDetailTitleContainer.tsx` holds the summary line's space until the full ticket arrives. Proof: open a ticket from a card on phone and desktop; the rows below the title do not move down when the summary appears.
- `full-page-waits-for-comments` `src/components/PageComponents/TaskDetail/CachedTaskDetailNavigation.tsx` keeps the first picture of a tapped ticket until its comments have arrived, for at most four seconds. A ticket that opens at its top does not wait. Covered by `tests/htpr-10937-wait-for-comments.test.cjs`.
- `title-and-bar-in-place` The first picture gives a one-line title its final height on phone and desktop, so the title and its header keep their place. On phones the space kept for a summary that is still loading is as tall as the summary's row (39px, `TaskDetailTitleContainer.tsx`). The desktop shortcut bar (`src/components/Global/BottomSettings_QuickTips.tsx`, loaded from `src/lib/providers/globalProviderIslands.ts`) shows the ticket shortcuts together with the first picture, before the router reports the new address. Proof: time title, header and bar per frame after a real click. Test: `tests/htpr-10957-title-and-bar-in-place.test.cjs`.
- `back-without-white` Going back from a ticket to a board keeps the ticket's picture until the board is drawn, for at most one second, then swaps in one step (`src/components/PageComponents/TaskDetail/CachedTaskDetailNavigation.tsx` with `holdPictureOnWayToBoard` in `src/lib/navigation/cachedTaskDetail.ts`). It uses the browser's view transitions and Navigation API; a browser without them shows an empty page for a moment, as before. Proof: film a Back from a ticket scrolled to its comments, no empty picture and no scroll jump. Test: `tests/htpr-10961-back-without-white.test.cjs`.
- `opened-from-list-first-picture` The first picture of a ticket opened from a list draws the description with its headings and lists, the details card and, when at most 40 comments are already loaded, those comments and the comment box (`InstantTicketShell.tsx`, `src/lib/taskDetail/standInThread.ts`). On a computer the left menu stays as it was. The picture starts at the newest or first unread comment, and the real page takes over in the same place (`src/components/Modals/SwipeUnread/EmbeddedTaskDetail.tsx`). Someone who scrolls meanwhile is not moved. Check: open a read and an unread ticket from the inbox, on desktop and phone, and follow the newest comment in every frame. It appears once and does not move up or down. The frame around the page (`AI_Chat_Closed_Layout.tsx`, `MobileTopBar.tsx`) grows with a ticket as soon as one is drawn (`data-ticket-page`), without waiting for the address. Covered by `tests/htpr-10899-first-picture.test.cjs`, `tests/htpr-10899-open-in-place.test.cjs` and `tests/htpr-10899-ticket-frame.test.cjs`. The details card also starts with the pull requests and related tickets when the ticket was already loaded on hover (`src/lib/taskDetailReads.ts`). After a very fast click those rows still come in late. A ticket opened from a board that the viewer has read before starts at its end even while its comments load: an empty comment block holds the place (`src/utils/controllers/projects/getBoardTasks.ts` sends the viewer's own last-read time). Check: tap a board card on a phone; the description must not flash up first.
- `editor-block-view` Not reachable today: `src/components/RTE/Extensions/dBlock/dBlockNodeView.tsx` draws a block with add and drag buttons and indents tables, but no editor registers the `DBlock` extension.
- `editor-slash-commands` Typing `/` in the description or comment editor lists the commands in `src/components/RTE/Extensions/SlashCommands/items.ts`, including the AI writing commands. The older improve buttons `src/components/RTE/Components/ImproveButton.tsx` and `src/components/RTE/Components/MobileCommentImproveButton.tsx` are not mounted on any screen today.
- `editor-focus-and-link-paste` Editor focus and key handling live in `src/components/RTE/useTaskDetailEditorKeyboard.tsx`. Pasting a Hypertask ticket or share link turns it into a titled link through `src/components/RTE/Extensions/Hypertask-Links/index.ts`; when the title cannot be read, the link shows its URL.
- `description-shows-before-editor` A plain description shows as static text, and its editor loads only on the first press, focus or key, from `src/components/PageComponents/TaskDetail/CommentAndDescription/DescriptionContainer/DescriptionEditorSlot.tsx` (flag retired; always on).

## How to get to it (user POV)

`https://app.hypertask.ai/detail/project-<id>/<taskNumber>`, opened from a
board card, an Inbox notification, or a deep link.

Time reports are `https://app.hypertask.ai/time` for a signed-in account.
The page title is Time. Back returns to the previous screen.

The description, comments, title, side panel, sub-task modal, and Write with
AI box are on that ticket. The new-task window uses the same empty Due date and
Task size labels.

The task options menu is `src/components/Modals/TaskOptions/TaskOptionsModal.tsx`,
description history is `src/components/Modals/TaskDescriptionHistory/TaskDescriptionHistoryModal.tsx`,
and the related-task search is `src/components/Modals/commands/searchTasks.tsx`.

## Driving it with agent-browser

`agent-browser`, headless, `?realtime=on`. Open the task, edit the
description, save, then leave and reopen the task (or reload) to confirm the
edit stuck. If the ticket involves AI-edited descriptions, trigger that flow
specifically rather than a manual edit.

**Hands-free drive:**
`node .claude/skills/verify-qa/scripts/task-drive-live.mjs <folder> --base http://127.0.0.1:3100 --state <storageState.json>`
Checks the title and saved description, including bold.
Prints PASS/FAIL per step and `task ok`. Loopback only.
`--break title` must print `negative control ok`.
Run hosted with `scripts/verify-qa <branch> hands-free-drives`.

API preview: `POST /api/mcp/tasks/create` with `{"project_id": <id>, "title": "Markdown unwrap check", "description": "<p>**Bold** item</p>"}` answers 200 and the created task's `description` holds `<strong>Bold</strong>`. Never call `POST /api/mcp/comments` without a valid `task_id` and `kind`, which answers 400.

Read each flag's live mode with `ht-verify flags show <key>` before calling a row
(Owner + QA). `htpr-9025-ai-box-outline` is retired ON and `htpr-6177-auto-task-descriptions` retired OFF.

### Time reports

Open `/time` signed in. Confirm the Time reports title, Team, Board, Date
range, and Group by. With no rows, Export CSV is disabled and the list says
No time entries. Pick one board, open + Add time entry, search a disposable
task, set hours, and save. That saved row has an end time, so it shows Edit
and Delete, not Pause or Stop. To check a running row, open that ticket and
press Start, then return to `/time`. The running row shows Pause or Resume,
and Stop. Press Stop before leaving. The duration opens the time log. The
task name links to that ticket.

Live empty state, 2026-11-20: `ht-verify open /time --wait body` gives the
heading Time reports, the SCOPE row Team / Board / User / Date range / Timers /
Group by, `Total 0:00:00`, the + Add time entry button and `No time entries.`
(period included). The URL carries team, from, to and group in the query.

### Local writing assistance and undo

In a disposable ticket description, type a lowercase letter at the start
of an empty paragraph and after a period and a space. The editor capitalizes
it. Press Backspace once, or Ctrl+Z or Cmd+Z, before typing more. The
lowercase letter returns, and the capital was underlined.

### Suggest descriptions from task titles

Retired OFF (`htpr-6177-auto-task-descriptions`): the Settings toggle is removed and the task-writer request kind `auto-description` is rejected with "Automatic description suggestions are turned off".

### Where a ticket opens

Open three disposable tickets
that have no hash deep link: never read, already read with no new comments,
and one with a newer comment than last read. They land on the description,
the newest comment, and the first unread comment. A comment hash still wins.
From a board, a scroll setting other than Bottom stays at the top. From an
inbox item, scroll setting None stays at the top. Test:
`tests/htpr-7315-initial-ticket-position.test.cjs`.

### Ticket chat reminder

Chat about one disposable ticket from the signed-in account, then reopen
it. Above the comments, You chatted about this ticket and Only you see
this list at most three sessions. Another account on the same ticket does
not see them. Clicking a row opens the AI sidebar on that session.

### Cached description, first screen, and summary on view

Open a ticket that was already loaded. The saved description is visible before
the rich editor mounts. Reload a ticket whose editor module is already warm and
the editor mounts without that wait.
Proof: `tests/htpr-7395-cached-static-first.test.cjs`.

A full ticket page loads as that account, not as an RSC request, and with the
board display cookie set. The first HTML includes that account's flag values
and display preferences. Missing the cookie leaves the ticket unseeded (flag
retired in HTPR-9261; always on). Proof:
`tests/firstScreen-ticket-document.test.cjs`.

Record the live summary-on-view schedule and the Stripe checkout mark as
UNREACHABLE. Changing a ticket only marks the summary out of date. Opening
that ticket schedules a summary five seconds later and spends the AI
allowance, which this map does not spend merely to force a summary. A
finished Stripe checkout changes a live team's plan. Do not start a
checkout and do not change a plan. Summary on view is always on since the
flag retired in HTPR-10355. Closest proof is the summary-on-view test file,
including its case where nothing changed starts no run and many opens make
exactly one.

A signed-in person who opens a ticket directly (`src/app/detail/[...slug]/page.tsx`)
marks that board active before the page asks for a summary. Guests, agents and
CLI tokens do not. Ticket-number URLs resolve there without a switch since
`htpr-6868-ticket-prefix` retired in Bulk Sweep 19. The direct ticket-open test
covers this.

### Empty field labels and the right column

Open a ticket and a new task with no due date and no size. Both say No due
date and No size. Set a date and a size and the real values show. The labels
came from the retired `htpr-7868-empty-field-labels` flag and always show now.

Status and Project stay in the side panel. Empty assignee, due date,
priority, size, and tags are hidden. Add field opens the command list of
those empty fields.

### Steady ticket rows

Reload a ticket with an attachment and one with sub-tasks, at 1440x900 and
390x844. Record the height of the description row (`[data-index]` around
`#description-input`) every frame. The first painted height equals the final
one, except for a linked page list or an unsized image in the text, which still
load later. Covered by `tests/htpr-9890-task-detail-layout-stability.test.cjs`.

Then reload a ticket with several comments that you already read. The first
painted frame shows the newest comment and the text never moves. Reload, touch
the page at once, and it stays where you leave it. Open a link to one comment:
it opens at that comment. Covered by `tests/htpr-10738-ticket-start.test.cjs`.

### Sub-task button

Open the sub-task modal on a
disposable ticket. The header is Link existing or create a new subtask. With
an empty search the first row is + Create new sub-task. Type a name and the
row becomes `Create sub-task "<name>"` (with quotes), while matching tasks stay in
the list. The flag is retired, so create always leads the list. Proof:
`tests/htpr-8250-new-subtask-button.test.cjs`.

### Agent images and agent automatic AI

Have an agent put an image in a disposable description or comment without
asking for attachment only or link only. The image is inline, because the
flag is retired and always on. Repeat with an explicit attachment-only or
link-only instruction and the image stays a file or a link. Proof:
`tests/htpr-7514-inline-agent-images.test.cjs`.

An agent-authored change on a disposable ticket does not schedule a ticket
summary, a comment summary, or smart labels, because the flag is retired and
always on. A person editing the same ticket still does. Proof:
`tests/agent-automatic-ai.test.cjs`.

### Sticky title and the Write with AI box

Scroll a long ticket. The title bar stays and a 1px line appears under it.
On a phone, check the line in a dark theme.

Focus an editable description or
comment and press Ctrl+J or Cmd+J. The compose palette stays closed and the
editor's Write with AI toggle runs. The inline box uses the comment well,
the comment-row mic, and a text Rewrite button. Press Ctrl+J or Cmd+J again
inside the box and it closes.

The same box has a 1px outline in the editor border colour (`htpr-9025-ai-box-outline` retired ON). The corners and the controls do not move. No test covers this flag off.


## Gotchas

- The unmounted improve button logs `[ImproveButton] Could not parse the improve error response` when its error reply is not JSON. No screen shows that button today, so the warning cannot be driven.
- Ticket keyboard shortcuts run through `src/app/detail/[...slug]/taskDetailKeyboard.ts`, which reads `src/app/detail/[...slug]/taskDetailEditingKeymap.ts` then `src/app/detail/[...slug]/taskDetailNavigationKeymap.ts`; Ctrl+K results on a ticket run through `src/app/detail/[...slug]/useTaskDetailCommandActions.tsx`. The due date picker is `src/components/Modals/DueDate/index.tsx`, and a cached or embedded ticket is drawn by `src/components/Modals/SwipeUnread/EmbeddedTaskDetail.tsx`.
- Open task not refreshing its description when a realtime update drops
  ([HTPR-6281](https://app.hypertask.ai/detail/project-15/6281), fixed then reverted then re-landed as `#746`, the kind of bug
  that needs the reload check below, not just a live-DOM look).
- AI-edited descriptions losing structure ([HTPR-6561](https://app.hypertask.ai/detail/project-15/6561)).
- Mobile Task Writer saving the wrong thing or locking direct save
  ([HTPR-6564](https://app.hypertask.ai/detail/project-15/6564)).
- Header navigation controls covering the title when the ticket column is
  under 640px wide, e.g. a 900-1100px window with the AI panel open as a plain
  customer
  ([HTPR-7349](https://app.hypertask.ai/detail/project-15/7349)). HTPR-9387
  moved the `TaskMovement` up/down arrows into the right-side
  `TaskOptions.tsx` header `[data-task-detail-navigation="true"]`; only Back
  sits on the left. Measure, do not eyeball: no header control may overlap the
  title at 900, 1024 and 1100px, and the title must not move at 1180px and
  wider or on a phone.
- Description draft autosaves in `src/components/RTE/useTaskDetailEditorDrafts.tsx` carry baseTaskUpdatedAt so late writes after a task save or delete are skipped rather than resurrecting cleared drafts, and PUT /api/tasks/single forwards expectedUpdatedAt, expectedDescription, and expectedTitle guards to return 409 on conflict.
- PUT /api/tasks/single saves only the fields listed in `src/utils/controllers/tasks/singleTaskFieldHelpers.ts`, for people and agents alike. Server-owned columns are ignored, `status: "Deleted"` returns 400, and another `projectId` returns 400, or 403 when the caller cannot open that board. The body always wraps the ticket: `{"newTask":{"id":"{task}","title":"..."}}`. A flat `{"taskId":...}` body returns 400 `Task id is required` and proves nothing about the field list.
- Bulk Sweep 5 retired these flags, so their paths are always on: `src/app/detail/[...slug]/TaskDetailPanels.tsx`, `src/components/Modals/LinksModal/index.tsx`, `src/components/PageComponents/TaskDetail/TopRow/TaskDetailTitleContainer.tsx`, `src/components/RTE/Components/TiptapMainContainer.tsx`, `src/components/RTE/Extensions/SlashCommands/CommandsList.tsx`, `src/components/RTE/useTaskDetailEditorState.tsx`.

### What proof to collect

For a manual edit, screenshot the description before and after, then a
**reload check**: close and reopen the task (or full page reload) and
screenshot again.

Headless, the description editor does not open from a click: clicking
`#description-input` and pressing Enter left no
`#description-container .ProseMirror[contenteditable='true']` mounted and the
stored description empty (tried 2026-11-20 on production). Write the
description through the same route the editor posts, then prove the read
view after a reload:

```bash
ht-verify api PUT /api/tasks/single --data '{"newTask":{"id":<task>,"description":"<p>QA runner description edit.</p>"}}' --confirm --state "$QA_STATE"
ht-verify open /detail/project-7049/<index> --wait "#description-input"
ht-verify probe "#description-container" --text   # the saved text, read from the server
ht-verify shot --session --out description-after-reload.png
```

Right column on the same ticket:
`[data-task-property-label]` has 5 rows (ID, Status, Project, Time, Tags),
an empty due date and size are absent, and `Add field` opens the command
list of the empty fields. `[data-title-container="task-detail"]` had
`border-bottom-width: 0px` before scrolling; scroll the page and re-probe
to see the 1px line.

[HTPR-6281](https://app.hypertask.ai/detail/project-15/6281) needs the
opposite check: it's about the open task **not** picking up a change made
elsewhere while realtime is down. `agent-browser` never gets live push (see
INDEX.md's realtime caveat), so it already runs the polling fallback this bug
is about. Edit the task from a second context or the API while the first
tab has it open, wait for the poll interval, and screenshot the still-open
tab **without reloading**. A reload would fetch fresh from the server and
pass even with the bug present, hiding exactly what broke.

For desktop composer placement, open a ticket with several comments from both
Inbox and its board at 1920x1080 and 1440x900. Scroll to the last comment and
capture it above the Send box, with no overlap or estimated-height gap. Check
empty and one-comment threads, in a disposable local build, and
confirm the separate fixed mobile composer at 390x844 is unchanged.

### Ctrl+O ticket link labels

Open a QA Sandbox task containing absolute and relative ticket links in its
saved description or comments. Wait for the composer, then press Ctrl+O.
Every readable ticket row shows its current ticket ID and title. Search by
title, select the row, and confirm the destination is unchanged. Missing or
unreadable tickets show a URL-derived `PROJECT-<board>-<number>` identifier,
never another board's private title or a raw ticket URL. External links and
attachments keep their labels and destinations. Check after reload and at
1440x900 and 390x844 across Porcelain, Graphite, AMOLED and Dia.

Ticket ID and title labels are always enabled and respect board read access.

Open Ctrl+O on a ticket with visible and offscreen saved links, including in
an embedded ticket panel. Visible links come first; both groups retain their
previous order. A draft comment must not promote a matching offscreen saved
link (flag retired; always on).

### Background smart labels

Creating a task schedules `scheduleClassifyNewTaskAiLabels`; changing its title
or description schedules `scheduleClassifyTaskAiLabels`. Use only disposable
`[qa-runner]` tasks on QA 985's private QA runner board. Create, edit and reload;
verify saved text and existing labels survive. Save the create/update responses
and label readback. Never change funding, plans or keys to exhaust an allowance.

Smart-label backfills remember completed matching and nonmatching verdicts (`htpr-7850-label-backfill-skip-unchanged` retired ON). A repeat skips unchanged inputs
only while label membership still matches the verdict. Changed content, prompt,
or membership remains eligible; unfinished batches are not cached. Off or an
unavailable flag store retains repeat inference. Batch results superseded by a
manual membership or prompt change do not overwrite it; content changes retain
the existing instant refresh.

Verify repeat, changed-input, flag-off, unavailable-store, and batch collection
behavior with `tests/htpr-7850-label-backfill.test.cjs`. For live verification,
use a disposable QA label and tasks; compare label readback and authorized
server-side AI usage records before and after repeated backfills. Do not assume
a public usage API exists. Record live coverage as UNREACHABLE if backfill
triggering or usage records are unavailable.

With `htpr-8099-smart-label-refusal` retired ON, typed daily/monthly allowance refusals
skip classification without clearing labels or raising server-error alerts.
Real provider faults still report. Exercise direct and wrapped refusals, funding
lookup failure, success, Off and unavailable flag-store cases through the
scheduled dispatch in `tests/htpr-8099-smart-label-refusal.test.cjs`. Its flag
stub comes from `tests/helpers/flags.cjs` and throws on any other key. Record live
refusal coverage as UNREACHABLE unless a QA team is already exhausted; local
fixtures do not replace live proof. Read production task-route logs after the
live create/edit to confirm their background jobs did not emit allowance errors.

### Batch 3 proof

Screenshot `/time` empty, then after one added entry, one running timer,
and one CSV export. Press Stop on that timer, then delete the manual entry
and the stopped entry from the time log before leaving.

Runners never switch a flag Off. Read the live mode and leave it.
Screenshot the on state on a disposable QA task only when that account
already has the flag. Reload the ticket after a description, summary, image,
or scroll check.

When the live mode is Owner + QA, screenshot the off state with a plain
account that is not an owner and not QA. When the live mode is Everyone,
live off is UNREACHABLE and the test named in that flag's drive step is the
off proof. When the live mode is already Off, that screen is the off proof
and the on state is unreached. A flag with no named test uses this same rule.

Do not start a Stripe checkout and do not change a live team's plan to
prove the summary-on-view schedule. Do not open a stale ticket to force a
summary, and do not spend an AI allowance on a summary or a smart label.
Delete disposable tasks, drafts, chat sessions, and time entries in the
product UI. Stop any timer this run started before deleting it.

### Cleanup

If you created a test task, hard-delete it via the product UI. Never leave a
task you created (the smoke prefix is `QA_TASK_PREFIX` in
`e2e/smoke/lib/boardSetup.ts`) past the run.

### Description AI draft review

Open a disposable task's
**Write with AI** button. Also check Ctrl+J / Cmd+J from the focused description
and targeted description AI events. The existing inline writer opens without
requesting a draft automatically. Submit only when authorized, review multiple
versions, apply one, save, and reload to confirm the chosen description persists.
Check mobile and desktop, empty descriptions, and existing comments. Confirm
comment AI and New Task compose retain their own behavior. The inline writer is
always on; the previous sidebar routing is gone. Delete disposable QA
tasks and drafts after verification. Never use Valentin's browser or login.

- HTPR-10416 retired the dead OFF flags in `src/components/PageComponents`; ticket detail behavior stays the same.

- Retired dead OFF flag references in `src/components/Common/PersonHovercard.tsx` and `src/components/sidebars/RightSidebar/UserPreference.tsx`.

- Task detail contexts: `src/lib/contexts/TaskDetail/AITaskWriterContext.tsx` and `src/lib/contexts/TaskDetail/DescriptionProvider.tsx`.
