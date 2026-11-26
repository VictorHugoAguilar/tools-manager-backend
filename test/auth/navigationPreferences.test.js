const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const express = require("express");
const firebaseAdmin = require("../../src/config/firebaseAdmin");
const { loadModuleWithMocks } = require("../helpers/loadModuleWithMocks");
const { NAVIGATION } = require("../../src/permissions/moduleCatalog");

test("navigation endpoints isolate users, require CSRF and update only individual preferences", async (t) => {
    const data = {};
    const operations = [];
    let failWrite = false;
    const ref = (parts) => ({
        child: (part) => ref([...parts, part]),
        get: async () => {
            operations.push(["get", parts.join("/")]);
            const value = parts.reduce((node, part) => node?.[part], data);
            return { val: () => value ?? null };
        },
        set: async (value) => {
            operations.push(["set", parts.join("/")]);
            if (failWrite) throw Object.assign(new Error("write failed"), { statusCode: 503 });
            let node = data;
            for (const part of parts.slice(0, -1)) node = node[part] ??= {};
            node[parts.at(-1)] = value;
        },
        remove: async () => {
            operations.push(["remove", parts.join("/")]);
            let node = data;
            for (const part of parts.slice(0, -1)) node = node?.[part];
            if (node) delete node[parts.at(-1)];
        }
    });
    const originalDatabase = firebaseAdmin.getAdminDatabase;
    firebaseAdmin.getAdminDatabase = () => ({ ref: (name) => ref([name]) });
    t.after(() => { firebaseAdmin.getAdminDatabase = originalDatabase; });

    const auth = loadModuleWithMocks(path.resolve(__dirname, "../../src/middleware/authMiddleware.js"), {
        "../services/authSessionService": {
            resolveSession: async (token) => ["alice", "bob"].includes(token)
                ? { profile: { id: token, permissions: ["app:access"] } } : null
        }
    });
    const { userRouter } = loadModuleWithMocks(path.resolve(__dirname, "../../src/routes/userRoutes.js"), {
        "../middleware/authMiddleware": auth
    });
    const app = express();
    app.use(express.json());
    app.use("/api/users", userRouter);
    app.use((error, _req, res, _next) => res.status(error.statusCode || 500).json({ message: error.message }));
    const server = app.listen(0);
    await new Promise((resolve) => server.once("listening", resolve));
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const base = `http://127.0.0.1:${server.address().port}/api/users/me/navigation`;
    const headers = (user, csrf = true) => ({
        cookie: `tm_session=${user}; tm_csrf=token`,
        "content-type": "application/json",
        ...(csrf ? { "x-csrf-token": "token" } : {})
    });
    const update = (user, id, body, csrf = true) => fetch(`${base}/${id}`, {
        method: "PATCH", headers: headers(user, csrf), body: JSON.stringify(body)
    });

    assert.equal((await fetch(base)).status, 401);
    const initial = await fetch(base, { headers: headers("alice") });
    assert.equal(initial.headers.get("cache-control"), "no-store");
    const initialBody = await initial.json();
    assert.deepEqual(initialBody.preferences, {});
    assert.deepEqual(initialBody.navigation, NAVIGATION);
    assert.equal((await update("alice", "repairs", { visible: false }, false)).status, 403);
    assert.equal((await update("alice", "unknown", { visible: false })).status, 400);
    assert.equal((await update("alice", "repairs", { visible: false, uid: "bob" })).status, 400);
    assert.equal((await update("alice", "repairs", { visible: "false" })).status, 400);
    assert.equal((await update("alice", "repairs", { visible: false })).status, 204);
    assert.equal((await update("alice", "technicians", { visible: false })).status, 204);
    assert.equal((await update("bob", "repairs", { visible: true })).status, 204);
    assert.deepEqual((await (await fetch(base, { headers: headers("alice") })).json()).preferences,
        { repairs: false, technicians: false });
    assert.deepEqual((await (await fetch(base, { headers: headers("bob") })).json()).preferences, { repairs: true });

    failWrite = true;
    assert.equal((await update("alice", "repairs", { visible: true })).status, 503);
    failWrite = false;
    assert.equal((await fetch(base, { method: "DELETE", headers: headers("alice", false) })).status, 403);
    assert.equal((await fetch(base, { method: "DELETE", headers: headers("alice") })).status, 204);
    assert.deepEqual((await (await fetch(base, { headers: headers("alice") })).json()).preferences, {});
    assert.deepEqual((await (await fetch(base, { headers: headers("bob") })).json()).preferences, { repairs: true });
    assert.ok(operations.every(([, operationPath]) => operationPath.startsWith("userPreferences/")));
    assert.ok(operations.some(([method, operationPath]) =>
        method === "set" && operationPath === "userPreferences/alice/navigation/repairs"));
});
