const { getAdminDatabase } = require("../config/firebaseAdmin");
const { LEGACY_PERMISSIONS: PERMISSIONS } = require("../permissions/permissionCatalog");
const { calculateEffectivePermissions } = require("../permissions/effectivePermissions");
const {
    isRoleAuditEnabled, transactRolePermissions, isUserAuditEnabled, isSelfUserAuditEnabled,
    isRegistrationAuditEnabled, transactAdminUser
} = require("../audit/businessOutbox");

const DEFAULT_ROLES = {
    admin: {
        name: "Administrador",
        permissions: {
            "app:access": true,
            "users:manage": true,
            "roles:manage": true
        }
    },
    user: {
        name: "Usuario",
        permissions: {
            "app:access": true
        }
    },
    super: {
        name: "Super Usuario",
        permissions: {
            "app:access": true,
            "users:manage": true,
            "roles:manage": true,
            "monitoring:app": true,
            "tracing:app": true
        }
    }
};

function getProfilesRef() {
    return getAdminDatabase().ref("authUsers");
}

function getRolesRef() {
    return getAdminDatabase().ref("authRoles");
}

function getPermissionsRef() {
    return getAdminDatabase().ref("authPermissions");
}

async function initializeAuthData() {
    const [rolesSnapshot, permissionsSnapshot] = await Promise.all([
        getRolesRef().get(),
        getPermissionsRef().get()
    ]);

    const updates = {};
    if (!rolesSnapshot.exists()) updates.authRoles = DEFAULT_ROLES;
    if (!permissionsSnapshot.exists()) {
        updates.authPermissions = Object.fromEntries(
            Object.entries(PERMISSIONS).map(([id, description]) => [id, { description }])
        );
    }

    if (Object.keys(updates).length) {
        await getAdminDatabase().ref().update(updates);
    }

    if (permissionsSnapshot.exists()) {
        await Promise.all(["monitoring:app", "tracing:app"].map((id) =>
            getPermissionsRef().child(id).transaction((current) =>
                current === null ? { description: PERMISSIONS[id] } : undefined
            )
        ));
    }
}

function normalizeProfile(id, value) {
    if (!value) return null;
    return {
        id,
        firstName: value.firstName || "",
        lastName: value.lastName || "",
        email: value.email || "",
        profileImage: value.profileImage || "",
        roleId: value.roleId || "user",
        isActive: value.isActive !== false,
        createdAt: value.createdAt || "",
        updatedAt: value.updatedAt || "",
        sessionVersion: Number(value.sessionVersion) || 0
    };
}

function removesLastActiveAdmin(profiles, uid, changes, options = {}) {
    const current = profiles?.[uid];
    if (!current || current.roleId !== "admin" || current.isActive === false) return false;
    const removesAdmin = (changes.roleId && changes.roleId !== "admin") ||
        changes.isActive === false ||
        options.delete;
    if (!removesAdmin) return false;
    return Object.values(profiles).filter((profile) =>
        profile?.roleId === "admin" && profile.isActive !== false
    ).length <= 1;
}

async function getProfile(uid) {
    const snapshot = await getProfilesRef().child(uid).get();
    return normalizeProfile(uid, snapshot.val());
}

async function getPasswordHash(uid) {
    const snapshot = await getProfilesRef().child(uid).child("passwordHash").get();
    return snapshot.val() || null;
}

function accountFromEntry(uid, profile) {
    return { ...normalizeProfile(uid, profile), passwordHash: profile.passwordHash || null };
}

let fullEmailScan = null;

// Recorrido completo de reserva para perfiles antiguos con el correo sin normalizar.
// Se comparte entre solicitudes simultáneas para que solo haya una copia de los perfiles en memoria.
function scanAccountsByEmail(normalizedEmail) {
    if (!fullEmailScan) {
        fullEmailScan = getProfilesRef().get().then((snapshot) => {
            const entries = Object.entries(snapshot.val() || {});
            return (email) => entries.find(([, profile]) => profile?.email?.trim().toLowerCase() === email);
        }).finally(() => { fullEmailScan = null; });
    }
    return fullEmailScan.then((find) => find(normalizedEmail));
}

