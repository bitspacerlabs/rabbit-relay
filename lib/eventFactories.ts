import { generateUuid } from "./uuid.js";
import type { EventPayloadSchema, SchemaOutput } from "./types.js";

/** Optional metadata carried alongside the event payload. */
export interface EventMeta {
  corrId?: string;
  causationId?: string;

  /** Optional application headers. */
  headers?: Record<string, string>;

  expectsReply?: boolean;
  timeoutMs?: number;
}

export interface EventEnvelope<T = unknown> {
  id: string;
  name: string;
  v: string;
  time: number;
  data: T;
  meta?: EventMeta;
}

export type EnvelopeFactory<T> = ((
  data: T,
  meta?: EventMeta
) => EventEnvelope<T>) & { readonly eventName?: string };

/**
 * @deprecated Use `request()` on the broker interface for RPC instead of manually setting `meta.expectsReply`.
 */
export function expectReply(meta?: EventMeta, timeoutMs?: number): EventMeta {
  return {
    ...(meta ?? {}),
    expectsReply: true,
    ...(timeoutMs != null ? { timeoutMs } : {}),
  };
}

/**
 * Merge metadata into an event envelope.
 *
 * Existing event metadata is preserved unless explicitly overridden.
 * Headers are merged separately so existing headers are not lost.
 */
export function withMeta<T extends EventEnvelope>(
  event: T,
  meta: EventMeta
): T {
  event.meta = {
    ...(event.meta ?? {}),
    ...(meta ?? {}),
    headers: {
      ...(event.meta?.headers ?? {}),
      ...(meta.headers ?? {}),
    },
  };

  return event;
}

/**
 * Merge application headers into an event envelope.
 */
export function withHeaders<T extends EventEnvelope>(
  event: T,
  headers: Record<string, string>
): T {
  return withMeta(event, {
    headers,
  });
}

/**
 * Set or override the correlation ID for an event.
 */
export function withCorrelation<T extends EventEnvelope>(
  event: T,
  corrId: string
): T {
  return withMeta(event, {
    corrId,
  });
}

/**
 * Set or override the causation ID for an event.
 */
export function withCausation<T extends EventEnvelope>(
  event: T,
  causationId: string
): T {
  return withMeta(event, {
    causationId,
  });
}

/**
 * Create metadata for a child event caused by a parent event.
 *
 * Behavior:
 * - preserves parent corrId if present
 * - otherwise uses parent.id as the new corrId
 * - sets causationId to parent.id
 * - copies parent headers by default
 * - allows overriding/adding metadata
 */
export function traceFrom(
  parent: EventEnvelope,
  meta?: EventMeta
): EventMeta {
  const { headers: extraHeaders, ...restMeta } = meta ?? {};

  return {
    corrId: parent.meta?.corrId ?? parent.id,
    causationId: parent.id,
    ...restMeta,
    headers: {
      ...(parent.meta?.headers ?? {}),
      ...(extraHeaders ?? {}),
    },
  };
}

type SchemaRegistryEntry = {
  legacy?: EventPayloadSchema;
  byVersion: Map<string, EventPayloadSchema>;
};

const schemaRegistry = new Map<string, SchemaRegistryEntry>();

function getSchemaEntry(eventName: string): SchemaRegistryEntry {
  let entry = schemaRegistry.get(eventName);
  if (!entry) {
    entry = { byVersion: new Map<string, EventPayloadSchema>() };
    schemaRegistry.set(eventName, entry);
  }
  return entry;
}

function isEventPayloadSchema(value: unknown): value is EventPayloadSchema {
  return (
    typeof value === "object" &&
    value !== null &&
    "parse" in value &&
    typeof (value as { parse?: unknown }).parse === "function"
  );
}

/**
 * Register a payload schema for an event name.
 *
 * Called automatically by `.schema()` on an event factory.
 * Schemas are used at consume time to validate incoming payloads.
 *
 * Legacy signature: registerEventSchema(eventName, schema)
 * Versioned signature: registerEventSchema(eventName, version, schema)
 */
