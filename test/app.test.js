const test = require("node:test");
const assert = require("node:assert/strict");
const { createApp } = require("../src/app");

test("createApp registers the root endpoint and tool routes", () => {
    const app = createApp();
    const stack = app._router.stack;
    const routePaths = stack
        .filter((layer) => layer.route)
        .map((layer) => layer.route.path);
    const mountedRouters = stack
        .filter((layer) => layer.name === "router")
        .map((layer) => layer.regexp.toString());

    assert.deepEqual(routePaths, ["/"]);
    assert.ok(mountedRouters.some((layer) => layer.includes("\\/api\\/tools")));
    assert.ok(mountedRouters.some((layer) => layer.includes("\\/api\\/technicians")));
    assert.ok(mountedRouters.some((layer) => layer.includes("\\/api\\/locations")));
    assert.ok(mountedRouters.some((layer) => layer.includes("\\/api\\/tool-types")));
    assert.ok(mountedRouters.some((layer) => layer.includes("\\/api\\/tags")));
    assert.ok(mountedRouters.some((layer) => layer.includes("\\/api\\/shelf-config")));
    assert.ok(mountedRouters.some((layer) => layer.includes("\\/api\\/workshop-storage")));
    assert.ok(mountedRouters.some((layer) => layer.includes("\\/api\\/task-board")));
    assert.ok(mountedRouters.some((layer) => layer.includes("\\/api\\/todo-list")));
    assert.ok(mountedRouters.some((layer) => layer.includes("\\/api\\/drawing")));
});

test("module authorization requires secure administration at startup", (t) => {
    const previousModule = process.env.MODULE_PERMISSIONS_ENABLED;
    const previousSecure = process.env.SECURE_ADMIN_ENABLED;
    t.after(() => {
        if (previousModule === undefined) delete process.env.MODULE_PERMISSIONS_ENABLED;
        else process.env.MODULE_PERMISSIONS_ENABLED = previousModule;
        if (previousSecure === undefined) delete process.env.SECURE_ADMIN_ENABLED;
        else process.env.SECURE_ADMIN_ENABLED = previousSecure;
    });
    process.env.MODULE_PERMISSIONS_ENABLED = "true";
    process.env.SECURE_ADMIN_ENABLED = "false";
    assert.throws(() => createApp(), /requiere SECURE_ADMIN_ENABLED=true/);
    process.env.SECURE_ADMIN_ENABLED = "true";
    assert.ok(createApp());
});
