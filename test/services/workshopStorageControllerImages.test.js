const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { loadModuleWithMocks } = require("../helpers/loadModuleWithMocks");

function harness(updateEntity) {
    const deletedImages = [];
    const controller = loadModuleWithMocks(path.resolve(__dirname, "../../src/controllers/workshopStorageController.js"), {
        "../services/workshopStorageService": {
            findEntity: async () => ({ imagePath: "shared-old-image" }),
            deleteEntity: async () => true,
            updateEntity
        },
        "../services/workshopStorageImageService": {
            uploadMaterialImage: async () => ({ imagePath: "new-image", imageUrl: "new-url" }),
            deleteMaterialImage: async (value) => deletedImages.push(value)
        }
    });
    const response = {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        json(body) { this.body = body; return this; },
        send() { return this; }
    };
    const request = { params: { id: "material" }, file: {}, authUser: { id: "actor" } };
    return { controller, deletedImages, response, request };
}

test("removing or replacing a material never immediately deletes a potentially shared image", async () => {
    const h = harness(async () => ({ id: "material" }));
    await h.controller.deleteMaterial(h.request, h.response);
    assert.equal(h.response.statusCode, 204);
    await h.controller.uploadMaterialImage(h.request, h.response);
    assert.equal(h.response.body.material.id, "material");
    assert.deepEqual(h.deletedImages, []);
});

test("an ambiguous image update failure preserves the uploaded object", async () => {
    const h = harness(async () => { throw new Error("unknown outcome"); });
    const original = console.error;
    console.error = () => {};
    try {
        await h.controller.uploadMaterialImage(h.request, h.response);
        assert.equal(h.response.statusCode, 500);
        assert.deepEqual(h.deletedImages, []);
    } finally {
        console.error = original;
    }
});
