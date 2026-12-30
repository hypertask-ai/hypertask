import { buildFieldError } from '../fieldError';
import { nearestKey } from './unknown-query-params';

type RefusedField = ReturnType<typeof buildFieldError> & { valid?: false };
type TaskWriteBody<Body> = { ok: true; body: Body } | { ok: false; refused: RefusedField };

const MAX_NAMED_FIELDS = 10;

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
    return refuse(sent, unknownFields[0], `${named.join(' ')} Accepted fields: ${acceptedFields.join(', ')}.`);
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
