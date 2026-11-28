const v8 = require("node:v8");

const MB = 1024 * 1024;
const DEFAULTS = Object.freeze({
    intervalMs: 30000,
    historySize: 120,
    warnRatio: 0.7,
    criticalRatio: 0.85,
    alertCooldownMs: 5 * 60 * 1000,
    growthWarnMbPerMinute: 10
});

function readEnvNumber(env, name, fallback, { min, max }) {
    const value = Number(env[name]);
    return Number.isFinite(value) && value >= min && value <= max ? value : fallback;
}

// Diagnóstico de memoria del proceso: solo usa memoria acotada y escribe en consola, nunca en la base de datos.
class MemoryMonitor {
    constructor({ service = "api", intervalMs = DEFAULTS.intervalMs, historySize = DEFAULTS.historySize,
        warnRatio = DEFAULTS.warnRatio, criticalRatio = DEFAULTS.criticalRatio,
        alertCooldownMs = DEFAULTS.alertCooldownMs, growthWarnMbPerMinute = DEFAULTS.growthWarnMbPerMinute,
        memoryUsage = () => process.memoryUsage(), heapStatistics = () => v8.getHeapStatistics(),
        now = () => Date.now(), logger = console } = {}) {
        this.service = service;
        this.intervalMs = intervalMs;
        this.historySize = historySize;
        this.warnRatio = warnRatio;
        this.criticalRatio = criticalRatio;
        this.alertCooldownMs = alertCooldownMs;
        this.growthWarnMbPerMinute = growthWarnMbPerMinute;
        this.memoryUsage = memoryUsage;
        this.heapStatistics = heapStatistics;
        this.now = now;
        this.logger = logger;
        this.history = [];
        this.lastAlert = { level: null, at: -Infinity };
        this.alerts = 0;
        this.timer = null;
    }

    static fromEnv(options = {}, env = process.env) {
        return new MemoryMonitor({
            ...options,
            intervalMs: readEnvNumber(env, "MEMORY_MONITOR_INTERVAL_MS", DEFAULTS.intervalMs, { min: 1000, max: 3600000 }),
            warnRatio: readEnvNumber(env, "MEMORY_WARN_RATIO", DEFAULTS.warnRatio, { min: 0.1, max: 0.99 }),
            criticalRatio: readEnvNumber(env, "MEMORY_CRITICAL_RATIO", DEFAULTS.criticalRatio, { min: 0.1, max: 0.99 })
        });
    }

    start() {
        if (this.timer) return;
        this.sample();
        this.timer = setInterval(() => this.sample(), this.intervalMs);
        this.timer.unref();
    }

    stop() {
        if (this.timer) clearInterval(this.timer);
        this.timer = null;
    }

    sample() {
        const usage = this.memoryUsage();
        const heap = this.heapStatistics();
        const limit = heap.heap_size_limit;
        const sample = {
            at: this.now(),
            rssBytes: usage.rss,
            heapUsedBytes: usage.heapUsed,
            heapTotalBytes: usage.heapTotal,
            heapLimitBytes: limit,
            heapAvailableBytes: Math.max(0, limit - usage.heapUsed),
            externalBytes: usage.external,
            arrayBuffersBytes: usage.arrayBuffers ?? 0,
            heapRatio: limit > 0 ? usage.heapUsed / limit : 0
        };
        this.history.push(sample);
        if (this.history.length > this.historySize) this.history.shift();
        this.evaluate(sample);
        return sample;
    }

    // Crecimiento medio del heap en MB/min entre la primera y la última muestra del histórico.
    growthMbPerMinute() {
        if (this.history.length < 2) return null;
        const first = this.history[0];
        const last = this.history.at(-1);
        const minutes = (last.at - first.at) / 60000;
        if (minutes <= 0) return null;
        return (last.heapUsedBytes - first.heapUsedBytes) / MB / minutes;
    }

    evaluate(sample) {
        const growth = this.growthMbPerMinute();
        let level = null;
        if (sample.heapRatio >= this.criticalRatio) level = "critical";
        else if (sample.heapRatio >= this.warnRatio) level = "warning";
        else if (this.history.length >= 10 && growth !== null && growth >= this.growthWarnMbPerMinute &&
            sample.heapRatio >= this.warnRatio / 2) level = "growth";
        if (!level) {
            this.lastAlert = { level: null, at: this.lastAlert.at };
            return null;
        }
        const escalated = level !== this.lastAlert.level && (level === "critical" || this.lastAlert.level === null);
        if (!escalated && sample.at - this.lastAlert.at < this.alertCooldownMs) return null;
        this.lastAlert = { level, at: sample.at };
        this.alerts += 1;
        const toMb = (bytes) => Math.round((bytes / MB) * 10) / 10;
        const log = level === "critical" ? this.logger.error : this.logger.warn;
        log.call(this.logger, `[memory:${this.service}] ${level}: heap ${toMb(sample.heapUsedBytes)} MB de ` +
            `${toMb(sample.heapLimitBytes)} MB (${Math.round(sample.heapRatio * 100)} %), ` +
            `RSS ${toMb(sample.rssBytes)} MB, crecimiento ${growth === null ? "n/d" : toMb(growth)} MB/min`);
        return level;
    }

    snapshot() {
        const last = this.history.at(-1) ?? null;
        const toMb = (bytes) => Math.round((bytes / MB) * 10) / 10;
        return {
            service: this.service,
            samples: this.history.length,
            alerts: this.alerts,
            thresholds: { warnRatio: this.warnRatio, criticalRatio: this.criticalRatio },
            growthMbPerMinute: this.growthMbPerMinute() === null ? null : Math.round(this.growthMbPerMinute() * 100) / 100,
            current: last && {
                rssMb: toMb(last.rssBytes), heapUsedMb: toMb(last.heapUsedBytes), heapTotalMb: toMb(last.heapTotalBytes),
                heapLimitMb: toMb(last.heapLimitBytes), heapAvailableMb: toMb(last.heapAvailableBytes),
                externalMb: toMb(last.externalBytes), arrayBuffersMb: toMb(last.arrayBuffersBytes),
                heapRatio: Math.round(last.heapRatio * 1000) / 1000
            },
            recentHeapUsedMb: this.history.slice(-12).map((sample) => toMb(sample.heapUsedBytes))
        };
    }
}

module.exports = { MemoryMonitor, DEFAULTS };
