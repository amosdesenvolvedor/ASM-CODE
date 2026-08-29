const fs = require("fs");
const path = require("path");

const DEFAULT_STAGES_FILE = path.join(
    __dirname,
    "..",
    "memory",
    "stages.json"
);

const MAX_PROJECTS = 50;
const MAX_STAGES = 100;
const MAX_TITLE_CHARS = 200;
const MAX_OBJECTIVE_CHARS = 4096;
const MAX_SUMMARY_CHARS = 4096;
const MAX_REPORT_CHARS = 32000;
const MAX_STORE_CHARS = 5 * 1024 * 1024;
const MAX_ITEM_CHARS = 500;
const MAX_DECISIONS = 30;
const MAX_FILES_CHANGED = 100;
const MAX_TESTS = 50;
const MAX_FINDINGS = 50;
const MAX_PENDING_ITEMS = 30;
const MAX_SUMMARY_ITEMS = 50;

const STAGE_STATUSES = new Set([
    "planned",
    "ready",
    "in_progress",
    "awaiting_approval",
    "completed",
    "failed",
    "cancelled",
    "blocked"
]);

const ALLOWED_TRANSITIONS = Object.freeze({
    planned: new Set(["ready", "cancelled"]),
    ready: new Set(["in_progress", "cancelled"]),
    in_progress: new Set([
        "awaiting_approval",
        "completed",
        "failed",
        "blocked",
        "cancelled"
    ]),
    awaiting_approval: new Set([
        "in_progress",
        "completed",
        "failed",
        "blocked",
        "cancelled"
    ]),
    completed: new Set(),
    failed: new Set(),
    cancelled: new Set(),
    blocked: new Set()
});

function getStagesFile() {
    return process.env.AASM_STAGE_STORE_FILE ||
        DEFAULT_STAGES_FILE;
}

function getBackupFile() {
    return `${getStagesFile()}.bak`;
}

function validateProjectPath(projectPath) {
    if (
        typeof projectPath !== "string" ||
        !projectPath.trim()
    ) {
        throw new TypeError(
            "O caminho do projeto deve ser uma string válida."
        );
    }

    return fs.realpathSync(projectPath);
}

function validateString(value, field, maxChars, required = true) {
    if (typeof value !== "string") {
        throw new TypeError(`${field} deve ser uma string.`);
    }

    const normalized = value.trim();

    if (required && !normalized) {
        throw new Error(`${field} não pode ficar vazio.`);
    }

    if (normalized.length > maxChars) {
        throw new Error(
            `${field} excede o limite de ${maxChars} caracteres.`
        );
    }

    return normalized;
}

