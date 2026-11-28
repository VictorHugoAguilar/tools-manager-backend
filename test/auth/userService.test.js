const test = require("node:test");
const assert = require("node:assert/strict");
const { removesLastActiveAdmin } = require("../../src/services/userService");

const oneAdmin = {
    admin: { roleId: "admin", isActive: true },
    user: { roleId: "user", isActive: true }
};

test("last active administrator cannot be demoted, disabled or deleted", () => {
    assert.equal(removesLastActiveAdmin(oneAdmin, "admin", { roleId: "user" }), true);
    assert.equal(removesLastActiveAdmin(oneAdmin, "admin", { isActive: false }), true);
    assert.equal(removesLastActiveAdmin(oneAdmin, "admin", {}, { delete: true }), true);
});

test("administrator changes are allowed when another active administrator remains", () => {
    const profiles = {
        ...oneAdmin,
        secondAdmin: { roleId: "admin", isActive: true }
    };
    assert.equal(removesLastActiveAdmin(profiles, "admin", { roleId: "user" }), false);
});

test("inactive administrators do not count as active administrators", () => {
    const profiles = {
        admin: { roleId: "admin", isActive: true },
        inactive: { roleId: "admin", isActive: false }
    };
    assert.equal(removesLastActiveAdmin(profiles, "inactive", { isActive: false }), false);
});

const { loadModuleWithMocks } = require("../helpers/loadModuleWithMocks");

function accountsDatabase(profiles, counters) {
    const snapshot = (value) => ({
        val: () => value,
        forEach(callback) { Object.entries(value || {}).some(([key, child]) => callback({ key, val: () => child })); }
    });
    return { ref: () => ({
        async get() { counters.full += 1; await new Promise((resolve) => setImmediate(resolve)); return snapshot(profiles); },
        orderByChild(field) {
            assert.equal(field, "email");
            return { equalTo: (email) => ({ limitToFirst: (limit) => ({ async get() {
                assert.equal(limit, 1);
                counters.indexed += 1;
                return snapshot(Object.fromEntries(Object.entries(profiles).filter(([, profile]) => profile.email === email)));
            } }) }) };
        }
    }) };
}

test("account lookup uses the indexed query and reads the collection only as a legacy fallback", async () => {
    const counters = { indexed: 0, full: 0 };
    const profiles = {
        a: { email: "ana@example.com", passwordHash: "hash", roleId: "user", isActive: true },
        legacy: { email: " Luis@Example.com ", passwordHash: "legacy", roleId: "user", isActive: true }
    };
    const { getAccountByEmail } = loadModuleWithMocks("../../src/services/userService", {
        "../config/firebaseAdmin": { getAdminDatabase: () => accountsDatabase(profiles, counters) }
    });
    const found = await getAccountByEmail("Ana@Example.com ");
    assert.equal(found.id, "a");
    assert.equal(found.passwordHash, "hash");
    assert.deepEqual(counters, { indexed: 1, full: 0 });

    const legacy = await Promise.all([getAccountByEmail("luis@example.com"), getAccountByEmail("luis@example.com")]);
    assert.equal(legacy[0].id, "legacy");
    assert.equal(counters.full, 1);
    assert.equal(await getAccountByEmail("nobody@example.com"), null);

    process.env.AUTH_EMAIL_INDEX_STRICT = "true";
    try {
        const before = counters.full;
        assert.equal(await getAccountByEmail("luis@example.com"), null);
        assert.equal(counters.full, before);
    } finally {
        delete process.env.AUTH_EMAIL_INDEX_STRICT;
    }
});
