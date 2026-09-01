const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const {
    getProjectRoot,
    isPathInsideProject
} = require("../electron/project-root");
const {
    isSensitiveProjectFilePath
} = require("../electron/project-files");
const {
    inspectGitStatus,
    readFileDiff,
    resolveGitStatus
} = require("./diff-review/git-inspector");

const MAX_REVIEW_FILES = 100;
const MAX_FILE_BYTES = 128 * 1024;
const MAX_HASH_FILE_BYTES = 1024 * 1024;
const MAX_TOTAL_BYTES = 512 * 1024;
const MAX_ANALYZED_LINES = 10000;

function emitActivity(onActivity, agent, message, data = null) {
    if (typeof onActivity !== "function") {
        return;
    }

    try {
        onActivity({
            agent,
            message,
            data,
            createdAt: new Date().toISOString()
        });
    } catch {
        // Eventos do painel não podem interromper a revisão.
    }
}

function hashBuffer(buffer) {
    return crypto
        .createHash("sha256")
        .update(buffer)
        .digest("hex");
}

function readFilePrefix(filePath, maxBytes) {
    const descriptor = fs.openSync(filePath, "r");
    const buffer = Buffer.alloc(maxBytes);

    try {
        const bytesRead = fs.readSync(
            descriptor,
            buffer,
            0,
            maxBytes,
            0
        );

        return buffer.subarray(0, bytesRead);
    } finally {
        fs.closeSync(descriptor);
    }
}

function parseBaselinePaths(status) {
    if (typeof status !== "string" || !status.trim()) {
        return new Set();
    }

    return new Set(
        status.split(/\r?\n/)
            .map((line) => line.slice(3).trim())
            .flatMap((value) =>
                value.includes(" -> ")
                    ? value.split(" -> ")
                    : [value]
            )
    );
}

function sideEffectPaths(testReport) {
    const paths = new Set();

    for (const entry of testReport.sideEffects || []) {
        if (typeof entry !== "string") {
            continue;
        }

        const value = entry.length >= 4 && entry[2] === " "
            ? entry.slice(3).trim()
            : entry.trim();

        for (const item of value.includes(" -> ")
            ? value.split(" -> ")
            : [value]) {
            paths.add(item);
        }
    }

    return paths;
}

function actualOperation(entry, existsNow) {
    if (!existsNow || [entry?.indexStatus, entry?.worktreeStatus]
        .includes("D")) {
        return "delete";
    }

    if (entry?.originalPath ||
        [entry?.indexStatus, entry?.worktreeStatus]
            .some((status) => status === "R" || status === "C")) {
        return "rename";
    }

    if (entry?.rawStatus === "??" ||
        [entry?.indexStatus, entry?.worktreeStatus]
            .includes("A")) {
        return "create";
    }

    return entry ? "modify" : null;
}

function makeFinding(code, severity, file, message) {
    return { code, severity, file, message };
}

function inspectAddedContent(content, relativePath) {
    const findings = [];
    const addedLines = content.split(/\r?\n/)
        .filter((line) =>
            line.startsWith("+") &&
            !line.startsWith("+++")
        )
        .map((line) => line.slice(1));
    const addedText = addedLines.join("\n");

    if (/(?:^|\n)(?:<<<<<<< .+|=======|>>>>>>> .+)(?:\n|$)/m.test(addedText)) {
        findings.push(makeFinding(
            "CONFLICT_MARKER",
            "high",
            relativePath,
            "Markers de conflito Git foram adicionados."
        ));
    }

    const secretPatterns = [
        /-----BEGIN (?:RSA |OPENSSH |EC )?PRIVATE KEY-----/i,
        /\b(?:password|passwd|token|api[_-]?key|secret)\s*[:=]\s*["'][^"'\n]{4,}["']/i,
        /\bghp_[A-Za-z0-9]{20,}\b/,
        /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
        /\bAKIA[0-9A-Z]{16}\b/
    ];

    if (secretPatterns.some((pattern) => pattern.test(addedText))) {
        findings.push(makeFinding(
            "SECRET_ADDED",
            "critical",
            relativePath,
            "Possível credencial adicionada (valor mascarado)."
        ));
    }

    return {
        findings,
        additions: addedLines.length,
        deletions: content.split(/\r?\n/).filter((line) =>
            line.startsWith("-") &&
            !line.startsWith("---")
        ).length,
        analyzedLines: addedLines.length
    };
}

