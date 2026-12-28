import type {
  FeatureFlagMode as PrismaFeatureFlagMode,
  PrismaClient,
  Prisma,
} from "@prisma/client";
import type { AgentId, UserId } from "@/lib/ids";
import prisma from "@/lib/prisma";
import { cache } from "react";
import type { RawFlagMode } from "@/lib/flags/modeCache";
import { FEATURE_FLAG_DEFINITIONS } from "@/lib/flags/definitions";
import type { FeatureFlagDefinition, FeatureFlagKind } from "@/lib/flags/definitions";

export * from "@/lib/flags/keys";
export type { FeatureFlagKind } from "@/lib/flags/definitions";
export function withFeatureFlagSnapshot<T>(run: () => T): T {
  const { withFeatureFlagSnapshot } = require("@/lib/flags/modeCache") as typeof import("@/lib/flags/modeCache");
  return withFeatureFlagSnapshot(run);
}

async function withFlagModeInvalidation<T>(write: () => Promise<T>): Promise<T> {
  if (!process.env.REDIS_URL) return write();
  const { withFlagModeInvalidation } = await import("@/lib/flags/modeCache");
  return withFlagModeInvalidation(write);
}

export const FEATURE_FLAG_OWNER_USER_ID = 6;
export const FEATURE_FLAG_SWEEP_AGENT_ID = "85b985ac-afe8-41a3-a1ac-d9549a9310c7";
const FEATURE_FLAG_OWNER = {
  userId: FEATURE_FLAG_OWNER_USER_ID,
  email: "valentin.yeo@gmail.com",
} as const;
export const FEATURE_FLAG_QA_USER_ID = 985;
export const FEATURE_FLAG_QA_USER = {
  userId: FEATURE_FLAG_QA_USER_ID,
  email: "valentin@hypertask.ai",
} as const;

