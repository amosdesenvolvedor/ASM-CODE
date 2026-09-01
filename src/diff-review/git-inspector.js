const { spawn } = require("child_process");

const MAX_GIT_CAPTURE_BYTES = 768 * 1024;
const GIT_TIMEOUT_MS = 10 * 1000;
const REQUEST_GIT_SNAPSHOT_KIND =
    "aasm-request-git-snapshot-v1";

const snapshotMetrics = {
    captured: 0,
    hits: 0,
    misses: 0,
    invalidated: 0,
    fallbacks: 0
};

function runReadOnlyGit(args, projectRoot) {
    return new Promise((resolve) => {
        const child = spawn(
            "git",
            ["--literal-pathspecs", ...args],
            {
                cwd: projectRoot,
                shell: false,
                windowsHide: true,
                stdio: ["ignore", "pipe", "pipe"],
                env: { PATH: process.env.PATH }
            }
        );
        const stdout = [];
        const stderr = [];
        let stdoutBytes = 0;
        let stderrBytes = 0;
        let capturedBytes = 0;
        let truncated = false;
        let settled = false;

        function capture(target, chunk, currentBytes) {
            const remaining =
                MAX_GIT_CAPTURE_BYTES - capturedBytes;

            if (remaining <= 0) {
                truncated = true;
                return 0;
            }

            const captured = chunk.subarray(
                0,
                remaining
            );
            target.push(captured);
            capturedBytes += captured.length;

            if (captured.length < chunk.length) {
                truncated = true;
            }

            return captured.length;
        }

        child.stdout.on("data", (chunk) => {
            stdoutBytes += capture(
                stdout,
                chunk,
                stdoutBytes
            );
        });
        child.stderr.on("data", (chunk) => {
            stderrBytes += capture(
                stderr,
                chunk,
                stderrBytes
            );
        });
        const timeout = setTimeout(() => {
            if (!settled) {
                child.kill("SIGKILL");
            }
        }, GIT_TIMEOUT_MS);

        child.on("error", (error) => {
            if (settled) {
                return;
            }

            settled = true;
            clearTimeout(timeout);
            resolve({
                available: false,
                exitCode: null,
                stdout: Buffer.alloc(0),
                stderr: error.message,
                truncated
            });
        });
        child.on("close", (exitCode) => {
            if (settled) {
                return;
            }

            settled = true;
            clearTimeout(timeout);
            resolve({
                available: exitCode === 0,
                exitCode,
                stdout: Buffer.concat(stdout),
                stderr: Buffer.concat(stderr)
                    .toString("utf8"),
                truncated
            });
        });
    });
}

function parsePorcelainV1Z(buffer) {
    const fields = buffer.toString("utf8").split("\0");
    const entries = [];

    for (let index = 0; index < fields.length; index += 1) {
        const field = fields[index];

        if (!field) {
            continue;
        }

        if (field.length < 4 || field[2] !== " ") {
            throw new Error(
                "Entrada inesperada no git status estruturado."
            );
        }

        const indexStatus = field[0];
        const worktreeStatus = field[1];
        const path = field.slice(3);
        const renamed =
            [indexStatus, worktreeStatus].some(
                (status) => status === "R" || status === "C"
            );
        let originalPath = null;

        if (renamed) {
            originalPath = fields[index + 1] || null;
            index += 1;
        }

        entries.push({
            path,
            originalPath,
            indexStatus,
            worktreeStatus,
            rawStatus: `${indexStatus}${worktreeStatus}`
        });
    }

    return entries;
}

async function inspectGitStatus(projectRoot) {
    const result = await runReadOnlyGit(
        [
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=all"
        ],
        projectRoot
    );

    if (!result.available) {
        return {
            available: false,
            entries: [],
            truncated: result.truncated,
            error: result.stderr.trim() ||
                "git status indisponível."
        };
    }

    try {
        return {
            available: true,
            entries: parsePorcelainV1Z(
                result.stdout
            ),
            truncated: result.truncated,
            error: null
        };
    } catch (error) {
        return {
            available: false,
            entries: [],
            truncated: result.truncated,
            error: error.message
        };
    }
}

