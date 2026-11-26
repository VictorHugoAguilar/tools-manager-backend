const test = require("node:test");
const assert = require("node:assert/strict");

test("module permissions work end to end against the isolated RTDB emulator", {
    skip: process.env.RUN_MODULE_EMULATOR_TEST !== "true",
    timeout: 60000
}, async (t) => {
    assert.equal(process.env.FIREBASE_DATABASE_EMULATOR_HOST, "127.0.0.1:19091");
    assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:19092");
    assert.equal(process.env.GCLOUD_PROJECT, "demo-module-permissions");
    process.env.FIREBASE_PROJECT_ID = "demo-module-permissions";
    process.env.FIREBASE_DATABASE_URL = "http://127.0.0.1:19091/?ns=demo-module-permissions-default-rtdb";
    process.env.FIREBASE_API_KEY = "emulator-api-key";
    process.env.FIREBASE_STORAGE_BUCKET = "demo-module-permissions.appspot.com";
    process.env.SECURE_ADMIN_ENABLED = "true";
    process.env.MODULE_PERMISSIONS_ENABLED = "true";
    process.env.AUDIT_TOOLS_ENABLED = "false";
    process.env.AUDIT_WORKSHOP_STORAGE_ENABLED = "true";

    const { getAdminDatabase, getAdminApp } = require("../../src/config/firebaseAdmin");
    const { connectToDatabase } = require("../../src/config/database");
    const { applyRolePermissionMigration } = require("../../src/permissions/applyMigration");
    const { createSession } = require("../../src/services/authSessionService");
    const { createApp } = require("../../src/app");
    const { AuditOutboxWorker } = require("../../src/audit/outboxWorker");
    const { getFirestore } = require("firebase-admin/firestore");
    const database = getAdminDatabase();
    t.after(async () => {
        const { deleteApp } = require("firebase-admin/app");
        const { deleteApp: deleteClientApp, getApps } = require("firebase/app");
        await Promise.all(getApps().map(deleteClientApp));
        await deleteApp(getAdminApp());
    });

    await database.ref().set({
        authRoles: {
            admin: { name: "Admin", permissions: { "app:access": true, "users:manage": true, "roles:manage": true,
                "monitoring:app": true, "tracing:app": true } },
            reporter: { name: "Reporter", modulePermissionsConfigured: true,
                permissions: { "app:access": true, "module:reports": true } }
        },
        authUsers: {
            admin: { firstName: "Admin", lastName: "Test", email: "admin@example.test", roleId: "admin", sessionVersion: 0 },
            target: { firstName: "Target", lastName: "Test", email: "target@example.test", roleId: "reporter", sessionVersion: 0 }
        },
        tools: { drill: { name: "Drill", category: "Tools", type: "Drill", state: "Disponible", location: "Old" } }
    });
    const migration = await applyRolePermissionMigration(database);
    assert.deepEqual(migration.updatedRoles, ["admin"]);
    assert.deepEqual((await applyRolePermissionMigration(database)).updatedRoles, []);
    await connectToDatabase();
    const [admin, target] = await Promise.all([createSession("admin"), createSession("target")]);
    const server = createApp().listen(0);
    await new Promise((resolve) => server.once("listening", resolve));
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const base = `http://127.0.0.1:${server.address().port}`;
    const request = (session, route, { method = "GET", body, csrf = true } = {}) => fetch(base + route, {
        method,
        headers: {
            cookie: `tm_session=${session.token}; tm_csrf=emulator-csrf`,
            ...(csrf ? { "x-csrf-token": "emulator-csrf" } : {}),
            ...(body === undefined ? {} : { "content-type": "application/json" })
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });

    const me = await request(target, "/api/auth/me");
    assert.equal(me.status, 200);
    assert.equal((await me.json()).user.modulePermissionsEnabled, true);
    assert.equal((await request(target, "/api/tools")).status, 403);
    assert.equal((await request(target, "/api/module-data/reports/tools")).status, 200);
    assert.equal((await request(admin, "/api/admin/users/target/permissions", {
        method: "PATCH", csrf: false, body: { exceptions: { "module:reports": "deny" } }
    })).status, 403);
    const exceptions = {
        "module:reports": "deny", "module:inventory": "allow", "module:repairs": "allow"
    };
    assert.equal((await request(admin, "/api/admin/users/target/permissions", {
        method: "PATCH", body: { exceptions }
    })).status, 200);
    assert.equal((await request(target, "/api/module-data/reports/tools")).status, 403);
    const tools = await request(target, "/api/tools");
    assert.equal(tools.status, 200);
    assert.equal((await tools.json())[0].id, "drill");
    const location = await request(target, "/api/module-data/repairs/tools/drill/location", {
        method: "PATCH", body: { location: "New" }
    });
    assert.equal(location.status, 200);
    assert.equal((await location.json()).location, "New");
    assert.equal((await database.ref("tools/drill/location").get()).val(), "New");
    const missing = await request(target, "/api/module-data/repairs/tools/missing/location", {
        method: "PATCH", body: { location: "New" }
    });
    assert.equal(missing.status, 404);
    assert.equal((await database.ref("tools/missing").get()).exists(), false);

    const createRole = await request(admin, "/api/admin/roles", {
        method: "POST", body: { id: "inventory", name: "Inventory", description: "",
            permissions: ["app:access", "module:inventory"] }
    });
    assert.equal(createRole.status, 201);
    const updateRole = await request(admin, "/api/admin/roles/inventory", {
        method: "PATCH", body: { name: "Inventory updated", description: "",
            permissions: ["app:access", "module:inventory"] }
    });
    assert.equal(updateRole.status, 200);
    const duplicate = await request(admin, "/api/admin/roles", {
        method: "POST", body: { id: "inventory-copy", name: "Copy", description: "", sourceRoleId: "inventory" }
    });
    assert.equal(duplicate.status, 201);
    assert.equal((await request(admin, "/api/admin/roles/inventory-copy/deactivate", { method: "POST" })).status, 200);
    assert.equal((await request(admin, "/api/admin/roles/inventory-copy/activate", {
        method: "POST", csrf: false
    })).status, 403);
    assert.equal((await request(admin, "/api/admin/roles/inventory-copy/activate", { method: "POST" })).status, 200);
    assert.equal((await request(admin, "/api/admin/roles/inventory-copy", { method: "DELETE" })).status, 409);
    assert.equal((await request(admin, "/api/admin/roles/inventory-copy/deactivate", { method: "POST" })).status, 200);
    assert.equal((await request(admin, "/api/admin/roles/inventory-copy", { method: "DELETE", csrf: false })).status, 403);
    assert.equal((await request(admin, "/api/admin/roles/inventory-copy", { method: "DELETE" })).status, 204);
    assert.equal((await database.ref("authRoles/inventory-copy").get()).exists(), false);
    assert.equal((await request(admin, "/api/admin/users/target/role", {
        method: "PATCH", body: { roleId: "inventory" }
    })).status, 200);
    const createUser = await request(admin, "/api/admin/users", {
        method: "POST", body: {
            firstName: "New", lastName: "User", email: "new@example.test",
            password: "examplePassword123", roleId: "inventory"
        }
    });
    assert.equal(createUser.status, 201);
    const createdUserId = (await createUser.json()).user.id;
    assert.equal((await request(admin, "/api/admin/roles/inventory/deactivate", { method: "POST" })).status, 409);
    assert.equal((await request(target, "/api/admin/roles", {
        method: "POST", body: { id: "unauthorized", name: "Unauthorized", permissions: ["app:access"] }
    })).status, 403);
    assert.equal((await request(admin, "/api/admin/roles/admin", {
        method: "PATCH", body: { name: "Admin", description: "", permissions: ["app:access"] }
    })).status, 409);

    const events = Object.values((await database.ref("auditOutbox").get()).val());
    const exceptionEvent = events.find((event) => event.action === "user.permissions.updated" && event.targetId === "target");
    assert.equal(exceptionEvent.result, "success");
    assert.deepEqual(JSON.parse(exceptionEvent.permissionsBefore), {});
    assert.deepEqual(JSON.parse(exceptionEvent.permissionsAfter), exceptions);
    const assignmentEvent = events.find((event) => event.action === "user.role.updated" && event.targetId === "target");
    assert.equal(assignmentEvent.result, "success");
    assert.equal(assignmentEvent.roleBefore, "reporter");
    assert.equal(assignmentEvent.roleAfter, "inventory");
    const initialAssignment = events.find((event) => event.action === "user.created" && event.targetId === createdUserId);
    assert.equal(initialAssignment.result, "success");
    assert.equal(initialAssignment.roleAfter, "inventory");
    const profileEvent = events.find((event) => event.action === "role.profile.created" && event.targetId === "inventory");
    assert.equal(profileEvent.result, "success");
    assert.deepEqual(JSON.parse(profileEvent.permissionsBefore), []);
    assert.deepEqual(JSON.parse(profileEvent.permissionsAfter), ["app:access", "module:inventory"]);
    assert.ok(events.some((event) => event.action === "role.profile.deactivated" && event.targetId === "inventory-copy"));
    assert.ok(events.some((event) => event.action === "role.profile.activated" && event.targetId === "inventory-copy"));
    assert.ok(events.some((event) => event.action === "role.profile.deleted" && event.targetId === "inventory-copy"));
    assert.equal(events.some((event) => event.targetId === "unauthorized"), false);
    assert.equal((await database.ref("authRoles/unauthorized").get()).exists(), false);
    assert.ok(events.every((event) => event.result === "success"));
    const worker = new AuditOutboxWorker();
    assert.equal(await worker.flush(), true);
    assert.equal((await database.ref("auditOutbox").get()).exists(), false);
    const published = await getFirestore(getAdminApp()).collection("auditEvents").get();
    assert.equal(published.size, events.length);
    assert.deepEqual((await getFirestore(getAdminApp()).collection("auditEvents").doc(exceptionEvent.eventId).get()).data(),
        exceptionEvent);

    const shelfResponse = await request(admin, "/api/workshop-storage/shelves", {
        method: "POST", body: { name: "Shelf", position: 1 }
    });
    assert.equal(shelfResponse.status, 201);
    const shelf = await shelfResponse.json();
    for (let i = 0; i < 26; i++) {
        assert.equal((await request(admin, `/api/workshop-storage/shelves/${shelf.id}`, {
            method: "PUT", body: { name: `Shelf ${i}`, position: 1 }
        })).status, 200);
    }
    const categoryResponse = await request(admin, "/api/workshop-storage/categories", {
        method: "POST", body: { name: "Emulator category" }
    });
    assert.equal(categoryResponse.status, 201);
    const category = await categoryResponse.json();
    assert.equal((await request(admin, `/api/workshop-storage/categories/${category.id}`, { method: "DELETE" })).status, 204);
    assert.equal(await worker.flush(), true);
    const historyResponse = await request(admin, `/api/tracing/workshop/${shelf.id}/history?environment=current`);
    assert.equal(historyResponse.status, 200);
    const first = await historyResponse.json();
    assert.equal(first.events.length, 25);
    assert.ok(first.nextCursor);
    assert.equal(first.events[0].changesAfter.name, "Shelf 25");
    const nextResponse = await request(admin,
        `/api/tracing/workshop/${shelf.id}/history?environment=current&cursor=${first.nextCursor}`);
    assert.equal(nextResponse.status, 200);
    const next = await nextResponse.json();
    assert.equal(next.events.length, 2);
    assert.equal(new Set([...first.events, ...next.events].map((event) => event.eventId)).size, 27);
    const categoryHistory = await request(admin,
        `/api/tracing/workshop/${category.id}/history?type=category&environment=current`);
    assert.equal(categoryHistory.status, 200);
    const categoryEvents = (await categoryHistory.json()).events;
    assert.equal(categoryEvents.length, 2);
    assert.equal(categoryEvents[0].changesBefore.name, "Emulator category");
    const workshopHistory = await request(admin, "/api/monitoring/storage-history/workshop?environment=current");
    assert.equal(workshopHistory.status, 200);
    const globalHistory = await workshopHistory.json();
    assert.equal(globalHistory.events.length, 25);
    assert.ok(globalHistory.nextCursor);
});
