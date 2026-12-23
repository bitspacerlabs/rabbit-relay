# Failure Decision Table

Every consumer outcome has an explicit result. This page is the decision table for Rabbit Relay 1.x and the opt-in strict profile.

> **Compatibility:** `profile: "strict"` is additive and opt-in. Existing 1.x defaults are unchanged; no option is removed or renamed.

## Opt-in strict profile

> **Experimental:** `profile: "strict"` and `parseFailure` are new opt-in APIs. They are additive in 1.x and may be refined in a minor release before becoming Stable.

```ts
const sub = await broker
  .queue("orders.q")
  .exchange("orders.ex", {
    exchangeType: "topic",
    routingKey: "orders.*",
    deadLetter: {
      exchange: "orders.dlx",
      queue: "orders.dlq",
      routingKey: "orders.dead",
      autoDeclare: true,
    },
  });

await sub.consume({ profile: "strict" });
```

`profile: "strict"` expands to:

```ts
{
  onError: "retry",
  retry: { attempts: 3, then: "dead-letter" },
  parseFailure: "dead-letter",
  invalidMessage: "dead-letter",
  unmatchedMessage: "dead-letter",
}
```

Explicit options always override the profile:

```ts
await sub.consume({
  profile: "strict",
  retry: { attempts: 5, delayMs: 1000, then: "dead-letter" },
});
```

### Dead-letter destination is required

`dead-letter` means `NACK requeue=false`. If the queue has no configured dead-letter exchange, RabbitMQ can discard the message.

Strict mode fails fast with an actionable error when dead-lettering is requested without a `deadLetter` config or an `x-dead-letter-exchange` queue argument. If your DLX/DLQ is created outside Rabbit Relay, configure the queue argument explicitly so strict mode can verify it, or set explicit non-dead-letter policies.

## Decision table

| Outcome | 1.x default (no profile) | With `profile: "strict"` |
|---|---|---|
| Valid message, handler succeeds | `ACK`, dedupe commits | Same |
| Non-JSON body | `console.error`, then `ACK` | `message.dead-lettered`, `NACK requeue=false` |
| Schema validation fails | `ACK` (follows `onError: "ack"`) | `message.dead-lettered`, `NACK requeue=false` |
| No handler matched | `handler.not-found`, `ACK` | `handler.not-found`, `message.dead-lettered`, `NACK requeue=false` |
| Handler throws | `message.dropped`, `ACK` | bounded retry, then `message.dead-lettered`, `NACK requeue=false` |
| Retry succeeds | `ACK` original after retry copy published | Same |
| Retry exhausted | follows `retry.then` | `message.dead-lettered`, `NACK requeue=false` |
| Retry publish fails | requeue or dead-letter, no silent drop | dead-letter if possible, otherwise requeue |
| Plugin/middleware throws | treated like handler failure | Same |
| RPC failure or unmatched RPC | replies `null`, then policy applies | replies `null`, then dead-letter |
| Channel gone | reconnect/redelivery, dedupe claim released | Same |
| Graceful stop | drains active handlers up to timeout | Same |

`ACK` means success or explicit ignore. In strict mode, failures are never ACKed just because they failed.

## Independent parse failure policy

Malformed JSON is not a transient handler error. Use `parseFailure` to handle it independently from `onError` without enabling the full strict profile:

```ts
await sub.consume({
  parseFailure: "dead-letter",
});
```

| Value | Behavior |
|---|---|
| `"ack"` | Intentional ignore; `ACK` |
| `"requeue"` | `NACK requeue=true` (can loop) |
| `"dead-letter"` | `message.dead-lettered`, `NACK requeue=false` |
| `(ctx) => Promise<void>` | Custom `ack()` / `nack(requeue)` decision |

If `parseFailure` is unset, parse failures still follow `onError` for backward compatibility.

## Guarantees and limits

- Delivery is **at-least-once**. Duplicate deliveries can occur after crashes, reconnect, retries, or redrive. Make handlers idempotent.
- Default in-process dedupe tracks in-flight and completed messages, but is **process-local** and not exactly-once. Use a shared dedupe store for multi-process deployments.
- Dead-lettering requires a configured DLX/DLQ; Rabbit Relay cannot dead-letter on your behalf if your topology does not define where failed messages go.
- Strict mode is a consumer preset, not a broker-wide guarantee: publisher confirms cover broker acceptance, not consumer processing.
