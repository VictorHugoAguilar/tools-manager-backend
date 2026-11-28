const test = require("node:test");
const assert = require("node:assert/strict");
const { CacheService } = require("../../src/cache/cacheService");
const { MemoryMonitor } = require("../../src/telemetry/memoryMonitor");
const { transactTool, runExclusiveRootTransaction, MAX_QUEUED_ROOT_TRANSACTIONS } = require("../../src/audit/businessOutbox");
const { rateLimitState, controller } = require("../../src/controllers/authController");
const { loadModuleWithMocks } = require("../helpers/loadModuleWithMocks");

const MB = 1024 * 1024;

test("cache respects entry, byte and TTL limits under sustained load", () => {
    let time = 0;
    const cache = new CacheService({ maxEntries: 200, maxBytes: 64 * 1024, maxEntryBytes: 16 * 1024, now: () => time });
    for (let index = 0; index < 5000; index += 1) {
        cache.set(`key-${index}`, { payload: "x".repeat(1000) }, 1000);
        assert.ok(cache.stats().size <= 200);
        assert.ok(cache.stats().bytes <= 64 * 1024);
    }
    assert.ok(cache.stats().evictions > 0);
    cache.set("big", { payload: "x".repeat(20000) }, 1000);
    assert.equal(cache.get("big"), undefined);
    assert.equal(cache.stats().oversized, 1);
    time += 2000;
    cache.set("fresh", 1, 1000);
    cache.invalidatePrefix("key-");
    cache.invalidate("fresh");
    assert.equal(cache.stats().bytes, 0);
    assert.equal(cache.stats().size, 0);
});

test("cache byte accounting stays consistent when replacing, expiring and clearing", () => {
    let time = 0;
    const cache = new CacheService({ maxBytes: 10000, now: () => time });
    cache.set("a", "x".repeat(100), 100);
    const first = cache.stats().bytes;
    cache.set("a", "x".repeat(100), 100);
    assert.equal(cache.stats().bytes, first);
    time += 101;
    assert.equal(cache.get("a"), undefined);
    assert.equal(cache.stats().bytes, 0);
    cache.set("b", 1, 100);
    cache.clear();
    assert.equal(cache.stats().bytes, 0);
});

test("root audit transactions never run concurrently and the waiting queue is bounded", async () => {
    let active = 0;
    let peak = 0;
    const database = { ref: () => ({ async transaction(update) {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((resolve) => setImmediate(resolve));
        const root = { tools: {} };
        update(root);
        active -= 1;
        return { committed: true };
    } }) };
    const operations = Array.from({ length: 30 }, (_, index) => transactTool({
        id: `tool-${index}`, actorId: "actor", action: "tool.created", database,
        change: () => ({ value: { id: index }, result: index })
    }));
    assert.equal((await Promise.all(operations)).length, 30);
    assert.equal(peak, 1);

    const release = [];
    const blocked = Array.from({ length: MAX_QUEUED_ROOT_TRANSACTIONS }, () =>
        runExclusiveRootTransaction(() => new Promise((resolve) => release.push(resolve))));
    assert.throws(() => runExclusiveRootTransaction(async () => {}), { statusCode: 503 });
    for (let index = 0; index < blocked.length; index += 1) {
        while (release.length <= index) await new Promise((resolve) => setImmediate(resolve));
        release[index]();
    }
    await Promise.all(blocked);
    await runExclusiveRootTransaction(async () => {});
});

test("a failed root transaction does not block later ones", async () => {
    await assert.rejects(runExclusiveRootTransaction(async () => { throw new Error("fallo"); }), /fallo/);
    assert.equal(await runExclusiveRootTransaction(async () => "ok"), "ok");
});

test("authentication rate limit maps are pruned and bounded", () => {
    const { failedAttempts, MAX_RATE_LIMIT_KEYS } = rateLimitState;
    failedAttempts.clear();
    const checkRateLimit = controller.login[0];
    const response = { set() {}, status() { return this; }, json() { return this; } };
    for (let index = 0; index < MAX_RATE_LIMIT_KEYS + 500; index += 1) {
        const request = { socket: { remoteAddress: `10.0.${index >> 8}.${index & 255}` } };
        checkRateLimit(request, response, () => {});
        request.recordAuthFailure();
        assert.ok(failedAttempts.size <= MAX_RATE_LIMIT_KEYS);
    }
    const realNow = Date.now;
    Date.now = () => realNow() + 16 * 60 * 1000;
    try {
        checkRateLimit({ socket: { remoteAddress: "10.99.99.99" } }, response, () => {});
    } finally {
        Date.now = realNow;
    }
    assert.equal(failedAttempts.size, 0);
});