export const RETIRED_FEATURE_FLAG_KEYS = new Set([
  "htpr-9069-email-layout",
  "htpr-9869-auth-access-error-handler",
  "htpr-10317-guest-cleanup-trashed-rows",
  "htpr-10124-atomic-task-cleanup",
  "htpr-10150-relaxed-mcp-rate-limits",
  "htpr-10312-sign-oauth-success-redirect",
  "htpr-10376-lock-agent-oauth-scope",
  "htpr-9367-feedback-reopen-friction",
  "htpr-10381-reminders-trash-filter",
  "htpr-10382-cycle-delete-guard",
  "htpr-10378-stale-agent-run-cleanup",
  "htpr-10287-device-login-unpin",
  "htpr-10313-disable-verify-code-stats",
  "htpr-10616-sidebar-account-avatar",
  "htpr-10738-steady-ticket-rows",
  "htpr-10657-mcp-abuse-limits",
  "htpr-10662-finished-first-cards",
  "htpr-10932-pages-with-ticket",
  "htpr-9000-square-corners",
  "htpr-9277-boat-dev-model",
  "htpr-7732-baseten-byok",
  "htpr-7939-grok-gemini4-models",
  "htpr-8032-phone-chat-fullscreen",
  "htpr-8957-calm-model-picker",
  "htpr-9019-saved-model-auto",
  "htpr-9284-ai-chat-change-log",
  "htpr-9302-phone-chat-drawer",
  "htpr-9919-batch-layout-flags",
  "htpr-9922-defer-board-warming",
  "htpr-9931-stop-startup-refetches",
  "htpr-9936-defer-startup-banners-modals",
  "htpr-9937-batch-realtime-zero-dups",
  "htpr-9939-instant-ticket-open",
  "htpr-9943-defer-inbox-split-and-dedup",
  "htpr-9932-defer-startup-extras",
  "htpr-10181-figma-cards-open",
  "htpr-8956-ai-chat-header-menus",
  "htpr-7745-builtin-board-skills",
  "htpr-9005-lightning-door",
  "htpr-7612-comment-slash-sidebar",
  "htpr-7742-agent-chat-all",
  "htpr-9064-latest-updates-week",
  "htpr-9686-hide-left-sidebar",
  "htpr-10584-parallel-mcp-auth",
  "htpr-9018-quick-tips",
  "htpr-9031-chip-starters",
  "htpr-10399-board-views-wrap-toggle",
  "htpr-8998-jump-to-top",
  "htpr-9030-htc-command-synonyms",
  "htpr-9626-mobile-mic-first",
  "htpr-7881-chat-board-scope",
  "htpr-9961-display-type-boundary",
  "htpr-7807-empty-view-columns",
  "htpr-8710-restore-themes",
  "htpr-8710-theme-amoled",
  "htpr-8710-theme-dia",
  "htpr-8710-theme-graphite",
  "htpr-8710-theme-porcelain",
  "htpr-8710-theme-system",
  "htpr-9921-dedupe-api-storms",
  "htpr-10397-secondary-state-machines",
  "htpr-7978-ai-chip-events",
  "htpr-7692-billed-cost",
  "htpr-6899-stable-layout",
  "htpr-7736-chat-follows-task",
  "htpr-7975-column-work-limits",
  "htpr-8046-archive-safe",
  "htpr-9055-needs-you",
  "htpr-7779-skill-offers",
  "htpr-9621-auto-switch-account",
  "htpr-7925-free-auto-ai-cap",
  "htpr-8904-agent-automatic-ai",
  "htpr-7848-summary-on-view",
  "htpr-7394-remaining-ai-spend",
  "htpr-9819-board-link-auto-switch",
  "htpr-9732-token-pass-order",
  "htpr-9620-account-switch-shortcut",
  "htpr-9938-cold-ssr-parallel-db",
  "htpr-9827-page-layout-stability",
  "htpr-9829-board-mobile-layout-stability",
  "htpr-9830-tabular-chrome-stability",
  "htpr-9027-amoled-toggle",
  "htpr-9080-split-overflow",
  "htpr-7962-calendar-control-state",
  "htpr-8029-phone-new-task-layout",
  "htpr-9693-dynamic-inbox-favicon",
  "htpr-9828-time-layout-stability",
  "htpr-9865-quiet-agent-moves",
  "htpr-9697-profile-account-switcher",
  "htpr-9050-section-columns",
  "htpr-9365-remove-agents",
  "htpr-6971-chat-history-paging",
  "htpr-7035-demo-login-own-board",
  "htpr-7092-decisions",
  "htpr-8994-clear-waiting-agent",
  "htpr-7514-inline-agent-images", "htpr-7686-free-plan-limits", "htpr-7518-agent-sidebar-chats", "htpr-7689-prompt-caching",
  "htpr-7324-plan-ai-caps", "htpr-7627-ticket-first-screen", "htpr-9021-no-empty-chats", "htpr-9046-jev-duplicate-hint",
  "htpr-7032-email-expiry-copy", "htpr-7530-keep-ai-chat-closed", "htpr-7650-ai-chat-open-switches", "htpr-7859-remove-image-generation",
  "htpr-8088-manual-chat", "htpr-7292-shared-account-category", "htpr-7560-flag-reader-subscribe", "htpr-7615-sidebar-first-paint",
  "htpr-7718-first-visit-flag-seed", "htpr-8145-phone-zoom", "htpr-8149-archive-focus-order", "htpr-8625-board-inbox-archive",
  "htpr-7298-standalone-pages", "htpr-7733-person-assignment-filter", "htpr-8268-mention-by-name", "htpr-8295-agent-me-assignee",
  "htpr-8513-agent-mentions", "htpr-8536-section-not-filter", "htpr-8738-picker-skips-parked", "htpr-8742-attachment-download-hint",
  "htpr-9072-search-description", "htpr-9393-archived-board-task-list", "htpr-7311-decision-comment-link", "htpr-7462-mcp-ratelimit-exact-count",
  "htpr-7547-search-lazy-closed", "htpr-8038-chat-opener-ready", "htpr-8978-agent-upstash-skip", "htpr-6936-ask-ai-fullscreen",
  "htpr-7322-agent-feature-discovery", "htpr-7319-skill-chat-followup", "htpr-8045-inbox-batches", "htpr-7683-ai-chat-ticket-rows",
  "htpr-9361-blocked-view-done", "htpr-7379-inbox-actions-no-outline", "htpr-7263-phone-hold-select", "htpr-7510-favorites-menu-contrast",
  "htpr-7611-comments-fold-from-first-paint", "htpr-7933-plain-language-ticket-template", "htpr-8927-board-card-overflow", "htpr-9266-board-private-pull-request-link",
  "htpr-9076-narrow-inbox-layout", "htpr-9075-card-property-row", "htpr-9274-board-default-subtasks", "htpr-7077-task-writer-real-error",
  "htpr-7086-skip-allowance-report", "htpr-7498-expired-key-feedback", "htpr-7536-plain-ai-feedback", "htpr-7754-deepseek-auth-refusal",
  "htpr-7941-quiet-fixable-reports", "htpr-8031-auto-title", "htpr-7751-own-key-rejected", "htpr-8797-feedback-house-parts",
  "htpr-9581-feedback-pr-repeat", "htpr-9733-task-writer-own-key-refusal", "htpr-9762-own-key-no-credit", "htpr-7260-kanban-select-all",
  "htpr-6868-ticket-prefix", "yper4-910-agent-writing", "htpr-6994-search-esc-leaves", "htpr-7054-ctrlj-due-date",
  "htpr-7471-writer-board-format", "htpr-7387-search-operator-colours", "htpr-7513-writer-project-labels", "htpr-7559-enter-runs-search",
  "htpr-7776-default-view-filters", "htpr-7865-agent-creator-filter", "htpr-7098-batch-background-ai", "htpr-7665-agent-read-role-guard",
  "htpr-7687-allowance-resync", "htpr-7804-blocked-by-me", "htpr-7922-unlimited-free-boards", "htpr-8143-quiet-agent-updates",
  "htpr-7509-write-agents-create-boards", "htpr-9890-task-detail-layout-stability", "htpr-9896-skip-deleted-reminders", "htpr-9897-prune-smoke-fixture",
  "htpr-9901-board-card-bounce", "htpr-7308-phone-layout-width", "htpr-6872-page-image-gallery", "htpr-6555-idle-comment-mic",
  "htpr-7111-inbox-selected-count", "htpr-7585-ctrlj-waits-for-flags", "htpr-8264-inbox-row-fill", "htpr-8138-comment-dictation",
  "htpr-8628-kanban-sticky-header", "htpr-9889-board-card-stability", "htpr-7309-pages-screens", "htpr-8173-description-inline-drafts",
  "htpr-8824-ai-chat-one-composer", "htpr-7129-board-card-fresh-after-escape", "htpr-7393-comment-inline-ai", "htpr-7316-chat-scope-ticket",
  "htpr-7318-ticket-chat-reminder", "htpr-7724-blocker-comment", "htpr-7800-skill-runs-in-sidebar", "htpr-9079-older-rail-folded",
  "htpr-6921-slack-marketplace", "htpr-7044-double-click-to-edit", "htpr-7060-task-writer-empty-and-research", "htpr-7075-background-claude",
  "htpr-7097-deleted-view-leaves-tabs", "htpr-7317-ctrlj-ticket-questions", "htpr-7688-past-chats-first", "htpr-7029-keep-demo-board-on-email-signup",
  "htpr-7036-ctrlk-column-delete-keeps-cards", "htpr-7091-static-description-first", "htpr-7395-cached-static-first", "htpr-7544-ctrlj-sidebar-on-new-task",
  "htpr-7756-chat-opens-task", "htpr-7840-blocked-inbox-archive", "htpr-5908-retype-lowercase", "htpr-7716-allowance-fallbacks",
  "htpr-8205-agent-clear-blocker", "htpr-8917-agent-waiting-person", "htpr-9529-comped-billing-rows", "htpr-9754-escape-stays-on-board",
  "htpr-7057-writer-heading-language", "htpr-7123-writer-ticket-type", "htpr-7312-ctrlj-skills", "htpr-7500-writer-old-structure",
  "htpr-8798-writing-house-rules", "htpr-7977-short-task-writer", "htpr-8960-border-only-select", "htpr-9009-writer-urgency",
  "htpr-9010-task-writer-brain-tag", "htpr-9010-task-writer-memory", "htpr-8095-task-create-ai-step-timing", "htpr-9685-anthropic-credit-first",
  "htpr-9070-still-focus-bar", "htpr-9670-phone-chat-field-mic", "htpr-9688-ai-settings-owner-check", "htpr-7040-last-column-delete-message",
  "htpr-7043-no-empty-board-flash", "htpr-7048-ctrlj-chat-lease", "htpr-7290-durable-signup-identify", "htpr-7305-board-from-text",
  "htpr-7306-ctrlj-footer-one-line", "htpr-7313-ctrlj-always-board-chip", "htpr-7614-selected-card-border", "htpr-7740-create-response",
  "htpr-7743-ai-usage-auth", "htpr-7761-chat-image-urls", "htpr-7765-parallel-chats", "htpr-7768-chat-skill-drafts",
  "htpr-8008-gateway-key-errors", "htpr-8887-feedback-brain-tag", "htpr-8945-ctrl-tab-palette", "htpr-7861-chat-prompt-lean",
  "htpr-9362-hide-active-view", "htpr-7085-ctrlj-writer-reason", "htpr-7343-ctrlj-writer-properties", "htpr-7652-ctrlj-enter-queue",
  "htpr-7675-ctrlj-enter-before-text-renders", "htpr-7907-column-archive", "htpr-8253-ctrlj-ctrl-enter-send", "htpr-8926-comment-mic-pattern",
  "htpr-8931-ctrlk-integrated-tabs", "htpr-8943-ctrlk-tabs-on-top", "htpr-8947-ctrlk-no-footer", "htpr-8954-ctrlk-filled-search",
  "htpr-8905-shared-ticket-writing", "htpr-9286-signout-page", "htpr-9300-compose-cached-open", "htpr-9440-phone-sheet-editor-card",
  "htpr-9542-moved-ticket-old-key", "htpr-9622-amoled-floating-button-ring", "htpr-9546-share-footer-layout", "htpr-7042-neon-work-avoidance",
  "htpr-7480-comment-skill-run", "htpr-7611-comment-parts-one-pass", "htpr-7659-archive-every-send", "htpr-7792-reply-inbox",
  "htpr-8826-blocked-by-me-list", "htpr-9017-smart-page-search", "htpr-9399-archived-board-tickets", "htpr-9016-comment-copy-labels",
  "htpr-9071-inbox-zero-image", "htpr-9078-sidebar-chat-shortcuts", "htpr-9245-chat-waits-for-saved-switches", "htpr-9276-unlink-pull-request",
  "htpr-7569-my-tasks-single-command-center", "htpr-7586-one-questions-call", "htpr-7657-one-toast", "htpr-7685-chat-follows-board",
  "htpr-7702-phone-chat-list", "htpr-7762-chat-new-session-focus", "htpr-7773-chat-header-name", "htpr-7775-saved-url-view",
  "htpr-7801-inbox-visible-order", "htpr-7885-invite-link-dialog", "htpr-8028-mobile-writer-save", "htpr-8014-compose-board-order",
  "htpr-8097-mobile-undo-toast", "htpr-8172-new-task-ai-navigation", "htpr-6940-drop-board-tabs", "htpr-8471-board-refusal-next-step",
  "htpr-8629-kanban-hover-layout", "htpr-7137-bulk-archive-undo-all", "htpr-7534-writing-questions", "htpr-7601-only-viewed-ticket-questions",
  "htpr-7677-board-card-data-once", "htpr-7857-heartbeat-step-cap", "htpr-7862-chat-deferred-tools", "htpr-8199-follow-shortcut-feedback",
  "htpr-8250-new-subtask-button", "htpr-8427-kanban-archive-shortcut", "htpr-8881-board-view-filters", "htpr-8928-bulk-archive-instant-hide",
  "htpr-8976-mouse-multiselect", "htpr-7050-ctrl-o-links", "htpr-7045-shortcuts-help-phone", "htpr-7649-sidebar-view-saved",
  "htpr-7725-saved-view-assignee", "htpr-7990-task-move-refusal", "htpr-8217-agent-follow-reminder", "htpr-8804-visible-links-first",
  "htpr-8962-one-send-clears-inbox", "htpr-8987-chat-blocker-read", "htpr-8997-id-row", "htpr-7074-ticket-page-cls",
  "htpr-7121-mcp-not-found-detail", "htpr-7350-card-title-wrap", "htpr-7723-task-waiting-on", "htpr-8090-assignee-inbox",
  "htpr-7780-docs-routing", "htpr-8052-fullscreen-chat-return", "htpr-8146-settings-name", "htpr-8251-description-ai-edit",
  "htpr-7868-empty-field-labels", "htpr-8955-chat-over-title", "htpr-7030-google-signup-starter-board", "htpr-7031-invite-email",
  "htpr-7049-reload-after-image-chat", "htpr-7131-index-new-tickets", "htpr-7406-desktop-server-board", "htpr-7307-ctrlj-footer-clickable",
  "htpr-7656-ctrlj-skill-menu", "htpr-7749-header-icon-size", "htpr-7783-remember-chat", "htpr-7879-skill-menu",
  "htpr-7970-bulk-blocked-inbox", "htpr-8015-amoled-mode-outline", "htpr-8030-chat-open-race", "htpr-8144-phone-my-tasks",
  "htpr-8141-board-shortcut-tooltip", "htpr-8035-new-task-fill", "htpr-8241-pages-intent-hold", "htpr-8243-board-switch-address",
  "htpr-8275-agent-feedback-note", "htpr-8354-section-name", "htpr-8812-chat-first-message", "htpr-9006-quick-add-column",
  "htpr-8207-qwen-max-byok", "htpr-7047-sharp-plus-signs", "htpr-7020-tag-full-name", "htpr-7079-failed-ai-allowance",
  "htpr-7095-reaction-webhook", "htpr-7099-chat-connection-lost", "htpr-7555-persist-size-once", "htpr-7558-slash-search-focus",
  "htpr-7564-phone-shortcuts-header", "htpr-7571-inbox-ctrlk-close", "htpr-7618-search-rows-fit-pane", "htpr-7708-chat-list-rows",
  "htpr-7774-inclusive-calendar-range", "htpr-7781-skill-validation", "htpr-7794-stop-closes-stream", "htpr-7772-fullscreen-chat-handoff",
  "htpr-8093-agent-chat-keys", "htpr-8868-inbox-first-row", "htpr-7870-appearance-heading-once", "htpr-7033-cli-install-command",
  "htpr-7110-app-saved-static-description", "htpr-7116-ticket-stays-open", "htpr-7141-demo-guest-retry", "htpr-7184-not-found-themed",
  "htpr-7185-delete-task-undo", "htpr-7194-task-box-outlines", "htpr-7321-canvas-links", "htpr-7338-ai-writer-stays-visible",
  "htpr-7349-title-clear-of-nav", "htpr-7397-calendar-loading-shell", "htpr-7473-delete-cancel-closes", "htpr-7501-search-server-start",
  "htpr-7502-search-once", "htpr-7531-escape-own-board", "htpr-7537-first-column-padding", "htpr-7563-search-esc-footer",
  "htpr-7574-invite-picker-latest-members", "htpr-7588-board-shortcut-from-device", "htpr-7644-board-cards-first-draw", "htpr-7690-inbox-hydration-floor",
  "htpr-7695-column-reveal-ahead", "htpr-7757-mcp-skill-context", "htpr-7760-chat-surface", "htpr-7767-session-message-queue",
  "htpr-7839-share-shortcut-tooltips", "htpr-7841-inbox-keeps-scroll", "htpr-7891-palette-share-key-labels", "htpr-7892-agent-inbox-keeps-scroll",
  "htpr-8013-sidebar-width", "htpr-8025-reactive-command-search", "htpr-8039-archive-column-boundary", "htpr-8044-triage-inbox",
  "htpr-8083-inbox-boundaries", "htpr-8139-comment-dictation-scroll", "htpr-8140-ctrlj-dictation-shortcut", "htpr-8142-inbox-keyboard-focus",
  "htpr-8148-inbox-tab-selection", "htpr-8639-calendar-picker-shortcut", "htpr-8889-people-comment-writing", "htpr-9007-column-jk-scroll",
  "htpr-8863-evlog-chat-log", "htpr-7786-quiet-personal-logs", "htpr-7825-whole-help-articles", "htpr-9013-rag-comments",
  "htpr-7728-comment-summary-refusal", "htpr-7796-disabled-provider-pick", "htpr-7819-not-found-no-feedback", "htpr-7190-mcp-resource-host",
  "htpr-7390-mcp-handshake-feedback", "htpr-8200-blocker-list", "htpr-8453-unknown-tool-hint", "htpr-7118-mcp-agent-create",
  "htpr-7220-legacy-sse-keepalive", "htpr-7179-agent-team-bound", "htpr-7691-idempotent-archive", "htpr-7074-phone-workspace-width",
  "htpr-8435-page-export-tables", "htpr-8977-indexed-ticket-lookup", "htpr-8977-materialized-ticket-lookup", "htpr-9015-search-lookups",
  "htpr-9063-comment-audience", "htpr-8971-card-settings", "htpr-8970-calm-cards", "htpr-3533-google-calendar",
  "htpr-7363-chat-task-writer", "htpr-8951-board-github-repos", "htpr-7854-ai-thinking-opt-in", "htpr-7758-progressive-chat-create",
  "htpr-8262-agent-lane-collapse", "htpr-7915-auto-model", "htpr-8084-cross-team-agents", "htpr-8215-agent-archive-delete",
  "htpr-8101-vercel-budget-alerts", "htpr-7699-desktop-cli-token", "htpr-8846-agent-lane-on-readable-board", "htpr-8263-full-screen-chat-cleanup",
  "htpr-8861-agent-login-recovery", "htpr-8264-inbox-name-column", "htpr-5908-local-writing-assistance", "htpr-8255-kanban-cleanup",
  "htpr-7549-first-task-pointer", "htpr-7686-free-plan-copy", "htpr-7624-sealed-webhook-keys", "htpr-8829-ctrlj-plus-composer",
  "htpr-8991-right-column", "htpr-7037-shared-email-layout", "htpr-8261-chat-cleanup", "htpr-7919-allowance-percent",
  "htpr-6817-slack-app", "htpr-7982-cancelled-free", "htpr-8992-sticky-title", "htpr-9025-ai-box-outline",
  "htpr-7529-mcp-act-as-agent", "htpr-8716-quick-entry-focus", "htpr-8042-amoled-chat-border", "htpr-8035-sidebar-new-task",
  "htpr-7764-chat-running", "htpr-7763-ctrl-tab-session-switch", "htpr-8096-ctrl-o-ticket-titles", "htpr-6934-server-first-screen",
  "htpr-5913-consistent-comment-shortcuts", "htpr-6160-inbox-archive-cluster", "htpr-6157-new-task-auto-description", "htpr-6166-scoped-board-refetch",
  "htpr-6129-mobile-agent-chat-viewport", "htpr-6059-lazy-emoji-list", "htpr-6322-agent-chat-parked-reply", "htpr-6447-my-tasks-filter-parity",
  "hyfa-43-factory-owner-preview", "htpr-6072-shallow-board-switch", "htpr-6254-heic-heif-attachments", "htpr-6236-core-actions-smoke",
  "htpr-6035-agent-chat-skills", "yper4-123-board-check", "yper4-160-flag-pages", "htpr-6091-feature-flags",
  "htpr-7727-plain-yes-flag-approval", "htpr-6133-feature-flag-details", "htpr-9028-inline-creation-screenshots", "htpr-6176-flag-ticket-title",
  "htpr-9002-ctrl-j-new-task", "htpr-6179-flag-sort-filter", "htpr-7681-agent-team-openai-default", "htpr-6191-flag-ship-date-clusters",
  "htpr-7634-openai-only-default", "htpr-7575-phone-chat-delete", "htpr-6193-flag-removal-countdown", "htpr-6371-mobile-search",
  "htpr-7755-bulk-preview-confirmation", "htpr-7684-desktop-ai-chat-bearer", "htpr-6800-flag-ticket-id", "htpr-8961-selection-bar-button",
  "htpr-6653-admin-team-comp", "htpr-9066-bulk-archive", "htpr-8055-floating-elevation", "htpr-7905-agent-webhook-auth-header",
  "htpr-6118-comment-reactions-api", "htpr-8973-table-sort-columns", "htpr-8929-column-select-all", "htpr-6123-add-typescript-agent-sdk",
  "htpr-9054-remove-agent-chip-under-title", "htpr-6124-agent-dev-loop", "htpr-7799-project-entry", "htpr-6348-agent-access-delegation",
  "htpr-8048-agent-sessions", "htpr-6473-get-agent", "htpr-8972-table-group-fold", "htpr-6530-mcp-list-query",
  "htpr-8737-bulk-move-board", "htpr-6531-deferred-mcp-tools", "htpr-7788-team-ai-breakdown", "htpr-6532-stateless-mcp",
  "htpr-7855-direct-prompt-cache", "htpr-6268-agent-visibility", "htpr-6906-autocap-undo", "htpr-6320-ai-observability",
  "htpr-8630-table-group-by-tag", "htpr-6673-capture-user-signed-up-in-posthog", "htpr-7550-connect-overlay", "htpr-7076-prompt-cache",
  "htpr-7269-signup-identity-link", "htpr-9026-card-people", "htpr-7509-agent-role-screen", "htpr-7273-column-events",
  "htpr-7278-memory-only-tracking", "htpr-7284-activation-completed", "htpr-7367-server-description-first", "htpr-7133-mcp-ratelimit-fast",
  "htpr-8975-ctrl-j-write-with-ai", "htpr-6456-my-tasks-table-columns", "htpr-8995-picker-auto", "htpr-7730-deepseek-flash-fast",
  "htpr-7315-unread-ticket-opens-top", "htpr-6312-my-tasks-priority-filter", "htpr-7052-chat-names", "htpr-6457-my-tasks-scopes",
  "htpr-8265-task-shortcuts-writer-model", "htpr-8974-table-group-modes", "htpr-6459-my-tasks-overdue-badges", "htpr-9029-sticky-splits",
  "htpr-6460-my-tasks-quick-add", "htpr-7574-owned-unattached-agents", "htpr-6461-my-tasks-snooze", "htpr-7577-add-existing-agent",
  "htpr-6938-my-tasks-icon-controls", "htpr-4857-add-to-slack", "htpr-8216-agent-task-share", "htpr-7871-ctrlk-ellipsis",
  "htpr-7923-unlimited-free-tickets", "htpr-8964-remove-person-hover", "htpr-7852-internal-team-saved-plan", "htpr-8963-sidebar-sections",
  "htpr-7924-free-storage-2gb", "htpr-7924-free-file-25mb", "htpr-7938-fourteen-day-trial", "htpr-8100-no-paid-fallback",
  "htpr-7734-agent-chat-context", "htpr-7289-resume-signup-provisioning", "htpr-8171-hide-tags", "htpr-7748-model-canary-state",
  "htpr-7843-sections-role", "htpr-8047-inbox-zero-agent-actions", "htpr-8909-abandoned-work", "htpr-7838-conflict-no-feedback",
  "htpr-7858-comment-summary-reuse", "htpr-7988-allowance-error-report", "htpr-8197-no-evidence-feedback", "htpr-8218-comment-pin-star",
  "htpr-9048-jev-auto-model-shadow", "htpr-8219-status-update-door", "htpr-8219-velocity-report", "htpr-8349-standalone-html-page",
  "htpr-8777-activity-board-number", "htpr-8839-evidence-board-number", "htpr-9530-onboarding-cli-browser-login", "htpr-9533-probe-synthetic",
  "htpr-7046-tldr-open-questions", "htpr-7127-slack-summary-query", "htpr-7326-slim-mcp-inbox", "htpr-7741-byok-enables-provider",
  "htpr-7752-chat-alert-diagnostics", "htpr-7856-summary-context", "htpr-8135-view-label-error", "htpr-8276-feedback-slack-line",
  "htpr-7519-login-guided-start", "htpr-7863-mcp-page-alias", "htpr-7893-board-alias", "htpr-7894-task-id-ticket-reference",
  "htpr-7895-task-number-alias", "htpr-7897-mcp-input-fields", "htpr-7902-team-id", "htpr-7910-renamed-field-hint",
  "htpr-8018-project-page-size", "htpr-8413-board-team-id", "htpr-7203-mcp-flat-schema", "htpr-7914-ticket-number-hint",
  "htpr-7917-mcp-input-wrappers", "htpr-7934-nearest-field-hint", "htpr-7341-agent-chatter-to-log", "htpr-7512-attach-keeps-comment",
  "htpr-8344-log-post-status", "htpr-8811-agent-note-image-links", "htpr-8786-picker-skips-other-agents", "htpr-8896-skip-taken-work",
  "htpr-7850-label-backfill-skip-unchanged", "htpr-8099-smart-label-refusal", "yper4-915-error-log-never-bug", "htpr-7061-remind-without-inbox",
  "htpr-7064-inbox-remind-returns", "htpr-5993-optimistic-task-uploads", "htpr-6175-quick-entry-cards", "htpr-6369-search-operators",
  "htpr-6514-comment-long-press", "htpr-6860-mobile-page-hide-dock", "htpr-6861-mobile-page-back-row", "htpr-6885-single-undo-toast",
  "htpr-6177-auto-task-descriptions",
  "htpr-6556-mobile-description-first",
  "htpr-7339-agent-pulse-dot",
  "htpr-7472-task-templates",
  "htpr-7692-allowance-drift-check",
  "htpr-7737-agent-hover-chat",
  "htpr-7979-action-chips",
  "htpr-8260-ctrlj-composer-keys",
  "htpr-7328-rounded-theme",
  "htpr-8054-graphite-2",
]);
const RETIRED_SERVER_ONLY_OR_OFF_KEYS = new Set([
  "htpr-7732-baseten-byok",
  "htpr-7939-grok-gemini4-models",
  "htpr-7692-billed-cost",
  "htpr-6899-stable-layout",
  "htpr-7736-chat-follows-task",
  "htpr-7975-column-work-limits",
  "htpr-8046-archive-safe",
  "htpr-9055-needs-you",
  "htpr-7779-skill-offers",
  "htpr-9063-comment-audience",
  "htpr-6934-server-first-screen",
  "htpr-6160-inbox-archive-cluster",
  "htpr-6157-new-task-auto-description",
  "htpr-6322-agent-chat-parked-reply",
  "htpr-6447-my-tasks-filter-parity",
  "hyfa-43-factory-owner-preview",
  "htpr-6236-core-actions-smoke",
  "yper4-123-board-check",
  "yper4-160-flag-pages",
  "htpr-7076-prompt-cache",
  "htpr-7269-signup-identity-link",
  "htpr-7273-column-events",
  "htpr-7278-memory-only-tracking",
  "htpr-7284-activation-completed",
  "htpr-7367-server-description-first",
  "htpr-7133-mcp-ratelimit-fast",
  "htpr-6177-auto-task-descriptions",
  "htpr-6556-mobile-description-first",
  "htpr-7339-agent-pulse-dot",
  "htpr-7472-task-templates",
  "htpr-7692-allowance-drift-check",
  "htpr-7737-agent-hover-chat",
  "htpr-7979-action-chips",
  "htpr-8260-ctrlj-composer-keys",
  "htpr-7328-rounded-theme",
  "htpr-8054-graphite-2",
]);
const RETIRED_CLIENT_FEATURE_FLAGS: Record<string, true> = Object.fromEntries([...RETIRED_FEATURE_FLAG_KEYS].filter((key) => !RETIRED_SERVER_ONLY_OR_OFF_KEYS.has(key)).map((key) => [key, true]));

