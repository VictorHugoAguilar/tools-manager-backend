const express = require("express");
const { randomUUID } = require("node:crypto");
const { getFirestore, Timestamp } = require("firebase-admin/firestore");
const { getAdminApp } = require("../config/firebaseAdmin");
const { requireAuthenticated, requirePermission, requireModuleWhenEnabled } = require("../middleware/authMiddleware");
const { todoListGetItemAccess } = require("../services/todoListService");

const ACTIONS = {
    board: ["task_board.task.created", "task_board.task.updated", "task_board.task.moved", "task_board.task.deleted"],
    todo: [
        "todo.item.created", "todo.item.duplicated", "todo.item.deleted", "todo.item.updated", "todo.item.moved", "todo.item.completed",
        "todo.item.reopened", "todo.item.archived", "todo.item.unarchived",
        "todo.item.importance.updated", "todo.item.priority.updated", "todo.item.reordered"
    ]
};
const TODO_RELATED_ACTIONS = [
    "todo.child.created", "todo.child.updated", "todo.child.deleted",
    "todo.comment.created", "todo.comment.updated", "todo.comment.deleted",
    "todo.attachment.created", "todo.attachment.deleted",
    "todo.reminder.created", "todo.reminder.updated", "todo.reminder.deleted"
];
const BOARD_RELATED_ACTIONS = [
    "task_board.comment.created", "task_board.comment.updated", "task_board.comment.deleted",
    "task_board.attachment.created", "task_board.attachment.deleted"
];
const LIMIT = 25;

function createTaskTracingRouter({ getDatabase = () => getFirestore(getAdminApp()), getTodoItemAccess = todoListGetItemAccess } = {}) {
    const router = express.Router();
    router.use(requireAuthenticated, requirePermission("tracing:app"));
    router.get("/:module/:taskId/history", (req, res, next) => {
        if (!Object.hasOwn(ACTIONS, req.params.module)) return next();
        return requireModuleWhenEnabled(req.params.module === "board" ? "taskBoard" : "todoList")(req, res, next);
    }, async (req, res, next) => {
        const { module, taskId } = req.params;
        if (!Object.hasOwn(ACTIONS, module) || !taskId || taskId.length > 128 ||
            /[.#$/\[\]\u0000-\u001f\u007f]/.test(taskId) || Object.keys(req.query).length) {
            return res.status(400).json({ message: "La consulta de trazabilidad no es válida." });
        }
        try {
            if (module === "todo") await getTodoItemAccess(taskId, req.authUser.id);
            const db = getDatabase();
            await db.collection("auditEvents").doc(randomUUID()).create({
                schemaVersion: 1, action: "tracing.task-history.accessed",
                actorId: req.authUser.id, targetId: taskId, taskModule: module, occurredAt: Timestamp.now()
            });
            const query = (field, actions) => db.collection("auditEvents")
                .where(field, "==", taskId).where("action", "in", actions)
                .orderBy("occurredAt", "desc").limit(LIMIT).get();
            const snapshots = await Promise.all([
                query("targetId", ACTIONS[module]),
                ...(module === "todo" ? [
                    query("taskId", TODO_RELATED_ACTIONS),
                    query("sourceTaskId", ["todo.item.duplicated"])
                ] : [query("taskId", BOARD_RELATED_ACTIONS)])
            ]);
            const events = snapshots.flatMap((snapshot) => snapshot.docs).map((doc) => {
                const data = doc.data();
                return {
                    eventId: doc.id, action: data.action, actorId: data.actorId,
                    targetId: data.targetId, occurredAt: data.occurredAt
                };
            }).sort((left, right) =>
                String(right.occurredAt).localeCompare(String(left.occurredAt)) ||
                right.eventId.localeCompare(left.eventId)
            ).slice(0, LIMIT);
            res.set("Cache-Control", "no-store");
            return res.json({ events, limit: LIMIT });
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

module.exports = { createTaskTracingRouter, taskTracingRouter: createTaskTracingRouter() };
