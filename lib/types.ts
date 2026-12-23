import { Channel, Options } from "amqplib";
import { EventEnvelope } from "./eventFactories.js";
import { Dedupe, DedupeOpts } from "./utils/dedupe.js";
import { LifecycleEventName, LifecycleHandler } from "./lifecycle.js";
import { TopologyPlan, TopologyExchangeType } from "./topologyPlan.js";
import { TopologyValidationResult } from "./topologyValidation.js";
import { DlqRedriveOptions, DlqRedriveResult } from "./dlqRedrive.js";

export type TopologyMode = "assert" | "passive" | "plan-only";

/**
 * Exchange types supported by RabbitMQ: `"topic" | "direct" | "fanout" | "headers"`.
 *
 * Handy when config lives outside TypeScript (plain `.js`/`.mjs` or JSON),
 * where literal values widen to `string` and fail typecheck. Reference it
 * from JSDoc as:
 *
 * `@type {import("@bitspacerlabs/rabbit-relay").ExchangeType}`
 */
export type ExchangeType = TopologyExchangeType;

/**
 * Final action after retry attempts are exhausted (`retry.then`).
 */
export type RetryThenAction = "ack" | "requeue" | "dead-letter";

/**
 * Delay strategy between retry attempts when `retry.delayMs` is set.
 *
 * - `"fixed"`: every attempt waits the same `delayMs` (default).
 * - `"exponential"`: attempt n waits `delayMs * 2^(n-1)` — attempt 1 waits
 *   `delayMs`, attempt 2 waits twice that, attempt 3 four times, and so on.
 *
 * Exponential backoff auto-declares one TTL parking exchange/queue pair per
 * attempt, so the declared topology grows with `retry.attempts`.
 */
export type RetryBackoff = "fixed" | "exponential";

/**
 * Consumer failure policy (`onError`).
 */
export type ErrorAction = "ack" | "requeue" | "dead-letter" | "retry";

export interface AmqpPassthroughOptions {
  queue?: Options.AssertQueue;
  exchange?: Options.AssertExchange;
  bind?: Record<string, unknown>;
  publish?: Options.Publish;
  consume?: Options.Consume;
}

export interface QueueConfig {
  amqp?: Pick<AmqpPassthroughOptions, "queue">;
}

export interface DeadLetterConfig {
  /**
   * Dead-letter exchange name.
   * Failed messages are routed here when the consumer nacks with requeue=false.
   */
  exchange: string;

  /**
   * Optional dead-letter queue name.
   * Required only when autoDeclare=true.
   */
  queue?: string;

  /**
   * Routing key applied when a message is dead-lettered.
   *
   * Sets `x-dead-letter-routing-key` on the source queue. When
   * `autoDeclare` is true, this same key is also used for the
   * auto-declared DLQ→DLX binding, so both sides always agree.
   *
   * If omitted, RabbitMQ preserves the original message routing key and
   * the DLQ binding defaults to `"#"`.
   */
  routingKey?: string;

  /**
   * Exchange type for the DLX.
   * Default: "topic"
   */
  exchangeType?: ExchangeType;

  /**
   * If true, Rabbit Relay declares the DLX, DLQ, and DLQ binding.
   * Default: false
   */
  autoDeclare?: boolean;

  /**
   * Native amqplib options for declaring the DLX.
   */
  exchangeOptions?: Options.AssertExchange;

  /**
   * Native amqplib options for declaring the DLQ.
   */
  queueOptions?: Options.AssertQueue;

  /**
   * Native amqplib binding arguments for DLQ binding.
   */
  bindArguments?: Record<string, unknown>;
}

export interface ExchangeConfig {
  exchangeType?: ExchangeType;
  routingKey?: string;
  durable?: boolean;

  publisherConfirms?: boolean;

  /**
   * Whether to bind the queue to the exchange during topology assertion.
   *
   * Set to `false` to assert the exchange and queue without creating an
   * initial binding. Useful for apps that manage bindings dynamically at
   * runtime via `withChannel()`.
   *
   * Default: `true`
   */
  binding?: boolean;

  queueArgs?: Options.AssertQueue["arguments"];

  /**
   * Topology behavior for this exchange binding.
   *
   * - "assert": declare exchange, queue, DLQ topology, and binding. This is the default.
   * - "passive": only check planned exchanges and queues exist. Does not declare or bind.
   * - "plan-only": only build the topology plan. Does not call RabbitMQ topology APIs.
   */
  topologyMode?: TopologyMode;

