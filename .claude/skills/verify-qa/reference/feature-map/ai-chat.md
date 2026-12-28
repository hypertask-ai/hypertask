# AI chat

## Sub-features

- `first-message-in-an-empty-chat` First message in an empty chat.
- `shared-agent-conversations` Shared agent conversations.
- `following-another-ticket` Following another ticket.
- `leaving-the-full-screen-chat-for-a-ticket` Leaving the full-screen chat for a ticket.
- `ticket-first-creation` Ticket-first creation.
- `agent-ticket-proposals` Agent ticket proposals.
- `manual-chat-control` Manual chat control.
- `floating-chat-outline` Floating chat outline.
- `running-chat-indicators` Running chat indicators.
- `unsent-message-drafts` Unsent message drafts.
- `retiring-a-model-version` Retiring a model version.
- `on-demand-tool-discovery` On-demand tool discovery.
- `malformed-chat-requests` Malformed chat requests.
- `clickable-ticket-answers` Clickable ticket answers.
- `independent-parallel-chats` Independent parallel chats.
- `floating-window-layout` Floating windows and minimized chat placement.
- `opening-while-chat-starts` Opening while chat starts.
- `fullscreen-return-with-automatic-opening-disabled` Fullscreen return with automatic opening disabled.
- `remembered-sidebar-width` Remembered sidebar width.
- `open-chat-keeps-its-space` A desktop reload with the side chat left open draws the page at its final width at once, on boards, tickets, My Tasks, Inbox and Calendar. The empty column has the chat's background until the chat fills it. A closed chat leaves no gap and phones are unchanged. `src/lib/ticketSidebarBoot.ts` holds the space before the app starts, `src/hooks/General/useAiChatAutoOpen.ts` and `src/components/ProviderGlobal/GloablProviders.tsx` hold it until the chat is back, and `src/components/AI_CHAT/AI_Chat_Closed_Layout.tsx` draws the column. Check: click the button labelled Open AI chat, reload, and record the width of `[data-ai-workspace]` in every frame (at 1440px it is 1020px from the first frame).
- `shortcut-bar-beside-chat` The desktop shortcut bar ends where the open side chat begins, from the first picture on. `GloablProviders.tsx` gives it the chat column's width as `--ai-chat-width` on `#gear` (not on the page root), and `ticketSidebarBoot.ts` sets the same value before the app starts. Check: leave the chat open, reload a board, and the bar's shortcuts stay in one place.
- `chat-text-final-size` Chat messages and the message box appear in their final size and spacing. `src/app/layout.tsx` loads `messageItem.scss` and `tiptap.module.scss` with every page, because styles imported by a late component arrive after its text. Check: reload `/chat` and follow the text in every frame.
- `automatic-heartbeat-step-budget` Automatic heartbeat step budget.
- `agent-hovercard-chat-action` Agent hovercard Chat action.
- `agent-sessions-in-the-sidebar` Agent sessions in the sidebar.
- `desktop-chat-keyboard` Desktop chat keyboard. The key check that opens and closes the chat lives in `src/lib/providers/globalProviderHelpers.ts`, called from `src/components/ProviderGlobal/GloablProviders.tsx`.
- `whole-inbox-triage` Whole-inbox triage.
- `direct-anthropic-prompt-caching` Direct Anthropic prompt caching.
- `idle-native-agent-heartbeat` Idle native-agent heartbeat.
- `agent-session-picker-containment` Agent session picker containment.
- `documentation-backed-product-answers` Documentation-backed product answers.
- `compact-automatic-ticket-context` Compact automatic ticket context.
- `floating-panel-elevation` Floating panel elevation.
- `returning-from-settings` Returning from Settings.
- `chat-session-url` Open `/chat/<sessionId>` for one saved conversation. `src/app/chat/[sessionId]/page.tsx` passes that id into the full-screen chat.
- `chat-history-paging` The history list loads thirty titles at a time, and messages load only for the conversation you open (flag `htpr-6971-chat-history-paging` retired in Bulk Sweep 29; always on).
- `chat-names` A new chat is named after its ticket or board, then after its first message, instead of New AI Chat. A manual rename stays.
- `chat-scope-ticket` Docked chat on an open ticket offers Current ticket and limits context to that title, description and comments (flag retired; always on).
- `chat-task-writer` Sidebar chat creates a task from a brief through the task writer. A writer failure does not save chat-authored text.
- `agent-sidebar-chats` The docked sidebar switches between AI chat and accepted agents on that board (flag `htpr-7518-agent-sidebar-chats` retired; always on).
- `keep-ai-chat-closed` The keep-closed preference is permanent and stored per person (flag `htpr-7530-keep-ai-chat-closed` retired).
- `ai-settings` With `htpr-7622-ai-settings` on, personal AI chat beside an open Settings page can propose one change on that page. Apply and Undo go through the app card.
- `ai-team-settings` With `htpr-7769-ai-team-settings` also on, chat on Members or Board members can propose board label create or rename, a board role, or removing a team member, only on the team that owns the open board.
- `ai-team-settings-chat` With `htpr-9282-team-settings-chat` on (Owner + QA), the settings side chat can propose one reversible switch for column visibility, the email notification switch, an AI provider, an existing own key, an own skill, a webhook, or a management key. Owner-only switches stay owner-only. Off keeps those pages manual.
- `ai-chat-change-log` Team settings > AI features shows the team owner a read-only list of AI chat team setting changes (who, what, from -> to, when) from `src/app/api/teams/ai-chat-change-log/route.ts`, rendered by `src/components/Modals/Settings/AiChatChangeLogCard.tsx` inside `src/components/Modals/Settings/AiFeaturesSection.tsx`. Non-owners get 403 on the log endpoint.
- `ai-chat-open-switches` The three per-person auto-open switches are stored and validated by `POST /api/users/preferences` (flag `htpr-7650-ai-chat-open-switches` retired).
- `prompt-caching` Prompt caching is permanent: Claude gateway chat uses automatic caching and OpenAI gateway chat uses a session cache key. Stable rules stay before live context (flag `htpr-7689-prompt-caching` retired; always on).
- `deepseek-flash-fast` The picker lists DeepSeek V4.1 Flash Fast. Saved and requested choices of it are kept.
- `ctrl-tab-session-switch` With `htpr-7763-ctrl-tab-session-switch` on, desktop full-screen chat uses Ctrl+Tab and Ctrl+Shift+Tab to move along the visible rail without wrapping, then focuses the message box.
- `docs-routing` Product, plan, price, limit, shortcut and setup questions search the help docs before the answer, and claim only what those docs state (flag retired).
- `ai-thinking-opt-in` Each signed-in AI feature sends the reasoning effort from one map.
- `chat-prompt-lean` The chat system prompt drops repeated instructions and names the tools this turn can call (flag retired; always on).
- `auto-model` Auto is the default model and each AI job picks inside the models that team has enabled.
- `grok-gemini4-models` Grok 4.7 and Gemini 4 Argon are retired. No picker lists them, and saved or requested choices use the plan default.
- `ai-chip-events` Suggestion chips log shown, clicked, ignored and the next typed text, with the board and chip type. The recorder mounts in `src/app/layout.tsx`, the endpoint is `src/app/api/ai/chip-events/route.ts`, and the screen does not change (flag retired; always on).
- `chat-cleanup` The floating and sidebar composer puts the microphone left of a word Send and shows a Dictation pill, with no sparkle or purple.
- `full-screen-chat-cleanup` `/chat` uses a title-only header, the microphone left of a text Send button, a plain placeholder, 4px corners and tighter list rows.
- `ai-chat-one-composer` Full-screen, sidebar and floating chat share one text box. The plus menu and microphone sit inside it with Send. The board picker and model picker sit below (flag retired; always on).
- `evlog-chat-log` With `htpr-8863-evlog-chat-log` on, each AI chat request writes one structured log line: model, outcome, duration, and on a failure the reason and the next step. The reply does not wait on that line.
- `ai-chat-header-menus` The header title and chevron are one Chat history button. History is searchable and grouped. The overflow menu lists Pin chat open and Keep chat closed on their own lines.
- `phone-chat-drawer` A phone chat header button opens past chats in a side drawer instead of a dropdown. Tapping a chat switches and closes it. Desktop stays unchanged.
- `sidebar-sections` The full-screen rail sections Pinned, Today, Previous 7 days and Older collapse from their headers, and a pinned chat keeps a pin mark.
- `thinking-effort` With `htpr-9004-thinking-effort` on, the model selector adds a Thinking switch and an effort of Low, Medium or High. Thinking starts off.
- `calm-model-picker` The model menu is one flat list: Auto on top, then every model with its provider and price on the right, then effort.
- `chip-starters` Starter questions in a new chat sit at the bottom left, just above the message box, only as wide as their text, in the regular chat font with 4px corners.
- `sidebar-onboarding` With `htpr-10417-sidebar-onboarding` on (Owner + QA), a new owner's first board opens the AI chat on desktop with a three-choice guide (`src/components/AI_CHAT/OnboardingSidebarGuide.tsx`) instead of the Connect your agent popup (`src/components/PageComponents/Kanban/KanbanHomepageComponents/Homepage.tsx`). Opening `/project?id={id}&welcome_ai=1` (the post-signup welcome landing parameter) opens the AI chat sidebar with `OnboardingSidebarGuide` on both desktop and phone so the three choices and dismissal can be verified on any board.
- `copy-agent-prompt` Inside the `htpr-10417-sidebar-onboarding` guide, the connect step leads with a one-click Copy prompt and collapses to a connected state with Start first task (`src/components/AI_CHAT/OnboardingSidebarGuide.tsx`, `src/lib/onboarding/agentPromptCopy.ts`).
- `answer-buttons` With `htpr-8043-answer-buttons` on (Owner + QA), the latest assistant message that asks a question with 2 to 4 clear choices shows clickable answer buttons directly beneath it in `src/components/AI_CHAT/MessageList.tsx`. Choices come from `src/lib/ai/questionAnswerChoices.ts`. Tapping one sends that answer and logs it through `src/lib/ai/chipEvents.ts`. Off keeps the current transcript.
- `jev-auto-model-shadow` With `htpr-9048-jev-auto-model-shadow` on, every Auto turn also asks Jev which effort fits and logs that guess beside Auto's choice. The person still sees Auto's model.
- `chat-board-skills` Picking a board in full-screen `/chat` loads that board's skills in the `/` menu (`src/components/RTE/Extensions/SlashCommands/CommandsList.tsx`). With `All boards` picked, the `/` menu lists personal skills and shows one line asking to pick a board for board skills.
- `older-rail-folded` The full-screen chat rail starts with Older folded shut and Today and Previous 7 days open. Opening or folding a group is saved (flag retired; always on).

