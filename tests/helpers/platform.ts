// Typed partial Platform helper for unit tests that only exercise a slice of the Platform seam.

import type { Platform } from "../../server/platform.ts";

/** Builds a partial Platform stand-in, checking top-level Platform keys without `as unknown as Platform` at call sites. */
export const fakePlatform = (partial: Partial<Record<keyof Platform, unknown>>): Platform => partial as unknown as Platform;