// Los correos se guardan normalizados, así que basta una consulta indexada (.indexOn: ["email"]).
// AUTH_EMAIL_INDEX_STRICT=true desactiva el recorrido de reserva una vez migrados los perfiles antiguos.
async function getAccountByEmail(email) {
    const normalizedEmail = email.trim().toLowerCase();
    const snapshot = await getProfilesRef().orderByChild("email").equalTo(normalizedEmail).limitToFirst(1).get();
    let match = null;
    snapshot.forEach((child) => {
        match = [child.key, child.val()];
        return true;
    });
    if (!match && process.env.AUTH_EMAIL_INDEX_STRICT !== "true") match = await scanAccountsByEmail(normalizedEmail);
    return match ? accountFromEntry(match[0], match[1]) : null;
}

async function getProfileWithPermissions(uid) {
    const snapshot = await getProfilesRef().child(uid).get();
    const storedProfile = snapshot.val();
    const profile = normalizeProfile(uid, storedProfile);
    if (!profile) return null;
    const roleSnapshot = await getRolesRef().child(profile.roleId).get();
    const role = roleSnapshot.val();
    if (!role || role.active === false) return null;

    return {
        ...profile,
        roleName: role.name,
        permissions: calculateEffectivePermissions(role.permissions ?? {}, storedProfile.permissionExceptions ?? {})
    };
}

async function createProfile(uid, input, roleId = "user", passwordHash, options = {}) {
    const now = new Date().toISOString();
    const profile = {
        firstName: input.firstName.trim(),
        lastName: input.lastName.trim(),
        email: input.email.trim().toLowerCase(),
        profileImage: "",
        roleId,
        isActive: input.isActive !== false,
        createdAt: now,
        updatedAt: now,
        sessionVersion: 0,
        ...(passwordHash ? { passwordHash } : {})
    };

    if ((options.admin && isUserAuditEnabled()) || (options.registration && isRegistrationAuditEnabled())) {
        const created = await transactAdminUser({
            id: uid, actorId: options.actorId, action: options.registration ? "user.registered" : "user.created",
            change: (current, profiles, root) => {
                if (current) throw Object.assign(new Error("La cuenta ya existe."), { statusCode: 409 });
                if (!root.authRoles?.[roleId]) throw Object.assign(new Error("El rol indicado no existe."), { statusCode: 400 });
                if (Object.values(profiles).some((existing) =>
                    existing?.email?.trim().toLowerCase() === profile.email)) {
                    throw Object.assign(new Error("Ya existe una cuenta con ese correo."), { statusCode: 409 });
                }
                return { value: profile, result: normalizeProfile(uid, profile) };
            }
        });
        if (!created) throw Object.assign(new Error("No se pudo confirmar la creación del usuario."), { statusCode: 503 });
        return created;
    }

    let conflict;
    const result = await getProfilesRef().transaction((profiles) => {
        conflict = undefined;
        profiles = profiles || {};
        if (profiles[uid]) {
            conflict = "La cuenta ya existe.";
            return;
        }
        if (Object.values(profiles).some((existing) =>
            existing?.email?.trim().toLowerCase() === profile.email
        )) {
            conflict = "Ya existe una cuenta con ese correo.";
            return;
        }
        profiles[uid] = profile;
        return profiles;
    });
    if (conflict) {
        throw Object.assign(new Error(conflict), { statusCode: 409 });
    }
    if (!result.committed) {
        throw Object.assign(new Error("No se pudo crear la cuenta."), { statusCode: 409 });
    }
    return normalizeProfile(uid, profile);
}

async function deleteProfileForRollback(uid, options = {}) {
    if (options.registration && isRegistrationAuditEnabled()) {
        return transactAdminUser({
            id: uid, actorId: options.actorId, action: "user.registration.rolled_back",
            change: (current) => current ? { value: null, result: true } : null
        });
    }
    await getProfilesRef().child(uid).remove();
}

function assertSelfSession(uid, current, options) {
    if (options.actorId !== uid || !Number.isSafeInteger(options.sessionVersion) || options.sessionVersion < 0) {
        throw new Error("Contexto de auditoría de usuario no válido.");
    }
    if (current.isActive === false || (Number(current.sessionVersion) || 0) !== options.sessionVersion) {
        throw Object.assign(new Error("La sesión ha cambiado o ha caducado. Inicia sesión de nuevo."), { statusCode: 401 });
    }
}

