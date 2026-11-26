require("dotenv").config();

const { getAdminApp, getAdminDatabase } = require("../src/config/firebaseAdmin");
const { inspectRolePermissionMigration } = require("../src/permissions/migration");

async function main() {
    const args = process.argv.slice(2);
    if (args.length > 1 || (args.length === 1 && args[0] !== "--grant-admin-permissions")) {
        throw new Error("Argumento no válido. Solo se admite --grant-admin-permissions.");
    }
    const app = getAdminApp();
    try {
        const database = getAdminDatabase();
        const [roles, users] = await Promise.all([
            database.ref("authRoles").get(),
            database.ref("authUsers").get()
        ]);
        const grantAdminPermissions = args.includes("--grant-admin-permissions");
        const result = inspectRolePermissionMigration(roles.val() || {}, users.val() || {}, { grantAdminPermissions });
        console.log(JSON.stringify({ readOnly: true, snapshotIsAtomic: false, grantAdminPermissions, ...result }, null, 2));
    } finally {
        await app.delete();
    }
}

main().catch((error) => {
    console.error("No se pudo inspeccionar la migración de permisos.", error);
    process.exitCode = 1;
});
