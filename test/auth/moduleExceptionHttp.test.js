const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const express = require("express");
const { loadModuleWithMocks } = require("../helpers/loadModuleWithMocks");
const { calculateEffectivePermissions } = require("../../src/permissions/effectivePermissions");

test("effective per-user denials block module data even when the role grants access", async (t) => {
    const previous = process.env.MODULE_PERMISSIONS_ENABLED;
    process.env.MODULE_PERMISSIONS_ENABLED = "true";
    t.after(() => {
        if (previous === undefined) delete process.env.MODULE_PERMISSIONS_ENABLED;
        else process.env.MODULE_PERMISSIONS_ENABLED = previous;
    });
    const role = { "app:access": true, "module:reports": true };
    const auth = loadModuleWithMocks(path.resolve(__dirname, "../../src/middleware/authMiddleware.js"), {
        "../services/authSessionService": {
            resolveSession: async (token) => ({
                profile: {
                    id: token,
                    permissions: calculateEffectivePermissions(role, token === "denied" ? { "module:reports": "deny" } : {})
                }
            })
        }
    });
    const { moduleDataRouter } = loadModuleWithMocks(path.resolve(__dirname, "../../src/routes/moduleDataRoutes.js"), {
        "../middleware/authMiddleware": auth,
        "../services/toolService": { findAll: async () => [{ id: "tool", name: "Drill", secret: "hidden" }] }
    });
    const app = express();
    app.use(auth.requireAuthenticated, auth.requirePermission("app:access"), moduleDataRouter);
    const server = app.listen(0);
    await new Promise((resolve) => server.once("listening", resolve));
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const url = `http://127.0.0.1:${server.address().port}/reports/tools`;
    assert.equal((await fetch(url)).status, 401);
    assert.equal((await fetch(url, { headers: { cookie: "tm_session=denied" } })).status, 403);
    const allowed = await fetch(url, { headers: { cookie: "tm_session=allowed" } });
    assert.equal(allowed.status, 200);
    assert.deepEqual(await allowed.json(), [{ id: "tool", name: "Drill" }]);
});
