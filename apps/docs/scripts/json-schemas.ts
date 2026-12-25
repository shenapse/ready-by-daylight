/** Generates the JSON Schemas of the authored YAML files from the Zod schemas that validate them. */
import {
  assignmentSchema,
  generalSchema,
  groupSchema,
  killerSchema,
  LOCALE_CODE_REGEX,
  localizedDescriptionSchema,
  localizedNameSchema,
  localizedNotesSchema,
  manifestSchema,
  MAX_LOCALE_CODE_LENGTH,
  MAX_LOCALIZED_TEXT_LOCALES,
  poolSchema,
  TEXT_LIMITS,
} from '@rbd/core';
import { z } from 'zod';

export const YAML_SCHEMAS = [
  { name: 'manifest', file: 'manifest.yaml', schema: manifestSchema },
  { name: 'pool', file: 'pool.yaml', schema: poolSchema },
  { name: 'general', file: 'general.yaml', schema: generalSchema },
  { name: 'group-assignment', file: 'groups/assignment.yaml', schema: assignmentSchema },
  { name: 'group', file: 'groups/<group>.yaml', schema: groupSchema },
  { name: 'killer', file: 'killers/<killer>.yaml', schema: killerSchema },
];

/** These are checked in code (`superRefine`), which Zod cannot convert. */
const LOCALIZED_TEXT = new Map<z.core.$ZodType, number>([
  [localizedNameSchema, TEXT_LIMITS.name],
  [localizedDescriptionSchema, TEXT_LIMITS.description],
  [localizedNotesSchema, TEXT_LIMITS.notes],
]);

export function toJsonSchema({ file, schema }: (typeof YAML_SCHEMAS)[number]): z.core.JSONSchema.BaseSchema {
  const { $schema, ...rest } = z.toJSONSchema(schema, {
    // The draft that YAML editor extensions support best.
    target: 'draft-7',
    io: 'input',
    override: ({ zodSchema, jsonSchema, path }) => {
      const maxLength = LOCALIZED_TEXT.get(zodSchema);
      if (maxLength !== undefined) {
        const text = { type: 'string' as const, maxLength };
        jsonSchema.anyOf = [
          text,
          {
            type: 'object',
            description: 'Text by locale code, such as { en: "...", ja: "..." }',
            propertyNames: { pattern: LOCALE_CODE_REGEX.source, maxLength: MAX_LOCALE_CODE_LENGTH },
            additionalProperties: text,
            minProperties: 1,
            maxProperties: MAX_LOCALIZED_TEXT_LOCALES,
          },
        ];
      }
      // JSON Schema patterns have no flags, so the case-insensitive color would reject "#EF4444".
      if (path.at(-1) === 'color') jsonSchema.pattern = '^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$';
      if (path.at(-1) === 'until_date') jsonSchema.pattern = '^\\d{4}-\\d{2}-\\d{2}$';
    },
  });
  assertNoGaps(rest, file);
  return {
    $schema,
    title: file,
    description: `Ready by Daylight ruleset, schema version 3: ${file}. Checks the shape of the file only. Whether slugs exist, and rules across keys or files, are checked by the Ready by Daylight validator.`,
    ...rest,
  };
}

/** An empty schema accepts anything: it means that Zod could not convert a part. */
function assertNoGaps(node: unknown, path: string): void {
  if (typeof node !== 'object' || node === null) return;
  if (!Array.isArray(node) && Object.keys(node).length === 0) {
    throw new Error(`${path}: no JSON Schema for this part. Add it to the overrides in json-schemas.ts.`);
  }
  for (const [key, value] of Object.entries(node)) assertNoGaps(value, `${path}/${key}`);
}
