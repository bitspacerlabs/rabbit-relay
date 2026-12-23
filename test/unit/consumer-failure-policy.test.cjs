const test = require("node:test");
const assert = require("node:assert/strict");

const { createConsumer } = require("../../dist/cjs/consumer.js");
const { registerEventSchema } = require("../../dist/cjs/eventFactories.js");

let seq = 0;
const unique = (prefix) => `${prefix}-${++seq}`;

async function waitFor(predicate, label) {
  const deadline = Date.now() + 1000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

function makeEventPayload(name, data = { x: 1 }) {
  return { id: `id-${name}`, name, v: "v1", time: Date.now(), data };
}

function makeMsg(payload, { tag = 1, raw = null, headers = {} } = {}) {
  return {
    content: raw !== null ? Buffer.from(raw) : Buffer.from(JSON.stringify(payload)),
    fields: {
      deliveryTag: tag,
      exchange: "ex",
      routingKey: payload?.name ?? "unknown",
      redelivered: false,
    },
    properties: { headers },
  };
}

async function makeHarness({ opts = {}, handlers = new Map(), deadLetterConfigured = true } = {}) {
  const acks = [];
  const nacks = [];
  const publishes = [];
  const lifecycle = [];
  let onMsg;

  const ch = {
    prefetch: async () => {},
    consume: async (_queue, cb) => {
      onMsg = cb;
      return { consumerTag: "t" };
    },
    ack: (msg) => { acks.push(msg.fields.deliveryTag); },
    nack: (msg, _allUpTo, requeue) => {
      nacks.push({ tag: msg.fields.deliveryTag, requeue });
    },
    publish: (exchange, routingKey, content, options) => {
      publishes.push({ exchange, routingKey, content, options });
      return true;
    },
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
    emitLifecycle: async (eventName, event) => {
      lifecycle.push({ eventName, event });
    },
    shutdownTimeoutMs: 1000,
    deadLetterConfigured,
  });

  await consumer.startConsume(async () => ch, opts);

  return {
    acks,
    nacks,
    publishes,
    lifecycle,
    send: (msg) => onMsg(msg),
    getState: () => consumer.getState(),
  };
}

test("golden legacy default: handler error emits message.dropped and ACKs", async () => {
  const name = unique("evt-legacy-error");
  const handlers = new Map([[name, async () => { throw new Error("boom"); }]]);
  const h = await makeHarness({ handlers });

  h.send(makeMsg(makeEventPayload(name), { tag: 1 }));
  await waitFor(() => h.acks.length === 1, "legacy handler ack");

  assert.deepEqual(h.acks, [1]);
  assert.deepEqual(h.nacks, []);
  assert.equal(h.lifecycle.find((e) => e.eventName === "message.dropped")?.event.reason?.message, "boom");
});

test("golden legacy default: malformed JSON ACKs without dead-letter event", async () => {
  const h = await makeHarness();

  h.send(makeMsg(null, { tag: 2, raw: "not json" }));
  await waitFor(() => h.acks.length === 1, "legacy parse ack");

  assert.deepEqual(h.acks, [2]);
  assert.deepEqual(h.nacks, []);
  assert.equal(h.lifecycle.some((e) => e.eventName === "message.dead-lettered"), false);
});

test("golden legacy default: schema-invalid message ACKs", async () => {
  const name = unique("evt-legacy-schema");
  registerEventSchema(name, "v1", { parse: () => { throw new Error("bad schema"); } });
  const h = await makeHarness();

  h.send(makeMsg(makeEventPayload(name), { tag: 3 }));
  await waitFor(() => h.acks.length === 1, "legacy schema ack");

  assert.deepEqual(h.acks, [3]);
  assert.deepEqual(h.nacks, []);
});

test("golden legacy default: unmatched event ACKs and emits handler.not-found", async () => {
  const h = await makeHarness();

  h.send(makeMsg(makeEventPayload(unique("evt-legacy-unmatched")), { tag: 4 }));
  await waitFor(() => h.acks.length === 1, "legacy unmatched ack");

  assert.deepEqual(h.acks, [4]);
  assert.deepEqual(h.nacks, []);
  assert.equal(h.lifecycle.some((e) => e.eventName === "handler.not-found"), true);
});

