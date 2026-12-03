export const PLAIN_LANGUAGE_TICKET_LABELS: readonly string[];

export class PlainLanguageTicketError extends Error {
  missing: string[];
  constructor(missing?: string[], message?: string);
}

export function assertPlainLanguageTicketBlock(html: unknown): void;
export function hasPlainLanguageTicketBlock(html: unknown): boolean;
export function missingPlainLanguageTicketLabels(html: unknown): string[];
export function plainLanguageTicketRefusalMessage(missing?: string[]): string;
export function renderPlainLanguageTicketDescription(fields?: Record<string, unknown>): string;
export function plainLanguageIncidentFields(alert: unknown): Record<string, string>;
export function plainLanguageIncidentTitle(alert: unknown): string;

export const INTERNAL_AGENT_TICKET_BOARDS: ReadonlySet<number>;
export function isInternalAgentTicketBoard(projectId: unknown): boolean;
