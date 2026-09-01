const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { performance } = require("perf_hooks");

const {
    runProjectCommand
} = require("../electron/project-runner");
const {
    getProjectRoot,
    isPathInsideProject
} = require("../electron/project-root");
const {
    discoverValidations
} = require("./testing/test-discovery");
const {
    classifyRequestedCommand
} = require("./testing/test-policy");
const {
    executeValidation
} = require("./testing/test-runner");

const VALID_STATUSES = new Set([
    "passed",
    "failed",
    "timeout",
    "unsafe",
    "unavailable",
    "not_run",
    "error"
]);
const MAX_FINGERPRINT_FILE_BYTES = 1024 * 1024;

function statusEntryPath(entry) {
    const value = entry.slice(3).trim();

    return value.includes(" -> ")
        ? value.split(" -> ").pop()
        : value;
}

function fingerprintStatusEntries(entries) {
    const fingerprints = {};

    for (const entry of entries) {
        const relativePath = statusEntryPath(entry);

        try {
            if (!isPathInsideProject(relativePath)) {
                continue;
            }

            const absolutePath = path.resolve(
                getProjectRoot(),
                relativePath
            );
            const stats = fs.statSync(absolutePath);

            if (!stats.isFile()) {
                fingerprints[entry] = `type:${stats.mode}`;
            } else if (
                stats.size > MAX_FINGERPRINT_FILE_BYTES
            ) {
                fingerprints[entry] =
                    `large:${stats.size}:${stats.mtimeMs}`;
            } else {
                fingerprints[entry] = crypto
                    .createHash("sha256")
                    .update(fs.readFileSync(absolutePath))
                    .digest("hex");
            }
        } catch {
            fingerprints[entry] = "missing-or-unreadable";
        }
    }

    return fingerprints;
}

async function readGitStatus() {
    try {
        const result = await runProjectCommand(
            "git",
            ["status", "--porcelain=v1", "--untracked-files=all"],
            { timeoutMs: 10 * 1000 }
        );

        if (result.exitCode !== 0 || result.timedOut) {
            return {
                available: false,
                entries: [],
                error: result.stderr.trim() ||
                    "git status não foi concluído."
            };
        }

        const entries = result.stdout.trim()
            ? result.stdout.trimEnd().split(/\r?\n/)
            : [];

        return {
            available: true,
            entries,
            fingerprints:
                fingerprintStatusEntries(entries),
            error: null
        };
    } catch (error) {
        return {
            available: false,
            entries: [],
            error: error.message
        };
    }
}

function addedGitEffects(before, after) {
    if (!before.available || !after.available) {
        return [];
    }

    const baseline = new Set(before.entries);

    return after.entries.filter(
        (entry) =>
            !baseline.has(entry) ||
            before.fingerprints[entry] !==
                after.fingerprints[entry]
    );
}

async function runTestAgent({
    changes = [],
    syntaxTimeoutMs,
    suiteTimeoutMs
} = {}) {
    const totalStartedAt = performance.now();
    const discoveryStartedAt = performance.now();
    const discovered = discoverValidations(changes);
    const discoveryMs = performance.now() - discoveryStartedAt;

    if (discovered.length === 0) {
        const gitStartedAt = performance.now();
        const gitBefore = await readGitStatus();
        const gitStatusMs = performance.now() - gitStartedAt;

        return {
            status: "not_run",
            results: [{
                source: "discovery",
                name: "Validações do projeto",
                command: null,
                status: "not_run",
                reason: "Nenhuma validação segura foi encontrada."
            }],
            sideEffects: [],
            gitBefore,
            gitAfter: null,
            performance: {
                discoveryMs,
                gitStatusMs,
                setupMs: 0,
                commandMs: 0,
                outputHandlingMs: 0,
                totalMs: performance.now() - totalStartedAt
            }
        };
    }

    const gitBeforeStartedAt = performance.now();
    const gitBefore = await readGitStatus();
    let gitStatusMs = performance.now() - gitBeforeStartedAt;
    const results = [];

    for (const validation of discovered) {
        results.push(
            await executeValidation(
                validation,
                { syntaxTimeoutMs, suiteTimeoutMs }
            )
        );
    }

    const gitAfterStartedAt = performance.now();
    const gitAfter = await readGitStatus();
    gitStatusMs += performance.now() - gitAfterStartedAt;
    const sideEffects = addedGitEffects(
        gitBefore,
        gitAfter
    );
    const statuses = results.map(
        (result) => result.status
    );
    let status = "passed";

    for (const candidate of [
        "error",
        "timeout",
        "failed",
        "unsafe",
        "unavailable",
        "not_run"
    ]) {
        if (statuses.includes(candidate)) {
            status = candidate;
            break;
        }
    }

    if (sideEffects.length > 0 && status === "passed") {
        status = "failed";
    }

    const commandTimings = results.reduce((totals, result) => {
        if (!result.timings) return totals;
        totals.setupMs += result.timings.setupMs || 0;
        totals.commandMs += result.timings.commandMs || 0;
        totals.outputHandlingMs += result.timings.outputHandlingMs || 0;
        return totals;
    }, {
        setupMs: 0,
        commandMs: 0,
        outputHandlingMs: 0
    });

    return {
        status,
        results,
        sideEffects,
        gitBefore,
        gitAfter,
        performance: {
            discoveryMs,
            gitStatusMs,
            ...commandTimings,
            totalMs: performance.now() - totalStartedAt
        }
    };
}

async function runAuthorizedValidation({
    executable,
    args,
    timeoutMs
} = {}) {
    const policy = classifyRequestedCommand(
        executable,
        args
    );

    if (!policy.safe) {
        return {
            command: `${executable || ""} ${Array.isArray(args) ? args.join(" ") : ""}`.trim(),
            status: "unsafe",
            reason: policy.reason
        };
    }

    return executeValidation(
        {
            source: "requested",
            name: "Validação solicitada",
            executable,
            args,
            safe: true
        },
        {
            syntaxTimeoutMs: timeoutMs,
            suiteTimeoutMs: timeoutMs
        }
    );
}

function isSuccessfulTestReport(report) {
    return (
        report &&
        report.status === "passed" &&
        report.sideEffects.length === 0 &&
        report.results.every((result) =>
            VALID_STATUSES.has(result.status) &&
            result.status === "passed"
        )
    );
}

module.exports = {
    isSuccessfulTestReport,
    runAuthorizedValidation,
    runTestAgent
};
