const express = require("express");
const { randomUUID } = require("node:crypto");
const { getFirestore, Timestamp } = require("firebase-admin/firestore");
const { getAdminApp } = require("../config/firebaseAdmin");
const { requireAuthenticated, requirePermission, requireModuleWhenEnabled } = require("../middleware/authMiddleware");
const { auditEnvironment } = require("../audit/workshopDetails");
const { findHistory, parseHistoryQuery } = require("../audit/workshopHistory");

const ACTIONS = ["shelves", "levels", "organizers", "compartments", "materials"]
    .flatMap((collection) => ["created", "updated", "deleted"].map((change) => `workshop.${collection}.${change}`))
    .concat("workshop.materials.image.updated");
const CATEGORY_ACTIONS = ["workshop.category.created", "workshop.category.deleted"];

function createWorkshopTracingRouter({ getDatabase = () => getFirestore(getAdminApp()) } = {}) {
    const router = express.Router();
    router.use(requireAuthenticated, requirePermission("tracing:app"), requireModuleWhenEnabled("workshopStorage"));
    router.get("/:targetId/history", async (req, res, next) => {
        const { targetId } = req.params;
        if (!targetId || targetId.length > 128 || /[.#$/\[\]\u0000-\u001f\u007f]/.test(targetId)) {
            return res.status(400).json({ message: "La consulta de trazabilidad no es válida." });
        }
        try {
            const filters = { ...parseHistoryQuery(req.query, true), currentEnvironment: auditEnvironment() };
            const db = getDatabase();
            await db.collection("auditEvents").doc(randomUUID()).create({
                schemaVersion: 1, action: "tracing.workshop-history.accessed",
                actorId: req.authUser.id, targetId, occurredAt: Timestamp.now()
            });
            const field = filters.type === "category" ? "categoryId" : "targetId";
            const actions = filters.type === "category" ? CATEGORY_ACTIONS : ACTIONS;
            const query = db.collection("auditEvents").where(field, "==", targetId).where("action", "in", actions);
            const includeDetails = req.authUser.permissions?.includes("app:access");
            const history = await findHistory(db, query, filters, (event) =>
                event[field] === targetId && actions.includes(event.action), includeDetails);
            res.set("Cache-Control", "no-store");
            return res.json({ ...history, detailsRestricted: !includeDetails });
        } catch (error) {
            return next(error);
        }
    });
    router.use((error, _req, res, next) => {
        const detail = `${typeof error.details === "string" ? error.details : ""} ${typeof error.message === "string" ? error.message : ""}`;
        if ((error.code === 9 || error.code === "FAILED_PRECONDITION") &&
            /(?:requires an index|index.*(?:is not ready|is currently building))/i.test(detail)) {
            console.error("La consulta de trazabilidad necesita un índice de Firestore:", error);
            return res.status(503).json({ code: "TRACING_INDEX_UNAVAILABLE", message: "Faltan índices de Firestore o aún se están creando." });
        }
        return next(error);
    });
    return router;
}

module.exports = { createWorkshopTracingRouter, workshopTracingRouter: createWorkshopTracingRouter() };