export const FEATURE_FLAG_KEYS = FEATURE_FLAG_DEFINITIONS.map(({ key }) => key);
export const FEATURE_FLAG_MODES = [
  "OWNER_ONLY",
  "OWNER_AND_QA",
  "EVERYONE",
  "OFF",
] as const;
export type FeatureFlagMode = PrismaFeatureFlagMode;

export class FeatureFlagInputError extends Error {}
export class FeatureFlagApprovalError extends Error {}

type FeatureFlagDatabase = {
  featureFlag: Pick<PrismaClient["featureFlag"], "findUnique">;
  user: Pick<PrismaClient["user"], "findUnique">;
};

async function matchesFeatureFlagIdentity(
  userId: UserId | number,
  identity: { userId: UserId | number; email: string },
  db: FeatureFlagDatabase = prisma,
): Promise<boolean> {
  if (userId !== identity.userId) return false;
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { email: true },
  });
  return user?.email.trim().toLowerCase() === identity.email;
}

const isFeatureFlagOwnerUser = (
  userId: UserId | number,
  db: FeatureFlagDatabase = prisma,
) => matchesFeatureFlagIdentity(userId, FEATURE_FLAG_OWNER, db);

const isFeatureFlagQaUser = (
  userId: UserId | number,
  db: FeatureFlagDatabase = prisma,
) => matchesFeatureFlagIdentity(userId, FEATURE_FLAG_QA_USER, db);