  /**
   * Maximum serialized event size in bytes.
   *
   * Can be configured at broker/exchange level and overridden per publish/request.
   */
  maxMessageBytes?: number;

  /**
   * If true, do NOT declare the queue; only check it exists.
   *
   * This is kept for backward compatibility.
   * Prefer topologyMode: "passive" when the whole topology is managed outside the app.
   * @deprecated Use `topologyMode: "passive"` instead.
   */
  passiveQueue?: boolean;

  /**
   * Built-in dead-letter queue helper.
   */
  deadLetter?: DeadLetterConfig;

  /**
   * Escape hatch for native amqplib options.
   * Rabbit Relay keeps safe defaults, while advanced users can pass raw AMQP options.
   */
  amqp?: Pick<AmqpPassthroughOptions, "exchange" | "queue" | "bind">;
}

export interface BrokerConfig extends ExchangeConfig {
  /** RabbitMQ URL for this broker. Defaults to RABBITMQ_URL. */
  connectionUrl?: string;

  /** AMQP connection name. Defaults to the broker peer name. */
  connectionName?: string;

  /** Maximum time broker.close() waits for active handlers. Default: 30000. */
  shutdownTimeoutMs?: number;
}

export interface PublishOptions {
  /** Override the routing key for this publish. Defaults to event.name. */
  routingKey?: string;

  /**
   * Maximum serialized event size in bytes for this publish/request.
   * Overrides broker/exchange-level maxMessageBytes.
   */
  maxMessageBytes?: number;

  /** Native amqplib publish options. */
  amqp?: Pick<AmqpPassthroughOptions, "publish">;
}

export interface RequestOptions extends PublishOptions {
  /** Timeout while waiting for RPC reply. Default: 5000. */
  timeoutMs?: number;
}

export interface RetryOptions {
  /** Number of retry attempts before final failure behavior. */
  attempts: number;

  /**
   * Fixed retry delay in milliseconds.
   *
   * If omitted, retry remains immediate for backward compatibility.
   * If provided, Rabbit Relay uses RabbitMQ TTL + DLX delayed retry queues.
   */
  delayMs?: number;

  /**
   * Delay strategy between attempts. Default: "fixed".
   *
   * Requires `delayMs`. With "exponential", attempt n waits
   * `delayMs * 2^(n-1)`.
   */
  backoff?: RetryBackoff;

  /**
   * What to do after retry attempts are exhausted.
   * Default: "dead-letter"
   */
  then?: RetryThenAction;
}

export type ConsumeDedupeOptions =
  | Dedupe
  | (DedupeOpts & {
      /**
       * Enable/disable built-in memory dedupe.
       * Default: true when dedupe config is provided.
       */
      enabled?: boolean;
    });

/**
 * A validator that accepts untrusted input and returns typed output.
 *
 * Compatible with Zod, Valibot, ArkType, io-ts, yup, and any library
 * that exposes a `parse(input: unknown): TOutput` method.
 */
export interface EventPayloadSchema<TOutput = unknown> {
  parse(input: unknown): TOutput;
}

/**
 * Infer the output type from an EventPayloadSchema.
 */
export type SchemaOutput<S> = S extends EventPayloadSchema<infer O> ? O : unknown;

export interface InvalidMessageContext {
  id: string | number;
  event: EventEnvelope;
  error: Error;
  queue: string;
  ack(): Promise<void>;
  nack(requeue: boolean): Promise<void>;
}

export type InvalidMessagePolicy =
  | "dead-letter"
  | "requeue"
  | "ack"
  | ((ctx: InvalidMessageContext) => Promise<void>);

export interface UnmatchedMessageContext {
  id: string | number;
  event: EventEnvelope;
  queue: string;
  ack(): Promise<void>;
  nack(requeue: boolean): Promise<void>;
}

export type UnmatchedMessagePolicy =
  | "ack"
  | "requeue"
  | "dead-letter"
  | ((ctx: UnmatchedMessageContext) => Promise<void>);

export interface ParseFailureContext {
  id: string | number;
  error: Error;
  queue: string;
  ack(): Promise<void>;
  nack(requeue: boolean): Promise<void>;
}

export type ParseFailurePolicy =
  | "ack"
  | "requeue"
  | "dead-letter"
  | ((ctx: ParseFailureContext) => Promise<void>);

/** Opt-in consumer reliability profile. Does not change 1.x defaults. */
export type ConsumeProfile = "strict";

