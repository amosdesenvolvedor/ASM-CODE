const crypto = require("crypto");
const { performance } = require("perf_hooks");

const MAX_CONTEXT_ENTRIES = 64;
const MAX_CONTEXT_BYTES = 8 * 1024 * 1024;
const CONTEXT_TTL_MS = 5 * 60 * 1000;

const entries = new Map();
let totalBytes = 0;
const counters = {
    contextHits: 0,
    contextMisses: 0,
    contextInvalidations: 0,
    contextEvictions: 0,
    contextLookupDurationMs: 0
};

function normalizePath(relativePath) {
    return String(relativePath).replace(/\\/g, "/");
}

function stableValue(value) {
    if (Array.isArray(value)) {
        return value.map(stableValue);
    }

    if (value && typeof value === "object") {
        return Object.keys(value).sort().reduce((result, key) => {
            if (typeof value[key] !== "function") {
                result[key] = stableValue(value[key]);
            }
            return result;
        }, {});
    }

    return value;
}

function createContextKey(input) {
    return crypto.createHash("sha256")
        .update(JSON.stringify(stableValue(input)))
        .digest("hex");
}

function clone(value) {
    return JSON.parse(JSON.stringify(value));
}

function removeEntry(key, eviction = false) {
    const entry = entries.get(key);
    if (!entry) return false;
    entries.delete(key);
    totalBytes -= entry.bytes;
    if (eviction) counters.contextEvictions += 1;
    return true;
}

function evictToLimits() {
    while (
        entries.size > MAX_CONTEXT_ENTRIES ||
        totalBytes > MAX_CONTEXT_BYTES
    ) {
        removeEntry(entries.keys().next().value, true);
    }
}

function getCompiledContext(key) {
    const startedAt = performance.now();
    const entry = entries.get(key);

    if (!entry || Date.now() - entry.cachedAt > CONTEXT_TTL_MS) {
        if (entry) removeEntry(key);
        counters.contextMisses += 1;
        counters.contextLookupDurationMs +=
            performance.now() - startedAt;
        return null;
    }

    entries.delete(key);
    entries.set(key, entry);
    counters.contextHits += 1;
    counters.contextLookupDurationMs +=
        performance.now() - startedAt;
    return clone(entry.value);
}

function setCompiledContext(key, value, dependencies = {}) {
    const stored = clone(value);
    const bytes = Buffer.byteLength(JSON.stringify(stored), "utf8");

    if (bytes > MAX_CONTEXT_BYTES) return false;

    removeEntry(key);
    entries.set(key, {
        value: stored,
        bytes,
        cachedAt: Date.now(),
        projectRoot: dependencies.projectRoot || null,
        files: new Set(
            (dependencies.files || []).map(normalizePath)
        )
    });
    totalBytes += bytes;
    evictToLimits();
    return entries.has(key);
}

function invalidateContextForFile(projectRoot, relativePath) {
    let removed = 0;
    for (const [key, entry] of entries) {
        if (
            entry.projectRoot === projectRoot &&
            entry.files.has(normalizePath(relativePath))
        ) {
            removeEntry(key);
            removed += 1;
        }
    }
    counters.contextInvalidations += 1;
    return removed;
}

function invalidateContextProject(projectRoot) {
    let removed = 0;
    for (const [key, entry] of entries) {
        if (entry.projectRoot === projectRoot) {
            removeEntry(key);
            removed += 1;
        }
    }
    counters.contextInvalidations += 1;
    return removed;
}

function clearContextCache() {
    entries.clear();
    totalBytes = 0;
    counters.contextInvalidations += 1;
}

function getContextCacheStats() {
    return {
        ...counters,
        contextLookupDurationMs: Number(
            counters.contextLookupDurationMs.toFixed(3)
        ),
        entries: entries.size,
        bytes: totalBytes,
        maxEntries: MAX_CONTEXT_ENTRIES,
        maxTotalBytes: MAX_CONTEXT_BYTES,
        ttlMs: CONTEXT_TTL_MS
    };
}

function resetContextCacheForTests() {
    entries.clear();
    totalBytes = 0;
    Object.keys(counters).forEach((key) => {
        counters[key] = 0;
    });
}

module.exports = {
    CONTEXT_TTL_MS,
    MAX_CONTEXT_BYTES,
    MAX_CONTEXT_ENTRIES,
    clearContextCache,
    createContextKey,
    getCompiledContext,
    getContextCacheStats,
    invalidateContextForFile,
    invalidateContextProject,
    resetContextCacheForTests,
    setCompiledContext
};
