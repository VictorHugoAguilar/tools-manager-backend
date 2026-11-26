const { randomUUID } = require("node:crypto");
const { getDownloadURL, ref, uploadBytes } = require("firebase/storage");
const { getStorageInstance } = require("../config/database");

async function uploadMaterialImage(materialId, file) {
    const storage = getStorageInstance();
    const storagePath = `workshop-storage/materials/${materialId}/${Date.now()}-${randomUUID()}-${file.originalname.replace(/[^a-zA-Z0-9._-]/g, "-")}`;
    const imageRef = ref(storage, storagePath);
    await uploadBytes(imageRef, file.buffer, { contentType: file.mimetype });

    return { imageUrl: await getDownloadURL(imageRef), imagePath: storagePath };
}

module.exports = { uploadMaterialImage };
