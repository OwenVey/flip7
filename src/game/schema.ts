import * as v from "valibot";

import { isAvatar } from "./avatars";

export const integer = v.pipe(v.number(), v.safeInteger());
export const nonNegativeInteger = v.pipe(integer, v.minValue(0));
export const IdSchema = v.pipe(v.string(), v.nonEmpty(), v.maxLength(64));
export const UuidSchema = v.pipe(v.string(), v.uuid());
export const IdListSchema = v.array(IdSchema);
export const NullableIdSchema = v.nullable(IdSchema);
export const AvatarSchema = v.nullable(v.custom<number>(isAvatar));

/** An object schema tagged with a literal `type`, for one option of a `v.variant("type", …)`. */
export const ofType = <const T extends string, const E extends v.ObjectEntries>(
  type: T,
  entries: E
) => v.object({ ...entries, type: v.literal(type) });