function createRequestGitSnapshotScope(projectRoot) {
    return {
        projectRoot,
        epoch: 0
    };
}

function invalidateRequestGitSnapshotScope(scope) {
    if (scope && Number.isInteger(scope.epoch)) {
        scope.epoch += 1;
        snapshotMetrics.invalidated += 1;
    }
}

function freezeEntries(entries) {
    return Object.freeze(entries.map((entry) =>
        Object.freeze({ ...entry })
    ));
}

async function captureRequestGitSnapshot(
    projectRoot,
    scope
) {
    const git = await inspectGitStatus(projectRoot);

    if (
        !git.available ||
        !scope ||
        scope.projectRoot !== projectRoot ||
        !Number.isInteger(scope.epoch)
    ) {
        return { snapshot: null, git };
    }

    const snapshot = Object.freeze({
        kind: REQUEST_GIT_SNAPSHOT_KIND,
        projectRoot,
        scope,
        epoch: scope.epoch,
        entries: freezeEntries(git.entries),
        truncated: git.truncated === true,
        capturedAt: new Date().toISOString()
    });
    snapshotMetrics.captured += 1;

    return { snapshot, git };
}

function isUsableRequestGitSnapshot(
    snapshot,
    projectRoot,
    scope
) {
    try {
        return Boolean(
            snapshot &&
            Object.isFrozen(snapshot) &&
            snapshot.kind === REQUEST_GIT_SNAPSHOT_KIND &&
            snapshot.projectRoot === projectRoot &&
            snapshot.scope === scope &&
            scope &&
            scope.projectRoot === projectRoot &&
            Number.isInteger(scope.epoch) &&
            snapshot.epoch === scope.epoch &&
            Array.isArray(snapshot.entries) &&
            Object.isFrozen(snapshot.entries) &&
            snapshot.entries.every((entry) =>
                entry &&
                Object.isFrozen(entry) &&
                typeof entry.path === "string" &&
                typeof entry.indexStatus === "string" &&
                typeof entry.worktreeStatus === "string" &&
                typeof entry.rawStatus === "string"
            )
        );
    } catch {
        return false;
    }
}

async function resolveGitStatus({
    projectRoot,
    snapshot = null,
    scope = null
}) {
    if (isUsableRequestGitSnapshot(
        snapshot,
        projectRoot,
        scope
    )) {
        snapshotMetrics.hits += 1;
        return {
            available: true,
            entries: snapshot.entries,
            truncated: snapshot.truncated,
            error: null,
            snapshotHit: true
        };
    }

    snapshotMetrics.misses += 1;

    if (snapshot !== null || scope !== null) {
        snapshotMetrics.fallbacks += 1;
    }

    return {
        ...await inspectGitStatus(projectRoot),
        snapshotHit: false
    };
}

function getRequestGitSnapshotMetrics() {
    return { ...snapshotMetrics };
}

function resetRequestGitSnapshotMetricsForTests() {
    for (const key of Object.keys(snapshotMetrics)) {
        snapshotMetrics[key] = 0;
    }
}

async function readFileDiff(projectRoot, relativePath) {
    const result = await runReadOnlyGit(
        [
            "diff",
            "HEAD",
            "--no-ext-diff",
            "--unified=0",
            "--",
            relativePath
        ],
        projectRoot
    );

    return {
        available: result.available,
        content: result.stdout.toString("utf8"),
        truncated: result.truncated,
        error: result.available
            ? null
            : result.stderr.trim()
    };
}

module.exports = {
    captureRequestGitSnapshot,
    createRequestGitSnapshotScope,
    getRequestGitSnapshotMetrics,
    inspectGitStatus,
    invalidateRequestGitSnapshotScope,
    parsePorcelainV1Z,
    readFileDiff,
    resetRequestGitSnapshotMetricsForTests,
    resolveGitStatus
};
