const test = require("node:test");
const assert = require("node:assert/strict");

const { createConsumer } = require("../../dist/cjs/consumer.js");
const { makeMemoryDedupe } = require("../../dist/cjs/utils/dedupe.js");

function createFakeChannel() {
  return {
    prefetch: async () => {},
    consume: async (_queue, cb) => {
      createFakeChannel._cb = cb;
      return { consumerTag: "t1" };
    },
    ack: () => {},
    nack: () => {},
    publish: () => true,
    checkExchange: async () => {},
    checkQueue: async () => {},
    bindQueue: async () => {},
    assertExchange: async () => {},
    assertQueue: async () => {},
  };
}

function makeMsg(payload, overrides = {}) {
  return {
    content: Buffer.from(JSON.stringify(payload)),
    fields: {
      deliveryTag: overrides.deliveryTag ?? 1,
      exchange: overrides.exchange ?? "ex",
      routingKey: overrides.routingKey ?? payload.name ?? "evt",
      redelivered: false,
    },
    properties: {
      headers: overrides.headers ?? {},
      ...(overrides.properties ?? {}),
    },
  };
}

async function wait(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

test("dedupe lifecycle: failed handler does not suppress retry/redelivery of same event id", async () => {
  let attempts = 0;
  const handlers = new Map();
  handlers.set("evt", async () => {
    attempts++;
    if (attempts === 1) throw new Error("boom");
  });

  const consumer = createConsumer({
    peerName: "p",
    queueName: "q",
    exchangeName: "ex",
    topologyMode: "assert",
    handlers,
    middlewares: [],
    emitLifecycle: async () => {},
    shutdownTimeoutMs: 1000,
  });

  let onMsg;
  const ch = {
    prefetch: async () => {},
    consume: async (_q, cb) => { onMsg = cb; return { consumerTag: "t" }; },
    ack: () => {},
    nack: () => {},
    publish: () => true,
    checkExchange: async () => {},
    checkQueue: async () => {},
    bindQueue: async () => {},
    assertExchange: async () => {},
    assertQueue: async () => {},
  };

  await consumer.startConsume(async () => ch, {
    prefetch: 1,
    concurrency: 1,
    dedupe: makeMemoryDedupe({ ttlMs: 60_000 }),
    onError: "retry",
    retry: { attempts: 1, then: "ack" },
  });

  const payload = { id: "same-id", name: "evt", v: "v1", time: Date.now(), data: { x: 1 } };
  onMsg(makeMsg(payload, { deliveryTag: 1 }));
  await wait(30);

  // Retry/redelivery of same event id (retry count header as consumer would see)
  onMsg(makeMsg(payload, { deliveryTag: 2, headers: { "x-rabbit-relay-retry-count": 1 } }));
  await wait(50);

  assert.equal(attempts, 2);
});

test("legacy dedupe adapter (checkAndRemember only) preserves old compatibility behavior", async () => {
  let attempts = 0;
  const handlers = new Map();
  handlers.set("evt", async () => {
    attempts++;
    throw new Error("boom");
  });

  const legacyDedupe = {
    checkAndRemember() {
      if (this._seen) return false;
      this._seen = true;
      return true;
    },
  };

  let onMsg;
  const ch = {
    prefetch: async () => {},
    consume: async (_q, cb) => { onMsg = cb; return { consumerTag: "t" }; },
    ack: () => {},
    nack: () => {},
    publish: () => true,
    checkExchange: async () => {},
    checkQueue: async () => {},
    bindQueue: async () => {},
    assertExchange: async () => {},
    assertQueue: async () => {},
  };

  const consumer = createConsumer({
    peerName: "p",
    queueName: "q",
    exchangeName: "ex",
    topologyMode: "assert",
    handlers,
    middlewares: [],
    emitLifecycle: async () => {},
    shutdownTimeoutMs: 1000,
  });
  await consumer.startConsume(async () => ch, {
    prefetch: 1,
    concurrency: 1,
    dedupe: legacyDedupe,
    onError: "retry",
    retry: { attempts: 1, then: "ack" },
  });

  const payload = { id: "same-id", name: "evt", v: "v1", time: Date.now(), data: { x: 1 } };
  onMsg(makeMsg(payload, { deliveryTag: 1 }));
  await wait(30);
  onMsg(makeMsg(payload, { deliveryTag: 2, headers: { "x-rabbit-relay-retry-count": 1 } }));
  await wait(50);

  // Legacy adapter cannot express in-progress vs success; we preserve its behavior.
  assert.equal(attempts, 1);
});
