const { performance } = require("perf_hooks");

const MAX_RECENT_REQUESTS = 100;
let nextRequestId = 1;
let nextSpanId = 1;
let enabled = true;
let recentRequests = [];
const aggregates = {
    totalRequests: 0,
    totalDurationMs: 0,
    spans: Object.create(null)
};

function round(value) {
    return Number(Math.max(0, value).toFixed(3));
}

function startRequest({ profilingEnabled = enabled } = {}) {
    return {
        id: nextRequestId++,
        timestamp: new Date().toISOString(),
        enabled: Boolean(profilingEnabled),
        startedAt: performance.now(),
        spans: Object.create(null),
        activeSpans: new Map(),
        context: null,
        finished: false
    };
}

function startSpan(trace, name) {
    if (!trace || !trace.enabled) return null;
    if (trace.finished || typeof name !== "string" || !name.trim()) {
        throw new Error("Trace ou nome de span inválido.");
    }

    const token = nextSpanId++;
    trace.activeSpans.set(token, {
        name: name.trim(),
        startedAt: performance.now()
    });
    return token;
}

function addDuration(trace, name, durationMs) {
    if (!trace || !trace.enabled) return;
    if (
        trace.finished ||
        typeof name !== "string" ||
        !Number.isFinite(durationMs) ||
        durationMs < 0
    ) {
        throw new Error("Duração de profiling inválida.");
    }

    trace.spans[name] = round(
        (trace.spans[name] || 0) + durationMs
    );
}

function endSpan(trace, token) {
    if (!trace || !trace.enabled || token === null) return 0;
    const span = trace.activeSpans.get(token);

    if (!span) {
        throw new Error("Span inexistente ou já encerrado.");
    }

    trace.activeSpans.delete(token);
    const durationMs = performance.now() - span.startedAt;
    addDuration(trace, span.name, durationMs);
    return round(durationMs);
}

async function measureAsync(trace, name, operation) {
    const token = startSpan(trace, name);
    try {
        return await operation();
    } finally {
        endSpan(trace, token);
    }
}

function recordContext(trace, metadata) {
    if (!trace || !trace.enabled || !metadata) return;
    trace.context = {
        profile: metadata.profile || "generic",
        budgetChars: Number(metadata.budgetChars) || 0,
        totalChars: Number(metadata.totalChars) || 0,
        estimatedTokens: Number(metadata.estimatedTokens) || 0,
        compileDurationMs: Number(metadata.compileDurationMs) || 0,
        cacheHit: Boolean(metadata.cacheHit),
        truncated: Boolean(metadata.truncated),
        includedCategories: Array.isArray(metadata.includedCategories)
            ? [...metadata.includedCategories]
            : [],
        truncatedCategories: Array.isArray(metadata.truncatedCategories)
            ? [...metadata.truncatedCategories]
            : []
    };
    addDuration(
        trace,
        "context_compile",
        trace.context.compileDurationMs
    );
}

function percent(part, total) {
    if (!(total > 0) || !(part > 0)) return 0;
    return round(Math.min(100, part / total * 100));
}

