import { NextResponse } from 'next/server';
import { buildFieldError } from '../fieldError';
import { findIdParamOutOfRange, idOutOfRangeMessage } from '../listParams';
import { nearestKey } from './unknown-query-params';

type RefusedField = ReturnType<typeof buildFieldError> & { valid?: false };
type TaskWriteBody<Body> = { ok: true; body: Body } | { ok: false; refused: RefusedField };

const MAX_NAMED_FIELDS = 10;
const NUMERIC_ID_FIELDS = ['task_id', 'id', 'unique_index', 'project_id', 'target_project_id', 'target_section_id', 'user_id'];
const TEXT_ID_FIELDS = ['ticket_number', 'agent_id'];

const isPositiveInteger = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value > 0;

export function refuseMalformedIds(sent: object): RefusedField | null {
  for (const field of [...NUMERIC_ID_FIELDS, 'user_ids']) {
    const value: unknown = Reflect.get(sent, field);
    if (value === undefined) continue;
    const isList = field === 'user_ids';
    const ids: unknown[] = isList && Array.isArray(value) ? value : [value];
    if (isList !== Array.isArray(value) || !ids.every(isPositiveInteger)) {
      return buildFieldError('invalid_field', field, `${field} must be ${isList ? 'a list of positive integers' : 'a positive integer'}`);
    }
    if (findIdParamOutOfRange({ [field]: ids })) return buildFieldError('invalid_field', field, idOutOfRangeMessage(field));
  }
  for (const field of TEXT_ID_FIELDS) {
    const value: unknown = Reflect.get(sent, field);
    if (value !== undefined && (typeof value !== 'string' || !value.trim())) {
      return buildFieldError('invalid_field', field, `${field} must be a non-empty string`);
    }
  }
  return null;
}

function describeUnknownField(field: string, acceptedFields: readonly string[]): string {
  const suggestion = nearestKey(field, acceptedFields);
  return suggestion ? `Unknown field "${field}". Did you mean "${suggestion}"?` : `Unknown field "${field}".`;
}

function refuse(sent: object, field: string, message: string): { ok: false; refused: RefusedField } {
  const refused = buildFieldError('invalid_field', field, message);
  return { ok: false, refused: Reflect.get(sent, 'dry_run') === true ? { ...refused, valid: false } : refused };
}

export function readTaskWriteBody<Body extends object>(
  sent: Body,
  acceptedFields: readonly string[],
  aliases: Readonly<Record<string, string>>,
): TaskWriteBody<Body> {
  const unknownFields = Object.keys(sent).filter((field) => !acceptedFields.includes(field));
  if (unknownFields.length > 0) {
    const named = unknownFields.slice(0, MAX_NAMED_FIELDS).map((field) => describeUnknownField(field, acceptedFields));
    const choices = acceptedFields.length > 0 ? `Accepted fields: ${acceptedFields.join(', ')}.` : 'This route takes no body fields.';
    return refuse(sent, unknownFields[0], `${named.join(' ')} ${choices}`);
  }

  const body = { ...sent };
  for (const [alias, field] of Object.entries(aliases)) {
    if (!Object.hasOwn(body, alias)) continue;
    const value: unknown = Reflect.get(body, alias);
    if (Object.hasOwn(body, field) && Reflect.get(body, field) !== value) {
      return refuse(sent, alias, `${alias} and ${field} are the same field. Send one, or the same value in both.`);
    }
    Reflect.set(body, field, value);
    Reflect.deleteProperty(body, alias);
  }
  return { ok: true, body };
}

export function refuseUnknownFields(sent: unknown, acceptedFields: readonly string[]): NextResponse | null {
  if (typeof sent !== 'object' || sent === null || Array.isArray(sent)) return null;
  const read = readTaskWriteBody(sent, acceptedFields, {});
  return read.ok ? null : NextResponse.json(read.refused, { status: 400 });
}
