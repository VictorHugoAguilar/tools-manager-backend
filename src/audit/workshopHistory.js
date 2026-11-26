const { FieldPath } = require("firebase-admin/firestore");

const LIMIT = 25;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function parseHistoryQuery(query, allowType = false) {
    const allowed = new Set(["cursor", "environment", ...(allowType ? ["type"] : [])]);
    if (Object.keys(query).some((key) => !allowed.has(key)) ||
        Object.values(query).some((value) => typeof value !== "string") ||
        (query.cursor !== undefined && !UUID.test(query.cursor)) ||
        (query.environment !== undefined && !["all", "current"].includes(query.environment)) ||
        (query.type !== undefined && !["entity", "category"].includes(query.type))) {
        throw Object.assign(new Error("La consulta de historial no es válida."), { statusCode: 400 });
    }
    return { cursor: query.cursor, environment: query.environment || "all", type: query.type || "entity" };
}

function serializeWorkshopEvent(doc, includeDetails) {
    const event = doc.data();
    const result = {
        eventId: doc.id, action: event.action, actorId: event.actorId,
        targetId: event.targetId, occurredAt: event.occurredAt,
        ...(event.categoryId ? { categoryId: event.categoryId } : {}),
        ...(event.auditEnvironment ? { auditEnvironment: event.auditEnvironment } : {})
    };
    if (includeDetails && Object.hasOwn(event, "changesBefore") && Object.hasOwn(event, "changesAfter")) {
        result.changesBefore = JSON.parse(event.changesBefore);
        result.changesAfter = JSON.parse(event.changesAfter);
    }
    return result;
}

async function findHistory(db, query, filters, matchesCursor, includeDetails = true) {
    if (filters.environment === "current") query = query.where("auditEnvironment", "==", filters.currentEnvironment);
    query = query.orderBy("occurredAt", "desc").orderBy(FieldPath.documentId(), "desc");
    if (filters.cursor) {
        const cursor = await db.collection("auditEvents").doc(filters.cursor).get();
        if (!cursor.exists || !matchesCursor(cursor.data()) ||
            (filters.environment === "current" && cursor.data().auditEnvironment !== filters.currentEnvironment)) {
            throw Object.assign(new Error("El cursor de historial no es válido."), { statusCode: 400 });
        }
        query = query.startAfter(cursor);
    }
    const snapshot = await query.limit(LIMIT + 1).get();
    const docs = snapshot.docs.slice(0, LIMIT);
    return {
        events: docs.map((doc) => serializeWorkshopEvent(doc, includeDetails)),
        limit: LIMIT,
        nextCursor: snapshot.docs.length > LIMIT ? docs.at(-1).id : null
    };
}

module.exports = { findHistory, parseHistoryQuery };