## How to get to it (user POV)

The AI chat panel on a board or task (native chat, `src/app/api/ai/`), and
the mobile Agent Chat surface. Non-demo chat uses `/api/ai/chat/stream`
without a native-chat flag; demo chat uses `/api/demo/chat/stream`.

### First message in an empty chat

With `htpr-8812-chat-first-message`, open AI chat from a ticket with no
selected conversation. Type a message and press Send: the existing session
setup must create/select a conversation before the stream starts. There must
be one request to `/api/ai/chat/stream`, using the created session ID, rather
than a permanent “AI chat is still loading” refusal. A failed setup, navigation
to another conversation, or an edited draft during setup must send nothing
and retain the current draft. Existing conversation streams, queues, and Stop
remain independent. Flag off retains the prior missing-session refusal.
For a cost-free dispatch check, intercept the stream request in the headless
browser and return a marked SSE response; explicitly distinguish that check
from a real model reply.

### No empty chats

The history hides conversations with no messages, and opening chat, deleting the last conversation or expiring a session never creates an empty replacement. A new conversation starts only when the person sends a message or starts one on purpose. This is always on (`htpr-9021-no-empty-chats` retired in HTPR-10285). Sources: `src/app/api/ai-chat/all-sessions/route.ts`, `src/app/api/ai-chat/delete-session/route.ts`, `src/utils/controllers/ai-chat/invokeChatSessionExpiry.ts`, `src/hooks/MultiPages/AIChat/usePagedChatHistory.ts`, `src/hooks/MultiPages/AIChat/useSessionAndChatHistory.ts`, `src/components/AI_CHAT/AI_Chat_Sidebar.tsx`.

### Shared agent conversations

Shared conversations are permanent after HTPR-8115. On `/agents/chat`, open
an existing accessible agent and reload its history. The create-session entry
point is `POST /api/ai-chat/create-session` with `agentId`; history and private
drafts use `/api/agent-chat/<sessionId>` and its `/participant` route. Preserve
the existing `sharedConversationEnabled: true` response for ordinary shared
conversations, participants, history pagination and each user's draft. Marked
cross-team conversations stay owner-only, with `participants: null` and
`sharedConversationEnabled: false`. Restore any draft changed during QA.
Authorized teammates must reach the same owner-keyed conversation; private,
revoked, unrelated-team and removed-board access must still be refused. Never
send a message merely to test retirement: that can wake an external runtime.
Use an existing QA conversation and record inaccessible teammate fixtures as
UNREACHABLE, alongside the closest live owner read and route-entry tests.

### Following another ticket

`htpr-7736-chat-follows-task` was retired in HTPR-10430 with the switch Off, so the sidebar keeps one separate conversation per ticket. While it existed, with the flag enabled, pin the sidebar open on a QA
account's ticket. Send a unique marker, then use Next task or a ticket link
in the reply. The same conversation and marker must remain visible. Send
again and inspect `/api/ai/chat/stream`: `session_id` must stay the same,
while `default_context.task_id` names the newly opened ticket.
**New chat** must create a separate conversation on the current ticket.
Creating a ticket through Ctrl+J must still open its own introduction and
conversation. Switching accounts must never show the previous account's chat.
Flag off keeps the existing separate conversations per ticket. Compare sidebar
bounds and composer placement before and after; no controls or layout change.

### Leaving the full-screen chat for a ticket

Flag `htpr-7772-fullscreen-chat-handoff` (Everyone). Open `/chat`, pick a
conversation with a ticket link in an answer, and click the link at 1440x900.
The ticket must open with the chat side panel already open, showing the same
conversation and its last message. No new conversation may start: the app
must not call `/api/ai-chat/create-session`. The welcome screen still reads
`/api/ai-chat/task-sessions` once while the transcript loads; that read
creates nothing. Check the ticket rows under an answer the same way. On a
phone the chat closes on tap as before, and **New chat** still starts a clean
conversation. Flag off closes the chat on the link click and reopening it
shows the ticket's own conversation.