test("memory monitor keeps a bounded history, reports trends and throttles alerts", () => {
    const logs = [];
    let time = 0;
    let heapUsed = 100 * MB;
    const monitor = new MemoryMonitor({
        historySize: 5, alertCooldownMs: 60000, now: () => time,
        memoryUsage: () => ({ rss: 300 * MB, heapUsed, heapTotal: 200 * MB, external: MB, arrayBuffers: 0 }),
        heapStatistics: () => ({ heap_size_limit: 256 * MB }),
        logger: { warn: (message) => logs.push(["warn", message]), error: (message) => logs.push(["error", message]) }
    });
    for (let index = 0; index < 20; index += 1) {
        time += 1000;
        monitor.sample();
    }
    assert.equal(monitor.snapshot().samples, 5);
    assert.deepEqual(logs, []);

    heapUsed = 190 * MB;
    time += 1000;
    monitor.sample();
    time += 1000;
    monitor.sample();
    assert.equal(logs.length, 1);
    assert.equal(logs[0][0], "warn");

    heapUsed = 230 * MB;
    time += 1000;
    monitor.sample();
    assert.equal(logs.at(-1)[0], "error");
    const { current, growthMbPerMinute, thresholds } = monitor.snapshot();
    assert.equal(current.heapLimitMb, 256);
    assert.equal(current.heapAvailableMb, 26);
    assert.ok(growthMbPerMinute > 0);
    assert.deepEqual(thresholds, { warnRatio: 0.7, criticalRatio: 0.85 });
});

test("memory monitor reads the real process and releases its timer", () => {
    const monitor = new MemoryMonitor({ intervalMs: 1000 });
    monitor.start();
    const { current } = monitor.snapshot();
    assert.ok(current.heapUsedMb > 0 && current.rssMb > 0 && current.heapLimitMb > 0);
    monitor.stop();
    assert.equal(monitor.timer, null);
});

test("websocket disconnection releases listeners and timers", (context) => {
    context.mock.timers.enable({ apis: ["setInterval"] });
    const refs = [];
    const database = { ref: () => {
        const ref = { listening: false, on() { this.listening = true; }, off() { this.listening = false; } };
        refs.push(ref);
        return ref;
    } };
    const { attachAccessWatchers } = loadModuleWithMocks("../../src/collaboration/drawingCollaborationServer", {
        "../config/firebaseAdmin": { getAdminDatabase: () => database }
    });
    let tokenRequests = 0;
    let onClose;
    attachAccessWatchers({ requestToken: () => { tokenRequests += 1; }, onClose: (callback) => { onClose = callback; } },
        { documentId: "doc", pageId: "page", userId: "user", role: "Editor", sessionVersion: 0 });
    const listening = () => refs.filter((ref) => ref.listening).length;
    assert.equal(listening(), 4);
    context.mock.timers.tick(30000 * 3);
    assert.equal(tokenRequests, 3);
    onClose();
    assert.equal(listening(), 0);
    context.mock.timers.tick(30000 * 3);
    assert.equal(tokenRequests, 3);
});

test("many connections open and close without retaining listeners", (context) => {
    context.mock.timers.enable({ apis: ["setInterval"] });
    let live = 0;
    const database = { ref: () => ({ on() { live += 1; }, off() { live -= 1; } }) };
    const { attachAccessWatchers } = loadModuleWithMocks("../../src/collaboration/drawingCollaborationServer", {
        "../config/firebaseAdmin": { getAdminDatabase: () => database }
    });
    const closers = [];
    for (let index = 0; index < 200; index += 1) {
        attachAccessWatchers({ requestToken() {}, onClose: (callback) => closers.push(callback) },
            { documentId: "doc", pageId: `page-${index}`, userId: `user-${index}`, role: "Editor", sessionVersion: 0 });
    }
    assert.equal(live, 800);
    closers.forEach((close) => close());
    assert.equal(live, 0);
});