export interface ConsumeOptions {
  /**
   * Opt-in reliability profile (Experimental).
   *
   * `"strict"` expands to bounded retry + dead-letter for handler errors,
   * dead-letter for parse/schema/unmatched messages, and requires a
   * configured dead-letter destination. Individual options override it.
   * Default: unset (legacy 1.x behavior preserved).
   */
  profile?: ConsumeProfile;

  /** Max unacked messages this consumer can hold. Also default concurrency. */
  prefetch?: number;

  /** Parallel handler executions. Defaults to prefetch (or 1). */
  concurrency?: number;

  /** If true, nack+requeue on handler error; else ack even on error. (back-compat) */
  requeueOnError?: boolean;

  /** What to do when the handler throws. Default "ack". */
  onError?: "ack" | "requeue" | "dead-letter" | "retry";

  /** Retry policy when onError is "retry". */
  retry?: RetryOptions;

  /**
   * What to do when a message fails schema validation.
   *
   * Default: same as `onError` (which defaults to `"ack"`).
   */
  invalidMessage?: InvalidMessagePolicy;

  /**
   * What to do when a message body cannot be parsed as JSON (Experimental).
   *
   * Default: same as `onError` (backward-compatible). Set explicitly to
   * handle malformed messages independently from transient handler failures.
   */
  parseFailure?: ParseFailurePolicy;

  /**
   * What to do when no handler matches the event name.
   *
   * Default: "ack" (backward-compatible). Set explicitly for strict handling.
   */
  unmatchedMessage?: UnmatchedMessagePolicy;

  /**
   * Optional consumer-side de-duplication.
   *
   * Pass either:
   * - a Dedupe instance, for example makeMemoryDedupe(...)
   * - a config object, for example { enabled: true, ttlMs: 60000 }
   *
   * Duplicate messages are acknowledged and skipped.
   */
  dedupe?: ConsumeDedupeOptions;

  /** Native amqplib consume options. */
  amqp?: Pick<AmqpPassthroughOptions, "consume">;
}

export interface ConsumeMiddlewareContext {
  /** RabbitMQ delivery tag. */
  id: string | number;

  /** Parsed Rabbit Relay event envelope. */
  event: EventEnvelope;

  /** Queue currently consuming this message. */
  queue: string;
}

export type ConsumeMiddleware = (
  ctx: ConsumeMiddlewareContext,
  next: () => Promise<void>
) => Promise<void>;

/**
 * A Promise of BrokerInterface that also forwards the common registration
 * methods, so fluent chains need only one final `await`:
 *
 * ```ts
 * const api = await broker.queue("jobs.q").exchange("jobs.x", cfg).with({ myEvent });
 * api.handle("myEvent", async (_id, evt) => { ... });
 * ```
 *
 * Plain `await` on the exchange result is unchanged and fully supported.
 */
export type AwaitableBrokerInterface<
  TEvents extends Record<string, EventEnvelope>
> = Promise<BrokerInterface<TEvents>> & {
  with<U extends Record<string, (...args: any[]) => EventEnvelope>>(
    events: U
  ): Promise<
    BrokerInterface<{ [K in keyof U]: ReturnType<U[K]> }> & {
      [K in keyof U]: (...args: Parameters<U[K]>) => Promise<void | unknown>;
    }
  >;
  handle<K extends keyof TEvents>(
    eventName: K,
    handler: (id: string | number, event: TEvents[K]) => Promise<unknown>
  ): Promise<BrokerInterface<TEvents>>;
  handle(
    eventName: "*",
    handler: (
      id: string | number,
      event: WildcardEvent<TEvents>
    ) => Promise<unknown>
  ): Promise<BrokerInterface<TEvents>>;
  use(middleware: ConsumeMiddleware): Promise<BrokerInterface<TEvents>>;
  on<K extends LifecycleEventName>(
    eventName: K,
    handler: LifecycleHandler<K>
  ): Promise<BrokerInterface<TEvents>>;
  consume(opts?: ConsumeOptions): Promise<{ stop(): Promise<void> }>;
};

/**
 * Union of every event envelope in `TEvents`, each intersected with its
 * map key as a literal `name`. This makes wildcard handlers
 * (`handle("*", ...)`) narrow per event via `switch (event.name)`.
 *
 * Assumes `with()` map keys match the runtime envelope `name` — the same
 * invariant exact-name handler dispatch already requires.
 */
export type WildcardEvent<
  TEvents extends Record<string, EventEnvelope>
> = {
  [K in keyof TEvents]: TEvents[K] & { name: K };
}[keyof TEvents];

/**
 * Generic Broker Interface:
 * TEvents maps event name keys -> EventEnvelope types.
 */