## Driving it with agent-browser

**Hands-free drive, every AI chat change:**
`node .claude/skills/verify-qa/scripts/ai-chat-drive.mjs <folder> --base http://127.0.0.1:3100 --state <storageState.json>`
opens the full-page chat, checks the composer buttons and their names, sends one
message and requires a real assistant answer (not the stub refusal text), then
opens the docked sidebar with the chat shortcut, closes it, and opens the
floating window the same way. It prints `PASS` or `FAIL` per step and ends with `ai-chat drive ok`. It
refuses any base that is not loopback, so it never drives production: run it on
the seeded browser-smoke stack (`scripts/verify-qa <branch> hands-free-drives`
runs it hosted with the AI stub, no model cost).
`--break shortcut` swallows the chat shortcut on purpose; the run must then end
with `negative control ok`, which proves the drive detects a broken shortcut.

Use `agent-browser` headless for the request/reply check. On production,
webdriver or a HeadlessChrome/PhantomJS user agent disables realtime before
`?realtime=on` is considered. That override works earlier only on localhost
or 127.0.0.1; an agent marker still disables it. Verify production realtime
separately in a non-automated QA browser session. Send a message, wait for a reply,
and check which model actually answered if the ticket names one (the model
picker sends a stable `modelOptionId`; see
`src/lib/aiModelOptions.ts` for the current option list).

