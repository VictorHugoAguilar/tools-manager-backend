const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { loadModuleWithMocks } = require("../helpers/loadModuleWithMocks");

function harness({ urlFails = false } = {}) {
    const uploaded = [];
    const deleted = [];
    const service = loadModuleWithMocks(path.resolve(__dirname, "../../src/services/workshopStorageImageService.js"), {
        "../config/database": { getStorageInstance: () => ({}) },
        "firebase/storage": {
            ref: (_storage, value) => ({ path: value }),
            uploadBytes: async (reference) => { uploaded.push(reference.path); },
            getDownloadURL: async () => {
                if (urlFails) throw new Error("URL unavailable");
                return "url";
            },
            deleteObject: async (reference) => {
                deleted.push(reference.path);
            }
        }
    });
    return { service, uploaded, deleted };
}

test("workshop image uploads have distinct paths even for the same file", async () => {
    const { service, uploaded } = harness();
    const file = { originalname: "image.png", mimetype: "image/png", buffer: Buffer.from("data") };
    const first = await service.uploadMaterialImage("material", file);
    const second = await service.uploadMaterialImage("material", file);
    assert.notEqual(first.imagePath, second.imagePath);
    assert.deepEqual(uploaded, [first.imagePath, second.imagePath]);
});

test("an uploaded image is retained for reconciliation when its URL cannot be obtained", async () => {
    const { service, uploaded, deleted } = harness({ urlFails: true });
    await assert.rejects(service.uploadMaterialImage("material", {
        originalname: "image.png", mimetype: "image/png", buffer: Buffer.from("data")
    }), /URL unavailable/);
    assert.equal(uploaded.length, 1);
    assert.deepEqual(deleted, []);
});
