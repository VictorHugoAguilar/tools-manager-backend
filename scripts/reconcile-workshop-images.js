require("dotenv").config();

const { getStorage } = require("firebase-admin/storage");
const { getAdminApp, getAdminDatabase } = require("../src/config/firebaseAdmin");
const { deleteWithLog, previewImages } = require("../src/services/workshopImageReconciliation");

function parseArgs(args) {
    const flags = new Set(["--preview", "--delete", "--confirm-quiesced-no-external-references"]);
    const values = new Set(["--project", "--database", "--bucket", "--path", "--generation", "--page-token", "--log"]);
    const result = {};
    for (let i = 0; i < args.length; i += 1) {
        const arg = args[i];
        if (Object.hasOwn(result, arg)) throw new Error(`Argumento repetido: ${arg}`);
        if (flags.has(arg)) result[arg] = true;
        else if (values.has(arg) && args[i + 1] && !args[i + 1].startsWith("--")) result[arg] = args[++i];
        else throw new Error(`Argumento no válido: ${arg}`);
    }
    if (Boolean(result["--preview"]) === Boolean(result["--delete"])) {
        throw new Error("Indica exactamente una opción: --preview o --delete.");
    }
    if (!result["--project"] || !result["--database"] || !result["--bucket"]) {
        throw new Error("Debes indicar --project, --database y --bucket explícitamente.");
    }
    if (result["--preview"] && (result["--path"] || result["--generation"] || result["--log"] || result["--confirm-quiesced-no-external-references"])) {
        throw new Error("La previsualización no acepta opciones de eliminación.");
    }
    if (result["--delete"] && (!result["--path"] || !result["--generation"] ||
        !result["--log"] || !result["--confirm-quiesced-no-external-references"] || result["--page-token"])) {
        throw new Error("La eliminación requiere --path, --generation, --log y --confirm-quiesced-no-external-references.");
    }
    return result;
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    const configuredBucket = String(process.env.FIREBASE_STORAGE_BUCKET || "").replace(/^gs:\/\//, "");
    if (args["--project"] !== process.env.FIREBASE_PROJECT_ID ||
        args["--database"] !== process.env.FIREBASE_DATABASE_URL || args["--bucket"] !== configuredBucket) {
        throw new Error("El proyecto, la base de datos o el bucket no coinciden con la configuración.");
    }
    const app = getAdminApp();
    try {
        const database = getAdminDatabase();
        const bucket = getStorage(app).bucket(configuredBucket);
        const result = args["--preview"]
            ? await previewImages({ database, bucket, pageToken: args["--page-token"] })
            : await deleteWithLog({
                database, bucket, path: args["--path"], generation: args["--generation"],
                project: args["--project"], databaseUrl: args["--database"],
                bucketName: configuredBucket, logPath: args["--log"]
            });
        console.log(JSON.stringify({ project: args["--project"], database: args["--database"], bucket: configuredBucket, ...result }, null, 2));
    } finally {
        await app.delete();
    }
}

main().catch((error) => {
    console.error("No se pudo conciliar la imagen del taller.", error);
    process.exitCode = 1;
});
