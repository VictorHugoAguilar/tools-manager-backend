const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const express = require("express");
const firebaseAdmin = require("../../src/config/firebaseAdmin");
const { loadModuleWithMocks } = require("../helpers/loadModuleWithMocks");

test("profile activation and deletion work through authenticated HTTP and audited transactions", async (t) => {
    const previousModule = process.env.MODULE_PERMISSIONS_ENABLED;
    const previousSecure = process.env.SECURE_ADMIN_ENABLED;
    const previousDatabase = firebaseAdmin.getAdminDatabase;
    process.env.MODULE_PERMISSIONS_ENABLED = "true";
    process.env.SECURE_ADMIN_ENABLED = "true";
    const tokenHash = "c".repeat(64);
    const permissions = ["app:access", "users:manage", "roles:manage", "module:inventory"];
    let root = {
        authRoles: {
            admin: { name: "Admin", permissions: Object.fromEntries(permissions.map((id) => [id, true])) },
            editor: { name: "Editor", active: false, permissions: { "app:access": true, "module:inventory": true } }
        },
        authUsers: { actor: { roleId: "admin", isActive: true, sessionVersion: 1 } },
        authSessions: { [tokenHash]: { uid: "actor", sessionVersion: 1, expiresAt: Date.now() + 60000 } }
    };
    firebaseAdmin.getAdminDatabase = () => ({
        ref: () => ({ transaction: async (change) => {
            const result = change(structuredClone(root));
            if (result === undefined) return { committed: false };
            root = result;
            return { committed: true };
        } })
    });
    t.after(() => {
        firebaseAdmin.getAdminDatabase = previousDatabase;
        if (previousModule === undefined) delete process.env.MODULE_PERMISSIONS_ENABLED;
        else process.env.MODULE_PERMISSIONS_ENABLED = previousModule;
        if (previousSecure === undefined) delete process.env.SECURE_ADMIN_ENABLED;
        else process.env.SECURE_ADMIN_ENABLED = previousSecure;
    });
    const auth = loadModuleWithMocks(path.resolve(__dirname, "../../src/middleware/authMiddleware.js"), {
        "../services/authSessionService": { resolveSession: async (token) => ["valid", "limited"].includes(token) ? {
            tokenHash, profile: { id: "actor", sessionVersion: 1,
                permissions: token === "valid" ? permissions : ["app:access", "users:manage"] }
        } : null }
    });
    const { adminRouter } = loadModuleWithMocks(path.resolve(__dirname, "../../src/routes/adminRoutes.js"), {
        "../middleware/authMiddleware": auth
    });
    const app = express();
    app.use(express.json(), adminRouter);
    app.use((error, _req, res, _next) => res.status(error.statusCode || 500).json({ message: error.message }));
    const server = app.listen(0);
    await new Promise((resolve) => server.once("listening", resolve));
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const base = `http://127.0.0.1:${server.address().port}/roles/editor`;
    const request = (route, method, csrf = true) => fetch(base + route, {
        method, headers: {
            cookie: "tm_session=valid; tm_csrf=token",
            ...(csrf ? { "x-csrf-token": "token" } : {})
        }
    });

    assert.equal((await fetch(base + "/activate", { method: "POST" })).status, 401);
    assert.equal((await fetch(base + "/activate", {
        method: "POST", headers: { cookie: "tm_session=limited; tm_csrf=token", "x-csrf-token": "token" }
    })).status, 403);
    assert.equal((await request("/activate", "POST", false)).status, 403);
    assert.equal((await request("/activate", "POST")).status, 200);
    assert.equal(root.authRoles.editor.active, true);
    assert.equal((await request("", "DELETE")).status, 409);
    assert.equal((await request("/deactivate", "POST")).status, 200);
    root.authUsers.target = { roleId: "editor", isActive: false };
    assert.equal((await request("", "DELETE")).status, 409);
    delete root.authUsers.target;
    assert.equal((await request("", "DELETE", false)).status, 403);
    assert.equal((await request("", "DELETE")).status, 204);
    assert.equal(root.authRoles.editor, undefined);
    assert.deepEqual(Object.values(root.auditOutbox).map((event) => event.action), [
        "role.profile.activated", "role.profile.deactivated", "role.profile.deleted"
    ]);
    assert.equal((await request("", "DELETE")).status, 404);
});