export const isFeatureFlagOwnerUserId = isFeatureFlagOwnerUser;

export async function isOwnerOrQaUserId(
  userId: UserId | number,
  db: FeatureFlagDatabase = prisma,
): Promise<boolean> {
  return (await isFeatureFlagOwnerUser(userId, db)) || (await isFeatureFlagQaUser(userId, db));
}

export async function isFeatureFlagOwner(headers: Headers): Promise<boolean> {
  const { getSessionUser } = await import("@/lib/auth/getSessionUser");
  const session = await getSessionUser(headers);
  return session ? isFeatureFlagOwnerUser(session.userId) : false;
}


export type FeatureFlagRow = {
  key: string;
  kind?: FeatureFlagKind;
  related?: readonly string[];
  mode: FeatureFlagMode;
  updatedAt: Date | null;
  releasedAt: Date | null;
  keep: boolean;
  removalTaskId: number | null;
  shippedOn: string | null;
  description: string;
  ticketId: string | null;
  ticketUrl: string | null;
  ticketTitle: string | null;
  lastChange?: {
    oldMode: FeatureFlagMode | null;
    newMode: FeatureFlagMode;
    actorName: string;
    reason: string | null;
    createdAt: Date;
  } | null;
};

const FEATURE_FLAG_ROW_SELECT = {
  key: true,
  mode: true,
  updatedAt: true,
  releasedAt: true,
  keep: true,
  removalTaskId: true,
} as const;