export function registerEventSchema(
  eventName: string,
  schema: EventPayloadSchema
): void;
export function registerEventSchema(
  eventName: string,
  version: string,
  schema: EventPayloadSchema
): void;
export function registerEventSchema(
  eventName: string,
  versionOrSchema: string | EventPayloadSchema,
  maybeSchema?: EventPayloadSchema
): void {
  const entry = getSchemaEntry(eventName);

  // Legacy signature: (eventName, schema)
  if (isEventPayloadSchema(versionOrSchema) && maybeSchema === undefined) {
    entry.legacy = versionOrSchema;
    return;
  }

  // Versioned signature: (eventName, version, schema)
  if (typeof versionOrSchema === "string" && isEventPayloadSchema(maybeSchema)) {
    entry.byVersion.set(versionOrSchema, maybeSchema);
    return;
  }

  throw new Error(
    "[rabbit-relay] registerEventSchema expects (eventName, schema) or (eventName, version, schema)"
  );
}

/**
 * Look up a registered schema by event name.
 *
 * Returns `undefined` if no schema was registered for this event identity.
 *
 * When a version is provided, an exact (name, version) match is returned.
 * If no version-specific schema exists, the legacy name-only schema is used
 * for backward compatibility. Version-specific schemas never fall back to a
 * different version's schema.
 */
export function getEventSchema(
  eventName: string,
  version?: string
): EventPayloadSchema | undefined {
  const entry = schemaRegistry.get(eventName);
  if (!entry) return undefined;

  if (version != null) {
    const versioned = entry.byVersion.get(version);
    if (versioned) return versioned;
    // If a version was requested, never fall back to a different version.
    // Fall back only to an explicitly registered legacy name-only schema.
    return entry.legacy;
  }

  if (entry.legacy) return entry.legacy;
  if (entry.byVersion.size === 1) {
    return entry.byVersion.values().next().value;
  }
  // Ambiguous: multiple versioned schemas exist and no version was requested.
  return undefined;
}

export function event(name: string, v: string = "1.0.0") {
  return {
    of:
      <T = unknown>(): EnvelopeFactory<T> => {
        const factory: EnvelopeFactory<T> = (data: T, meta?: EventMeta) => ({
          id: generateUuid(),
          name,
          v,
          time: Date.now(),
          data,
          meta,
        });
        Object.defineProperty(factory, "eventName", { value: name });
        return factory;
      },

    schema: <S extends EventPayloadSchema>(
      s: S
    ): EnvelopeFactory<SchemaOutput<S>> => {
      registerEventSchema(name, v, s);

      const factory: EnvelopeFactory<SchemaOutput<S>> = (
        data: SchemaOutput<S>,
        meta?: EventMeta
      ) => ({
        id: generateUuid(),
        name,
        v,
        time: Date.now(),
        data,
        meta,
      });
      Object.defineProperty(factory, "eventName", { value: name });
      return factory;
    },
  };
}

/**
 * @deprecated Use `event(name, v)` and call `request()` on the broker interface for RPC.
 */
export function eventWithReply(name: string, v: string = "1.0.0") {
  return {
    of:
      <T = unknown>(): EnvelopeFactory<T> => {
        const factory: EnvelopeFactory<T> = (data: T, meta?: EventMeta) => ({
          id: generateUuid(),
          name,
          v,
          time: Date.now(),
          data,
          meta: { ...(meta ?? {}), expectsReply: true },
        });
        Object.defineProperty(factory, "eventName", { value: name });
        return factory;
      },

    schema: <S extends EventPayloadSchema>(
      s: S
    ): EnvelopeFactory<SchemaOutput<S>> => {
      registerEventSchema(name, v, s);

      const factory: EnvelopeFactory<SchemaOutput<S>> = (
        data: SchemaOutput<S>,
        meta?: EventMeta
      ) => ({
        id: generateUuid(),
        name,
        v,
        time: Date.now(),
        data,
        meta: { ...(meta ?? {}), expectsReply: true },
      });
      Object.defineProperty(factory, "eventName", { value: name });
      return factory;
    },
  };
}

/**
 * Augment an events map so calling a factory publishes via broker.produce().
 */
export function augmentEvents<T extends object>(
  events: Record<string, (...args: any[]) => EventEnvelope>,
  broker: { produce: (...evts: EventEnvelope[]) => Promise<unknown> }
): T & Record<string, (...args: any[]) => Promise<unknown>> {
  const augmented: any = { ...events, ...broker };

  for (const key of Object.keys(events)) {
    const factory = events[key] as any;
    augmented[key] = async (...args: any[]) => broker.produce(factory(...args));

    if (factory.eventName && factory.eventName !== key) {
      console.warn(
        `[rabbit-relay] .with() key "${key}" does not match event factory name "${factory.eventName}". ` +
          `Consumers must handle "${factory.eventName}" (the envelope name), not "${key}".`
      );
    }
  }

  return augmented;
}