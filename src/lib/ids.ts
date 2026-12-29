import type { Agent, Comment, Project, Section, Task, Team, User } from "@prisma/client";
import { z } from "zod";

export type Result<T, E = string> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

export function ok<T>(value: T): Result<T, never> {
  return { ok: true, value };
}

export function err<E>(error: E): Result<never, E> {
  return { ok: false, error };
}

declare const userIdBrand: unique symbol;
declare const agentIdBrand: unique symbol;
declare const teamIdBrand: unique symbol;
declare const projectIdBrand: unique symbol;
declare const taskIdBrand: unique symbol;
declare const sectionIdBrand: unique symbol;
declare const commentIdBrand: unique symbol;
declare const ownedStripeCustomerIdBrand: unique symbol;

export type UserId = User["id"] & { readonly [userIdBrand]: true };
export type AgentId = Agent["id"] & { readonly [agentIdBrand]: true };
export type TeamId = Team["id"] & { readonly [teamIdBrand]: true };
export type ProjectId = Project["id"] & { readonly [projectIdBrand]: true };
export type TaskId = Task["id"] & { readonly [taskIdBrand]: true };
export type SectionId = Section["id"] & { readonly [sectionIdBrand]: true };
export type CommentId = Comment["id"] & { readonly [commentIdBrand]: true };
export type OwnedStripeCustomerId = NonNullable<Team["stripe_customer_id"]> & { readonly [ownedStripeCustomerIdBrand]: true };

export const DATABASE_INT_MAX = 2_147_483_647;

const positiveInteger = z.number().int().positive().max(DATABASE_INT_MAX);
const nonEmptyString = z.string().trim().min(1);

export const userIdSchema = positiveInteger.transform((value) => value as UserId);
export const agentIdSchema = nonEmptyString.transform((value) => value as AgentId);
export const teamIdSchema = nonEmptyString.transform((value) => value as TeamId);
export const projectIdSchema = positiveInteger.transform((value) => value as ProjectId);
export const taskIdSchema = positiveInteger.transform((value) => value as TaskId);
export const sectionIdSchema = positiveInteger.transform((value) => value as SectionId);
export const commentIdSchema = positiveInteger.transform((value) => value as CommentId);

function parseWith<T>(schema: z.ZodType<T>, input: unknown): Result<T> {
  const parsed = schema.safeParse(input);
  return parsed.success ? ok(parsed.data) : err(parsed.error.issues[0]?.message ?? "Invalid identifier");
}

export function parseUserId(input: unknown): Result<UserId> {
  return parseWith(userIdSchema, input);
}

export function parseAgentId(input: unknown): Result<AgentId> {
  return parseWith(agentIdSchema, input);
}

export function parseTeamId(input: unknown): Result<TeamId> {
  return parseWith(teamIdSchema, input);
}

export function parseProjectId(input: unknown): Result<ProjectId> {
  return parseWith(projectIdSchema, input);
}

export function parseTaskId(input: unknown): Result<TaskId> {
  return parseWith(taskIdSchema, input);
}

export function parseSectionId(input: unknown): Result<SectionId> {
  return parseWith(sectionIdSchema, input);
}

export function parseCommentId(input: unknown): Result<CommentId> {
  return parseWith(commentIdSchema, input);
}
