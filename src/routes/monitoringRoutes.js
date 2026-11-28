const express = require("express");
const { randomUUID } = require("node:crypto");
const { getFirestore, Timestamp } = require("firebase-admin/firestore");
const { getAdminApp } = require("../config/firebaseAdmin");
const { requireAuthenticated, requirePermission } = require("../middleware/authMiddleware");
const { cache } = require("../cache/sharedCache");
const { telemetry } = require("../telemetry/telemetry");
const { loadHttpMetrics, loadWebSocketMetrics } = require("../telemetry/metricsQuery");
const { loadHeartbeatSummary } = require("../telemetry/heartbeat");
const { findEvents, parseEventFilters, serializeEvent } = require("../telemetry/eventsQuery");
const { auditWorker } = require("../audit/outboxWorker");
const { activeUserWindowMinutes, countActiveUsers } = require("../telemetry/activeUsers");
const { HISTORY_ACTIONS } = require("../audit/historyActions");
const { auditEnvironment } = require("../audit/workshopDetails");
const { findHistory, parseHistoryQuery } = require("../audit/workshopHistory");

function identityAuditDetails(event) {
    const details = {};
    for (const key of ["roleBefore", "roleAfter"]) {
        if (Object.hasOwn(event, key)) {
            if (typeof event[key] !== "string") throw new Error("Detalle de auditoría de rol no válido.");
            details[key] = event[key];
        }
    }
    for (const key of ["activeBefore", "activeAfter"]) {
        if (Object.hasOwn(event, key)) {
            if (typeof event[key] !== "boolean") throw new Error("Detalle de auditoría de estado no válido.");
            details[key] = event[key];
        }
    }
    for (const key of ["permissionsBefore", "permissionsAfter"]) {
        if (Object.hasOwn(event, key)) {
            if (typeof event[key] !== "string") throw new Error("Detalle de auditoría de permisos no válido.");
            const permissions = JSON.parse(event[key]);
            const valid = event.action === "user.permissions.updated"
                ? permissions && typeof permissions === "object" && !Array.isArray(permissions) &&
                    Object.values(permissions).every((decision) => decision === "allow" || decision === "deny")
                : Array.isArray(permissions) && permissions.every((permission) => typeof permission === "string");
            if (!valid) throw new Error("Detalle de auditoría de permisos no válido.");
            details[key] = permissions;
        }
    }
    return details;
}

function canViewAuditPermissions(details, permissions) {
    return ["permissionsBefore", "permissionsAfter"].every((key) => {
        const values = details[key];
        if (!values) return true;
        const ids = Array.isArray(values) ? values : Object.keys(values);
        return ids.every((id) => permissions.includes(id));
    });
}

function parseMetricsFilters(query) {
    const invalid = () => Object.assign(new Error("Los filtros de métricas no son válidos."), { statusCode: 400 });
    const allowed = ["from", "to", "service", "metric", "interval"];
    if (Object.keys(query).some((key) => !allowed.includes(key)) ||
        Object.values(query).some((value) => typeof value !== "string")) throw invalid();
    let range;
    try {
        range = parseEventFilters({ from: query.from, to: query.to });
    } catch (error) {
        if (error.statusCode !== 400) throw error;
        throw invalid();
    }
    if (range.to - range.from < 60000 ||
        !((query.service === "backend" && query.metric === "http_requests") ||
          (query.service === "backend" && query.metric === "database_operations") ||
          (query.service === "websocket" && query.metric === "websocket_activity")) ||
        !["1m", "1h"].includes(query.interval)) throw invalid();
    return {
        now: range.to,
        durationMs: range.to - range.from,
        resolutionMs: query.interval === "1m" ? 60000 : 3600000,
        service: query.service,
        metric: query.metric
    };
}