function sanitizeSecrets(value) {
    if (typeof value !== "string") {
        return value;
    }

    return value
        .replace(
            /-----BEGIN (?:RSA |OPENSSH |EC )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |OPENSSH |EC )?PRIVATE KEY-----/gi,
            "[PRIVATE_KEY_REDACTED]"
        )
        .replace(
            /\b(password|passwd|token|api[_-]?key|secret)\s*([:=])\s*(["']?)[^\s,"'\n]{4,}\3/gi,
            "$1$2[REDACTED]"
        )
        .replace(/\bghp_[A-Za-z0-9]{20,}\b/g, "[TOKEN_REDACTED]")
        .replace(/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, "[TOKEN_REDACTED]")
        .replace(/\bAKIA[0-9A-Z]{16}\b/g, "[KEY_REDACTED]");
}

function validateStringArray(
    value,
    field,
    maxItems,
    { pathsOnly = false } = {}
) {
    if (value === undefined) {
        return [];
    }

    if (!Array.isArray(value)) {
        throw new TypeError(`${field} deve ser um array.`);
    }

    if (value.length > maxItems) {
        throw new Error(
            `${field} excede o limite de ${maxItems} itens.`
        );
    }

    return value.map((item, index) => {
        const sanitized = sanitizeSecrets(
            validateString(
                item,
                `${field}[${index}]`,
                MAX_ITEM_CHARS
            )
        );

        if (
            pathsOnly &&
            (
                path.isAbsolute(sanitized) ||
                path.win32.isAbsolute(sanitized) ||
                sanitized.split(/[\\/]/).includes("..")
            )
        ) {
            throw new Error(
                `${field}[${index}] deve ser um caminho relativo seguro.`
            );
        }

        return sanitized;
    });
}

function normalizeGitMetadata(git) {
    if (git === undefined || git === null) {
        return null;
    }

    if (typeof git !== "object" || Array.isArray(git)) {
        throw new TypeError("git deve ser um objeto.");
    }

    return {
        branch: git.branch
            ? sanitizeSecrets(validateString(
                git.branch,
                "git.branch",
                200
            ))
            : null,
        commit: git.commit
            ? sanitizeSecrets(validateString(
                git.commit,
                "git.commit",
                100
            ))
            : null,
        diffStat: git.diffStat
            ? sanitizeSecrets(validateString(
                git.diffStat,
                "git.diffStat",
                1000
            ))
            : null
    };
}

function normalizeReport(report, status) {
    if (
        !report ||
        typeof report !== "object" ||
        Array.isArray(report)
    ) {
        throw new TypeError(
            "O relatório da etapa deve ser um objeto válido."
        );
    }

    const normalized = {
        status,
        summary: sanitizeSecrets(validateString(
            report.summary || report.reason || "",
            "report.summary",
            MAX_SUMMARY_CHARS
        )),
        decisions: validateStringArray(
            report.decisions,
            "report.decisions",
            MAX_DECISIONS
        ),
        filesChanged: validateStringArray(
            report.filesChanged,
            "report.filesChanged",
            MAX_FILES_CHANGED,
            { pathsOnly: true }
        ),
        tests: validateStringArray(
            report.tests,
            "report.tests",
            MAX_TESTS
        ),
        findings: validateStringArray(
            report.findings,
            "report.findings",
            MAX_FINDINGS
        ),
        pendingItems: validateStringArray(
            report.pendingItems,
            "report.pendingItems",
            MAX_PENDING_ITEMS
        ),
        git: normalizeGitMetadata(report.git),
        recordedAt: new Date().toISOString()
    };

    if (JSON.stringify(normalized).length > MAX_REPORT_CHARS) {
        throw new Error(
            `Relatório excede o limite de ${MAX_REPORT_CHARS} caracteres.`
        );
    }

    return normalized;
}

function isValidStage(stage) {
    return Boolean(
        stage &&
        typeof stage.id === "string" &&
        Number.isInteger(stage.number) &&
        typeof stage.title === "string" &&
        typeof stage.objective === "string" &&
        STAGE_STATUSES.has(stage.status) &&
        typeof stage.createdAt === "string" &&
        (stage.startedAt === null || typeof stage.startedAt === "string") &&
        (stage.completedAt === null || typeof stage.completedAt === "string") &&
        (stage.report === null || (
            typeof stage.report === "object" &&
            !Array.isArray(stage.report) &&
            STAGE_STATUSES.has(stage.report.status) &&
            typeof stage.report.summary === "string"
        ))
    );
}

function isValidSummaryList(value) {
    return Boolean(
        Array.isArray(value) &&
        value.length <= MAX_SUMMARY_ITEMS &&
        value.every((item) =>
            typeof item === "string" &&
            item.length <= MAX_ITEM_CHARS
        )
    );
}

function isValidProjectState(state) {
    return Boolean(
        state &&
        typeof state.projectRoot === "string" &&
        state.projectPlan &&
        typeof state.projectPlan.title === "string" &&
        typeof state.projectPlan.objective === "string" &&
        Array.isArray(state.stages) &&
        state.stages.length > 0 &&
        state.stages.length <= MAX_STAGES &&
        state.stages.every(isValidStage) &&
        new Set(state.stages.map((stage) => stage.id)).size ===
            state.stages.length &&
        state.stages.some((stage) =>
            stage.id === state.currentStageId
        ) &&
        state.projectSummary &&
        typeof state.projectSummary === "object" &&
        isValidSummaryList(state.projectSummary.architecture) &&
        isValidSummaryList(
            state.projectSummary.completedCapabilities
        ) &&
        isValidSummaryList(
            state.projectSummary.importantDecisions
        ) &&
        isValidSummaryList(
            state.projectSummary.currentLimitations
        ) &&
        isValidSummaryList(state.projectSummary.pendingWork)
    );
}

function parseStoreFile(filePath) {
    if (!fs.existsSync(filePath)) {
        return [];
    }

    const content = fs.readFileSync(filePath, "utf8").trim();

    if (!content) {
        return [];
    }

    const parsed = JSON.parse(content);

    if (!Array.isArray(parsed) || parsed.length > MAX_PROJECTS) {
        throw new Error(
            "O arquivo de etapas não contém um array válido."
        );
    }

    const valid = parsed.filter(isValidProjectState);

    if (valid.length !== parsed.length) {
        throw new Error(
            "O arquivo de etapas contém registros inválidos."
        );
    }

    return valid;
}

function loadStageStates() {
    try {
        return parseStoreFile(getStagesFile());
    } catch (error) {
        console.error("Erro ao carregar memória de etapas:", error);

        try {
            const recovered = parseStoreFile(getBackupFile());
            console.warn("Memória de etapas recuperada do backup.");
            return recovered;
        } catch (backupError) {
            console.error(
                "Erro ao carregar backup da memória de etapas:",
                backupError
            );
            return [];
        }
    }
}

function writeAtomicFile(target, serialized) {
    const directory = path.dirname(target);
    fs.mkdirSync(directory, { recursive: true });
    const temporary = `${target}.tmp-${process.pid}`;
    let descriptor = null;

    try {
        descriptor = fs.openSync(temporary, "w");
        fs.writeFileSync(descriptor, serialized, "utf8");
        fs.fsyncSync(descriptor);
        fs.closeSync(descriptor);
        descriptor = null;
        fs.renameSync(temporary, target);
    } catch (error) {
        if (descriptor !== null) {
            try {
                fs.closeSync(descriptor);
            } catch {
                // Preserva a falha principal.
            }
        }

        try {
            if (fs.existsSync(temporary)) {
                fs.unlinkSync(temporary);
            }
        } catch {
            // Preserva a falha principal.
        }

        throw error;
    }
}

function saveStageStates(states) {
    if (!Array.isArray(states) || states.length > MAX_PROJECTS) {
        throw new Error(
            `A memória aceita no máximo ${MAX_PROJECTS} projetos.`
        );
    }

    if (!states.every(isValidProjectState)) {
        throw new Error("Memória de etapas inválida.");
    }

    const serialized = JSON.stringify(states, null, 2) + "\n";

    if (serialized.length > MAX_STORE_CHARS) {
        throw new Error(
            `A memória de etapas excede o limite total de ${MAX_STORE_CHARS} caracteres.`
        );
    }

    writeAtomicFile(getStagesFile(), serialized);
    writeAtomicFile(getBackupFile(), serialized);
}

function clone(value) {
    return value === null || value === undefined
        ? value
        : JSON.parse(JSON.stringify(value));
}

function findState(states, realPath) {
    return states.find((state) =>
        state.projectRoot === realPath
    );
}

function getProjectStageState(projectPath) {
    const realPath = validateProjectPath(projectPath);
    return clone(findState(loadStageStates(), realPath) || null);
}

function createProjectPlan(projectPath, plan) {
    const realPath = validateProjectPath(projectPath);

    if (!plan || typeof plan !== "object" || Array.isArray(plan)) {
        throw new TypeError("O plano do projeto deve ser um objeto.");
    }

    if (!Array.isArray(plan.stages) || plan.stages.length === 0) {
        throw new Error("O plano deve conter pelo menos uma etapa.");
    }

    if (plan.stages.length > MAX_STAGES) {
        throw new Error(
            `O plano aceita no máximo ${MAX_STAGES} etapas.`
        );
    }

    const ids = new Set();
    const now = new Date().toISOString();
    const stages = plan.stages.map((stage, index) => {
        if (!stage || typeof stage !== "object") {
            throw new TypeError(`Etapa ${index + 1} inválida.`);
        }

        const id = validateString(
            stage.id || `stage-${String(index + 1).padStart(2, "0")}`,
            `stages[${index}].id`,
            100
        );

        if (!/^[A-Za-z0-9_-]+$/.test(id) || ids.has(id)) {
            throw new Error(`ID de etapa inválido ou repetido: ${id}.`);
        }

        ids.add(id);

        return {
            id,
            number: index + 1,
            title: sanitizeSecrets(validateString(
                stage.title,
                `stages[${index}].title`,
                MAX_TITLE_CHARS
            )),
            objective: sanitizeSecrets(validateString(
                stage.objective,
                `stages[${index}].objective`,
                MAX_OBJECTIVE_CHARS
            )),
            status: index === 0 ? "ready" : "planned",
            createdAt: now,
            startedAt: null,
            completedAt: null,
            report: null
        };
    });
    const states = loadStageStates();

    if (findState(states, realPath)) {
        throw new Error("O projeto já possui um plano de etapas.");
    }

    if (states.length >= MAX_PROJECTS) {
        throw new Error(
            `A memória aceita no máximo ${MAX_PROJECTS} projetos.`
        );
    }

    const state = {
        projectRoot: realPath,
        projectPlan: {
            title: sanitizeSecrets(validateString(
                plan.title,
                "plan.title",
                MAX_TITLE_CHARS
            )),
            objective: sanitizeSecrets(validateString(
                plan.objective,
                "plan.objective",
                MAX_OBJECTIVE_CHARS
            )),
            status: "active",
            createdAt: now,
            updatedAt: now
        },
        currentStageId: stages[0].id,
        stages,
        projectSummary: {
            architecture: [],
            completedCapabilities: [],
            importantDecisions: [],
            currentLimitations: [],
            pendingWork: stages
                .slice(0, MAX_SUMMARY_ITEMS)
                .map((stage) => stage.title)
        },
        createdAt: now,
        updatedAt: now
    };

    states.push(state);
    saveStageStates(states);
    return clone(state);
}

function getCurrentStage(projectPath) {
    const state = getProjectStageState(projectPath);

    if (!state) {
        return null;
    }

    return clone(state.stages.find((stage) =>
        stage.id === state.currentStageId
    ) || null);
}

function getNextStage(projectPath) {
    const state = getProjectStageState(projectPath);

    if (!state) {
        return null;
    }

    const currentIndex = state.stages.findIndex((stage) =>
        stage.id === state.currentStageId
    );

    return clone(state.stages[currentIndex + 1] || null);
}

function updateState(projectPath, updater) {
    const realPath = validateProjectPath(projectPath);
    const states = loadStageStates();
    const state = findState(states, realPath);

    if (!state) {
        throw new Error("Nenhum plano de etapas configurado.");
    }

    const result = updater(state);
    state.updatedAt = new Date().toISOString();
    state.projectPlan.updatedAt = state.updatedAt;
    saveStageStates(states);
    return clone(result);
}

function transitionStage(stage, nextStatus) {
    if (!STAGE_STATUSES.has(nextStatus)) {
        throw new Error(`Status de etapa inválido: ${nextStatus}.`);
    }

    if (!ALLOWED_TRANSITIONS[stage.status].has(nextStatus)) {
        throw new Error(
            `Transição inválida: ${stage.status} → ${nextStatus}.`
        );
    }

    stage.status = nextStatus;
}

function startStage(projectPath, stageId) {
    return updateState(projectPath, (state) => {
        if (state.currentStageId !== stageId) {
            throw new Error("Somente a etapa atual pode ser iniciada.");
        }

        const stage = state.stages.find((item) => item.id === stageId);
        transitionStage(stage, "in_progress");
        stage.startedAt = new Date().toISOString();
        return stage;
    });
}

function compactSummaryItems(items) {
    return [...new Set(items)].slice(-MAX_SUMMARY_ITEMS);
}

function updateProjectSummary(state, stage, report) {
    const summary = state.projectSummary;
    summary.completedCapabilities = compactSummaryItems([
        ...summary.completedCapabilities,
        stage.title
    ]);
    summary.importantDecisions = compactSummaryItems([
        ...summary.importantDecisions,
        ...report.decisions
    ]);
    summary.currentLimitations = compactSummaryItems([
        ...summary.currentLimitations,
        ...report.findings
    ]);
    summary.pendingWork = compactSummaryItems([
        ...state.stages
            .filter((item) => !["completed", "cancelled"]
                .includes(item.status))
            .map((item) => item.title),
        ...report.pendingItems
    ]);
}

function finishStage(projectPath, stageId, status, report) {
    return updateState(projectPath, (state) => {
        if (state.currentStageId !== stageId) {
            throw new Error("Somente a etapa atual pode ser finalizada.");
        }

        const stage = state.stages.find((item) => item.id === stageId);
        transitionStage(stage, status);
        stage.report = normalizeReport(report, status);
        stage.completedAt = new Date().toISOString();

        if (status === "completed") {
            updateProjectSummary(state, stage, stage.report);
            const currentIndex = state.stages.indexOf(stage);
            const next = state.stages[currentIndex + 1];

            if (next && next.status === "planned") {
                transitionStage(next, "ready");
            } else if (!next) {
                state.projectPlan.status = "completed";
            }
        }

        return stage;
    });
}

function completeStage(projectPath, stageId, report) {
    return finishStage(
        projectPath,
        stageId,
        "completed",
        report
    );
}

function failStage(projectPath, stageId, report) {
    return finishStage(projectPath, stageId, "failed", report);
}

function blockStage(projectPath, stageId, report) {
    return finishStage(projectPath, stageId, "blocked", report);
}

function advanceToNextStage(projectPath) {
    return updateState(projectPath, (state) => {
        const current = state.stages.find((stage) =>
            stage.id === state.currentStageId
        );

        if (!current || current.status !== "completed") {
            throw new Error(
                "A etapa atual precisa estar concluída antes do avanço."
            );
        }

        const currentIndex = state.stages.indexOf(current);
        const next = state.stages[currentIndex + 1];

        if (!next) {
            throw new Error("Não existe próxima etapa.");
        }

        if (next.status !== "ready") {
            throw new Error("A próxima etapa não está pronta.");
        }

        state.currentStageId = next.id;
        transitionStage(next, "in_progress");
        next.startedAt = new Date().toISOString();
        return next;
    });
}

function buildStageContext(projectPath) {
    const state = getProjectStageState(projectPath);

    if (!state) {
        return null;
    }

    const currentIndex = state.stages.findIndex((stage) =>
        stage.id === state.currentStageId
    );
    const current = state.stages[currentIndex];
    const previous = state.stages[currentIndex - 1] || null;

    return {
        projectObjective: state.projectPlan.objective,
        currentStage: current
            ? {
                id: current.id,
                number: current.number,
                title: current.title,
                objective: current.objective,
                status: current.status
            }
            : null,
        projectSummary: clone(state.projectSummary),
        previousStageSummary:
            previous && previous.report
                ? previous.report.summary
                : null,
        pendingItems: clone(
            state.projectSummary.pendingWork
        )
    };
}

module.exports = {
    ALLOWED_TRANSITIONS,
    MAX_REPORT_CHARS,
    MAX_STAGES,
    MAX_STORE_CHARS,
    STAGE_STATUSES,
    advanceToNextStage,
    blockStage,
    buildStageContext,
    completeStage,
    createProjectPlan,
    failStage,
    getCurrentStage,
    getNextStage,
    getProjectStageState,
    loadStageStates,
    saveStageStates,
    startStage
};
