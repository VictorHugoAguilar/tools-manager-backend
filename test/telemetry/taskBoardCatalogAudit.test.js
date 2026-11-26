const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { loadModuleWithMocks } = require("../helpers/loadModuleWithMocks");
const { transactTaskBoardCatalog, transactTaskBoardTask, isTaskBoardTaskAuditEnabled } = require("../../src/audit/businessOutbox");
const { AuditOutboxWorker } = require("../../src/audit/outboxWorker");

function harness(initial = {}, taskAuditEnabled = false) {
    let root = structuredClone(initial);
    let retry;
    let failure = false;
    const deletedFiles = [];
    const database = {
        ref(pathname) {
            if (!pathname) return { async transaction(change) {
                if (failure) throw new Error("database unavailable");
                let result = change(structuredClone(root));
                if (retry) {
                    retry(root);
                    retry = undefined;
                    result = change(structuredClone(root));
                }
                if (result === undefined) return { committed: false };
                root = result;
                return { committed: true };
            } };
            if (pathname === "taskBoard") {
                function boardReference(childPath = "") {
                    return {
                        child(child) { return boardReference([childPath, child].filter(Boolean).join("/")); },
                        push() { return { key: require("node:crypto").randomUUID() }; },
                        async get() {
                            const value = childPath.split("/").filter(Boolean).reduce(
                                (node, key) => node?.[key], root.taskBoard
                            );
                            return { exists: () => value != null, val: () => value ?? null };
                        },
                        async transaction(change) {
                            let result = change(structuredClone(root.taskBoard ?? null));
                            if (retry) {
                                retry(root);
                                retry = undefined;
                                result = change(structuredClone(root.taskBoard ?? null));
                            }
                            root.taskBoard = result;
                            return { committed: true };
                        }
                    };
                }
                return boardReference();
            }
            if (pathname === "authUsers") return { async get() { return { val: () => ({}) }; } };
            assert.equal(pathname, "auditOutbox");
            return {
                orderByKey() { return this; },
                limitToFirst() { return this; },
                async get() { return { forEach(callback) {
                    for (const [key, value] of Object.entries(root.auditOutbox || {})) {
                        callback({ key, val: () => structuredClone(value) });
                    }
                } }; },
                child(id) { return { async transaction(change) {
                    const value = change(root.auditOutbox[id]);
                    if (value === null) delete root.auditOutbox[id];
                    return { committed: value !== undefined };
                } }; }
            };
        }
    };
    const board = loadModuleWithMocks(path.resolve(__dirname, "../../src/services/taskBoardService.js"), {
        "../config/firebaseAdmin": { getAdminDatabase: () => database },
        "./taskBoardAttachmentService": {
            uploadTaskAttachment: async (_taskId, file) => ({
                id: file.id, path: file.path, name: "private file", url: "private url"
            }),
            deleteTaskAttachment: async (path) => { deletedFiles.push(path); }
        },
        "../audit/businessOutbox": {
            isTaskBoardCatalogAuditEnabled: () => true,
            isTaskBoardTaskAuditEnabled: () => taskAuditEnabled,
            transactTaskBoardCatalog: (options) => transactTaskBoardCatalog({ ...options, database }),
            transactTaskBoardTask: (options) => transactTaskBoardTask({ ...options, database })
        }
    });
    return {
        board, database, deletedFiles, get root() { return root; },
        retry(callback) { retry = callback; },
        fail() { failure = true; }
    };
}

const actor = { id: "actor", firstName: "Private", lastName: "Name" };

test("task board audit requires catalog audit and defaults to disabled", () => {
    const task = process.env.AUDIT_TASK_BOARD_TASKS_ENABLED;
    const catalog = process.env.AUDIT_TASK_BOARD_CATALOGS_ENABLED;
    try {
        delete process.env.AUDIT_TASK_BOARD_TASKS_ENABLED;
        delete process.env.AUDIT_TASK_BOARD_CATALOGS_ENABLED;
        assert.equal(isTaskBoardTaskAuditEnabled(), false);
        process.env.AUDIT_TASK_BOARD_TASKS_ENABLED = "true";
        assert.throws(() => isTaskBoardTaskAuditEnabled(), /requiere AUDIT_TASK_BOARD_CATALOGS_ENABLED/);
        process.env.AUDIT_TASK_BOARD_CATALOGS_ENABLED = "true";
        assert.equal(isTaskBoardTaskAuditEnabled(), true);
    } finally {
        if (task === undefined) delete process.env.AUDIT_TASK_BOARD_TASKS_ENABLED;
        else process.env.AUDIT_TASK_BOARD_TASKS_ENABLED = task;
        if (catalog === undefined) delete process.env.AUDIT_TASK_BOARD_CATALOGS_ENABLED;
        else process.env.AUDIT_TASK_BOARD_CATALOGS_ENABLED = catalog;
    }
});

