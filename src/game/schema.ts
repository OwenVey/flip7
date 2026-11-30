import * as v from "valibot";

import { isAvatar } from "./avatars";

export const integer = v.pipe(v.number(), v.safeInteger());
export const nonNegativeInteger = v.pipe(integer, v.minValue(0));
export const IdSchema = v.pipe(v.string(), v.nonEmpty(), v.maxLength(64));
export const RequestIdSchema = v.pipe(v.string(), v.uuid());
export const AvatarSchema = v.nullable(v.custom<number>(isAvatar));
