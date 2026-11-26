const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const nodePath = require("node:path");
const { initializeApp } = require("firebase-admin/app");
const { getStorage } = require("firebase-admin/storage");
const { deleteReviewedImage, deleteWithLog, previewImages } = require("../../src/services/workshopImageReconciliation");

const now = Date.parse("2026-04-15T00:00:00Z");
const path = "workshop-storage/materials/material/123-unique.png";
const metadata = { generation: "12345678901234567", timeCreated: "2026-04-01T00:00:00Z" };

function harness({ root = { workshopStorage: {} }, storedMetadata = metadata } = {}) {
    let currentRoot = root;
    let currentMetadata = storedMetadata;
    let failure;
    let deleted = 0;
    let capturedOptions;
    const database = { ref: () => ({ get: async () => ({ val: () => currentRoot }) }) };
    const bucket = {
        async getFiles(options) {
            capturedOptions = options;
            return [[{ name: path, metadata: currentMetadata }], { pageToken: "next" }];
        },
        file(name, options) {
            assert.equal(name, path);
            assert.deepEqual(options, { preconditionOpts: { ifGenerationMatch: metadata.generation } });
            return {
                async getMetadata() {
                    if (failure === "get") throw new Error("storage unavailable");
                    if (!currentMetadata) throw Object.assign(new Error("not found"), { code: 404 });
                    return [currentMetadata];
                },
                async delete() {
                    if (failure === "delete") throw new Error("unknown outcome");
                    if (failure === "replace") throw Object.assign(new Error("generation changed"), { code: 412 });
                    deleted += 1;
                    currentMetadata = null;
                }
            };
        }
    };
    return {
        database, bucket,
        setRoot: (value) => { currentRoot = value; },
        setFailure: (value) => { failure = value; },
        setMetadata: (value) => { currentMetadata = value; },
        deleted: () => deleted,
        options: () => capturedOptions
    };
}

test("preview pages conservatively detects shared paths, encoded URLs and recent objects", async () => {
    const h = harness();
    const first = await previewImages({ ...h, now, pageToken: "previous" });
    assert.equal(first.objects[0].status, "candidate");
    assert.equal(first.snapshotIsAtomicWithStorage, false);
    assert.equal(first.nextPageToken, "next");
    assert.deepEqual(h.options(), {
        prefix: "workshop-storage/materials/", autoPaginate: false, maxResults: 100, pageToken: "previous"
    });
    h.setRoot({ storageBoxes: { box: { imageUrl: `https://example.test/${encodeURIComponent(encodeURIComponent(path))}` } } });
    assert.equal((await previewImages({ ...h, now })).objects[0].status, "referenced");
    h.setRoot({ other: { image: "123-unique.png" } });
    assert.equal((await previewImages({ ...h, now })).objects[0].status, "referenced");
    h.setRoot({ workshopStorage: {} });
    h.setMetadata({ ...metadata, timeCreated: "2026-04-14T00:00:00Z" });
    assert.equal((await previewImages({ ...h, now })).objects[0].status, "too_recent");
    h.setMetadata({ generation: metadata.generation });
    assert.equal((await previewImages({ ...h, now })).objects[0].status, "invalid_metadata");
});

test("deletion rereads RTDB after preview and refuses newly shared references", async () => {
    const h = harness();
    assert.equal((await previewImages({ ...h, now })).objects[0].status, "candidate");
    h.setRoot({ unrelated: { url: `gs://bucket/${path}` } });
    await assert.rejects(deleteReviewedImage({ ...h, path, generation: metadata.generation, now }), /referenced/);
    assert.equal(h.deleted(), 0);
});

test("deletion is generation-conditional and retries of a completed deletion are idempotent", async () => {
    const h = harness();
    const input = { ...h, path, generation: metadata.generation, now };
    h.setFailure("replace");
    await assert.rejects(deleteReviewedImage(input), /generation changed/);
    assert.equal(h.deleted(), 0);
    h.setFailure(null);
    assert.equal((await deleteReviewedImage(input)).status, "deleted");
    assert.equal((await deleteReviewedImage(input)).status, "already_missing");
    assert.equal(h.deleted(), 1);
});

test("reconciliation fails closed for invalid inputs, stale metadata and unavailable services", async () => {
    const h = harness();
    const input = { ...h, path, generation: metadata.generation, now };
    await assert.rejects(deleteReviewedImage({ ...input, path: "tools/material/image" }), /Ruta/);
    await assert.rejects(deleteReviewedImage({ ...input, generation: "invalid" }), /generación/);
    h.setMetadata({ ...metadata, generation: "999" });
    await assert.rejects(deleteReviewedImage(input), /generación cambió/);
    h.setMetadata(metadata);
    h.setRoot(null);
    await assert.rejects(deleteReviewedImage(input), /raíz RTDB/);
    h.setRoot({ data: {} });
    h.setFailure("get");
    await assert.rejects(deleteReviewedImage(input), /storage unavailable/);
    h.setFailure("delete");
    await assert.rejects(deleteReviewedImage(input), /unknown outcome/);
    assert.equal(h.deleted(), 0);
});

test("the actual Storage SDK sends the generation precondition on delete", async () => {
    const app = initializeApp({ projectId: "demo-reconciliation" }, "reconciliation-test");
    const bucket = getStorage(app).bucket("demo-reconciliation");
    const requests = [];
    bucket.request = (options, callback) => {
        requests.push(options);
        callback(null, metadata, {});
    };
    try {
        const { database } = harness();
        await deleteReviewedImage({ database, bucket, path, generation: metadata.generation, now });
        const deletion = requests.find((request) => request.method === "DELETE");
        assert.equal(deletion.qs.ifGenerationMatch, metadata.generation);
    } finally {
        await app.delete();
    }
});

test("the durable log records intent before deletion, supports retries and fails closed if unavailable", async () => {
    const directory = fs.mkdtempSync(nodePath.join(os.tmpdir(), "workshop-reconcile-test-"));
    const logPath = nodePath.join(directory, "events.jsonl");
    const h = harness();
    const input = {
        ...h, path, generation: metadata.generation, now, logPath,
        project: "demo", databaseUrl: "https://demo.invalid", bucketName: "demo"
    };
    try {
        await assert.rejects(deleteWithLog({ ...input, logPath: nodePath.join(directory, "missing", "events") }));
        assert.equal(h.deleted(), 0);
        h.setFailure("delete");
        await assert.rejects(deleteWithLog(input), /unknown outcome/);
        h.setFailure(null);
        const result = await deleteWithLog(input);
        const events = fs.readFileSync(logPath, "utf8").trim().split("\n").map((line) => JSON.parse(line));
        assert.deepEqual(events.map((event) => event.status), ["intent", "error", "intent", "deleted"]);
        assert.equal(events[0].operationId, events[1].operationId);
        assert.equal(events[2].operationId, result.operationId);
        assert.equal(events[2].operationId, events[3].operationId);
        assert.equal(fs.statSync(logPath).mode & 0o077, 0);
    } finally {
        if (fs.existsSync(logPath)) fs.unlinkSync(logPath);
        fs.rmdirSync(directory);
    }
});

test("the CLI refuses deletion without explicit maintenance confirmation", () => {
    const script = nodePath.resolve(__dirname, "../../scripts/reconcile-workshop-images.js");
    const result = spawnSync(process.execPath, [
        script, "--delete", "--project", "demo", "--database", "https://demo.invalid",
        "--bucket", "demo", "--path", path, "--generation", metadata.generation
    ], { encoding: "utf8" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /confirm-quiesced-no-external-references/);
});