test("board catalog mutations commit sanitized events and publish them", async () => {
    const h = harness({ unrelated: { kept: true } });
    const column = await h.board.createColumn({ name: "private column" }, actor);
    assert.equal(column.position, 4);
    assert.equal((await h.board.updateColumn(column.id, { name: "other private value" }, actor)).name, "other private value");
    const ids = Object.keys(h.root.taskBoard.columns).reverse();
    assert.deepEqual((await h.board.reorderColumns(ids, actor)).map((item) => item.id), ids);
    const label = await h.board.createLabel({ name: "private label", color: "#123456" }, actor);
    await h.board.updateLabel(label.id, { color: "#abcdef" }, actor);
    h.root.taskBoard.tasks = { task: { labelIds: [label.id, "keep"] } };
    assert.equal(await h.board.deleteLabel(label.id, actor), true);
    assert.deepEqual(h.root.taskBoard.tasks.task.labelIds, ["keep"]);
    assert.equal(await h.board.deleteColumn(column.id, actor), true);
    const events = Object.values(h.root.auditOutbox);
    assert.deepEqual(events.map((event) => event.action), [
        "task_board.column.created", "task_board.column.updated", "task_board.column.reordered",
        "task_board.label.created", "task_board.label.updated", "task_board.label.deleted",
        "task_board.column.deleted"
    ]);
    assert.ok(events.every((event) => event.actorId === actor.id && event.targetId));
    assert.doesNotMatch(JSON.stringify(events), /private|abcdef|123456/i);
    assert.deepEqual(h.root.unrelated, { kept: true });
    const published = [];
    const worker = new AuditOutboxWorker({
        getRealtimeDatabase: () => h.database,
        getFirestoreDatabase: () => ({ collection: () => ({ doc: () => ({ create: async (event) => published.push(event) }) }) })
    });
    await worker.flush();
    assert.equal(published.length, 7);
    assert.equal(Object.keys(h.root.auditOutbox).length, 0);
});

test("conflicts and missing entities do not produce events", async () => {
    const h = harness({ taskBoard: {
        columns: { one: { name: "one", position: 0 } },
        labels: { label: { name: "Existing", color: "#abcdef" } },
        tasks: { task: { columnId: "one" } }
    } });
    await assert.rejects(h.board.deleteColumn("one", actor), { statusCode: 409 });
    await assert.rejects(h.board.createLabel({ name: "existing", color: "#abcdef" }, actor), { statusCode: 409 });
    await assert.rejects(h.board.reorderColumns(["missing"], actor), { statusCode: 400 });
    assert.equal(await h.board.updateColumn("missing", { name: "name" }, actor), null);
    assert.equal(await h.board.deleteLabel("missing", actor), false);
    assert.equal(h.root.auditOutbox, undefined);
});

test("initialization respects an existing false marker and empty reorder is a no-op", async () => {
    const empty = harness({});
    assert.deepEqual(await empty.board.reorderColumns([], actor), []);
    assert.equal(empty.root.auditOutbox, undefined);
    const h = harness({ taskBoard: { _meta: { initialized: false } } });
    const column = await h.board.createColumn({ name: "One" }, actor);
    assert.equal(column.position, 0);
    assert.equal(h.root.taskBoard._meta.initialized, false);
    assert.equal(Object.keys(h.root.taskBoard.columns).length, 1);
    assert.equal(h.root.taskBoard.labels, undefined);
});

test("board initialization retries without overwriting a concurrently created label", async () => {
    const h = harness({});
    h.retry((root) => {
        root.taskBoard = { labels: { custom: { name: "Custom", color: "#abcdef" } } };
    });
    const result = await h.board.getBoard();
    assert.deepEqual(result.labels.map((label) => label.id), ["custom"]);
    assert.equal(result.columns.length, 4);
    assert.equal(h.root.auditOutbox, undefined);
});

test("transaction retries enforce latest references and uniqueness", async () => {
    const h = harness({ taskBoard: { columns: { one: { position: 0 } }, labels: {} } });
    h.retry((root) => { root.taskBoard.tasks = { task: { columnId: "one" } }; });
    await assert.rejects(h.board.deleteColumn("one", actor), { statusCode: 409 });
    assert.ok(h.root.taskBoard.columns.one);
    h.retry((root) => { root.taskBoard.labels.other = { name: "same" }; });
    await assert.rejects(h.board.createLabel({ name: "Same", color: "#abcdef" }, actor), { statusCode: 409 });
    assert.equal(h.root.auditOutbox, undefined);
});

