// Canonical observation data validation and deterministic encoding for dev/oracles/.
// Every value passed to `observe(checkpoint, value)` must be plain data so determinism checks,
// diffs, and failure reports are exact and never hold live IO objects or run getters.

const MAX_DEPTH = 64;

export class OracleDataError extends Error {
  override name = "OracleDataError";
  constructor(
    readonly path: string,
    message: string
  ) {
    super(`${path}: ${message}`);
  }
}

function isPlainObject(value: object): boolean {
  const proto = Object.getPrototypeOf(value);
  return proto === null || proto === Object.prototype;
}

function validateAndEncode(value: unknown, path: string, canonicalKeys: boolean, seen: Set<object>, depth: number): string {
  if (depth > MAX_DEPTH) throw new OracleDataError(path, `exceeds maximum depth (${MAX_DEPTH})`);
  if (value === null) return "null";
  switch (typeof value) {
    case "undefined":
      return "undefined";
    case "boolean":
      return value ? "true" : "false";
    case "string":
      return JSON.stringify(value);
    case "bigint":
      return `${value.toString()}n`;
    case "number": {
      if (Object.is(value, -0)) return "-0";
      if (Number.isNaN(value)) return "NaN";
      if (value === Number.POSITIVE_INFINITY) return "Infinity";
      if (value === Number.NEGATIVE_INFINITY) return "-Infinity";
      return String(value);
    }
    case "function":
      throw new OracleDataError(path, "Function is not observation data");
    case "symbol":
      throw new OracleDataError(path, "Symbol is not observation data");
  }

  const obj = value as object;
  if (seen.has(obj)) throw new OracleDataError(path, "circular reference is not observation data");
  seen.add(obj);
  try {
    if (Array.isArray(obj)) {
      const ownKeys = Reflect.ownKeys(obj);
      if (ownKeys.length !== obj.length + 1) {
        throw new OracleDataError(path, "array has extra own properties or holes");
      }
      const parts: string[] = [];
      for (let i = 0; i < obj.length; i++) {
        const desc = Object.getOwnPropertyDescriptor(obj, i);
        if (!desc || !("value" in desc) || !desc.enumerable) {
          throw new OracleDataError(`${path}[${i}]`, "array element must be an enumerable data property");
        }
        parts.push(validateAndEncode(desc.value, `${path}[${i}]`, canonicalKeys, seen, depth + 1));
      }
      return `[${parts.join(",")}]`;
    }

    if (obj instanceof Uint8Array) {
      let hex = "";
      for (let i = 0; i < obj.length; i++) hex += obj[i]!.toString(16).padStart(2, "0");
      return `Uint8Array(${hex})`;
    }

    if (obj instanceof Map) {
      if (Reflect.ownKeys(obj).length > 0) throw new OracleDataError(path, "Map has own properties");
      const entries: string[] = [];
      let idx = 0;
      for (const [k, v] of obj.entries()) {
        const ek = validateAndEncode(k, `${path}.key(${idx})`, canonicalKeys, seen, depth + 1);
        const ev = validateAndEncode(v, `${path}.val(${idx})`, canonicalKeys, seen, depth + 1);
        entries.push(`[${ek},${ev}]`);
        idx++;
      }
      if (canonicalKeys) entries.sort();
      return `Map(${entries.join(",")})`;
    }

    if (obj instanceof Set) {
      if (Reflect.ownKeys(obj).length > 0) throw new OracleDataError(path, "Set has own properties");
      const items: string[] = [];
      let idx = 0;
      for (const item of obj.values()) {
        items.push(validateAndEncode(item, `${path}.item(${idx})`, canonicalKeys, seen, depth + 1));
        idx++;
      }
      if (canonicalKeys) items.sort();
      return `Set(${items.join(",")})`;
    }

    if (obj instanceof Error) {
      const name = typeof obj.name === "string" ? obj.name : "Error";
      const message = typeof obj.message === "string" ? obj.message : "";
      const extra: string[] = [];
      const keys = Object.keys(obj);
      if (canonicalKeys) keys.sort();
      for (const k of keys) {
        if (k === "stack") continue;
        const desc = Object.getOwnPropertyDescriptor(obj, k);
        if (!desc || !("value" in desc)) throw new OracleDataError(`${path}.${k}`, "Error getter is not observation data");
        extra.push(`${JSON.stringify(k)}:${validateAndEncode(desc.value, `${path}.${k}`, canonicalKeys, seen, depth + 1)}`);
      }
      return `Error(${JSON.stringify(name)},${JSON.stringify(message)},{${extra.join(",")}})`;
    }

    if (!isPlainObject(obj)) {
      const tag = obj.constructor?.name ?? "Object";
      throw new OracleDataError(path, `${tag} is not observation data`);
    }

    const ownKeys = Reflect.ownKeys(obj);
    const stringKeys: string[] = [];
    for (const k of ownKeys) {
      if (typeof k === "symbol") throw new OracleDataError(path, `symbol key ${String(k)} is not observation data`);
      const desc = Object.getOwnPropertyDescriptor(obj, k);
      if (!desc || !("value" in desc) || !desc.enumerable) {
        throw new OracleDataError(`${path}.${k}`, "property must be an enumerable data property");
      }
      stringKeys.push(k);
    }
    if (canonicalKeys) stringKeys.sort();
    const pairs = stringKeys.map((k) => {
      const desc = Object.getOwnPropertyDescriptor(obj, k)!;
      return `${JSON.stringify(k)}:${validateAndEncode(desc.value, `${path}.${k}`, canonicalKeys, seen, depth + 1)}`;
    });
    return `{${pairs.join(",")}}`;
  } finally {
    seen.delete(obj);
  }
}

/** Validates that `value` is plain observation data, throwing `OracleDataError` with the offending path if not. */
export function assertObservationData(value: unknown, path = "observation"): void {
  validateAndEncode(value, path, false, new Set(), 0);
}

/** Deterministic string encoding of observation data. Preserves insertion order unless `canonicalKeyOrder` is true. */
export function encodeData(value: unknown, opts: { canonicalKeyOrder?: boolean; path?: string } = {}): string {
  return validateAndEncode(value, opts.path ?? "value", opts.canonicalKeyOrder ?? false, new Set(), 0);
}

/** Exact equality on observation data (ignores object key and Map/Set entry order; distinguishes -0, NaN, undefined vs absent). */
export function sameData(actual: unknown, expected: unknown): boolean {
  return (
    encodeData(actual, { canonicalKeyOrder: true, path: "actual" }) === encodeData(expected, { canonicalKeyOrder: true, path: "expected" })
  );
}