async function updateProfile(uid, changes, options = {}) {
    if ((options.self && isSelfUserAuditEnabled()) ||
        (options.registration && isRegistrationAuditEnabled())) {
        const keys = Object.keys(changes);
        const isAvatar = keys.length === 1 && keys[0] === "profileImage";
        if (!keys.length || (!isAvatar && keys.some((key) => !["firstName", "lastName"].includes(key)))) {
            throw new Error("Cambios de perfil auditados no válidos.");
        }
        return transactAdminUser({
            id: uid, actorId: options.actorId, action: isAvatar ? "user.avatar.updated" : "user.profile.updated",
            change: (current) => {
                if (!current) return null;
                assertSelfSession(uid, current, options);
                const updated = { ...current, ...changes, updatedAt: new Date().toISOString() };
                return { value: updated, result: normalizeProfile(uid, updated) };
            }
        });
    }
    if (options.admin && isUserAuditEnabled()) {
        return updateProfileGuarded(uid, changes, { ...options, action: "user.avatar.updated" });
    }
    const ref = getProfilesRef().child(uid);
    const current = await ref.get();
    if (!current.exists()) return null;

    await ref.update({
        ...changes,
        updatedAt: new Date().toISOString()
    });

    const updated = await ref.get();
    return updated.exists() ? normalizeProfile(uid, updated.val()) : null;
}

async function updatePasswordHash(uid, passwordHash, expectedSessionVersion, options = {}) {
    if ((options.admin && isUserAuditEnabled()) || (options.self && isSelfUserAuditEnabled())) {
        return transactAdminUser({
            id: uid, actorId: options.actorId, action: options.self ? "user.password.changed" : "user.password.reset",
            change: (current) => {
                if (!current) return null;
                if (options.self) assertSelfSession(uid, current, options);
                if (expectedSessionVersion !== undefined &&
                    (Number(current.sessionVersion) || 0) !== expectedSessionVersion) return null;
                const updated = {
                    ...current, passwordHash, sessionVersion: (Number(current.sessionVersion) || 0) + 1,
                    updatedAt: new Date().toISOString()
                };
                return { value: updated, result: normalizeProfile(uid, updated) };
            }
        });
    }
    const ref = getProfilesRef();
    let stalePasswordReset = false;
    const result = await ref.transaction((profiles) => {
        stalePasswordReset = false;
        if (!profiles || !profiles[uid]) return;
        const current = profiles[uid];
        if (expectedSessionVersion !== undefined &&
            (Number(current.sessionVersion) || 0) !== expectedSessionVersion) {
            stalePasswordReset = true;
            return;
        }
        profiles[uid] = {
            ...current,
            passwordHash,
            sessionVersion: (Number(current.sessionVersion) || 0) + 1,
            updatedAt: new Date().toISOString()
        };
        return profiles;
    });
    if (stalePasswordReset) return null;
    if (!result.committed) return null;
    return normalizeProfile(uid, result.snapshot.child(uid).val());
}