test("transaction errors and missing actors fail closed", async () => {
    const h = harness({ taskBoard: { columns: { one: { name: "original", position: 0 } } } });
    await assert.rejects(h.board.updateColumn("one", { name: "new" }), /Datos de auditoría no válidos/);
    h.fail();
    await assert.rejects(h.board.updateColumn("one", { name: "new" }, actor), /database unavailable/);
    assert.equal(h.root.taskBoard.columns.one.name, "original");
    assert.equal(h.root.auditOutbox, undefined);
});

test("controllers pass authenticated actor to every audited catalog operation", async () => {
    const calls = [];
    const service = Object.fromEntries([
        "createColumn", "updateColumn", "deleteColumn", "reorderColumns",
        "createLabel", "updateLabel", "deleteLabel"
    ].map((name) => [name, async (...args) => { calls.push([name, ...args]); return {}; }]));
    const { taskBoardController } = loadModuleWithMocks(
        path.resolve(__dirname, "../../src/controllers/taskBoardController.js"),
        { "../services/taskBoardService": service }
    );
    const req = { body: { ids: [] }, params: { id: "id" }, authUser: actor };
    const res = { status() { return this; }, json() { return this; }, send() { return this; } };
    for (const name of Object.keys(service)) await taskBoardController[name](req, res, (error) => { throw error; });
    assert.equal(calls.length, 7);
    assert.ok(calls.every((call) => call.at(-1) === actor));
});

test("board tasks and comments are audited atomically without their content", async () => {
    const h = harness({ taskBoard: {
        columns: { one: { position: 0 }, two: { position: 1 } }, labels: { label: { name: "x" } }
    }, authUsers: { member: { isActive: true } } }, true);
    const payload = { title: "secret title", description: "private description", columnId: "one",
        priority: "medium", labelIds: ["label"], dueDate: "", assigneeId: "member" };
    const first = await h.board.createTask(payload, actor);
    const second = await h.board.createTask({ ...payload, title: "second" }, actor);
    const updated = await h.board.updateTask(first.id, { columnId: "two", title: "new secret" }, actor);
    assert.equal(updated.position, 0);
    assert.equal(h.root.taskBoard.tasks[second.id].position, 0);
    assert.equal((await h.board.moveTask(second.id, "two", 0, actor)).position, 0);
    assert.equal(h.root.taskBoard.tasks[first.id].position, 1);
    const comment = await h.board.addComment(first.id, "private comment", actor);
    assert.equal((await h.board.updateComment(first.id, comment.id, "modified secret", actor)).text, "modified secret");
    assert.equal(await h.board.removeComment(first.id, comment.id, actor), true);
    assert.equal(await h.board.deleteTask(first.id, actor), true);
    const events = Object.values(h.root.auditOutbox);
    assert.deepEqual(events.map((event) => event.action), [
        "task_board.task.created", "task_board.task.created", "task_board.task.updated",
        "task_board.task.moved", "task_board.comment.created", "task_board.comment.updated",
        "task_board.comment.deleted", "task_board.task.deleted"
    ]);
    assert.ok(events.every((event) => event.actorId === actor.id));
    assert.ok(events.filter((event) => event.action.startsWith("task_board.comment."))
        .every((event) => event.taskId === first.id && event.targetId === comment.id));
    assert.doesNotMatch(JSON.stringify(events), /secret|private|description/i);
    const published = [];
    const worker = new AuditOutboxWorker({
        getRealtimeDatabase: () => h.database,
        getFirestoreDatabase: () => ({ collection: () => ({ doc: () => ({ create: async (event) => published.push(event) }) }) })
    });
    await worker.flush();
    assert.equal(published.length, 8);
});

test("task and comment retries recheck references and authorization", async () => {
    const h = harness({ taskBoard: {
        columns: { one: { position: 0 } },
        tasks: { task: { columnId: "one", comments: { comment: { authorId: "actor", text: "text" } } } }
    } }, true);
    h.retry((root) => { root.taskBoard.tasks.task.comments.comment.authorId = "other"; });
    await assert.rejects(h.board.updateComment("task", "comment", "new", actor), { statusCode: 403 });
    h.retry((root) => { delete root.taskBoard.columns.one; });
    await assert.rejects(h.board.moveTask("task", "one", 0, actor), { statusCode: 404 });
    assert.equal(h.root.auditOutbox, undefined);
    h.fail();
    await assert.rejects(h.board.removeComment("task", "comment", actor), /database unavailable/);
    assert.equal(h.root.auditOutbox, undefined);
});

