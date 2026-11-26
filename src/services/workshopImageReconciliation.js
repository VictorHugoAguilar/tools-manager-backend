const PREFIX = "workshop-storage/materials/";
const MIN_AGE_MS = 7 * 24 * 60 * 60 * 1000;

function isMaterialImagePath(path) {
    if (typeof path !== "string" || !path.startsWith(PREFIX)) return false;
    const parts = path.slice(PREFIX.length).split("/");
    return parts.length === 2 && parts.every((part) => part && part !== "." && part !== "..");
}

function normalizedStrings(root) {
    const strings = [];
    const pending = [root];
    while (pending.length) {
        const value = pending.pop();
        if (typeof value === "string") {
            let normalized = value;
            for (let i = 0; i < 3; i += 1) {
                normalized = normalized.replace(/%([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
            }
            strings.push(normalized);
        } else if (value && typeof value === "object") {
            for (const [key, child] of Object.entries(value)) {
                pending.push(key, child);
            }
        }
    }
    return strings;
}

function hasReference(strings, path) {
    const filename = path.slice(path.lastIndexOf("/") + 1);
    return strings.some((value) => value.includes(path) || value.includes(filename));
}

function inspectObject(path, metadata, strings, now) {
    if (!isMaterialImagePath(path)) return { path, status: "unsupported_path" };
    const generation = String(metadata?.generation || "");
    const created = Date.parse(metadata?.timeCreated);
    if (!/^[1-9]\d*$/.test(generation) || !Number.isFinite(created) || created > now) {
        return { path, status: "invalid_metadata" };
    }
    const result = { path, generation, timeCreated: metadata.timeCreated };
    if (hasReference(strings, path)) return { ...result, status: "referenced" };
    if (now - created < MIN_AGE_MS) return { ...result, status: "too_recent" };
    return { ...result, status: "candidate" };
}

async function readReferences(database) {
    const root = (await database.ref().get()).val();
    if (!root || typeof root !== "object") {
        throw new Error("No se pudo verificar una raíz RTDB válida; no se puede conciliar.");
    }
    return normalizedStrings(root);
}

async function previewImages({ database, bucket, pageToken, now = Date.now() }) {
    const strings = await readReferences(database);
    const options = { prefix: PREFIX, autoPaginate: false, maxResults: 100 };
    if (pageToken) options.pageToken = pageToken;
    const [files, nextQuery] = await bucket.getFiles(options);
    return {
        snapshotIsAtomicWithStorage: false,
        objects: files.map((file) => inspectObject(file.name, file.metadata, strings, now)),
        nextPageToken: nextQuery?.pageToken || null
    };
}

async function deleteReviewedImage({ database, bucket, path, generation, now = Date.now() }) {
    if (!isMaterialImagePath(path) || !/^[1-9]\d*$/.test(generation)) {
        throw new Error("Ruta o generación de imagen no válida.");
    }
    const file = bucket.file(path, { preconditionOpts: { ifGenerationMatch: generation } });
    let metadata;
    try {
        [metadata] = await file.getMetadata();
    } catch (error) {
        if (error.code === 404) return { path, generation, status: "already_missing" };
        throw error;
    }
    if (String(metadata.generation) !== generation) {
        throw new Error("La generación cambió desde la revisión; vuelve a inspeccionar la imagen.");
    }
    const result = inspectObject(path, metadata, await readReferences(database), now);
    if (result.status !== "candidate") {
        throw new Error(`La imagen no se puede eliminar: ${result.status}.`);
    }
    try {
        await file.delete();
    } catch (error) {
        if (error.code === 404) return { path, generation, status: "already_missing" };
        throw error;
    }
    return { path, generation, status: "deleted" };
}

async function deleteWithLog({ logPath, project, databaseUrl, bucketName, ...input }) {
    const flags = fs.constants.O_APPEND | fs.constants.O_CREAT | fs.constants.O_WRONLY | fs.constants.O_NOFOLLOW;
    const fd = fs.openSync(logPath, flags, 0o600);
    try {
        const stat = fs.fstatSync(fd);
        if (!stat.isFile() || (stat.mode & 0o077) !== 0) {
            throw new Error("El registro debe ser un archivo privado sin permisos para grupo u otros.");
        }
        const event = {
            operationId: randomUUID(), project, database: databaseUrl, bucket: bucketName,
            path: input.path, generation: input.generation
        };
        const append = (data) => {
            fs.writeFileSync(fd, `${JSON.stringify({ ...event, timestamp: new Date().toISOString(), ...data })}\n`);
            fs.fsyncSync(fd);
        };
        append({ status: "intent" });
        let result;
        try {
            result = await deleteReviewedImage(input);
        } catch (error) {
            try {
                append({ status: "error", errorCode: String(error.code || "unknown") });
            } catch (logError) {
                throw new Error("No se pudo registrar el fallo; revisa la intención pendiente y el objeto.", { cause: logError });
            }
            throw error;
        }
        try {
            append({ status: result.status });
        } catch (error) {
            throw new Error("No se pudo registrar el resultado; la eliminación puede haberse completado.", { cause: error });
        }
        return { ...result, operationId: event.operationId };
    } finally {
        fs.closeSync(fd);
    }
}

module.exports = { deleteReviewedImage, deleteWithLog, previewImages };
const fs = require("node:fs");
const { randomUUID } = require("node:crypto");