async function updateProfileGuarded(uid, changes, options = {}) {
    if (options.admin && isUserAuditEnabled()) {
        return transactAdminUser({
            id: uid, actorId: options.actorId,
            action: options.delete ? "user.deleted" : options.action ||
                (Object.hasOwn(changes, "roleId") ? "user.role.updated" :
                    Object.hasOwn(changes, "isActive") ? "user.status.updated" : "user.updated"),
            change: (current, profiles, root) => {
                if (!current) return null;
                if (removesLastActiveAdmin(profiles, uid, changes, options)) {
                    throw Object.assign(new Error("No se puede dejar el sistema sin administradores activos."), { statusCode: 409 });
                }
                if (changes.email && Object.entries(profiles).some(([id, profile]) =>
                    id !== uid && profile?.email?.trim().toLowerCase() === changes.email.trim().toLowerCase())) {
                    throw Object.assign(new Error("Ya existe una cuenta con ese correo."), { statusCode: 409 });
                }
                if (changes.roleId && !root.authRoles?.[changes.roleId]) {
                    throw Object.assign(new Error("El rol indicado no existe."), { statusCode: 400 });
                }
                if (options.delete) return { value: null, result: true };
                const updated = {
                    ...current, ...changes,
                    ...(Object.hasOwn(changes, "isActive") && changes.isActive !== (current.isActive !== false)
                        ? { sessionVersion: (Number(current.sessionVersion) || 0) + 1 } : {}),
                    updatedAt: new Date().toISOString()
                };
                const auditDetails = Object.hasOwn(changes, "roleId")
                    ? { roleBefore: current.roleId || "user", roleAfter: changes.roleId }
                    : Object.hasOwn(changes, "isActive")
                        ? { activeBefore: current.isActive !== false, activeAfter: changes.isActive }
                        : undefined;
                return { value: updated, result: normalizeProfile(uid, updated), auditDetails };
            }
        });
    }
    if (!options.delete && !Object.hasOwn(changes, "roleId") && !Object.hasOwn(changes, "isActive")) {
        const existing = await getProfile(uid);
        if (!existing) return null;

        if (changes.email) {
            const account = await getAccountByEmail(changes.email);
            if (account && account.id !== uid) {
                throw Object.assign(new Error("Ya existe una cuenta con ese correo."), { statusCode: 409 });
            }
        }

        return updateProfile(uid, changes);
    }

    if (!options.delete) {
        const snapshot = await getProfilesRef().get();
        const profiles = snapshot.val() || {};
        const current = normalizeProfile(uid, profiles[uid]);
        if (!current) return null;

        if (removesLastActiveAdmin(profiles, uid, changes)) {
            throw Object.assign(new Error("No se puede dejar el sistema sin administradores activos."), {
                statusCode: 409
            });
        }

        if (changes.email && Object.entries(profiles).some(([id, profile]) =>
            id !== uid && profile?.email?.trim().toLowerCase() === changes.email.trim().toLowerCase()
        )) {
            throw Object.assign(new Error("Ya existe una cuenta con ese correo."), { statusCode: 409 });
        }

        const profileChanges = { ...changes };
        if (Object.hasOwn(changes, "isActive") && changes.isActive !== current.isActive) {
            profileChanges.sessionVersion = current.sessionVersion + 1;
        }
        return updateProfile(uid, profileChanges);
    }

    const existing = await getProfile(uid);
    if (!existing) return null;

    const ref = getProfilesRef();
    let guardError;
    const result = await ref.transaction((profiles) => {
        guardError = undefined;
        const current = profiles?.[uid];
        if (!current) return;
        if (removesLastActiveAdmin(profiles, uid, changes, options)) {
            guardError = Object.assign(new Error("No se puede dejar el sistema sin administradores activos."), {
                statusCode: 409
            });
            return;
        }

        if (changes.email && Object.entries(profiles).some(([id, profile]) =>
            id !== uid && profile?.email?.trim().toLowerCase() === changes.email.trim().toLowerCase()
        )) {
            guardError = Object.assign(new Error("Ya existe una cuenta con ese correo."), { statusCode: 409 });
            return;
        }
        if (options.delete) {
            delete profiles[uid];
            return profiles;
        }
        const updated = {
            ...current,
            ...changes,
            ...(Object.hasOwn(changes, "isActive") && changes.isActive !== current.isActive
                ? { sessionVersion: (Number(current.sessionVersion) || 0) + 1 }
                : {}),
            updatedAt: new Date().toISOString()
        };
        if (removesAdminMembership) {
            profiles[uid] = updated;
            return profiles;
        }
        profiles[uid] = updated;
        return profiles;
    });

    if (guardError) throw guardError;
    if (!result.committed) {
        const latest = await getProfile(uid);
        if (!latest) return null;
        if (!options.delete && Object.entries(changes).every(([key, value]) => latest[key] === value)) {
            return latest;
        }
        throw Object.assign(new Error("No se pudo confirmar el cambio del usuario. Inténtalo de nuevo."), {
            statusCode: 503
        });
    }
    if (options.delete) return true;
    return normalizeProfile(uid, result.snapshot.child(uid).val());
}

