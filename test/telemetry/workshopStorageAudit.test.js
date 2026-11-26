const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { loadModuleWithMocks } = require("../helpers/loadModuleWithMocks");
const { transactWorkshopStorage } = require("../../src/audit/businessOutbox");

function fakeDatabase(initial) {
    let data = structuredClone(initial);
    let failing = false;
    return {
        get data() { return data; },
        fail() { failing = true; },
        ref: () => ({ async transaction(change) {
            if (failing) throw new Error("database unavailable");
            const next = change(structuredClone(data));
            if (next === undefined) return { committed: false };
            data = next;
            return { committed: true };
        } })
    };
}

function service(db) {
    return loadModuleWithMocks(path.resolve(__dirname, "../../src/services/workshopStorageService.js"), {
        "firebase/database": { ref: () => ({}), push: () => ({ key: "created-id" }) },
        "../config/database": { getDatabaseInstance: () => ({}) },
        "../audit/businessOutbox": {
            isWorkshopStorageAuditEnabled: () => true,
            transactWorkshopStorage: (options) => transactWorkshopStorage({ ...options, database: db })
        }
    });
}

test("workshop audited changes commit with bounded field details and preserve unrelated data", async () => {
    const db = fakeDatabase({ unrelated: { kept: true }, workshopStorage: {
        shelves: { parent: { name: "private-name" } }
    } });
    const api = service(db);
    await api.create("levels", { name: "secret", shelfId: "parent", width: 10, depth: 10 }, "actor");
    await api.updateEntity("levels", "created-id", { name: "changed" }, "actor");
    await assert.rejects(api.deleteEntity("shelves", "parent", "actor"), { statusCode: 409 });
    assert.equal(await api.deleteEntity("levels", "created-id", "actor"), true);
    assert.equal(await api.deleteEntity("levels", "missing", "actor"), false);
    assert.deepEqual(db.data.unrelated, { kept: true });
    const events = Object.values(db.data.auditOutbox);
    assert.deepEqual(events.map((event) => event.action), [
        "workshop.levels.created", "workshop.levels.updated", "workshop.levels.deleted"
    ]);
    assert.ok(events.every((event) => event.actorId === "actor" && event.targetId === "created-id"));
    assert.deepEqual(JSON.parse(events[0].changesAfter), { name: "secret", shelfId: "parent", width: 10, depth: 10 });
    assert.deepEqual(JSON.parse(events[1].changesBefore), { name: "secret" });
    assert.deepEqual(JSON.parse(events[1].changesAfter), { name: "changed" });
    assert.equal(JSON.parse(events[2].changesAfter), null);
    assert.doesNotMatch(JSON.stringify(events), /private-name/);
    assert.ok(events.every((event) => ["development", "test", "production"].includes(event.auditEnvironment)));
});

test("workshop audit excludes arbitrary fields and raw image locations", async () => {
    const db = fakeDatabase({ workshopStorage: { compartments: { slot: {} } } });
    const api = service(db);
    await api.create("materials", {
        name: "Material", compartmentId: "slot", category: "Other",
        imageUrl: "private-url", imagePath: "private-path", unexpected: "private-data"
    }, "actor");
    const [event] = Object.values(db.data.auditOutbox);
    assert.deepEqual(JSON.parse(event.changesAfter), {
        name: "Material", compartmentId: "slot", category: "Other", hasImage: true
    });
    assert.doesNotMatch(JSON.stringify(event), /private-url|private-path|private-data/);
});

test("each workshop entity supports audited creation, update and deletion; image updates are distinct", async () => {
    const db = fakeDatabase({ workshopStorage: {} });
    const api = service(db);
    const entries = [
        ["shelves", { name: "Shelf" }],
        ["levels", { name: "Level", shelfId: "created-id" }],
        ["organizers", { name: "Organizer", levelId: "created-id", columns: 2 }],
        ["compartments", { name: "Slot", organizerId: "created-id", row: 1, column: 1 }],
        ["materials", { name: "Material", compartmentId: "created-id", category: "Other" }]
    ];
    for (const [collection, payload] of entries) {
        await api.create(collection, payload, "actor");
        await api.updateEntity(collection, "created-id", { name: `${payload.name} changed` }, "actor");
    }
    await api.updateEntity("materials", "created-id", { imagePath: "path", imageUrl: "url" }, "actor", "image.updated");
    for (const [collection] of entries.reverse()) await api.deleteEntity(collection, "created-id", "actor");
    const actions = Object.values(db.data.auditOutbox).map((event) => event.action);
    for (const collection of ["shelves", "levels", "organizers", "compartments", "materials"]) {
        for (const operation of ["created", "updated", "deleted"]) {
            assert.ok(actions.includes(`workshop.${collection}.${operation}`));
        }
    }
    assert.ok(actions.includes("workshop.materials.image.updated"));
});

test("workshop audited mutations enforce parent and layout invariants inside transaction", async () => {
    const db = fakeDatabase({ workshopStorage: {
        shelves: { shelf: {} },
        levels: { level: { shelfId: "shelf", width: 10, depth: 10 } },
        organizers: { org: { levelId: "level", width: 8, depth: 8, columns: 2 } },
        compartments: { slot: { organizerId: "org", row: 1, column: 2 } }
    } });
    const api = service(db);
    await assert.rejects(api.create("materials", { compartmentId: "missing" }, "actor"), { statusCode: 404 });
    await assert.rejects(api.updateEntity("levels", "level", { width: 1, depth: 1 }, "actor"), { statusCode: 409 });
    await assert.rejects(api.updateEntity("organizers", "org", { columns: 1 }, "actor"), { statusCode: 409 });
    await assert.rejects(api.create("compartments", { organizerId: "org", row: 1, column: 2 }, "actor"), { statusCode: 409 });
    assert.equal(db.data.auditOutbox, undefined);
    db.fail();
    await assert.rejects(api.deleteEntity("compartments", "slot", "actor"), /database unavailable/);
    assert.ok(db.data.workshopStorage.compartments.slot);
});