function testReviewStatus(testReport) {
    if (!testReport || typeof testReport.status !== "string") {
        return "error";
    }

    if (testReport.status === "passed") {
        return "passed";
    }

    if (["unavailable", "not_run"].includes(testReport.status)) {
        return "incomplete";
    }

    return testReport.status;
}

async function reviewImplementation({
    plan,
    testReport,
    onActivity = null,
    gitSnapshotProvider = null
} = {}) {
    const startedAt = Date.now();
    const projectRoot = getProjectRoot();

    emitActivity(
        onActivity,
        "DiffReviewAgent",
        "Iniciando revisão da implementação."
    );

    if (!projectRoot || !plan || plan.projectRoot !== projectRoot) {
        return {
            status: "error",
            scopeCompliance: "error",
            testStatus: testReviewStatus(testReport),
            summary: null,
            files: [],
            findings: [makeFinding(
                "REVIEW_CONTEXT_INVALID",
                "critical",
                null,
                "Plano ou projeto da revisão é inválido."
            )],
            incomplete: true,
            durationMs: Date.now() - startedAt
        };
    }

    const operations = Array.isArray(plan.fileOperations)
        ? plan.fileOperations
        : (plan.files || []).map((file) => ({
            path: file,
            operation: "modify"
        }));
    const snapshots = new Map(
        (plan.snapshots || []).map((snapshot) => [
            snapshot.relativePath,
            snapshot
        ])
    );
    const expected = new Map(
        operations.map((operation) => [
            operation.path,
            operation.operation
        ])
    );

    emitActivity(
        onActivity,
        "DiffScopeAgent",
        "Comparando plano aprovado com alterações reais."
    );

    let providedSnapshot = null;

    if (typeof gitSnapshotProvider === "function") {
        try {
            providedSnapshot =
                await gitSnapshotProvider();
        } catch {
            providedSnapshot = null;
        }
    }

    const git = providedSnapshot
        ? await resolveGitStatus({
            projectRoot,
            snapshot: providedSnapshot.snapshot,
            scope: providedSnapshot.scope
        })
        : await inspectGitStatus(projectRoot);

    if (!git.available) {
        return {
            status: "error",
            scopeCompliance: "error",
            testStatus: testReviewStatus(testReport),
            summary: null,
            files: [],
            findings: [makeFinding(
                "GIT_REVIEW_UNAVAILABLE",
                "critical",
                null,
                `Revisão Git indisponível: ${git.error}`
            )],
            incomplete: true,
            durationMs: Date.now() - startedAt
        };
    }

    const baselinePaths = parseBaselinePaths(
        plan.gitBaseline && plan.gitBaseline.status
    );
    const relevantEntries = git.entries.filter((entry) =>
        expected.has(entry.path) ||
        (entry.originalPath && expected.has(entry.originalPath)) ||
        !baselinePaths.has(entry.path)
    );
    const entryByPath = new Map();

    for (const entry of relevantEntries) {
        entryByPath.set(entry.path, entry);

        if (entry.originalPath) {
            entryByPath.set(entry.originalPath, entry);
        }
    }

    emitActivity(
        onActivity,
        "DiffInspectorAgent",
        `Analisando ${relevantEntries.length} arquivo(s) alterado(s).`
    );

    const findings = [];
    const files = [];
    const sideEffects = sideEffectPaths(testReport || {});
    let additions = 0;
    let deletions = 0;
    let analyzedBytes = 0;
    let analyzedLines = 0;
    let incomplete = git.truncated ||
        relevantEntries.length > MAX_REVIEW_FILES;
    const pathsToReview = new Set([
        ...expected.keys(),
        ...relevantEntries.map((entry) => entry.path)
    ]);

    for (const relativePath of [...pathsToReview]
        .slice(0, MAX_REVIEW_FILES)) {
        const expectedOperation = expected.get(relativePath) || null;
        const snapshot = snapshots.get(relativePath) || null;
        const entry = entryByPath.get(relativePath) || null;
        let existsNow = false;
        let currentHash = null;
        let currentSize = null;
        let binary = false;
        let absolutePath = null;

        try {
            if (isPathInsideProject(relativePath)) {
                absolutePath = path.resolve(projectRoot, relativePath);
                const stats = fs.statSync(absolutePath);
                existsNow = stats.isFile();
                currentSize = stats.size;

                if (existsNow && stats.size <= MAX_HASH_FILE_BYTES) {
                    const buffer = fs.readFileSync(absolutePath);
                    binary = buffer.includes(0);
                    currentHash = hashBuffer(buffer);
                } else if (existsNow) {
                    incomplete = true;
                }
            }
        } catch {
            existsNow = false;
        }

        let actual = actualOperation(entry, existsNow);
        let classification = "UNKNOWN";

        if (actual === "rename") {
            classification = "RENAME_UNAUTHORIZED";
            findings.push(makeFinding(
                classification,
                "critical",
                relativePath,
                "Rename ou move não estava autorizado."
            ));
        } else if (actual === "delete") {
            classification = "UNEXPECTED_DELETE";
            findings.push(makeFinding(
                classification,
                "critical",
                relativePath,
                "Remoção de arquivo não estava autorizada."
            ));
        } else if (expectedOperation === "create") {
            if (!existsNow) {
                classification = "MISSING_EXPECTED_CHANGE";
                findings.push(makeFinding(
                    classification,
                    "high",
                    relativePath,
                    "Arquivo planejado para criação não existe."
                ));
            } else if (!snapshot || snapshot.exists !== false || actual === "modify") {
                classification = "OPERATION_MISMATCH";
                findings.push(makeFinding(
                    classification,
                    "high",
                    relativePath,
                    "CREATE não corresponde ao snapshot ou estado Git observado."
                ));
            } else {
                actual = "create";
                classification = "EXPECTED_CREATE";
            }
        } else if (expectedOperation === "modify") {
            if (!snapshot || snapshot.exists !== true) {
                classification = "OPERATION_MISMATCH";
                findings.push(makeFinding(
                    classification,
                    "high",
                    relativePath,
                    "MODIFY não corresponde ao snapshot anterior."
                ));
            } else if (!existsNow) {
                classification = "UNEXPECTED_DELETE";
                findings.push(makeFinding(
                    classification,
                    "critical",
                    relativePath,
                    "Arquivo planejado para modificação foi removido."
                ));
            } else if (currentHash && currentHash === snapshot.hash) {
                classification = expected.size > 1
                    ? "MISSING_EXPECTED_CHANGE"
                    : "NO_EFFECT";
                findings.push(makeFinding(
                    classification,
                    "warning",
                    relativePath,
                    "Conteúdo final é idêntico ao snapshot aprovado."
                ));
            } else if (actual === "create") {
                classification = "OPERATION_MISMATCH";
                findings.push(makeFinding(
                    classification,
                    "high",
                    relativePath,
                    "MODIFY apareceu como criação no Git."
                ));
            } else if (!entry && !currentHash) {
                classification = "MISSING_EXPECTED_CHANGE";
                findings.push(makeFinding(
                    classification,
                    "high",
                    relativePath,
                    "Não foi possível confirmar a alteração esperada."
                ));
            } else {
                actual = "modify";
                classification = "EXPECTED_MODIFY";
            }
        } else if (actual === "create") {
            classification = "UNEXPECTED_CREATE";
            findings.push(makeFinding(
                sideEffects.has(relativePath)
                    ? "TEST_SIDE_EFFECT"
                    : classification,
                "high",
                relativePath,
                "Arquivo criado fora do plano aprovado."
            ));
        } else if (actual === "modify") {
            classification = "UNEXPECTED_MODIFY";
            findings.push(makeFinding(
                sideEffects.has(relativePath)
                    ? "TEST_SIDE_EFFECT"
                    : classification,
                "high",
                relativePath,
                "Arquivo modificado fora do plano aprovado."
            ));
        }

        if (isSensitiveProjectFilePath(relativePath)) {
            findings.push(makeFinding(
                "SENSITIVE_FILE_CHANGE",
                "critical",
                relativePath,
                "Arquivo sensível apareceu nas alterações."
            ));
        }

        if (binary) {
            findings.push(makeFinding(
                "UNEXPECTED_BINARY_CONTENT",
                "high",
                relativePath,
                "Conteúdo binário não pôde ser revisado como texto."
            ));
        }

        if (existsNow && !binary && analyzedBytes < MAX_TOTAL_BYTES) {
            let reviewContent = "";

            if (actual === "create") {
                const allowedBytes = Math.min(
                    currentSize,
                    MAX_FILE_BYTES,
                    MAX_TOTAL_BYTES - analyzedBytes
                );
                reviewContent = readFilePrefix(
                    absolutePath,
                    allowedBytes
                ).toString("utf8")
                    .split(/\r?\n/)
                    .map((line) => `+${line}`)
                    .join("\n");

                if (currentSize > allowedBytes) {
                    incomplete = true;
                }
            } else if (entry) {
                const diff = await readFileDiff(
                    projectRoot,
                    relativePath
                );
                reviewContent = diff.content.slice(
                    0,
                    MAX_FILE_BYTES
                );
                incomplete = incomplete ||
                    !diff.available ||
                    diff.truncated ||
                    Buffer.byteLength(
                        diff.content,
                        "utf8"
                    ) > MAX_FILE_BYTES;
            }

            const reviewBytes = Buffer.byteLength(
                reviewContent,
                "utf8"
            );
            analyzedBytes += reviewBytes;
            const contentReview = inspectAddedContent(
                reviewContent,
                relativePath
            );
            additions += contentReview.additions;
            deletions += contentReview.deletions;
            analyzedLines += contentReview.analyzedLines;
            findings.push(...contentReview.findings);

            if (
                analyzedBytes > MAX_TOTAL_BYTES ||
                analyzedLines > MAX_ANALYZED_LINES
            ) {
                incomplete = true;
            }
        }

        files.push({
            path: relativePath,
            expectedOperation,
            actualOperation: actual,
            classification,
            existsBefore: snapshot
                ? snapshot.exists !== false
                : null,
            existsAfter: existsNow,
            beforeHash: snapshot && snapshot.hash || null,
            afterHash: currentHash,
            beforeSize: snapshot
                ? snapshot.size ?? null
                : null,
            afterSize: currentSize
        });

        if (existsNow && currentSize === 0) {
            findings.push(makeFinding(
                "EMPTY_FILE",
                "warning",
                relativePath,
                "Arquivo alterado terminou vazio."
            ));
        }
    }

    if (incomplete) {
        findings.push(makeFinding(
            "REVIEW_INCOMPLETE",
            "warning",
            null,
            "Limites de análise foram atingidos ou parte do diff ficou indisponível."
        ));
    }

    const testStatus = testReviewStatus(testReport);

    if (testStatus !== "passed") {
        findings.push(makeFinding(
            "TEST_NOT_PASSED",
            ["failed", "timeout", "error"].includes(testStatus)
                ? "high"
                : "warning",
            null,
            `TestAgent terminou com status ${testStatus}.`
        ));
    }

    const scopeFailure = findings.some((finding) =>
        ["high", "critical"].includes(finding.severity) &&
        finding.code !== "TEST_NOT_PASSED"
    );
    const scopeCompliance = scopeFailure
        ? "failed"
        : incomplete || files.some((file) =>
            ["NO_EFFECT", "MISSING_EXPECTED_CHANGE"].includes(
                file.classification
            )
        )
            ? "incomplete"
            : "passed";
    let status;

    if (scopeCompliance === "failed") {
        status = "failed";
    } else if (
        scopeCompliance !== "passed" ||
        testStatus !== "passed" ||
        findings.length > 0
    ) {
        status = "attention_required";
    } else {
        status = "passed";
    }

    emitActivity(
        onActivity,
        "DiffReviewAgent",
        scopeCompliance === "passed"
            ? "Nenhuma alteração fora do plano encontrada."
            : "A revisão encontrou divergências ou ficou incompleta."
    );
    emitActivity(
        onActivity,
        "ReportAgent",
        "Revisão do diff concluída."
    );

    return {
        status,
        scopeCompliance,
        testStatus,
        summary: {
            expectedFiles: expected.size,
            changedFiles: relevantEntries.length,
            unexpectedFiles: files.filter((file) =>
                file.expectedOperation === null
            ).length,
            missingFiles: files.filter((file) =>
                ["MISSING_EXPECTED_CHANGE", "NO_EFFECT"].includes(
                    file.classification
                )
            ).length,
            additions,
            deletions,
            analyzedBytes,
            analyzedLines
        },
        files,
        findings,
        tests: {
            status: testStatus,
            rawStatus: testReport && testReport.status || "error"
        },
        incomplete,
        durationMs: Date.now() - startedAt
    };
}

module.exports = {
    reviewImplementation
};