async function listProfiles(filters = {}) {
    const snapshot = await getProfilesRef().get();
    const values = snapshot.val() || {};
    const roleCounts = Object.create(null);
    for (const profile of Object.values(values)) {
        const roleId = profile?.roleId || "user";
        roleCounts[roleId] = (roleCounts[roleId] || 0) + 1;
    }
    const search = String(filters.search || "").trim().toLowerCase();
    const users = Object.entries(values)
        .map(([id, value]) => normalizeProfile(id, value))
        .filter((user) => {
            if (search && !`${user.firstName} ${user.lastName} ${user.email}`.toLowerCase().includes(search)) return false;
            if (filters.role && user.roleId !== filters.role) return false;
            if (filters.status === "active" && !user.isActive) return false;
            if (filters.status === "inactive" && user.isActive) return false;
            return true;
        });

    const sort = ["firstName", "lastName", "email", "roleId", "isActive", "createdAt"].includes(filters.sort)
        ? filters.sort
        : "createdAt";
    const direction = filters.order === "asc" ? 1 : -1;
    users.sort((left, right) => String(left[sort]).localeCompare(String(right[sort])) * direction);

    const page = Math.max(1, Number.parseInt(filters.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, Number.parseInt(filters.limit, 10) || 10));
    const total = users.length;
    return {
        users: users.slice((page - 1) * limit, page * limit),
        total,
        roleCounts,
        page,
        limit,
        pages: Math.ceil(total / limit)
    };
}

async function listRoles() {
    const snapshot = await getRolesRef().get();
    return Object.entries(snapshot.val() || {}).map(([id, role]) => ({
        id,
        name: role.name,
        description: role.description || "",
        active: role.active !== false,
        permissions: Object.keys(role.permissions || {}).filter((key) => role.permissions[key])
    }));
}

async function getRole(roleId) {
    const snapshot = await getRolesRef().child(roleId).get();
    return snapshot.exists() ? snapshot.val() : null;
}

async function listPermissions() {
    const snapshot = await getPermissionsRef().get();
    return Object.entries(snapshot.val() || {}).map(([id, value]) => ({
        id,
        description: value.description || ""
    }));
}

async function updateRolePermissions(roleId, permissionIds, actorId) {
    if (!Array.isArray(permissionIds) || permissionIds.some((id) => !Object.hasOwn(PERMISSIONS, id))) {
        throw Object.assign(new Error("La lista incluye permisos no válidos."), { statusCode: 400 });
    }

    const selected = Object.fromEntries(permissionIds.map((id) => [id, true]));
    const mergePermissions = (role) => {
        const existing = role.permissions ?? {};
        if (typeof existing !== "object" || Array.isArray(existing)) {
            throw Object.assign(new Error("Los permisos del rol no son válidos."), { statusCode: 409 });
        }
        return {
            ...Object.fromEntries(Object.entries(existing).filter(([id]) => !Object.hasOwn(PERMISSIONS, id))),
            ...selected
        };
    };
    const enabledPermissions = (permissions) => Object.keys(permissions).filter((key) => permissions[key]);
    const checkAdminPermissions = () => {
        if (roleId === "admin" && (
            !permissionIds.includes("app:access") ||
            !permissionIds.includes("users:manage") ||
            !permissionIds.includes("roles:manage")
        )) {
            throw Object.assign(new Error("El rol administrador debe conservar acceso a la aplicación y su gestión."), { statusCode: 409 });
        }
    };
    if (isRoleAuditEnabled()) {
        return transactRolePermissions({
            id: roleId, actorId,
            change: (role) => {
                if (!role) return null;
                checkAdminPermissions();
                const permissions = mergePermissions(role);
                return {
                    value: { ...role, permissions },
                    result: { id: roleId, name: role.name, permissions: enabledPermissions(permissions) },
                    auditDetails: {
                        permissionsBefore: JSON.stringify(enabledPermissions(role.permissions || {}).sort()),
                        permissionsAfter: JSON.stringify(enabledPermissions(permissions).sort())
                    }
                };
            }
        });
    }
    const roleRef = getRolesRef().child(roleId);
    const snapshot = await roleRef.get();
    if (!snapshot.exists()) return null;
    checkAdminPermissions();
    const result = await roleRef.transaction((role) => {
        if (!role) return null;
        return { ...role, permissions: mergePermissions(role) };
    }, undefined, false);
    if (!result.committed) {
        throw Object.assign(new Error("No se pudo confirmar el cambio de permisos."), { statusCode: 503 });
    }
    const role = result.snapshot.val();
    return role ? { id: roleId, name: role.name, permissions: enabledPermissions(role.permissions || {}) } : null;
}

module.exports = {
    createProfile,
    deleteProfileForRollback,
    getProfile,
    getAccountByEmail,
    getProfileWithPermissions,
    getPasswordHash,
    getRole,
    initializeAuthData,
    listPermissions,
    listProfiles,
    listRoles,
    removesLastActiveAdmin,
    updatePasswordHash,
    updateProfile,
    updateProfileGuarded,
    updateRolePermissions
};