test("attachment references and retained files are recorded atomically without deleting storage objects", async () => {
    const h = harness({ taskBoard: { tasks: { task: { attachments: {} } } } }, true);
    const attachment = await h.board.addAttachment("task", { id: "attachment", path: "private/path" }, actor);
    assert.equal(attachment.id, "attachment");
    assert.equal(await h.board.removeAttachment("task", "attachment", actor), true);
    assert.equal(h.root.taskBoard.tasks.task.attachments.attachment, undefined);
    assert.equal(h.root.retainedTaskBoardAttachments.attachment.path, "private/path");
    assert.deepEqual(h.deletedFiles, []);
    assert.doesNotMatch(JSON.stringify(h.root.auditOutbox), /private/);
    assert.deepEqual(Object.values(h.root.auditOutbox).map((event) => event.action), [
        "task_board.attachment.created", "task_board.attachment.deleted"
    ]);
    assert.ok(Object.values(h.root.auditOutbox).every((event) => event.taskId === "task"));
    h.root.taskBoard.tasks.task.attachments = { next: { path: "another/path" } };
    assert.equal(await h.board.deleteTask("task", actor), true);
    assert.equal(h.root.retainedTaskBoardAttachments.next.path, "another/path");
    assert.deepEqual(h.deletedFiles, []);
    const published = [];
    const worker = new AuditOutboxWorker({
        getRealtimeDatabase: () => h.database,
        getFirestoreDatabase: () => ({ collection: () => ({ doc: () => ({ create: async (event) => published.push(event) }) }) })
    });
    await worker.flush();
    assert.equal(published.length, 3);
    assert.equal(Object.keys(h.root.auditOutbox).length, 0);
});

test("legacy board comment events without a task link remain publishable", async () => {
    const eventId = "legacy-event";
    const event = { schemaVersion: 1, eventId, action: "task_board.comment.created", actorId: "actor",
        targetId: "comment", occurredAt: "2026-01-01T00:00:00.000Z" };
    const h = harness({ auditOutbox: { [eventId]: event } });
    const published = [];
    const worker = new AuditOutboxWorker({
        getRealtimeDatabase: () => h.database,
        getFirestoreDatabase: () => ({ collection: () => ({ doc: () => ({ create: async (value) => published.push(value) }) }) })
    });
    await worker.flush();
    assert.deepEqual(published, [event]);
    assert.deepEqual(h.root.auditOutbox, {});
});

test("attachment removal retries use the latest reference and reject missing paths", async () => {
    const h = harness({ taskBoard: {
        tasks: { task: { attachments: { attachment: { path: "old/path" } } } }
    } }, true);
    h.retry((root) => { root.taskBoard.tasks.task.attachments.attachment.path = "new/path"; });
    assert.equal(await h.board.removeAttachment("task", "attachment", actor), true);
    assert.equal(h.root.retainedTaskBoardAttachments.attachment.path, "new/path");
    h.root.taskBoard.tasks.task.attachments = { bad: {} };
    const count = Object.keys(h.root.auditOutbox).length;
    await assert.rejects(h.board.removeAttachment("task", "bad", actor), { statusCode: 409 });
    assert.ok(h.root.taskBoard.tasks.task.attachments.bad);
    assert.equal(Object.keys(h.root.auditOutbox).length, count);
    assert.deepEqual(h.deletedFiles, []);
});

test("invalid attachment identifiers are rejected without emitting an audit event", async () => {
    const h = harness({ taskBoard: { tasks: { task: { attachments: {} } } } }, true);
    await assert.rejects(h.board.removeAttachment("task/other", "attachment", actor), { statusCode: 400 });
    await assert.rejects(h.board.removeAttachment("task", "bad.id", actor), { statusCode: 400 });
    assert.equal(h.root.auditOutbox, undefined);
});

test("failed audited upload confirmation retains the file without emitting an event", async () => {
    const h = harness({ taskBoard: { tasks: { task: {} } } }, true);
    h.fail();
    const originalError = console.error;
    const logged = [];
    console.error = (...args) => { logged.push(args); };
    try {
        await assert.rejects(h.board.addAttachment("task", { id: "attachment", path: "private/path" }, actor),
            /database unavailable/);
    } finally {
        console.error = originalError;
    }
    assert.equal(logged.length, 1);
    assert.deepEqual(h.deletedFiles, []);
    assert.equal(h.root.taskBoard.tasks.task.attachments, undefined);
    assert.equal(h.root.auditOutbox, undefined);
});
