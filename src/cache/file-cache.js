const path = require("path");
const { performance } = require("perf_hooks");

const MAX_ENTRIES = 128;
const MAX_TOTAL_BYTES = 16 * 1024 * 1024;
const MAX_ENTRY_BYTES = 256 * 1024;
const TTL_MS = 5 * 60 * 1000;

const entries = new Map();
let totalBytes = 0;
const counters = {
    hits: 0,
    misses: 0,
    invalidations: 0,
    evictions: 0,
    cacheLookupDurationMs: 0,
    realReads: 0,
    realReadDurationMs: 0
};

function canonicalRelativePath(relativePath) {
    return path.normalize(relativePath).split(path.sep).join("/");
}

function makeKey(projectRoot, relativePath, startLine, maxLines) {
    return JSON.stringify([
        projectRoot,
        canonicalRelativePath(relativePath),
        startLine,
        maxLines
    ]);
}

function fingerprintFromStats(stats) {
    return [
        stats.dev,
        stats.ino,
        stats.size,
        stats.mtimeMs,
        stats.ctimeMs
    ].join(":");
}

function clone(value) {
    return JSON.parse(JSON.stringify(value));
}

function removeEntry(key, eviction = false) {
    const entry = entries.get(key);

    if (!entry) {
        return false;
    }

    entries.delete(key);
    totalBytes -= entry.bytes;

    if (eviction) {
        counters.evictions += 1;
    }

    return true;
}

function evictToLimits() {
    while (
        entries.size > MAX_ENTRIES ||
        totalBytes > MAX_TOTAL_BYTES
    ) {
        const oldestKey = entries.keys().next().value;
        removeEntry(oldestKey, true);
    }
}

function getFileRange({
    projectRoot,
    relativePath,
    startLine,
    maxLines,
    fingerprint
}) {
    const startedAt = performance.now();
    const key = makeKey(
        projectRoot,
        relativePath,
        startLine,
        maxLines
    );
    const entry = entries.get(key);

    if (
        !entry ||
        entry.fingerprint !== fingerprint ||
        Date.now() - entry.cachedAt > TTL_MS
    ) {
        if (entry) {
            removeEntry(key);
        }

        counters.misses += 1;
        counters.cacheLookupDurationMs +=
            performance.now() - startedAt;
        return null;
    }

    entries.delete(key);
    entries.set(key, entry);
    counters.hits += 1;
    counters.cacheLookupDurationMs +=
        performance.now() - startedAt;
    return clone(entry.value);
}

function recordRealReadDuration(durationMs) {
    if (Number.isFinite(durationMs) && durationMs >= 0) {
        counters.realReads += 1;
        counters.realReadDurationMs += durationMs;
    }
}

function setFileRange({
    projectRoot,
    relativePath,
    startLine,
    maxLines,
    fingerprint,
    value
}) {
    const serialized = JSON.stringify(value);
    const bytes = Buffer.byteLength(serialized, "utf8");

    if (bytes > MAX_ENTRY_BYTES) {
        return false;
    }

    const key = makeKey(
        projectRoot,
        relativePath,
        startLine,
        maxLines
    );
    removeEntry(key);
    entries.set(key, {
        projectRoot,
        relativePath: canonicalRelativePath(relativePath),
        fingerprint,
        value: clone(value),
        bytes,
        cachedAt: Date.now()
    });
    totalBytes += bytes;
    evictToLimits();
    return entries.has(key);
}

function invalidatePath(projectRoot, relativePath) {
    const normalized = canonicalRelativePath(relativePath);
    let removed = 0;

    for (const [key, entry] of entries) {
        if (
            entry.projectRoot === projectRoot &&
            entry.relativePath === normalized
        ) {
            removeEntry(key);
            removed += 1;
        }
    }

    counters.invalidations += 1;
    return removed;
}

function invalidateProject(projectRoot) {
    let removed = 0;

    for (const [key, entry] of entries) {
        if (entry.projectRoot === projectRoot) {
            removeEntry(key);
            removed += 1;
        }
    }

    counters.invalidations += 1;
    return removed;
}

function clearAll() {
    entries.clear();
    totalBytes = 0;
    counters.invalidations += 1;
}

function getFileCacheStats() {
    return {
        ...counters,
        cacheLookupDurationMs: Number(
            counters.cacheLookupDurationMs.toFixed(3)
        ),
        realReadDurationMs: Number(
            counters.realReadDurationMs.toFixed(3)
        ),
        entries: entries.size,
        bytes: totalBytes,
        maxEntries: MAX_ENTRIES,
        maxTotalBytes: MAX_TOTAL_BYTES,
        maxEntryBytes: MAX_ENTRY_BYTES,
        ttlMs: TTL_MS
    };
}

function resetFileCacheForTests() {
    entries.clear();
    totalBytes = 0;
    Object.keys(counters).forEach((key) => {
        counters[key] = 0;
    });
}

module.exports = {
    MAX_ENTRIES,
    MAX_ENTRY_BYTES,
    MAX_TOTAL_BYTES,
    TTL_MS,
    clearAll,
    fingerprintFromStats,
    getFileCacheStats,
    getFileRange,
    invalidatePath,
    invalidateProject,
    recordRealReadDuration,
    resetFileCacheForTests,
    setFileRange
};