Ctrl+J new ticket ([HTPR-7317](https://app.hypertask.ai/detail/project-15/7317)):
press Ctrl+J on a board, type a note, create. The ticket opens with the
sidebar intro "I created X from your note. Want me to refine it?" and, under
"Questions and ideas for this ticket", suggestions from
`POST /api/ai/task-questions` with `kind: "new-ticket"`
(`[data-compose-question]`), rendered by `src/components/AI_CHAT/MessageList.tsx`
and served by `src/app/api/ai/task-questions/route.ts`. The usual prompt asks for 2 to 4
chips. Suggestions address writing and format only and may validly be fewer
or absent when no specific improvement is justified (flag retired; always on).
Allowance fallbacks (`htpr-7716-allowance-fallbacks`) are retired and always on:
when the provider refuses the call over allowance, the route returns an empty
suggestion list instead of an error.
Record the response. If chips are returned, wait for them
(about 10 s), click one and check it is sent and answered in the same chat.

### Ticket-first creation

Request one ticket on QA Sandbox.
The saved title-only ticket link appears before its description finishes.
Open that link while writing continues. The completed writer title, body,
priority and size must arrive without reloading. Reload both chat and ticket;
the link and completed content must remain. Ordinary chat must not navigate.
If writing fails, keep the saved ticket and show the unfinished-body notice;
never retry by creating another ticket. Saved title or description edits,
archive and cross-board moves must prevent the background replacement.
Record desktop and phone send-to-visible-link timings separately from
body completion, with sample counts and errors. Keep Task Writer inputs,
models, prompts and output unchanged; prepare context before publishing so
the new ticket cannot become its own duplicate-search result.

### One saved conversation

A signed-in person opens `/chat/<sessionId>`. `src/app/chat/[sessionId]/page.tsx` verifies the signed session through `requireServerCookieUser` before rendering full-screen chat with that session id. `/chat` with no id stays the unspecialized full-screen chat.

### Paged chat history

Open the chat history list on the docked sidebar or on `/chat`. The list always requests thirty titles from `/api/ai-chat/all-sessions` (`src/hooks/MultiPages/AIChat`, `src/components/AI_CHAT`, `src/app/chat`). Opening a row loads that conversation's messages. Further titles arrive only when the list asks for the next page. A server that returns the unpaged list still shows the older full history.

### Names for new chats

Start a chat on a ticket or a board. The title begins as that ticket title or board name. After the first message, an automatic title, including New AI Chat, becomes a short form of that message, at most fifty characters. A title you renamed by hand stays as you wrote it. The title request carries the chat, owning team, board and user gateway tags built in `src/app/api/ai/_lib/modelProviderOptions.ts`, so a title model wrapped by the automatic retry wrapper still names the owning team and passes the shared allowance check.

### Current ticket scope

Open a ticket and the docked AI chat. The scope control lists Current ticket while that ticket is open. Choose it. The turn uses that ticket's title, description and comments, and does not search other tickets. The default scope stays the board until the person chooses Current ticket. Full-screen `/chat` does not add this docked control. `src/app/agents/chat/useAgentChatSend.ts` sends that scope, and `src/app/api/ai/chat/stream/route.ts` accepts it without a flag gate.

### Tasks written from chat

Ask the sidebar chat to create a task from a brief. The create path runs the task writer, including its authoring style, priority and size, before the ticket is saved. If the writer fails or returns an empty title, the turn refuses the write. Chat-authored text is not saved in its place.

### Agents in the sidebar

Open AI chat on a board where you are the owner or an accepted member. Agent sidebar chats are permanent since the `htpr-7518-agent-sidebar-chats` flag was retired. The header reads AI chat, or the selected agent's name. Choose another accepted agent on that board to open that agent's conversation in the same sidebar. A revoked or non-member board does not load that list. The command rows live in `src/components/AI_CHAT/AgentSidebarChatCommands.tsx`. Past chats are always listed first in that component, and `src/components/AI_CHAT/MessageList.tsx` renders the transcript below them.

### Keep chat closed

The keep-closed preference is always on offer and no longer behind a flag. The legacy single switch is no longer rendered on Settings, Task page; the saved preference still keeps the chat closed while manual chat owns every automatic open. Moving through tickets, boards, Inbox and My Tasks leaves the chat closed until you open it.

### Settings changes from chat

With `htpr-7622-ai-settings` on, open one Settings page and the personal AI chat beside it. Ask for one change that belongs on that page: theme on Appearance, a notification on Notifications, or a board role on the members page. The reply is a proposal card. Apply and Undo run the existing settings action after you confirm. Cancel drops the proposal. A proposal expires. An agent chat cannot make one. A board-role change is an access change: apply and undo it only as the board owner, on a board you can restore.

With `htpr-7769-ai-team-settings` also on, the same card covers team changes on Members or Board members, for the team that owns the open board only. Any team member can create or rename a label on that team's boards; Undo of a new label deletes it while no ticket uses it. Only the team owner can change a board role (as that board's owner too) or remove a team member. Removal has no in-chat Undo: `src/components/AI_CHAT/AiSettingChangeCard.tsx` hides it; re-invite from Members. A plain member's role or removal ask, an ask naming another team, or a label from another team's board is refused before any card. Apply and Undo recheck the team access the card was issued for, and each one writes a `Logs` row of type Team with who, what, from, to and teamId. With the flag off, chat cannot propose, load or apply these changes.

With `htpr-9282-team-settings-chat` on (Owner + QA), `src/lib/ai/settings/teamAreas.ts`, `src/lib/ai/settings/catalog.ts`, `src/lib/ai/settings/actions.ts`, `src/lib/ai/tools/settings.ts`, and `src/lib/ai/chatStream/modelTurn.ts` extend the settings side chat to one more page-scoped switch: column visibility on Board settings, the account email notification switch, a team AI provider on AI models, an existing saved key on API keys, an own personal skill on Skills, an active webhook on Webhooks, or a management key on Management keys. Any accepted board member can switch a column and their own email or skill. Only the team owner can switch an AI provider, saved key, webhook, or management key; the card marks those as an access change. Apply and Undo use the same confirmation card and record a receipt; unsupported or off-page asks are refused. With `htpr-9282-team-settings-chat` off, the page catalog, prompt, tool schema, and these pages stay manual exactly as before.

### When chat opens by itself

The three auto-open switches (new tickets, opened tickets, boards) are stored per person and followed in each browser through `POST /api/users/preferences`. Manual chat is now permanent, so `src/components/Modals/Settings/TaskPageSection.tsx` renders none of these switches and the docked chat opens only when you open it. The retired `htpr-7650-ai-chat-open-switches` flag no longer gates the writes.

### Gateway prompt cache

Send a normal gateway chat turn. Claude models on the gateway use automatic caching. OpenAI models on the gateway attach a cache key scoped to the chat session, and the stable rules stay before the live ticket or clock. This is permanent since the `htpr-7689-prompt-caching` flag was retired. The decision lives in `src/app/api/ai/_lib/modelProviderUsage.ts`. Background summaries follow the same path through `src/pages/api/queues/FAST/generateSummary.ts`, and `src/app/api/ai/_lib/taskSummaries.ts` reads comment text only. Direct Anthropic caching is a different flag. This changes paid cache writes, not the words on screen.

### DeepSeek Flash Fast

Open the model picker in chat or in Settings. DeepSeek V4.1 Flash Fast is listed, from `src/lib/aiModelOptions.ts`. Choose it and send. The stream body carries that option. The option costs more than DeepSeek V4.1 Flash and draws on the team AI allowance.

### Ctrl+Tab between chats

With `htpr-7763-ctrl-tab-session-switch` on, open `/chat` on a desktop window at least 768px wide, with at least two chats visible in the rail. The listener in `src/app/chat/Chat.tsx` runs while `htpr-7766-chat-shortcuts` is off. Ctrl+Tab selects the next visible session. Ctrl+Shift+Tab selects the previous one. Neither wraps past the end of the rail. The address becomes `/chat/<sessionId>` and the message box takes focus. Docked chat is unchanged. A phone-width window ignores the keys.

### Answers from the docs

Ask a product, plan, price, limit, shortcut or setup question in AI chat. The turn adds the docs-routing instructions in `src/lib/ai/chatStream/modelTurn.ts` and can call search_help_docs before answering. The answer may state a feature, price, limit or plan name only when the returned article states it. A failed lookup is not proof the feature is absent. Questions about your own tickets still use board tools (flag retired). Chat task-navigation instructions (`htpr-7756-chat-opens-task`) are retired and always on: every chat turn carries the instruction that opening a task means calling `hypertask_get_tasks` with `open=true` and never claiming navigation before the tool returns.

### Reasoning effort map

There is no switch. Each signed-in AI feature sends the reasoning effort stored in one map. Titles, summaries, labels, heartbeats and questions use the lower effort in that map. Chat, task writer and mentions stay on low effort. Calls with no user keep the adaptive medium default. Reasoning tokens are billed as model output. This is separate from the Thinking switch.

### Shorter chat instructions

Send any chat message. The system prompt uses the lean agent instructions and names the tools this turn can call, instead of the longer repeated block (flag retired; always on). Confirmation, task scope, label safety and writing rules stay. The tool validators still decide what a tool may do. Nothing in the composer changes.

### Auto funding order

`src/app/api/ai/_lib/editorAi.ts` enables the Task Writer funding order; `src/app/api/ai/_lib/tokenPassFallback.ts` tries Token Pass before paid Gateway.
Verify Auto uses Anthropic credit first, skips disabled Token Pass providers, and raises an urgent alert only when falling back to paid Gateway.
Hypertask-funded Auto in chat and Task Writer tries Anthropic credit, team-enabled Token Pass models, then paid Vercel Gateway with an urgent funding alert. Customer and agent keys bypass this order. Hypertask-funded direct Anthropic calls always enforce per-team monthly and daily spend caps (even without a fallback Gateway key), and settled or replaced direct usage (including failed attempts recorded by `src/app/api/ai/_lib/modelProviderUsage.ts`) stays counted across Gateway resyncs and billed snapshots (`tests/htpr-10377-anthropic-spend-caps.test.cjs`). Hosted token pass order tests cover both call modes, key isolation, failed finishes, partial output, and attribution. Open `/settings/ai-usage`, wait for `AI usage`, and compare existing records without paid calls.

### Auto model

Open the model picker. Auto is the default, described as picking the right model for each job. A chat turn, and the other AI features that share this preference, route inside the models that team has already enabled.

### Grok 4.7 and Gemini 4 Argon

Open the model picker and the Settings model commands. Grok 4.7, Gemini 4 Argon and the xAI provider row are absent. A saved or requested choice of either model uses the plan default.

### Chip event log

Open a new chat so suggestion chips show, click one, ignore another, then type your own next message. The screen looks the same. The client records shown, clicked, ignored and next_typed, each with the board and the chip type, through `src/lib/ai/chipEvents.ts`. Chip reads live in `src/components/AI_CHAT/WelcomeScreen.tsx`, `src/components/AI_CHAT/MessageList.tsx` and `src/hooks/MultiPages/AIChat/useAiChat.ts` (flag retired; always on).

### Sidebar and floating composer

Open the docked sidebar and the floating chat. The microphone sits to the left of a Send button that uses the word Send. While dictation is active, a Dictation pill is shown. Sparkle and purple are gone from those two surfaces. Sending, dictation and attachments behave as before.

### Full-screen chat cleanup

Open `/chat`. The header is the title only. The microphone sits left of a Send button that uses the word Send. The placeholder is plain. Corners are 4px. Rows in the chat list are shorter. The same composer cleanup is shared with the other chat surfaces that use it. Sending, dictation and session handling stay the same.

### One composer

Open `/chat`, the docked sidebar and the floating window. All three use one text box. Inside that row, from `src/components/AI_CHAT/AiChatOneComposer.tsx`, the plus menu, the microphone and Send sit together. The board picker and the model picker sit below the box. Attachments, dictation, context and sending do the same work as before. The one composer is always on; the previous placement of those controls is gone.

### One log line per chat request

With `htpr-8863-evlog-chat-log` on, send a chat message. After the turn, one structured log records the model, the provider, the outcome and the duration. A failed turn also records why it stopped and the next step. The line carries no prompt text and no keys. The reply is not held back while the line is written. Off leaves today's logs.

### Header menus

Open the docked chat. The title and chevron are one button, Chat history. It opens a searchable list grouped into Today, Previous 7 days and Older. On the desktop sidebar the separate history clock is gone, because that title button opens history. The three-dot menu is one line per item, including Pin chat open and, when the keep-closed switch exists, Keep chat closed. Pin chat open and Keep chat closed still change the same saved open state.

### Phone chat drawer

Open AI chat on a phone from `src/components/AI_CHAT/ChatHeader.tsx` or `/chat` in `src/app/chat/Chat.tsx`. The history button opens a side drawer listing past chats by title, reusing the desktop list. Tapping a chat switches to it and closes the drawer. The backdrop closes it. Desktop stays unchanged.

### Collapsible rail sections

Open `/chat` with several chats. The rail in `src/app/chat/Chat.tsx` groups them as Today, Previous 7 days and Older. A pinned chat also gets a Pinned group. Each header is a button that collapses and expands that group. A pinned chat shows a pin mark on the row, not only while the pointer is over it. Searching the rail does not collapse groups.

### Older chats start folded

Open `/chat` in a fresh browser. The rail in `src/app/chat/Chat.tsx` shows Older folded shut, with Today and Previous 7 days open. Open Older and reload: it stays open. Fold it and reload: it stays shut. Opening or folding Today or Previous 7 days is also kept. Desktop only: the rail is hidden below 768px, so phone `/chat` shows no rail and no Older header.

### Thinking and effort

With `htpr-9004-thinking-effort` on, open the model selector in `src/components/Global/ModelSelectorDropdown.tsx` on a model whose provider is OpenAI, Anthropic, Google or DeepSeek. A Thinking switch is there and starts off. Effort offers Low, Medium and High. The stored default effort is Low. Turn Thinking on, pick High, and the next reply uses that effort. Turn it off and the request sends no thinking effort. Other providers do not show the control. Off keeps today's selector. Thinking tokens are billed as model output for as long as the switch stays on.

### Calm model picker

Open the model menu from the composer on
`/chat`, the docked sidebar or the floating window. `src/components/AI_CHAT/AI_Tiptap_Container.tsx` passes
`calm` into the selector in `src/components/Global/ModelSelectorDropdown.tsx` and
`src/components/Global/modelSelectorHelpers.ts`. The Thinking and effort controls come from
`src/components/Global/CalmModelFooter.tsx`. The menu is one flat list: Auto first, then each available
model with its provider name and price tier on the right, then the effort row. Provider headers, model
descriptions and the reset row are gone. A locked row still says why it is locked. With Auto selected
there is no effort row, because Auto has no fixed model effort. The phone quick picker keeps its
existing list. Saved model choices and routing are unchanged.

### Starter questions

Open a new AI chat so the welcome questions show, in `src/components/AI_CHAT/WelcomeScreen.tsx`. They sit at the bottom left, just above the message box. Each chip is only as wide as its text, uses the regular 14px chat font, and has 4px corners. On a ticket page, press Open AI chat (Ask AI on a phone): the welcome block under Summarize the current task shows the same layout.

### Sidebar onboarding guide

With `htpr-10417-sidebar-onboarding` on, sign up a fresh account and open its first seeded board on desktop. The Connect your agent popup does not appear and the AI chat opens on the right with `src/components/AI_CHAT/OnboardingSidebarGuide.tsx`: "Your board is live. How do you want to start?" and three 4px-corner choices. Connect my coding agent shows the shared connect screen inside the sidebar with Back to choices. Build a board for my project shows three starters; tapping one sends its prompt and the guide does not come back. Just let me look around closes the guide, and a reload keeps it closed. Closing the chat by hand keeps it closed on that board. On a phone at 390x844 the chat stays closed until opened, then shows the same guide with no sideways scroll. Off keeps the popup and the closed chat exactly as before.

In that guide, clicking Connect my coding agent from `/project?id={id}&welcome_ai=1` shows One-prompt setup above the connect screen with a Copy prompt button (accessible name Copy agent prompt) that reads Copied for 1.5s and puts the getting-started prompt on the clipboard.
When the agent connects, the connect screen goes away and stops polling; Agent connected shows a closed Setup · connected section with Copy prompt, a Start first task button that sends a starter prompt and closes the guide, and Dismiss guide.
The `e2e/smoke/lib/onboardingSidebarSmoke.ts` browser smoke (registered in `e2e/smoke/prod.spec.ts`) automates desktop and mobile checks for `/getting-started.md` and the Variant A sidebar guide.

### Jev's effort guess

With `htpr-9048-jev-auto-model-shadow` on, send a message while the selected model is Auto, on a team that is not paying with its own key. Auto still chooses the model the person sees. After that choice, Jev is asked which effort level fits the message, and the guess is stored next to Auto's level. The extra call does not delay the reply. A customer-funded team skips the call. Off stops the extra call and the log. There is nothing new on screen.

### Agent ticket proposals

Use QA 985 and a disposable external agent on QA Sandbox 7049.
Keep its returned token in memory only; do not call a model.
Open its chat with `POST /api/ai-chat/create-session`, send a human
message through `/api/agent-chat/<session>/messages`, then reply through
`POST /api/mcp/chat/sessions/<session>/messages` with `replyToMessageId`
and a `proposal` targeting a Sandbox column. The response must contain
`PENDING` and no ticket. Reload history and require the same proposal.

Confirm through `POST /api/agent-chat/<session>/proposals/<proposal>`
with `{action:"confirm"}`. Repeat confirmation and require the identical
ticket number. Reload history and require that ticket link. A second
proposal dismissed with `{action:"dismiss"}` must reject later confirmation
with 409 and create no ticket. Anonymous reads/confirmation return 401;
a different owner's reads return 404. Ticket confirmation is permanent,
not controlled by a rollout flag.

Record route statuses, proposal states and ticket links, plus desktop and
phone screenshots. Remove only the recorded Sandbox tickets, session and
agent created by this run, through the app APIs.

### Skill suggestion card

`htpr-7779-skill-offers` is retired at OFF. `src/components/AI_CHAT/MessageItem.tsx` renders no Skill suggestion card, `src/lib/ai/skillOffers/offer.ts` stops counting repeated instructions, and the retired skill-offer handler is removed from `src/app/api`.

### Manual chat control

Flag `htpr-8088-manual-chat` is retired and always on. The docked chat opens only
when the user opens it and closes only when the user closes it. Moving between
tickets, boards, My Tasks and Inbox leaves it as it was, and it keeps the same
conversation across those pages inside one team. All three auto-open switches are hidden in `src/components/Modals/Settings/TaskPageSection.tsx`; first paint reserves no chat width. Reload keeps the open or closed state through `sessionStorage` key `ht:aiChatOpen`. Prove at 1440x900 and 390x844 across three tickets and a board, reloading open and closed.

### Floating chat outline

Open chat from a task, use the overflow menu's **Floating window**, then
navigate to Inbox and reopen chat if navigation closed it. The row reads
**Sidebar** while the chat is already floating
(`src/components/AI_CHAT/ChatHeader.tsx:642`). In AMOLED the
floating window has a quiet 1px outline and 5px corners, including the outer
phone sheet. Capture 1440x900 and 390x844 over the inbox. Compare the window
size with the outline disabled; it must not change. Porcelain, Graphite and
Dia keep their existing outlines and corners. The rollback flag is
`htpr-8042-amoled-chat-border`.

### Running chat indicators

The sidebar header and chat history show a spinning icon while that chat
replies. Open the conversation picker while chats A and B are replying;
both saved-chat rows show their own indicator, even after selecting idle C.
Finish or stop A: only A clears. Finish B: B clears too. Failed replies
also clear their indicator. Minimize a running chat: its header still
shows the indicator. Selection, rename, delete and new-chat controls remain
unchanged. Verify desktop and phone in all four themes. The rollback flag
is `htpr-7764-chat-running`; Off hides indicators without stopping replies.

### Unsent message drafts

In both the docked sidebar and `/chat`, type while a reply streams.
Finish, fail or stop that reply: the unsent text must remain.
Queue a follow-up, then type another unsent message; draining the queue
must not clear it. Retry an older message without sending the new draft.
Switch from chat A to B, write different text, then return to A and reload:
each chat restores its own rich-text draft in the same browser tab.
Sending or explicitly clearing a draft must not restore it on reload.
Opening a different account must not expose the previous account's draft.
Capture the typed text before and after, alongside queued-message delivery.

### Retiring a model version

A saved pick, a team feature override or a stored agent pin keeps an old
model id after that version leaves the catalogue, so the retirement is proven
from the saved value, not from a fresh pick.

1. As QA 985, save the old id:
   `POST /api/users/preferences` with `{"aiModelPreferences":{"aiChat":"<old id>"}}`.
   `success: true` means the retired id stayed readable.
2. `POST /api/app-shell/bootstrap` still returns that saved string, so the
   migration happens on read, not by rewriting stored data.
3. Open the AI chat on the account's board: the picker shows the replacement
   model only, and the old label is gone. Settings > Default models and the
   Android composer (`POST /api/android/ai/composer`) list the same set
   (`src/components/Modals/Settings/settingsNavigation.ts:159`).
4. Send a message and record the `modelOptionId` in the `POST
   /api/ai/chat/stream` body: it must be the replacement id, and the reply must
   arrive from that model, not a fallback.
5. Put the account's saved pick back to the replacement id.

The Haiku 4.5 retirement ([HTPR-7940](https://app.hypertask.ai/detail/project-15/7940))
was proven this way: a saved `claude-haiku-4.5` chat pick loaded Haiku 5.5 and
the chat request carried `claude-haiku-5-5`.

The Sol 6.1 to 6.2 upgrade ([HTPR-9458](https://app.hypertask.ai/detail/project-15/9458))
uses the same saved-pick migration in `src/lib/aiModelAliases.ts`, keeps the
provider model string on `src/app/api/ai/_lib/editorAi.ts` and
`src/app/api/ai/_lib/customInstructions.ts`, and falls back through
`src/app/api/ai/chat/stream/modelFallback.ts`. A saved `gpt-6.1-sol-high` pick
loads "GPT Sol 6.2 High" and the picker lists one Sol model.

### On-demand tool discovery

Common ticket and inbox operations stay immediately available (flag retired;
always on). Ask for a read-only saved-view lookup
on QA 985's own private board. Record the existing view tool's stream
status and compare the answer's view identifiers with the board's saved views.
Follow with a common task lookup and verify its result against the board.
The stream does not expose discovery calls separately. Use
`tests/ai-chat-deferred-tools.test.cjs` for provider-request evidence that
`hypertask_search_tools` finds `hypertask_list_views`, describing it activates
its schema, and the following step executes the original tool. Those tests
also verify per-conversation isolation.
Do not request writes, token minting or revocation for this check.

### Malformed chat requests

As QA 985, POST raw malformed JSON (for example `{`) to
`/api/ai/chat/stream`. Preserve HTTP 200, the safe request-body error SSE
frame and the final `done` error frame. An empty message remains a separate
validation refusal. Neither path may call a model or create chat content.
Run `tests/htpr-8107-chat-request-validation.test.cjs` for real POST parsing,
valid-request authorization and genuine read/provider error controls.
When production runtime logs are readable, require an info-level invalid-JSON
refusal without request content or a server-error incident. Otherwise record
that log check as UNREACHABLE, not proven by the unchanged response.

### Answer buttons for chat questions

With `htpr-8043-answer-buttons` on, the latest delivered assistant message in the sidebar, `/chat` or phone chat renders 2 to 4 answer buttons directly beneath it in `src/components/AI_CHAT/MessageList.tsx` when it ends with a question and clear choices. The parser lives in `src/lib/ai/questionAnswerChoices.ts`; chip logging uses the `answer-choices` surface and `answer-choice` type in `src/lib/ai/chipEvents.ts`. Tapping one sends that answer through the normal chat send flow and hides the buttons. Composer typing still works. With the flag off, no buttons or logging change. Capture desktop and phone, and verify streaming and plain replies show no buttons.

### Clickable ticket answers

Ask chat for seven accessible tickets in one group. The streamed reply
must include five rows and a **+2 more** control. Expand the group, then
open a row and confirm the ticket URL matches its number. Repeat in the
sidebar and phone view. Reload the conversation: rows keep their order,
refresh current details, and omit tickets no longer accessible.

Capture all four themes at desktop 1440x900 and phone 390x844. Check the
message and composer stay inside the viewport, and ordinary text replies
still render. The server entry points are
`POST /api/ai/chat/stream` and `GET /api/ai-chat/all-sessions`.

### Hands-free drive on production

```bash
node .claude/skills/verify-qa/scripts/feature-map-drive.mjs ai-chat --dir /tmp/feature-map-drive
```

Prints `PASS` or `FAIL` per step, writes `result.json` and screenshots into `--dir`, and ends with
`ai-chat ok`. It refuses any base except `https://app.hypertask.ai`, uses the `qa-login` identities,
creates only fixtures its own cleanup removes, and never prints a cookie, token or email address.

## Gotchas

- Provider/gateway slug drift breaking a specific model entirely: Grok chat
  moved between the `xai` and `spacexai` gateway slugs three times in one
  week ([HTPR-6349](https://app.hypertask.ai/detail/project-15/6349), [HTPR-6414](https://app.hypertask.ai/detail/project-15/6414), [HTPR-6415](https://app.hypertask.ai/detail/project-15/6415)), then Grok was pulled from
  chat until needed ([HTPR-6349](https://app.hypertask.ai/detail/project-15/6349) again).
- Token usage blowing up ([HTPR-6507](https://app.hypertask.ai/detail/project-15/6507), "reduce AI chat token usage").
- Chat replies not attaching to the right message after a webhook round-trip
  ([HTPR-6553](https://app.hypertask.ai/detail/project-15/6553), two rounds).
- Failed webhook chats not falling back to polling ([HTPR-6566](https://app.hypertask.ai/detail/project-15/6566), reverted
  once, watch for a recurrence).
- Mobile Agent Chat chrome showing on the wrong path, or the wrong composer
  rendering ([HTPR-6476](https://app.hypertask.ai/detail/project-15/6476), two rounds).
- Ctrl+J chips vanishing once the intro reloads from the server under a new
  id ([HTPR-7317](https://app.hypertask.ai/detail/project-15/7317)): wait a
  few seconds after they appear and check they are still there.
- Queued AI chat sends in `src/hooks/MultiPages/AIChat/aiChatSend.ts` and `src/lib/aiChat/sessionMessageQueue.ts` isolate attachment preparation per session and clear the composer atomically on persist before releasing the preparing guard.

Narrow windows (HTPR-9892): `AI_Chat_Closed_Layout.tsx` adds `mobile-tab-bar-content max-md:pt-[var(--mobile-top-bar-h)]` and `max-md:pb-[var(--mobile-dock-h,64px)]` for signed-in shell routes on every device, so the phone insets exist from the server render. The phone top bar and dock still mount only when the window is phone width.

### What proof to collect

For code readability (https://app.hypertask.ai/detail/project-15/7782), request
shell, JSON and SQL fenced blocks plus inline code and a long unbroken line.
Check readable text, monospace, horizontal block scrolling and Copy response
in the docked sidebar, `/chat`, and phone view at 390x844. Capture Porcelain,
Graphite, AMOLED and Dia, plus Follow system with light and dark device modes.

Screenshot the sent message and the received reply together, with the model
name visible if the UI shows it. If the ticket is about a specific
model/provider, don't accept a reply from a silently-substituted fallback
model as a pass.

### Cleanup

Use only the QA account's own private board and record created ticket ids and the
baseline of any ticket the chat may edit. Delete this run's Ctrl+J tickets
and any other tickets it created, and restore edits to pre-existing QA fixtures.
Chat edits can send notifications, which cleanup cannot undo.
Deleting a chat session removes its chat data and attachments, not created
tickets or ticket edits. Delete only the test conversation/thread if cleanup
is needed, never the account's entire chat history.

### Independent parallel chats

Open a long reply in chat A,
queue two follow-ups there, then switch to chats B and C and send in each.
B and C must start before A finishes. Return to each chat: its own Stop
and queue remain intact. A's follow-ups drain in order even while B or C
is selected, using A's prior replies as history. Stop A while B runs;
B must retain its Stop control and finish normally. Repeat with one failed
reply. A late reply acceptance must not clear a new attachment in B.
Capture overlapping request times, session/message IDs, final replies,
and a reload proving each reply stayed in its own transcript. Each chat
session holds one reply at a time, so a second send in the same chat waits
(flag retired; always on). Per-user request limits still apply.

### Opening while chat starts

With application JavaScript delayed, inspect the existing desktop Open and phone AI buttons. They must be
disabled and busy before their handlers attach, without moving. Release
JavaScript; the first accepted click must open chat and its scope picker.
Unknown startup state uses the safe loading state until the handler attaches
(`htpr-8038-chat-opener-ready` retired; always on).
If startup adds `view=default` to the same board URL after Open, chat must
stay open, including when automatic board opening is off. A different board
or a genuinely different view retains its existing automatic-opening policy.

With `htpr-8030-chat-open-race` enabled, load a board with chat closed,
wait for `[data-ai-chat-ready="true"]`, then select **Open AI chat** once.
Server-rendered buttons exist before their client handlers attach; board
columns and `data-board-tasks-hydrated` alone do not prove interaction readiness.
The sidebar and its board-scope picker must stay visible even when the chat runtime is still publishing state.
Opening again must not close a chat already requested open. The existing
**Close AI chat** button must still close it. Capture the first opening
and use the unchanged `[data-ai-chat-scope]:visible > button` scope control.

### Fullscreen return with automatic opening disabled

With automatic chat opening disabled, open the existing sidebar or floating
window using its button and Ctrl+Q. Close and reopen each surface, then open
`/chat?return_to=%2Fmy-tasks` and select **Exit full-screen AI chat**.
The selected docked surface and composer must remain visible after returning
to My Tasks. Repeat at 1440x900 and 390x844, for both sidebar and floating mode.
Closing afterward must still work; ordinary navigation must still respect
saved automatic-opening choices. No chat message needs sending.

### Remembered sidebar width

With `htpr-8013-sidebar-width` enabled, use QA 985's existing sidebar resize
handle on a desktop board. Drag to a new width, close and reopen, then reload
and open a ticket or another board. Each opening must retain the dragged width.
Shrink the window until the sidebar hits its existing 85% viewport limit, then
expand it again: the original dragged width must return. Temporary viewport
clamping must not replace the preference. A second account starts at 420px and
keeps its own drags. Phone chat remains full-width. The flag-off path retains
the previous shared width and viewport clamping behavior.

### Automatic heartbeat step budget

Native agent heartbeat turns enter through `/api/cron/native-agent-heartbeat`,
which reserves an execution and calls `/api/ai/chat/stream` with authenticated
heartbeat headers. The shared model-reply dispatch permits four completed AI
steps in total for a heartbeat, including an empty-response retry.
User-requested agent chats retain 32 steps (flag retired; always on). Tools and
permissions are unchanged.

Run the real-SDK dispatch cases in `tests/ai-chat-deferred-tools.test.cjs`:
four heartbeat steps, 32 user-requested steps, and one empty
stream step plus three retry steps. Preserve the heartbeat durability tests.
After deploy, exercise a normal QA chat. Never invoke
the global cron merely for testing: it wakes other owners' agents. If no
isolated heartbeat trigger and execution-step telemetry are available through
approved product surfaces, record the live four-step case as UNREACHABLE;
do not substitute mocked SDK results for a live heartbeat.

### Agent hovercard Chat action

Retired OFF (`htpr-7737-agent-hover-chat`): no Chat button appears on the agent hovercard; existing sidebar and profile navigation stay.

### Agent sessions in the sidebar

On a board with an agent, open AI chat. The Bot button beside History lists the board's available agents.
Expand an agent, start a new session, then reopen the list and resume its
saved session. History mixes those sessions with personal chats and labels
agent rows with the agent's name. Selecting an agent row must keep its agent
as the destination, rather than sending to general AI chat.

Type `@` in either sidebar composer, pick a board agent, and check the
agent chip and destination. Remove the chip to return to AI chat. Preserve
unsent drafts when switching between two sessions and after reloading the
same browser tab. Check both native agents and connected external agents,
empty rosters, denied board access, desktop and phone, all four themes.
The default conversation used by agent notifications must keep its original
session ID after separate sessions have been created. With the flag Off,
keep the original conversation picker and reject new-session requests.

### Desktop chat keyboard

With `htpr-7766-chat-shortcuts` enabled, focus `/chat`, the docked sidebar,
or a floating chat. `Alt+/` opens the same searchable shortcut list on all
three; `?` also opens it outside editable text. Verify every listed action.

- `Ctrl+Shift+O`: create a chat; await creation, then type immediately.
- `Ctrl+Tab` / `Ctrl+Shift+Tab`: next / previous loaded chat, without wrapping.
  Browsers may reserve these; `Alt+Down` / `Alt+Up` are equivalent fallbacks.
- `Ctrl+Shift+B`: search board scope, arrows and Enter choose; Escape cancels.
- `Ctrl+Shift+F`: search chats; on `/chat`, use the rail search and arrows /
  Enter. Sidebar and floating chat use the shared searchable picker.
  Search for an older, unloaded chat and choose **Load more** with Enter
  until its page appears. The query stays intact and selecting it restores
  composer focus. A pending page cannot be requested twice.
- `Ctrl+Q`: refocus this chat's composer. Outside chat, the existing
  workspace/chat focus toggle keeps its behavior.
- `Ctrl+Shift+M`: model / effort menu. Arrows navigate; Enter or Right opens
  a group, Enter selects, Escape closes. Selection and cancel restore focus.
- `Ctrl+U`: attach a file. Canceling the system dialog keeps composer focus.
- `Ctrl+Shift+D`: start or submit dictation; Escape cancels a recording.
- Typing `@` (or `Option+2` on Mac): mention a task or board. Elsewhere `Alt+2`
  opens favorite board 2, like every other `Alt+0-9`, even from the composer.
- `Enter` / `Ctrl+Enter`: send; `Shift+Enter`: newline; Escape stops a reply.
  An open mention, skill or model picker handles its own keys first.
- `Ctrl+Shift+P`: pin / unpin the current session.
- `Ctrl+Shift+Backspace`: delete only after the existing confirmation.

On Apple keyboards, Cmd replaces Ctrl except for Ctrl+Q and Ctrl+Tab.
Check collapsed chat headers, no focus steal on initial load, and no handler
left after closing a floating chat. With sidebar open but workspace focused,
`c`, `j`, `k`, `/`, Ctrl+K, Ctrl+Shift+J and Ctrl+Q retain their normal behavior.
Use only chats created for this run when verifying deletion. With the flag
disabled in an isolated browser, the prior keyboard behavior remains.

### Whole-inbox triage

Ask chat to read at least 500 Inbox messages. Inspect `hypertask_inbox_list`
results: use `continue=true` across turns or pass `next_cursor` unchanged
until null, without repeated notification IDs
or read confirmations. Compact rows retain ticket names and short comments.
Archive a small batch of this run's QA fixtures only. The preview must name
all affected tickets and sibling messages. Confirm in a later message; the tool replays its server-saved preview
without rematching names or retaining tool-only receipts. `archived_count` must equal the returned notification list and the persisted
Inbox change. Changed targets or new siblings after preview require a fresh
approval; nothing else may disappear. An expired or another chat's list token
must refuse the archive. Never archive pre-existing QA inbox messages.

### Direct Anthropic prompt caching

Use QA 985 on an approved direct-Anthropic team. Send two harmless turns without writes.
Verify the recorded transport is direct Anthropic, not gateway, and the
second completed request records cache reads in the approved AI usage
surface. Keep the system instructions and tool definitions unchanged.
Changing the user, current ticket or clock must not move that live context
inside the system cache boundary. An uncached first request is expected;
cache reads depend on the provider's model-specific minimum and expiry.
Do not make paid model calls without the run's authorization. Offline
transport coverage uses fixture credentials and an intercepted SDK fetch
in `tests/htpr-7855-direct-prompt-cache.test.cjs`; it does not prove live hits.

### Idle native-agent heartbeat

The scheduled entry point is `GET /api/cron/native-agent-heartbeat`. An
unchanged inbox already advances the scan watermark without opening a chat
stream. It always runs the database probe now that
`htpr-7042-neon-work-avoidance` is retired, so keep that behavior.
Each run takes the 20 agents with the oldest attempt time, kept in Redis and
stamped when an attempt starts. `heartbeatAt` is only the scan watermark, so a failed attempt
can leave it unchanged while the agent still rotates to the back.
Use `node --test tests/htpr-7846-idle-heartbeat.test.cjs` for an isolated day
of 96 idle ticks, one new inbox item, replay, scan boundaries, probe failure,
active execution recovery, and rejected cron authorization. External persistence
and the chat stream are intercepted; those counters are not live usage totals.

Production checks are read-only: inspect permitted agents and
`/api/mcp/ai/usage?project_id=<board>&group_by=agent&since=<ISO-date>`.
The usage API groups requests by agent, not heartbeat execution; heartbeat
model usage is recorded under `chat`, alongside interactive agent chats.
Do not call those counts heartbeat-only rows or claim measured savings from
a test-only change. Do not trigger the global cron or create paid model turns
just for this check. Record an unavailable heartbeat-only daily baseline as
UNREACHABLE, with the actual scoped usage response as closest evidence.

### Agent session picker containment

For the approved agent-session layout, open the
existing Bot icon beside History. The picker starts beneath the title,
inside the sidebar, matching the conversation list's position and width.
Names use normal weight; each agent has one complete 16px Bot icon.
The list scrolls and stops above the active composer on desktop and phone.
Escape returns focus to the Bot button. Opening the title list dismisses
the agent list. Expanding an agent keeps its new/saved session actions.

The disposable browser-smoke case `agent sessions reuse the title anchor`
checks geometry, computed weight, icon width and Escape. Live flag Off means
the Bot trigger stays absent; record the enabled path UNREACHABLE without
changing flags or intercepting production flag responses. Do not send paid
agent/model messages solely for this visual check.

### Documentation-backed product answers

Ask twenty product questions with known source articles, plus an own-work
control. Capture the help-search status and the returned article links.
Cover plans, limits, shortcuts, setup, supported features and invented features.
An undocumented feature needs an explicit uncertainty statement, not a promise.
A failed lookup is not proof a feature is absent. Own-ticket questions must
still use board tools instead of help search. Compare cited-article and
wrong-feature rates before and after deployment, with the same model and inputs.

Ask “What can you do?” in the sidebar, `/chat`, floating chat and phone.
The answer should link `https://docs.hypertask.ai/features/ai-chat-capabilities/`.
Check MCP tool guidance through `tools/list` and describe-tool when deferred;
check CLI help search against the same service. Connected clients decide
whether to follow guidance; the server cannot guarantee external model choices.

### Compact automatic ticket context

With `htpr-7856-summary-context`, Current ticket chat and `/api/ai/hyper-mentioned`
use the stored ticket summary plus the newest 20 comments, in chronological
order. Missing summaries fall back to description text. Ask a read-only question
about a recent comment and an older decision retained in the summary; compare
the answer with the ticket. Full-ticket tools remain available for detail and
edits. Task Writer retains its full description HTML and 200-comment context.
The flag-off path retains previous automatic chat context. Use
`tests/htpr-7856-summary-context.test.cjs` for exact provider-message assertions
with 200-comment fixtures, both entry points and rollback. A live answer alone
does not prove the token reduction; compare recorded input usage on equivalent
workloads before claiming savings.

### Floating panel elevation

On desktop, open AI chat and switch it to the floating view. Press Ctrl+J with
it still open. The computed `box-shadow` of `.chatwindow` and of
`#htc .modal-content` must be the same value, and `#htc` itself must report
`none`. Change `--shadow-floating` on the document element: both panels must
change together, and restoring the token must restore both. Check every theme.
Resize to 390x844: the chat sheet must report no shadow.

### Returning from Settings

With `htpr-7783-remember-chat`, select an older conversation, scroll upward,
and leave an unsent draft. Visit Settings and return. Confirm the same
conversation, draft, scroll position and panel visibility survive. Reload,
then explicitly choose New chat: only that action starts another conversation.
Check both full-screen chat and the docked panel. With manual chat enabled,
board navigation must not replace the selected conversation; team and account
switches must not restore another account or team selection. Flag off retains
existing navigation defaults. Reuse existing draft storage; do not send a
message merely to verify navigation.

### Floating window layout

- Enable `htpr-8334-multi-chat-windows` and `htpr-8988-chat-window-layout` on Sandbox 7049. Sidebar New chat and Ctrl+Shift+O stay in the sidebar.
- Choose Floating window and add two chats: three top-level frames do not intersect at 1920x1032; narrow screens use rows. Drag, resize, close and focus each independently.
- Primary Sidebar removes extra windows, not conversations. Minimized restore buttons share one bottom row with horizontal scrolling. Restore and reload: saved secondary conversations stay separate.
- Record both modes and phone at 390x844 in Light, AMOLED and Graphite 2; compare failure captures, not an invented frame. Layout-flag Off retains the old primary panel and positions. No model reply needed.

- HTPR-10416 retired the dead OFF flags in `src/components/AI_CHAT` and `src/components/sidebars`; chat and sidebar behavior stays the same.
- Agent chat context: `src/lib/contexts/Multipages/AI_Agent/AI_Agent_Chat_Context.tsx`.
- HTPR-10999 hides internal error text in 500 and 502 replies from `src/app/api/mcp/ai/task-writer` and `src/app/api/agent-chat`, and `src/app/openapi.json` now gives a description and example for every parameter.
- Suggestion chip event sender, which logs a console warning when a send fails: `src/lib/ai/AiChipEventRecorder.tsx`.