export const FEATURE_FLAG_TICKET_PROJECT_ID = 15;
export const FEATURE_FLAG_MODE_LOCK_NAMESPACE = 6193;
const FEATURE_FLAG_TICKET_BASE = "https://app.hypertask.ai/detail/project-15";
export const FEATURE_FLAG_ADMIN_URL = "https://app.hypertask.ai/admin/flags";
const LEGACY_FEATURE_FLAG_DESCRIPTION =
  "This older feature flag has no description in this version of the app.";
const FEATURE_FLAG_KEY_TICKET_NUMBER = /^htpr-([1-9]\d*)-[a-z0-9]+(?:-[a-z0-9]+)*$/;

function withFeatureFlagMetadata(
  row: Pick<FeatureFlagRow, "key" | "mode" | "updatedAt" | "releasedAt" | "keep" | "removalTaskId">,
  ticketTitleByNumber: Map<number, string>,
): FeatureFlagRow {
  const definition: FeatureFlagDefinition | undefined = FEATURE_FLAG_DEFINITIONS.find(({ key }) => key === row.key);
  const ticketNumber = FEATURE_FLAG_KEY_TICKET_NUMBER.exec(row.key)?.[1];
  return {
    ...row,
    kind: definition?.kind ?? "feature",
    related: definition?.related ? [...(definition.related ?? [])] : undefined,
    description: definition?.description ?? LEGACY_FEATURE_FLAG_DESCRIPTION,
    shippedOn: definition?.shippedOn ?? null,
    ticketId: ticketNumber ? `HTPR-${ticketNumber}` : null,
    ticketUrl: ticketNumber ? `${FEATURE_FLAG_TICKET_BASE}/${ticketNumber}` : null,
    ticketTitle: ticketNumber ? (ticketTitleByNumber.get(Number(ticketNumber)) ?? null) : null,
  };
}

