require("dotenv").config();

const { getAdminApp, getAdminDatabase } = require("../src/config/firebaseAdmin");
const { applyRolePermissionMigration } = require("../src/permissions/applyMigration");

async function main() {
    const args = process.argv.slice(2);
    if (!args.includes("--apply") || args.length > 2 || new Set(args).size !== args.length ||
        args.some((arg) => !["--apply", "--grant-admin-permissions"].includes(arg))) {
        throw new Error("Confirma con --apply después de revisar permissions:preview; opcionalmente usa --grant-admin-permissions.");
    }
    const app = getAdminApp();
    try {
        const result = await applyRolePermissionMigration(getAdminDatabase(), {
            grantAdminPermissions: args.includes("--grant-admin-permissions")
        });
        console.log(JSON.stringify(result, null, 2));
    } finally {
        await app.delete();
    }
}

main().catch((error) => {
    console.error("No se pudo completar la migración de permisos; se puede reanudar.", error);
    process.exitCode = 1;
});