export interface BrokerInterface<TEvents extends Record<string, EventEnvelope>> {
  /**
   * Register local middleware for this broker interface.
   *
   * Middleware wraps handler execution for this queue/exchange binding only.
   */
  use(middleware: ConsumeMiddleware): BrokerInterface<TEvents>;

  /**
   * Register a lifecycle hook.
   *
   * Hooks are useful for logging, metrics, OpenTelemetry, and operational visibility.
   */
  on<K extends LifecycleEventName>(
    eventName: K,
    handler: LifecycleHandler<K>
  ): () => void;

  /**
   * Return the RabbitMQ topology this broker interface represents.
   *
   * This is read-only and does not contact RabbitMQ.
   */
  planTopology(): TopologyPlan;

  /**
   * Validate the planned topology against RabbitMQ using safe passive checks.
   *
   * This does not declare or modify RabbitMQ resources.
   */
  validateTopology(): Promise<TopologyValidationResult>;

  /**
   * Redrive messages from a DLQ back to a target exchange/routing key.
   *
   * The original DLQ message is ACKed only after republish succeeds.
   */
  redriveDlq(options: DlqRedriveOptions): Promise<DlqRedriveResult>;

  /**
   * Register a handler for one event name.
   *
   * The handler receives the envelope type registered under that key.
   */
  handle<K extends keyof TEvents>(
    eventName: K,
    handler: (id: string | number, event: TEvents[K]) => Promise<unknown>
  ): BrokerInterface<TEvents>;

  /**
   * Register a wildcard handler for any event without an exact-name
   * handler.
   *
   * The event parameter is a discriminated union, so
   * `switch (event.name)` narrows the payload per event.
   */
  handle(
    eventName: "*",
    handler: (
      id: string | number,
      event: WildcardEvent<TEvents>
    ) => Promise<unknown>
  ): BrokerInterface<TEvents>;

  consume(opts?: ConsumeOptions): Promise<{ stop(): Promise<void> }>;

  produce<K extends keyof TEvents>(...events: TEvents[K][]): Promise<void | unknown>;

  /**
   * @deprecated Use `produce(...events)` instead. `produce` is variadic and handles multiple events.
   */
  produceMany<K extends keyof TEvents>(...events: TEvents[K][]): Promise<void>;

  /**
   * Publish one event with per-message options.
   * Use this when you need native amqplib publish options like persistent, priority, expiration, etc.
   */
  publish<K extends keyof TEvents>(
    event: TEvents[K],
    opts?: PublishOptions
  ): Promise<void | unknown>;

  /**
   * Send one event as an RPC-style request and wait for a typed reply.
   *
   * This is a cleaner alternative to manually setting:
   * event.meta = { expectsReply: true, timeoutMs: ... }
   */
  request<TReply = unknown, K extends keyof TEvents = keyof TEvents>(
    event: TEvents[K],
    opts?: RequestOptions
  ): Promise<TReply>;

  /** Escape hatch for advanced amqplib usage. */
  withChannel<T>(fn: (channel: Channel) => Promise<T> | T): Promise<T>;

  health(): Promise<BrokerHealth>;

  with<U extends Record<string, (...args: any[]) => EventEnvelope>>(
    events: U
  ): BrokerInterface<{ [K in keyof U]: ReturnType<U[K]> }> & {
    [K in keyof U]: (...args: Parameters<U[K]>) => Promise<void | unknown>;
  };
}

// Internal normalized cfg after merging defaults + per-exchange overrides
export type InternalCfg = {
  exchangeType: ExchangeType;
  routingKey: string;
  durable: boolean;
  publisherConfirms: boolean;
  binding: boolean;
  queueArgs?: Options.AssertQueue["arguments"];
  topologyMode: TopologyMode;
  maxMessageBytes?: number;
  passiveQueue: boolean;
  deadLetter?: DeadLetterConfig;
  amqp?: Pick<AmqpPassthroughOptions, "exchange" | "queue" | "bind">;
};

export interface ConsumerHealth {
  queue: string;
  active: boolean;
  prefetch: number;
  concurrency: number;
  activeHandlers: number;
  pendingMessages: number;
  onError: ErrorAction;
  retry?: {
    attempts: number;
    then: RetryThenAction;
    delayMs?: number;
  };
}

export interface BrokerHealth {
  peerName: string;
  connected: boolean;
  channelOpen: boolean;
  confirmChannelOpen: boolean;
  reconnecting: boolean;
  consumers: ConsumerHealth[];
}