async function loadFeatureFlagTicketTitles(keys: readonly string[], principal?: { userId: UserId | number; agentId?: AgentId | string | null; teamScope?: import("@/lib/mcp/auth/types").AgentTokenTeamScope | null }): Promise<Map<number, string>> {
  const ticketNumbers = keys
    .map((key) => FEATURE_FLAG_KEY_TICKET_NUMBER.exec(key)?.[1])
    .filter((value): value is string => value !== undefined)
    .map(Number);
  if (ticketNumbers.length === 0) return new Map();
  const project = principal && (principal.agentId || principal.teamScope != null)
    ? (await import("@/utils/controllers/projects/getAllIncludes")).projectContentAccessWhere(principal.userId, principal.agentId, principal.teamScope)
    : undefined;
  const tickets = await prisma.task.findMany({
    where: { projectId: FEATURE_FLAG_TICKET_PROJECT_ID, uniqueIndex: { in: ticketNumbers }, ...(project ? { project } : {}) },
    select: { uniqueIndex: true, title: true },
  });
  if (tickets.length && principal?.agentId) {
    const { recordAgentBoardScopeMiss } = await import("@/lib/auth/agentScope");
    recordAgentBoardScopeMiss(FEATURE_FLAG_TICKET_PROJECT_ID, "read");
  }
  return new Map(tickets.map((ticket) => [ticket.uniqueIndex, ticket.title]));
}

export function featureFlagModeEnabled(
  mode: FeatureFlagMode,
  isOwner: boolean,
  isQa: boolean,
): boolean {
  if (mode === "EVERYONE") return true;
  if (mode === "OWNER_AND_QA") return isOwner || isQa;
  if (mode === "OWNER_ONLY") return isOwner;
  return false;
}

const DEFAULT_FEATURE_FLAG_MODE: FeatureFlagMode = "OWNER_AND_QA";
const DEFAULT_BUGFIX_FLAG_MODE: FeatureFlagMode = "EVERYONE";

export function defaultFeatureFlagMode(key: string): FeatureFlagMode {
  const definition: FeatureFlagDefinition | undefined = FEATURE_FLAG_DEFINITIONS.find(({ key: declaredKey }) => declaredKey === key);
  return definition?.defaultMode ?? (definition?.kind === "bugfix"
    ? DEFAULT_BUGFIX_FLAG_MODE
    : DEFAULT_FEATURE_FLAG_MODE);
}

const FLAG_SNAPSHOT_PREFIX = "gz:";

export async function encodeFlagSnapshot(snapshot: Array<number | RawFlagMode>): Promise<string> {
  const { gzipSync } = await import("node:zlib");
  return FLAG_SNAPSHOT_PREFIX + gzipSync(JSON.stringify(snapshot)).toString("base64");
}

async function decodeFlagSnapshot(raw: string): Promise<unknown> {
  if (!raw.startsWith(FLAG_SNAPSHOT_PREFIX)) return JSON.parse(raw);
  const { gunzipSync } = await import("node:zlib");
  const compressed = Buffer.from(raw.slice(FLAG_SNAPSHOT_PREFIX.length), "base64");
  return JSON.parse(gunzipSync(compressed).toString("utf8"));
}

const flagModeLookups = new Map<"agent" | "cli" | "human", { generation: number; promise: Promise<RawFlagMode[] | null> }>();