function createMonitoringRouter(options = {}) {
    const router = express.Router();
    const manager = options.manager || telemetry;
    const getDatabase = options.getDatabase || (() => getFirestore(getAdminApp()));
    const auditPublisher = options.auditWorker || auditWorker;

    router.use(requireAuthenticated, requirePermission("monitoring:app"));
    const cacheSummary = () => {
        const stats = cache.stats();
        const lookups = stats.hits + stats.misses;
        return { ...stats, hitRatio: lookups ? Math.round((stats.hits / lookups) * 1000) / 1000 : null };
    };
    const processMemory = () => {
        const usage = process.memoryUsage();
        const toMb = (bytes) => Math.round((bytes / 1048576) * 10) / 10;
        return { rssMb: toMb(usage.rss), heapUsedMb: toMb(usage.heapUsed), uptimeSeconds: Math.round(process.uptime()) };
    };
    // Lectura local de la instancia: no consulta Firebase ni escribe auditoría de acceso a datos.
    router.get("/memory", (req, res) => {
        const memory = manager.memory?.snapshot();
        if (!memory) return res.status(503).json({ message: "El diagnóstico de memoria no está disponible." });
        res.set("Cache-Control", "no-store");
        return res.json({ generatedAt: new Date().toISOString(), instanceId: manager.instanceId, memory });
    });
    router.get("/baseline", async (req, res, next) => {
        if (!manager.enabled) return res.status(503).json({ message: "La telemetría no está habilitada." });
        try {
            await getDatabase().collection("auditEvents").doc(randomUUID()).create({
                schemaVersion: 1, action: "monitoring.baseline.accessed",
                actorId: req.authUser.id, occurredAt: Timestamp.now()
            });
            res.set("Cache-Control", "no-store");
            return res.json({ generatedAt: new Date().toISOString(), instanceId: manager.instanceId, ...manager.baseline.snapshot(), cache: cacheSummary(), process: processMemory(), memory: manager.memory?.snapshot() ?? null });
        } catch (error) {
            return next(error);
        }
    });
    router.get("/overview", async (req, res, next) => {
        const periods = { "1h": 3600000, "24h": 86400000, "7d": 604800000 };
        const period = req.query.period === undefined ? "1h" : req.query.period;
        if (typeof period !== "string" || !Object.hasOwn(periods, period) ||
            Object.keys(req.query).some((key) => key !== "period")) {
            return res.status(400).json({ message: "El intervalo de monitorización no es válido." });
        }
        if (!manager.enabled) {
            return res.status(503).json({ message: "La telemetría no está habilitada." });
        }
        try {
            const db = getDatabase();
            const now = new Date();
            await db.collection("auditEvents").doc(randomUUID()).create({
                schemaVersion: 1,
                action: "monitoring.dashboard.accessed",
                actorId: req.authUser.id,
                occurredAt: Timestamp.fromDate(now)
            });
            const snapshot = await db.collection("monitoringEvents")
                .where("environment", "==", manager.environment)
                .where("receivedAt", ">=", Timestamp.fromMillis(now.getTime() - periods[period]))
                .where("receivedAt", "<=", Timestamp.fromDate(now))
                .orderBy("receivedAt", "desc")
                .limit(25)
                .get();
            const events = snapshot.docs.map(serializeEvent);
            const httpMetrics = await loadHttpMetrics(db, {
                now: now.getTime(),
                durationMs: periods[period],
                environment: manager.environment
            });
            const webSocketMetrics = await loadWebSocketMetrics(db, {
                now: now.getTime(),
                durationMs: periods[period],
                environment: manager.environment
            });
            const heartbeats = await loadHeartbeatSummary(db, {
                now: now.getTime(),
                environment: manager.environment
            });
            let activeUsers = null;
            try {
                activeUsers = await countActiveUsers(db, manager.environment, now.getTime(), activeUserWindowMinutes());
            } catch (error) {
                console.error("No se pudo consultar el recuento de usuarios activos.", error);
            }
            let levelCounts = null;
            try {
                const counts = await Promise.all(["DEBUG", "INFO", "WARN", "ERROR"].map(async (level) => {
                    const result = await db.collection("monitoringEvents")
                        .where("environment", "==", manager.environment)
                        .where("level", "==", level)
                        .where("receivedAt", ">=", Timestamp.fromMillis(now.getTime() - periods[period]))
                        .where("receivedAt", "<=", Timestamp.fromDate(now))
                        .count().get();
                    return [level, result.data().count];
                }));
                levelCounts = Object.fromEntries(counts);
            } catch (error) {
                console.error("No se pudo consultar el recuento de eventos por nivel.", error);
            }
            let frontendActivity = null;
            {
                const since = Timestamp.fromMillis(now.getTime() - periods[period]);
                const range = () => db.collection("monitoringEvents")
                    .where("environment", "==", manager.environment)
                    .where("service", "==", "frontend")
                    .where("receivedAt", ">=", since)
                    .where("receivedAt", "<=", Timestamp.fromDate(now));
                const [total, errors, last] = await Promise.allSettled([
                    (async () => range().count().get())(),
                    (async () => range().where("level", "==", "ERROR").count().get())(),
                    (async () => range().orderBy("receivedAt", "desc").limit(1).get())()
                ]);
                for (const [name, result] of [["total", total], ["errores", errors], ["último evento", last]]) {
                    if (result.status === "rejected") {
                        console.error(`No se pudo consultar ${name} de la actividad del frontend.`, result.reason?.message ?? result.reason);
                    }
                }
                if (total.status === "fulfilled") {
                    frontendActivity = {
                        events: total.value.data().count,
                        errors: errors.status === "fulfilled" ? errors.value.data().count : null,
                        lastEventAt: last.status === "fulfilled"
                            ? last.value.docs[0]?.data().receivedAt?.toDate().toISOString() ?? null : null
                    };
                }
            }
            res.set("Cache-Control", "no-store");
            return res.json({
                frontendActivity,
                period,
                generatedAt: now.toISOString(),
                events,
                levelCounts,
                httpMetrics,
                webSocketMetrics,
                heartbeats,
                activeUsers,
                collector: manager.getHealth()
            });
        } catch (error) {
            return next(error);
        }
    });

    async function eventSearch(req, res, next, traceId) {
        try {
            if (traceId !== undefined && Object.hasOwn(req.query, "traceId")) {
                return res.status(400).json({ message: "Los filtros de eventos no son válidos." });
            }
            const filters = parseEventFilters(traceId === undefined ? req.query : { ...req.query, traceId });
            if (!manager.enabled) return res.status(503).json({ message: "La telemetría no está habilitada." });
            const db = getDatabase();
            await db.collection("auditEvents").doc(randomUUID()).create({
                schemaVersion: 1, action: traceId === undefined ? "monitoring.events.accessed" : "monitoring.trace.accessed",
                actorId: req.authUser.id, occurredAt: Timestamp.now()
            });
            const result = await findEvents(db, filters, manager.environment);
            res.set("Cache-Control", "no-store");
            return res.json(result);
        } catch (error) {
            return next(error);
        }
    }

    router.get("/events", (req, res, next) => eventSearch(req, res, next));
    router.get("/traces/:traceId", (req, res, next) => eventSearch(req, res, next, req.params.traceId));

    router.get("/metrics", async (req, res, next) => {
        try {
            const filters = parseMetricsFilters(req.query);
            if (!manager.enabled) return res.status(503).json({ message: "La telemetría no está habilitada." });
            const db = getDatabase();
            await db.collection("auditEvents").doc(randomUUID()).create({
                schemaVersion: 1, action: "monitoring.metrics.accessed",
                actorId: req.authUser.id, occurredAt: Timestamp.now()
            });
            const load = filters.service === "backend" ? loadHttpMetrics : loadWebSocketMetrics;
            const result = await load(db, {
                ...filters,
                environment: manager.environment,
                ...(filters.metric === "database_operations" ? { metricName: "database_operations" } : {})
            });
            res.set("Cache-Control", "no-store");
            return res.json({ service: filters.service, metric: filters.metric, ...result });
        } catch (error) {
            return next(error);
        }
    });

    router.get("/services", async (req, res, next) => {
        if (Object.keys(req.query).length) {
            return res.status(400).json({ message: "Los filtros de servicios no son válidos." });
        }
        if (!manager.enabled) return res.status(503).json({ message: "La telemetría no está habilitada." });
        try {
            const db = getDatabase();
            const now = new Date();
            await db.collection("auditEvents").doc(randomUUID()).create({
                schemaVersion: 1, action: "monitoring.services.accessed",
                actorId: req.authUser.id, occurredAt: Timestamp.fromDate(now)
            });
            const heartbeats = await loadHeartbeatSummary(db, { now: now.getTime(), environment: manager.environment });
            res.set("Cache-Control", "no-store");
            return res.json({
                generatedAt: now.toISOString(),
                freshnessSeconds: heartbeats.freshnessSeconds,
                services: { ...heartbeats.services, frontend: null, storage: null },
                resources: heartbeats.resources
            });
        } catch (error) {
            return next(error);
        }
    });

    router.get("/audit-status", async (req, res, next) => {
        if (Object.keys(req.query).length) {
            return res.status(400).json({ message: "Los filtros de auditoría no son válidos." });
        }
        if (!manager.enabled) return res.status(503).json({ message: "La telemetría no está habilitada." });
        try {
            await getDatabase().collection("auditEvents").doc(randomUUID()).create({
                schemaVersion: 1, action: "monitoring.audit-status.accessed",
                actorId: req.authUser.id, occurredAt: Timestamp.now()
            });

            const pending = await auditPublisher.getPendingSummary();
            res.set("Cache-Control", "no-store");
            return res.json({
                checkedAt: new Date().toISOString(),
                pending,
                publisher: auditPublisher.getHealth()
            });
        } catch (error) {
            return next(error);
        }
    });

    router.get("/storage-history/:scope", async (req, res, next) => {
        const scope = req.params.scope;
        if (!["workshop", "boxes"].includes(scope) || (scope === "boxes" && Object.keys(req.query).length)) {
            return res.status(400).json({ message: "La consulta de historial no es válida." });
        }
        try {
            const filters = scope === "workshop"
                ? { ...parseHistoryQuery(req.query), currentEnvironment: auditEnvironment() } : null;
            const db = getDatabase();
            await db.collection("auditEvents").doc(randomUUID()).create({
                schemaVersion: 1, action: "monitoring.storage-history.accessed",
                actorId: req.authUser.id, occurredAt: Timestamp.now()
            });
            if (scope === "workshop") {
                const query = db.collection("auditEvents").where("auditScope", "==", scope);
                const includeDetails = req.authUser.permissions?.includes("app:access") &&
                    (process.env.MODULE_PERMISSIONS_ENABLED !== "true" ||
                        req.authUser.permissions?.includes("module:workshop-storage"));
                const history = await findHistory(db, query, filters, (event) => event.auditScope === scope, includeDetails);
                res.set("Cache-Control", "no-store");
                return res.json({ ...history, detailsRestricted: !includeDetails });
            }
            const snapshot = await db.collection("auditEvents")
                .where("auditScope", "==", scope).orderBy("occurredAt", "desc").limit(25).get();
            const events = snapshot.docs.map((doc) => {
                const event = doc.data();
                return { eventId: doc.id, action: event.action, actorId: event.actorId,
                    targetId: event.targetId, occurredAt: event.occurredAt,
                    ...(event.boxId ? { boxId: event.boxId } : {}),
                    ...(event.categoryId ? { categoryId: event.categoryId } : {}) };
            });
            res.set("Cache-Control", "no-store");
            return res.json({ events, limit: 25 });
        } catch (error) {
            return next(error);
        }
    });

    router.get("/audit-history/:scope", async (req, res, next) => {
        const { scope } = req.params;
        if (!Object.hasOwn(HISTORY_ACTIONS, scope) || Object.keys(req.query).length) {
            return res.status(400).json({ message: "La consulta de historial no es válida." });
        }
        try {
            const db = getDatabase();
            await db.collection("auditEvents").doc(randomUUID()).create({
                schemaVersion: 1, action: "monitoring.audit-history.accessed",
                actorId: req.authUser.id, scope, occurredAt: Timestamp.now()
            });
            const actions = HISTORY_ACTIONS[scope];
            const canViewIdentityDetails = scope === "identity" &&
                ["users:manage", "roles:manage"].every((permission) => req.authUser.permissions?.includes(permission));
            let detailsRestricted = scope === "identity" && !canViewIdentityDetails;
            const batches = [];
            for (let i = 0; i < actions.length; i += 30) batches.push(actions.slice(i, i + 30));
            const snapshots = await Promise.all(batches.map((batch) => db.collection("auditEvents")
                .where("action", "in", batch).orderBy("occurredAt", "desc").limit(25).get()));
            const events = snapshots.flatMap((snapshot) => snapshot.docs.map((doc) => {
                const event = doc.data();
                const details = canViewIdentityDetails ? identityAuditDetails(event) : undefined;
                const maySeeDetails = details && canViewAuditPermissions(details, req.authUser.permissions);
                if (details && !maySeeDetails) detailsRestricted = true;
                return { eventId: doc.id, action: event.action, actorId: event.actorId,
                    targetId: event.targetId, occurredAt: event.occurredAt,
                    ...(scope === "identity" && event.result === "success" ? { result: event.result } : {}),
                    ...(maySeeDetails ? { details } : {}) };
            })).sort((a, b) => b.occurredAt.localeCompare(a.occurredAt) || b.eventId.localeCompare(a.eventId))
                .slice(0, 25);
            res.set("Cache-Control", "no-store");
            return res.json({ events, limit: 25,
                ...(scope === "identity" ? { detailsRestricted } : {}) });
        } catch (error) {
            return next(error);
        }
    });

    router.use((error, _req, res, next) => {
        const detail = typeof error.details === "string" ? error.details : "";
        const message = typeof error.message === "string" ? error.message : "";
        if ((error.code === 9 || error.code === "FAILED_PRECONDITION") &&
            /(?:requires an index|index.*(?:is not ready|is currently building))/i.test(`${detail} ${message}`)) {
            console.error("La consulta de monitorización necesita un índice de Firestore:", error);
            res.set("Cache-Control", "no-store");
            return res.status(503).json({
                code: "MONITORING_INDEX_UNAVAILABLE",
                message: "Faltan índices de Firestore o aún se están creando. Contacta con el administrador y vuelve a intentarlo cuando estén listos."
            });
        }
        return next(error);
    });

    return router;
}

const monitoringRouter = createMonitoringRouter();
module.exports = { createMonitoringRouter, monitoringRouter };
