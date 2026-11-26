const { getAdminDatabase } = require("../config/firebaseAdmin");

function preferencesRef(uid) {
    return getAdminDatabase().ref("userPreferences").child(uid).child("navigation");
}

async function getNavigationPreferences(uid) {
    const snapshot = await preferencesRef(uid).get();
    return snapshot.val() ?? {};
}

async function setNavigationPreference(uid, id, visible) {
    await preferencesRef(uid).child(id).set(visible);
}

async function resetNavigationPreferences(uid) {
    await preferencesRef(uid).remove();
}

module.exports = { getNavigationPreferences, setNavigationPreference, resetNavigationPreferences };
