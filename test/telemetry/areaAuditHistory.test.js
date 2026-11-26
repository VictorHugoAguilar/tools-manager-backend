const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const sessions = require("../../src/services/authSessionService");
const original = sessions.resolveSession;
sessions.resolveSession = async (token) => token === "monitoring"
    ? { profile: { id: "reader", permissions: ["monitoring:app"] } }
    : token === "manager" ? { profile: { id: "manager", permissions: [
        "monitoring:app", "users:manage", "roles:manage", "app:access", "module:inventory"
    ] } }
    : token === "limited" ? { profile: { id: "manager", permissions: ["monitoring:app", "users:manage", "roles:manage"] } }
    : token === "tracing" ? { profile: { id: "reader", permissions: ["tracing:app"] } } : null;
const { createMonitoringRouter } = require("../../src/routes/monitoringRoutes");
test.after(() => { sessions.resolveSession = original; });

test("area histories authorize monitoring, audit before reading and merge bounded action batches", async () => {
    const calls = [];
    let fail = false;
    const db = { collection: () => ({
        doc: () => ({ create: async (record) => {
            calls.push(["audit", record]);
            if (fail) throw new Error("audit unavailable");
        } }),
        where(field, op, actions) {
            calls.push(["query", field, op, actions]);
            return {
                orderBy(field, dir) { assert.deepEqual([field, dir], ["occurredAt", "desc"]); return this; },
                limit(n) { assert.equal(n, 25); return this; },
                async get() {
                    return { docs: [{ id: actions[0], data: () => ({
                        action: actions[0], actorId: "actor", targetId: "private",
                        occurredAt: actions.length === 30 ? "2026-01-01T00:00:00.000Z" : "2026-02-01T00:00:00.000Z",
                        secret: "not returned"
                    }) }] };
                }
            };
        }
    }) };
    const app = express();
    app.use(createMonitoringRouter({ getDatabase: () => db }));
    app.use((_error, _req, res, _next) => res.status(500).end());
    const server = app.listen(0);
    await new Promise((resolve) => server.once("listening", resolve));
    const base = `http://127.0.0.1:${server.address().port}/audit-history`;
    const options = (token) => ({ headers: { cookie: `tm_session=${token}` } });
    try {
        assert.equal((await fetch(`${base}/todo`)).status, 401);
        assert.equal((await fetch(`${base}/todo`, options("tracing"))).status, 403);
        assert.equal((await fetch(`${base}/invalid`, options("monitoring"))).status, 400);
        assert.equal((await fetch(`${base}/todo?extra=1`, options("monitoring"))).status, 400);
        assert.equal(calls.length, 0);
        const response = await fetch(`${base}/todo`, options("monitoring"));
        assert.equal(response.status, 200);
        assert.equal(response.headers.get("cache-control"), "no-store");
        const body = await response.json();
        assert.equal(body.events.length, 2);
        assert.ok(body.events[0].occurredAt > body.events[1].occurredAt);
        assert.equal(body.events[0].secret, undefined);
        assert.equal(calls[0][0], "audit");
        assert.equal(calls[0][1].scope, "todo");
        assert.ok(calls.slice(1).every((call) => call[1] === "action" && call[2] === "in" && call[3].length <= 30));
        calls.length = 0;
        fail = true;
        assert.equal((await fetch(`${base}/drawing`, options("monitoring"))).status, 500);
        assert.deepEqual(calls.map((call) => call[0]), ["audit"]);
    } finally { await new Promise((resolve) => server.close(resolve)); }
});

test("identity history includes permission changes and restricts their details to managers", async () => {
    const calls = [];
    const records = [
        { action: "user.permissions.updated", actorId: "actor", targetId: "user",
            occurredAt: "2026-02-02T00:00:00.000Z", permissionsBefore: "{}",
            permissionsAfter: '{"module:inventory":"deny"}', result: "success", secret: "not returned" },
        { action: "role.profile.updated", actorId: "actor", targetId: "editor",
            occurredAt: "2026-02-01T00:00:00.000Z", permissionsBefore: '["app:access"]',
            permissionsAfter: '["app:access","module:inventory"]', activeBefore: true, activeAfter: true },
        { action: "user.role.updated", actorId: "actor", targetId: "user",
            occurredAt: "2026-01-31T00:00:00.000Z", roleBefore: "user", roleAfter: "editor", result: "success" }
    ];
    const db = { collection: () => ({
        doc: () => ({ create: async () => {} }),
        where(_field, _op, actions) {
            calls.push(actions);
            return { orderBy() { return this; }, limit() { return this; },
                async get() { return { docs: records.filter((record) => actions.includes(record.action))
                    .map((record, index) => ({ id: `event-${index}`, data: () => record })) }; } };
        }
    }) };
    const app = express();
    app.use(createMonitoringRouter({ getDatabase: () => db }));
    app.use((_error, _req, res, _next) => res.status(500).end());
    const server = app.listen(0);
    await new Promise((resolve) => server.once("listening", resolve));
    const url = `http://127.0.0.1:${server.address().port}/audit-history/identity`;
    const request = (token) => fetch(url, { headers: { cookie: `tm_session=${token}` } });
    try {
        const restricted = await (await request("monitoring")).json();
        assert.equal(restricted.detailsRestricted, true);
        assert.equal(restricted.events.length, 3);
        assert.ok(restricted.events.every((event) => event.details === undefined));
        assert.equal(restricted.events[0].result, "success");
        assert.ok(calls.flat().includes("role.profile.activated"));
        assert.ok(calls.flat().includes("role.profile.deleted"));
        const manager = await (await request("manager")).json();
        assert.equal(manager.detailsRestricted, false);
        assert.deepEqual(manager.events[0].details, {
            permissionsBefore: {}, permissionsAfter: { "module:inventory": "deny" }
        });
        assert.deepEqual(manager.events[1].details, {
            activeBefore: true, activeAfter: true,
            permissionsBefore: ["app:access"], permissionsAfter: ["app:access", "module:inventory"]
        });
        assert.deepEqual(manager.events[2].details, { roleBefore: "user", roleAfter: "editor" });
        assert.equal(manager.events[1].result, undefined);
        assert.doesNotMatch(JSON.stringify(manager), /not returned/);
        const limited = await (await request("limited")).json();
        assert.equal(limited.detailsRestricted, true);
        assert.equal(limited.events[0].details, undefined);
        assert.equal(limited.events[1].details, undefined);
        assert.deepEqual(limited.events[2].details, { roleBefore: "user", roleAfter: "editor" });
        records[0].permissionsAfter = "invalid";
        assert.equal((await request("manager")).status, 500);
    } finally { await new Promise((resolve) => server.close(resolve)); }
});