async function loadRawFlagModes(): Promise<RawFlagMode[] | null> {
  const {
    FLAG_MODE_CACHE_KEY,
    FLAG_MODE_GENERATION_KEY,
    FLAG_MODE_WRITERS_KEY,
    FLAG_SNAPSHOT_MAX_AGE_MS,
    flagCacheCommand,
    flagCacheGeneration,
    flagCacheSkipsUpstash,
    flagModeScope,
    readProcessFlagCache,
    storeProcessFlagCache,
  } = await import("@/lib/flags/modeCache");
  const cachedProcess = readProcessFlagCache();
  if (cachedProcess) return cachedProcess;
  if (!process.env.REDIS_URL) return null;
  const audience = flagModeScope.getStore()?.audience ?? "human";
  const processGeneration = flagCacheGeneration();
  const pending = flagModeLookups.get(audience);
  if (pending?.generation === processGeneration) return pending.promise;
  const startedAt = Date.now();
  const read = async (): Promise<RawFlagMode[] | null> => {
    try {
      if (flagCacheSkipsUpstash(audience)) {
        const rows = await prisma.featureFlag.findMany({ select: { key: true, mode: true } });
        return storeProcessFlagCache(rows, startedAt, processGeneration) ? rows : null;
      }
      const redis = await flagCacheCommand(import("@/lib/redis").then(({ getRedis }) => getRedis()));
      const [writers, generation, cached] = await flagCacheCommand(redis.mget(
        FLAG_MODE_WRITERS_KEY, FLAG_MODE_GENERATION_KEY, FLAG_MODE_CACHE_KEY,
      ));
      if (writers && writers !== "0") return null;
      let rows: RawFlagMode[];
      if (cached) {
        const snapshot: unknown = await decodeFlagSnapshot(cached);
        if (!Array.isArray(snapshot) || typeof snapshot[0] !== "number"
          || snapshot[0] > startedAt || snapshot[0] + FLAG_SNAPSHOT_MAX_AGE_MS <= Date.now()) return null;
        rows = snapshot.slice(1);
        if (!rows.every((row) => typeof row?.key === "string" && FEATURE_FLAG_MODES.includes(row.mode))) return null;
        return storeProcessFlagCache(rows, snapshot[0], processGeneration) ? rows : null;
      }
      rows = await prisma.featureFlag.findMany({ select: { key: true, mode: true } });
      const filled = await flagCacheCommand(redis.eval(`
        if (redis.call('GET', KEYS[1]) or '0') == '0'
          and (redis.call('GET', KEYS[2]) or '0') == ARGV[1] then
          return redis.call('SET', KEYS[3], ARGV[2], 'EX', 30)
        end
        return 0
      `, 3, FLAG_MODE_WRITERS_KEY, FLAG_MODE_GENERATION_KEY, FLAG_MODE_CACHE_KEY,
      generation ?? "0", await encodeFlagSnapshot([startedAt, ...rows]))).catch(() => undefined);
      if (filled === 0) return null;
      return storeProcessFlagCache(rows, startedAt, processGeneration) ? rows : null;
    } catch {
      return null;
    }
  };
  const promise = read().finally(() => {
    if (flagModeLookups.get(audience)?.generation === processGeneration) flagModeLookups.delete(audience);
  });
  flagModeLookups.set(audience, { generation: processGeneration, promise });
  return promise;
}

const requestFlagModes = cache(loadRawFlagModes);
async function rawFlagModes(): Promise<RawFlagMode[] | null> {
  if (!process.env.REDIS_URL) return null;
  const { flagModeScope } = await import("@/lib/flags/modeCache");
  const scope = flagModeScope.getStore();
  return scope ? (scope.modes ??= loadRawFlagModes()) : requestFlagModes();
}


export async function featureFlagCandidateUserIds(
  key: string,
  db: FeatureFlagDatabase = prisma,
): Promise<number[] | null> {
  if (RETIRED_FEATURE_FLAG_KEYS.has(key)) return [];
  const modes = db === prisma ? await rawFlagModes() : null;
  const row = modes
    ? modes.find((row) => row.key === key)
    : await db.featureFlag.findUnique({ where: { key }, select: { mode: true } });
  const mode = row?.mode ?? defaultFeatureFlagMode(key);
  if (mode === "EVERYONE") return null;
  if (mode === "OFF") return [];
  return mode === "OWNER_AND_QA"
    ? [FEATURE_FLAG_OWNER_USER_ID, FEATURE_FLAG_QA_USER_ID]
    : [FEATURE_FLAG_OWNER_USER_ID];
}

export async function isFeatureEnabled(
  key: string,
  userId: UserId | number,
  db: FeatureFlagDatabase = prisma,
): Promise<boolean> {
  if (RETIRED_FEATURE_FLAG_KEYS.has(key)) return false;
  const modes = db === prisma ? await rawFlagModes() : null;
  const row = modes
    ? modes.find((row) => row.key === key)
    : await db.featureFlag.findUnique({ where: { key }, select: { mode: true } });
  const declared = (FEATURE_FLAG_KEYS as readonly string[]).includes(key);
  if (!row && !declared) return false;
  const mode = row?.mode ?? defaultFeatureFlagMode(key);
  const includesOwner = mode === "OWNER_ONLY" || mode === "OWNER_AND_QA";
  return featureFlagModeEnabled(
    mode,
    includesOwner && (await isFeatureFlagOwnerUser(userId, db)),
    mode === "OWNER_AND_QA" && (await isFeatureFlagQaUser(userId, db)),
  );
}

export async function isFeatureEnabledForEveryone(
  key: string,
  db: FeatureFlagDatabase = prisma,
): Promise<boolean> {
  if (RETIRED_FEATURE_FLAG_KEYS.has(key)) return false;
  const modes = db === prisma ? await rawFlagModes() : null;
  const row = modes
    ? modes.find((row) => row.key === key)
    : await db.featureFlag.findUnique({ where: { key }, select: { mode: true } });
  const declared = (FEATURE_FLAG_KEYS as readonly string[]).includes(key);
  if (!row && !declared) return false;
  return (row?.mode ?? defaultFeatureFlagMode(key)) === "EVERYONE";
}

export async function listFeatureFlagModes(
  options: { includeTicketTitles?: boolean; includeLastChange?: boolean; principal?: { userId: UserId | number; agentId?: AgentId | string | null; teamScope?: import("@/lib/mcp/auth/types").AgentTokenTeamScope | null } } = {},
): Promise<FeatureFlagRow[]> {
  const stored = (
    await prisma.featureFlag.findMany({
      select: FEATURE_FLAG_ROW_SELECT,
      orderBy: { key: "asc" },
    })
  ).filter(({ key }) => !RETIRED_FEATURE_FLAG_KEYS.has(key));
  const ticketTitleByNumber = options.includeTicketTitles
    ? await loadFeatureFlagTicketTitles([
        ...new Set([...FEATURE_FLAG_KEYS, ...stored.map(({ key }) => key)]),
      ], options.principal)
    : new Map<number, string>();
  const byKey = new Map<string, FeatureFlagRow>(
    FEATURE_FLAG_KEYS.map((key) => [
      key,
      withFeatureFlagMetadata(
        { key, mode: defaultFeatureFlagMode(key), updatedAt: null, releasedAt: null, keep: false, removalTaskId: null },
        ticketTitleByNumber,
      ),
    ]),
  );
  stored.forEach((row) => byKey.set(row.key, withFeatureFlagMetadata(row, ticketTitleByNumber)));
  if (!options.includeLastChange) return [...byKey.values()].sort((a, b) => a.key.localeCompare(b.key));
  const changes = await prisma.featureFlagChange.findMany({
    relationLoadStrategy: "join",
    where: { key: { in: [...byKey.keys()] } },
    distinct: ["key"],
    orderBy: [{ key: "asc" }, { id: "desc" }],
    select: {
      key: true, oldMode: true, newMode: true, agentName: true, reason: true, createdAt: true,
      user: { select: { displayName: true, email: true } },
    },
  });
  const lastChangeByKey = new Map(changes.map(({ key, agentName, user, ...change }) => [
    key, { ...change, actorName: agentName ?? user.displayName ?? user.email },
  ]));
  return [...byKey.values()]
    .map((row) => ({ ...row, lastChange: lastChangeByKey.get(row.key) ?? null }))
    .sort((a, b) => a.key.localeCompare(b.key));
}