function finishRequest(trace) {
    if (!trace || trace.finished) {
        throw new Error("Request trace inexistente ou já finalizado.");
    }

    trace.finished = true;
    if (!trace.enabled) return null;

    for (const token of [...trace.activeSpans.keys()]) {
        endSpan({ ...trace, finished: false }, token);
    }
    trace.activeSpans.clear();

    const totalDurationMs = round(performance.now() - trace.startedAt);
    const llmDurationMs = trace.spans.llm_wait || 0;
    const contextCompileDurationMs =
        trace.spans.context_compile || 0;
    const deterministicDurationMs = [
        "routing",
        "deterministic",
        "project_analysis",
        "debug",
        "code_review",
        "implementation_planning"
    ].reduce((total, name) => total + (trace.spans[name] || 0), 0);
    const record = {
        id: trace.id,
        timestamp: trace.timestamp,
        totalDurationMs,
        llmDurationMs,
        contextCompileDurationMs,
        deterministicDurationMs: round(deterministicDurationMs),
        planningDurationMs: trace.spans.implementation_planning || 0,
        applyDurationMs: trace.spans.implementation_apply || 0,
        testDurationMs: trace.spans.tests || 0,
        diffReviewDurationMs: trace.spans.diff_review || 0,
        rollbackDurationMs: trace.spans.rollback || 0,
        llmPercentOfRequest: percent(llmDurationMs, totalDurationMs),
        contextCompilePercent: percent(
            contextCompileDurationMs,
            totalDurationMs
        ),
        testsPercent: percent(
            trace.spans.tests || 0,
            totalDurationMs
        ),
        diffReviewPercent: percent(
            trace.spans.diff_review || 0,
            totalDurationMs
        ),
        spans: { ...trace.spans },
        context: trace.context ? { ...trace.context } : null
    };

    recentRequests.push(record);
    if (recentRequests.length > MAX_RECENT_REQUESTS) {
        recentRequests = recentRequests.slice(-MAX_RECENT_REQUESTS);
    }
    aggregates.totalRequests += 1;
    aggregates.totalDurationMs = round(
        aggregates.totalDurationMs + totalDurationMs
    );
    for (const [name, duration] of Object.entries(record.spans)) {
        const current = aggregates.spans[name] || {
            count: 0,
            totalDurationMs: 0
        };
        current.count += 1;
        current.totalDurationMs = round(
            current.totalDurationMs + duration
        );
        aggregates.spans[name] = current;
    }
    return JSON.parse(JSON.stringify(record));
}

function percentile(values, requestedPercentile) {
    if (!Array.isArray(values) || values.length === 0) return 0;
    if (
        !Number.isFinite(requestedPercentile) ||
        requestedPercentile < 0 ||
        requestedPercentile > 100
    ) {
        throw new Error("Percentil inválido.");
    }
    const sorted = values
        .filter(Number.isFinite)
        .sort((left, right) => left - right);
    if (sorted.length === 0) return 0;
    const index = Math.ceil(requestedPercentile / 100 * sorted.length) - 1;
    return sorted[Math.max(0, index)];
}

function hitRate(hits, misses) {
    const total = hits + misses;
    return total > 0 ? hits / total : 0;
}

function getProfilerSnapshot() {
    const durations = recentRequests.map((item) => item.totalDurationMs);
    return JSON.parse(JSON.stringify({
        enabled,
        aggregates,
        recentRequests,
        requestDuration: {
            p50: percentile(durations, 50),
            p95: percentile(durations, 95)
        }
    }));
}

function getPerformanceSnapshot() {
    const fileCache = require("../cache/file-cache")
        .getFileCacheStats();
    const contextCache = require("../cache/context-cache")
        .getContextCacheStats();
    const llm = require("../llm/llm-call-controller")
        .getLlmCallMetrics();

    return {
        profiler: getProfilerSnapshot(),
        llm,
        fileCache: {
            ...fileCache,
            hitRate: hitRate(fileCache.hits, fileCache.misses)
        },
        contextCache: {
            ...contextCache,
            hitRate: hitRate(
                contextCache.contextHits,
                contextCache.contextMisses
            )
        },
        memory: process.memoryUsage(),
        cpu: process.cpuUsage()
    };
}

function setProfilerEnabled(value) {
    enabled = Boolean(value);
}

function resetProfilerForTests() {
    nextRequestId = 1;
    nextSpanId = 1;
    recentRequests = [];
    aggregates.totalRequests = 0;
    aggregates.totalDurationMs = 0;
    aggregates.spans = Object.create(null);
    enabled = true;
}

module.exports = {
    MAX_RECENT_REQUESTS,
    addDuration,
    endSpan,
    finishRequest,
    getPerformanceSnapshot,
    getProfilerSnapshot,
    hitRate,
    measureAsync,
    percentile,
    recordContext,
    resetProfilerForTests,
    setProfilerEnabled,
    startRequest,
    startSpan
};