test("strict profile: malformed JSON dead-letters with observable lifecycle", async () => {
  const h = await makeHarness({ opts: { profile: "strict" } });

  h.send(makeMsg(null, { tag: 5, raw: "not json" }));
  await waitFor(() => h.nacks.length === 1, "strict parse dead-letter");

  assert.deepEqual(h.nacks, [{ tag: 5, requeue: false }]);
  assert.deepEqual(h.acks, []);
  assert.equal(h.lifecycle.some((e) => e.eventName === "message.dead-lettered"), true);
});

test("strict profile: schema-invalid message dead-letters", async () => {
  const name = unique("evt-strict-schema");
  registerEventSchema(name, "v1", { parse: () => { throw new Error("bad schema"); } });
  const h = await makeHarness({ opts: { profile: "strict" } });

  h.send(makeMsg(makeEventPayload(name), { tag: 6 }));
  await waitFor(() => h.nacks.length === 1, "strict schema dead-letter");

  assert.deepEqual(h.nacks, [{ tag: 6, requeue: false }]);
  assert.deepEqual(h.acks, []);
  assert.equal(h.lifecycle.find((e) => e.eventName === "message.dead-lettered")?.event.eventName, name);
});

test("strict profile: unmatched event dead-letters after handler.not-found", async () => {
  const h = await makeHarness({ opts: { profile: "strict" } });

  h.send(makeMsg(makeEventPayload(unique("evt-strict-unmatched")), { tag: 7 }));
  await waitFor(() => h.nacks.length === 1, "strict unmatched dead-letter");

  assert.deepEqual(h.nacks, [{ tag: 7, requeue: false }]);
  assert.deepEqual(h.acks, []);
  assert.equal(h.lifecycle.some((e) => e.eventName === "handler.not-found"), true);
  assert.equal(h.lifecycle.find((e) => e.eventName === "message.dead-lettered")?.event.reason, "no handler matched");
});

test("strict profile: bounded retries then dead-letter", async () => {
  const name = unique("evt-strict-retry");
  let attempts = 0;
  const handlers = new Map([
    [name, async () => { attempts++; throw new Error("transient"); }],
  ]);
  const h = await makeHarness({ opts: { profile: "strict" }, handlers });
  const payload = makeEventPayload(name);

  for (let count = 0; count <= 3; count++) {
    h.send(makeMsg(payload, { tag: 10 + count, headers: { "x-rabbit-relay-retry-count": count } }));
    await waitFor(() => h.acks.length + h.nacks.length === count + 1, `retry step ${count}`);
  }

  assert.equal(attempts, 4);
  assert.equal(h.publishes.length, 3);
  assert.deepEqual(h.acks, [10, 11, 12]);
  assert.deepEqual(h.nacks, [{ tag: 13, requeue: false }]);
  assert.equal(h.getState().profile, "strict");
});

test("strict profile: fails fast when no dead-letter destination is configured", async () => {
  await assert.rejects(
    () => makeHarness({ opts: { profile: "strict" }, deadLetterConfigured: false }),
    /no dead-letter destination is configured/
  );
});

test("strict profile: explicit override to ack is allowed without DLQ", async () => {
  const name = unique("evt-strict-override");
  const handlers = new Map([[name, async () => {}]]);
  const h = await makeHarness({
    opts: {
      profile: "strict",
      onError: "ack",
      parseFailure: "ack",
      invalidMessage: "ack",
      unmatchedMessage: "ack",
    },
    handlers,
    deadLetterConfigured: false,
  });

  h.send(makeMsg(null, { tag: 20, raw: "not json" }));
  await waitFor(() => h.acks.length === 1, "override parse ack");

  assert.deepEqual(h.acks, [20]);
  assert.deepEqual(h.nacks, []);
});

test("parseFailure callback works independently from onError", async () => {
  const h = await makeHarness({
    opts: {
      onError: "ack",
      parseFailure: async (ctx) => { await ctx.nack(false); },
    },
  });

  h.send(makeMsg(null, { tag: 21, raw: "not json" }));
  await waitFor(() => h.nacks.length === 1, "parse callback nack");

  assert.deepEqual(h.nacks, [{ tag: 21, requeue: false }]);
  assert.deepEqual(h.acks, []);
});