export async function featureFlagsForUser(
  userId: UserId | number,
): Promise<Record<string, boolean>> {
  const modes = await rawFlagModes();
  const rows = modes
    ? [...new Map([
        ...FEATURE_FLAG_KEYS.map((key) => [key, { key, mode: defaultFeatureFlagMode(key) }] as const),
        ...modes.filter(({ key }) => !RETIRED_FEATURE_FLAG_KEYS.has(key)).map((row) => [row.key, row] as const),
      ]).values()].sort((a, b) => a.key.localeCompare(b.key))
    : await listFeatureFlagModes();
  const isOwner = rows.some(
    (row) => row.mode === "OWNER_ONLY" || row.mode === "OWNER_AND_QA",
  )
    ? await isFeatureFlagOwnerUser(userId)
    : false;
  const isQa = rows.some((row) => row.mode === "OWNER_AND_QA")
    ? await isFeatureFlagQaUser(userId)
    : false;
  return {
    ...Object.fromEntries(
      rows.map((row) => [
        row.key,
        featureFlagModeEnabled(row.mode, isOwner, isQa),
      ]),
    ),
    ...RETIRED_CLIENT_FEATURE_FLAGS,
  };
}

export function validFeatureFlagKey(key: string): boolean {
  return key.length <= 100 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(key);
}

export async function setFeatureFlagMode(
  key: string,
  mode: FeatureFlagMode,
  actor?: { userId: UserId | number; agentId?: AgentId | string; agentName?: string; reason?: string; source: "page" | "api" },
  verify?: (tx: Prisma.TransactionClient) => Promise<void>,
  recordChange?: (tx: Prisma.TransactionClient, changeId: number) => Promise<void>,
): Promise<FeatureFlagRow> {
  if (!validFeatureFlagKey(key) || !FEATURE_FLAG_MODES.includes(mode)) {
    throw new FeatureFlagInputError("Invalid feature flag");
  }
  if (RETIRED_FEATURE_FLAG_KEYS.has(key)) {
    throw new FeatureFlagInputError("Unknown feature flag");
  }
  const declared = (FEATURE_FLAG_KEYS as readonly string[]).includes(key);

  const write = () => prisma.$transaction(async (tx) => {
    await tx.$executeRaw`
      SELECT pg_advisory_xact_lock(
        CAST(${FEATURE_FLAG_MODE_LOCK_NAMESPACE} AS integer),
        hashtext(${key})
      )
    `;
    await verify?.(tx);
    const stored = await tx.featureFlag.findUnique({
      where: { key },
      select: { key: true, mode: true, releasedAt: true },
    });
    if (!declared && !stored) throw new FeatureFlagInputError("Unknown feature flag");
    const change = actor && stored?.mode !== mode
      ? await tx.featureFlagChange.create({
          data: { key, oldMode: stored?.mode ?? null, newMode: mode, ...actor },
          select: {
            id: true, oldMode: true, newMode: true, reason: true, createdAt: true,
            user: { select: { displayName: true, email: true } },
          },
        })
      : null;

    if (change) await recordChange?.(tx, change.id);
    if (key === "htpr-7582-agent-access-request" && mode === "OFF") {
      await tx.logs.create({ data: { type: "Board", status: "Normal", LoggedById: actor?.userId ?? null, log: "agent_board_access_requests_disabled" } });
      const pending = await tx.agentBoardAccessRequest.findMany({ where: { status: "pending" } });
      for (const request of pending) {
        const cancelled = await tx.agentBoardAccessRequest.updateMany({
          where: { id: request.id, status: "pending" },
          data: { status: "cancelled", resolvedAt: new Date(), resolutionReason: "feature_disabled" },
        });
        if (cancelled.count !== 1) continue;
        await tx.logs.create({ data: { type: "Board", status: "Normal", LoggedById: actor?.userId ?? request.ownerUserIdAtRequest,
          log: JSON.stringify({ event: "agent_board_access_request", operation: "cancelled", outcome: "terminal", reason: "feature_disabled", requestId: request.id,
            agentId: request.agentIdAtRequest, ownerId: request.ownerUserIdAtRequest, projectId: request.projectIdAtRequest, credential: "flag_transition" }) } });
      }
    }


    const entersEveryone = mode === "EVERYONE" && (stored?.mode !== "EVERYONE" || !stored.releasedAt);
    const release = entersEveryone ? { releasedAt: new Date(), removalTaskId: null } : {};

    const row = await tx.featureFlag.upsert({
      where: { key },
      create: { key, mode, ...release },
      update: { mode, ...release },
      select: FEATURE_FLAG_ROW_SELECT,
    });
    return {
      ...row,
      lastChange: change ? {
        oldMode: change.oldMode,
        newMode: change.newMode,
        reason: change.reason,
        createdAt: change.createdAt,
        actorName: actor?.agentName ?? change.user.displayName ?? change.user.email,
      } : null,
    };
  }, key === "htpr-7582-agent-access-request" ? { isolationLevel: "Serializable" } : undefined);
  const row = await withFlagModeInvalidation(async () => {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await write();
      } catch (error) {
        if (key !== "htpr-7582-agent-access-request" || attempt >= 3 ||
            !(typeof error === "object" && error !== null && "code" in error && error.code === "P2034")) throw error;
      }
    }
  });
  return withFeatureFlagMetadata(row, await loadFeatureFlagTicketTitles([key], actor));
}

export async function setFeatureFlagKeep(key: string, keep: boolean): Promise<FeatureFlagRow> {
  if (!validFeatureFlagKey(key)) throw new FeatureFlagInputError("Invalid feature flag");
  if (RETIRED_FEATURE_FLAG_KEYS.has(key)) throw new FeatureFlagInputError("Unknown feature flag");
  const declared = (FEATURE_FLAG_KEYS as readonly string[]).includes(key);
  const stored = await prisma.featureFlag.findUnique({ where: { key }, select: { key: true } });
  if (!declared && !stored) throw new FeatureFlagInputError("Unknown feature flag");

  const [row, ticketTitleByNumber] = await Promise.all([
    withFlagModeInvalidation(() => prisma.featureFlag.upsert({
      where: { key },
      create: { key, mode: defaultFeatureFlagMode(key), keep },
      update: { keep },
      select: FEATURE_FLAG_ROW_SELECT,
    })),
    loadFeatureFlagTicketTitles([key]),
  ]);
  return withFeatureFlagMetadata(row, ticketTitleByNumber);
}
