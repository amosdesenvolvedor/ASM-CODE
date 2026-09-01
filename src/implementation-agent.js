const crypto = require("crypto");
const path = require("path");
const {
    spawn
} = require("child_process");

const {
    chat
} = require("./llm");
const {
    compileContext:
        defaultCompileContext
} = require("./context/context-compiler");
const {
    getAgentContextPolicy
} = require("./context/agent-context-policy");
const {
    addDuration,
    endSpan,
    measureAsync,
    recordContext,
    startSpan
} = require("./performance/profiler");
const {
    callLlm,
    createLlmRequest,
    finishLlmRequest,
    setLlmRequestPolicy
} = require("./llm/llm-call-controller");

const {
    getProjectRoot
} = require("../electron/project-root");

const {
    inspectProjectFileCreationTarget,
    isSensitiveProjectFilePath,
    listProjectDirectory,
    readProjectFileRange,
    readProjectTextFileForEditing,
    searchProjectFilesByName,
    searchProjectText
} = require("../electron/project-files");

const {
    getImplementationPlan,
    saveImplementationPlan
} = require("../electron/context-store");

const {
    applyFileTransaction
} = require("./implementation/file-transaction");

const {
    isSuccessfulTestReport,
    runTestAgent
} = require("./test-agent");
const {
    reviewImplementation:
        defaultReviewImplementation
} = require("./diff-review-agent");
const {
    captureRequestGitSnapshot,
    createRequestGitSnapshotScope
} = require("./diff-review/git-inspector");


const MAX_PLAN_FILES = 5;
const MAX_READ_LINES = 120;
const MAX_SEARCH_RESULTS = 6;
const MAX_GENERATION_CONTEXT_CHARS = 16000;
const MAX_GIT_OUTPUT_CHARS = 32000;

const APPROVAL_MESSAGES = new Set([
    "aprovado",
    "continue",
    "faca as alteracoes",
    "pode aplicar o plano",
    "pode executar",
    "pode implementar"
]);

const CANCELLATION_MESSAGES = new Set([
    "cancelar",
    "cancele",
    "descartar plano",
    "esqueca essa alteracao",
    "nao faca"
]);

const STOP_WORDS = new Set([
    "adicione", "adicionar", "altere", "alterar", "atualize",
    "atualizar", "corrija", "corrigir", "crie", "criar", "essa",
    "esse", "esta", "este", "faca", "implemente", "implementar",
    "migre", "migrar", "modifique", "modificar", "para", "refatore",
    "refatorar", "remova", "remover", "uma", "isso"
]);


function emitActivity(
    onActivity,
    agent,
    message,
    data = null
) {
    const event = {
        agent,
        message,
        data,
        createdAt: new Date().toISOString()
    };

    console.log(`${agent} > ${message}`);

    if (typeof onActivity === "function") {
        try {
            onActivity(event);
        } catch (error) {
            console.error(
                "Erro no callback de atividade:",
                error
            );
        }
    }
}


function normalizeText(text) {
    return text
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/\s+/g, " ")
        .trim();
}


function addUnique(list, value) {
    if (
        typeof value === "string" &&
        value.trim() &&
        !list.includes(value.trim())
    ) {
        list.push(value.trim());
    }
}


function hashContent(content) {
    return crypto
        .createHash("sha256")
        .update(content, "utf8")
        .digest("hex");
}


function extractFilePaths(message) {
    const files = [];
    const pattern =
        /(?:^|[\s"'`(])((?:[A-Za-z]:[\\/]|\/)?(?:\.\.[\\/])*[A-Za-z0-9_.-]+(?:[\\/][A-Za-z0-9_.-]+)*\.[A-Za-z0-9_-]+)(?=$|[.\s"'`)?,;:])/g;
    const environmentFilePattern =
        /(?:^|[\s"'`(])((?:\.\.[\\/])*[A-Za-z0-9_.-]+(?:[\\/][A-Za-z0-9_.-]+)*[\\/]\.env(?:\.[A-Za-z0-9_-]+)?|\.env(?:\.[A-Za-z0-9_-]+)?)(?=$|[.\s"'`)?,;:])/g;

    for (const match of message.matchAll(pattern)) {
        addUnique(files, match[1]);
    }

    for (const match of message.matchAll(
        environmentFilePattern
    )) {
        addUnique(files, match[1]);
    }

    return files;
}


function getFileOperations(plan) {
    if (Array.isArray(plan.fileOperations)) {
        return plan.fileOperations;
    }

    return (plan.files || []).map((file) => ({
        path: file,
        operation: "modify"
    }));
}


function requestedOperation(
    message,
    requestedPath,
    exists
) {
    const normalizedMessage = normalizeText(message);
    const normalizedPath = normalizeText(requestedPath)
        .replace(/\\/g, "/");
    const pathIndex = normalizedMessage.indexOf(
        normalizedPath
    );
    const preceding = pathIndex >= 0
        ? normalizedMessage.slice(
            Math.max(0, pathIndex - 80),
            pathIndex
        )
        : normalizedMessage;
    const createIndex = Math.max(
        preceding.lastIndexOf("crie"),
        preceding.lastIndexOf("criar")
    );
    const modifyIndex = Math.max(
        preceding.lastIndexOf("altere"),
        preceding.lastIndexOf("alterar"),
        preceding.lastIndexOf("modifique"),
        preceding.lastIndexOf("atualize")
    );

    if (createIndex > modifyIndex) {
        return "create";
    }

    return exists ? "modify" : "create";
}


async function findExistingRequestedPath(requested) {
    try {
        const evidence = await readPlanningEvidence(
            requested
        );

        return {
            relativePath: evidence.relativePath,
            evidence
        };
    } catch {
        if (
            requested.includes("/") ||
            requested.includes("\\") ||
            path.isAbsolute(requested) ||
            path.win32.isAbsolute(requested)
        ) {
            return null;
        }
    }

    try {
        const result = searchProjectFilesByName(
            requested,
            MAX_SEARCH_RESULTS
        );
        const exact = result.results.filter((item) =>
            item.name.toLowerCase() === requested.toLowerCase()
        );

        return exact.length === 1
            ? {
                relativePath: exact[0].relativePath,
                evidence: null
            }
            : null;
    } catch {
        return null;
    }
}


async function resolveRequestedOperations(message) {
    const requestedFiles = extractFilePaths(message);
    const operations = [];
    const rejections = [];

    for (const requested of requestedFiles) {
        const existing =
            await findExistingRequestedPath(
                requested
            );
        const existingPath = existing
            ? existing.relativePath
            : null;
        const operation = requestedOperation(
            message,
            requested,
            existingPath !== null
        );

        try {
            if (operation === "create") {
                const target =
                    inspectProjectFileCreationTarget(
                        requested
                    );

                if (!operations.some((item) =>
                    item.path === target.relativePath
                )) {
                    operations.push({
                        path: target.relativePath,
                        operation: "create",
                        existsAtPlan: target.exists
                    });
                }
            } else if (
                existingPath &&
                !isSensitiveProjectFilePath(
                    existingPath
                ) &&
                !operations.some((item) =>
                    item.path === existingPath
                )
            ) {
                operations.push({
                    path: existingPath,
                    operation: "modify",
                    existsAtPlan: true,
                    planningEvidence: existing.evidence
                });
            }
        } catch (error) {
            rejections.push(
                `${requested}: ${error.message}`
            );
        }

        if (operations.length >= MAX_PLAN_FILES) {
            break;
        }
    }

    if (requestedFiles.length === 0) {
        const existingFiles =
            await resolveRequestedFiles(message);

        for (const file of existingFiles) {
            operations.push({
                path: file,
                operation: "modify",
                existsAtPlan: true
            });
        }
    }

    return {
        operations: operations.slice(0, MAX_PLAN_FILES),
        rejections
    };
}


function extractKeywords(message) {
    const normalized = normalizeText(message);
    const compactHyphenated = normalized.replace(
        /([a-z0-9])-([a-z0-9])/g,
        "$1$2"
    );
    const words = [
        ...(normalized.match(/[a-z_][a-z0-9_-]{3,}/g) || []),
        ...(compactHyphenated.match(/[a-z_][a-z0-9_-]{3,}/g) || [])
    ];
    const keywords = [];

    for (const word of words) {
        if (
            STOP_WORDS.has(word) ||
            /^arquivo$|^codigo$|^funcao$|^projeto$/.test(word)
        ) {
            continue;
        }

        addUnique(keywords, word);

        if (keywords.length >= 4) {
            break;
        }
    }

    return keywords;
}


async function resolveRequestedFiles(message) {
    const candidates = [];

    for (const requested of extractFilePaths(message)) {
        if (requested.includes("/")) {
            try {
                const read = await readProjectFileRange(
                    requested,
                    1,
                    1
                );
                if (
                    !isSensitiveProjectFilePath(
                        read.relativePath
                    )
                ) {
                    addUnique(candidates, read.relativePath);
                }
            } catch {
                continue;
            }
        } else {
            let result;

            try {
                result = searchProjectFilesByName(
                    requested,
                    MAX_SEARCH_RESULTS
                );
            } catch {
                continue;
            }

            const exact = result.results.filter((item) => {
                return item.name.toLowerCase() === requested.toLowerCase();
            });

            if (exact.length === 1) {
                if (
                    !isSensitiveProjectFilePath(
                        exact[0].relativePath
                    )
                ) {
                    addUnique(candidates, exact[0].relativePath);
                }
            }
        }
    }

    if (candidates.length > 0) {
        return candidates.slice(0, MAX_PLAN_FILES);
    }

    const keywords = extractKeywords(message);

    for (const keyword of keywords) {
        let result;

        try {
            result = await searchProjectText(
                keyword,
                MAX_SEARCH_RESULTS
            );
        } catch {
            continue;
        }

        for (const item of result.results) {
            if (
                !isSensitiveProjectFilePath(
                    item.relativePath
                )
            ) {
                addUnique(candidates, item.relativePath);
            }

            if (candidates.length >= MAX_PLAN_FILES) {
                return candidates;
            }
        }
    }

    for (const keyword of keywords) {
        let result;

        try {
            result = searchProjectFilesByName(
                keyword,
                MAX_SEARCH_RESULTS
            );
        } catch {
            continue;
        }

        for (const item of result.results) {
            if (
                !isSensitiveProjectFilePath(
                    item.relativePath
                )
            ) {
                addUnique(candidates, item.relativePath);
            }

            if (candidates.length >= MAX_PLAN_FILES) {
                return candidates;
            }
        }
    }

    return candidates;
}


function runGit(args, projectRoot) {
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

        let stdout = "";
        let stderr = "";

        child.stdout.setEncoding("utf8");
        child.stderr.setEncoding("utf8");
        child.stdout.on("data", (chunk) => {
            stdout = (stdout + chunk).slice(
                0,
                MAX_GIT_OUTPUT_CHARS
            );
        });
        child.stderr.on("data", (chunk) => {
            stderr = (stderr + chunk).slice(
                0,
                MAX_GIT_OUTPUT_CHARS
            );
        });
        child.on("error", (error) => {
            resolve({
                available: false,
                exitCode: null,
                stdout: "",
                stderr: error.message
            });
        });
        child.on("close", (exitCode) => {
            resolve({
                available: exitCode === 0,
                exitCode,
                stdout,
                stderr
            });
        });
    });
}


async function inspectGit(projectRoot, files) {
    const status = await runGit(
        ["status", "--porcelain=v1", "--untracked-files=all"],
        projectRoot
    );

    if (!status.available) {
        return {
            available: false,
            status: "",
            plannedStatus: "",
            diffHash: null,
            error: status.stderr.trim()
        };
    }

    const plannedStatus = files.length > 0
        ? await runGit(
            ["status", "--porcelain=v1", "--untracked-files=all", "--", ...files],
            projectRoot
        )
        : { stdout: "" };
    const diff = await runGit(
        ["diff", "--no-ext-diff"],
        projectRoot
    );
    const diffStat = await runGit(
        ["diff", "--stat", "--no-ext-diff"],
        projectRoot
    );

    return {
        available: true,
        status: status.stdout.trimEnd(),
        plannedStatus: plannedStatus.stdout.trimEnd(),
        diffStat: diffStat.stdout.trim(),
        diffHash: hashContent(diff.stdout || ""),
        error: null
    };
}

function formatSnapshotStatus(entries) {
    return entries.map((entry) => {
        const pathValue = entry.originalPath
            ? `${entry.originalPath} -> ${entry.path}`
            : entry.path;

        return `${entry.rawStatus} ${pathValue}`;
    }).join("\n");
}

async function inspectGitAfterTests(projectRoot, scope) {
    const diffStat = await runGit(
        ["diff", "--stat", "--no-ext-diff"],
        projectRoot
    );
    const captured = await captureRequestGitSnapshot(
        projectRoot,
        scope
    );

    if (!captured.git.available) {
        return {
            gitAfter: {
                available: false,
                status: "",
                plannedStatus: "",
                diffStat: "",
                diffHash: null,
                error: captured.git.error
            },
            snapshot: null
        };
    }

    return {
        gitAfter: {
            available: true,
            status: formatSnapshotStatus(
                captured.git.entries
            ),
            changedPaths: captured.git.entries.map(
                (entry) => entry.path
            ),
            plannedStatus: "",
            diffStat: diffStat.available
                ? diffStat.stdout.trim()
                : "",
            diffHash: null,
            error: null
        },
        snapshot: captured.snapshot
    };
}


async function readPlanningEvidence(relativePath) {
    const editable = readProjectTextFileForEditing(
        relativePath
    );
    const lines = editable.content
        ? editable.content.split(/\r?\n/)
        : [];

    if (
        lines.length > 0 &&
        lines[lines.length - 1] === "" &&
        /\r?\n$/.test(editable.content)
    ) {
        lines.pop();
    }
    const excerptLineCount = Math.min(
        lines.length,
        MAX_READ_LINES
    );

    return {
        relativePath: editable.relativePath,
        size: editable.size,
        hash: hashContent(editable.content),
        excerptStartLine: 1,
        excerptEndLine: excerptLineCount || null,
        excerptHasMore: lines.length > MAX_READ_LINES
    };
}


function buildPlanReport(plan) {
    const operations = getFileOperations(plan);
    const createFiles = operations
        .filter((item) => item.operation === "create")
        .map((item) => item.path);
    const modifyFiles = operations
        .filter((item) => item.operation === "modify")
        .map((item) => item.path);

    return [
        "PLANO DE IMPLEMENTAÇÃO",
        "",
        `Projeto: ${plan.projectName}`,
        "",
        "Solicitação:",
        plan.originalRequest,
        "",
        "Objetivo:",
        plan.objective,
        "",
        "CRIAR:",
        ...(createFiles.length > 0
            ? createFiles.map((file) => `- ${file}`)
            : ["- Nenhum."]),
        "",
        "ALTERAR:",
        ...(modifyFiles.length > 0
            ? modifyFiles.map((file) => `- ${file}`)
            : ["- Nenhum."]),
        "",
        "Alterações previstas:",
        ...plan.changes.map(
            (change, index) => `${index + 1}. ${change}`
        ),
        "",
        "Testes planejados:",
        ...plan.tests.map((test) => `- ${test}`),
        "",
        "Riscos:",
        ...plan.risks.map((risk) => `- ${risk}`),
        "",
        "Status:",
        "AGUARDANDO APROVAÇÃO",
        "",
        "Nenhum arquivo foi alterado.",
        "",
        operations.length > 0
            ? "Para executar, confirme explicitamente."
            : "Informe um caminho seguro ou detalhe melhor o escopo antes de aprovar."
    ].join("\n");
}


async function planImplementation({
    message,
    onActivity = null
} = {}) {
    const projectRoot = getProjectRoot();

    if (!projectRoot) {
        throw new Error("Nenhum projeto ativo nesta sessão.");
    }

    emitActivity(
        onActivity,
        "ImplementationAgent",
        "Iniciando planejamento."
    );
    emitActivity(
        onActivity,
        "CodeDiscoveryAgent",
        "Localizando arquivos relevantes."
    );

    const resolution = await resolveRequestedOperations(
        message
    );
    const fileOperations = resolution.operations;
    const snapshots = [];

    for (const fileOperation of fileOperations) {
        emitActivity(
            onActivity,
            "FileInspectorAgent",
            fileOperation.operation === "create"
                ? `Validando destino ${fileOperation.path}.`
                : `Lendo ${fileOperation.path}.`,
            {
                relativePath: fileOperation.path,
                operation: fileOperation.operation
            }
        );

        if (fileOperation.operation === "create") {
            snapshots.push(
                {
                    relativePath: fileOperation.path,
                    operation: "create",
                    exists: fileOperation.existsAtPlan,
                    size: null,
                    hash: null
                }
            );
        } else {
            try {
                snapshots.push({
                    ...(
                        fileOperation.planningEvidence ||
                        await readPlanningEvidence(
                            fileOperation.path
                        )
                    ),
                    operation: "modify",
                    exists: true
                });
            } catch {
                continue;
            }
        }
    }

    const files = snapshots.map(
        (snapshot) => snapshot.relativePath
    );
    const safeOperations = fileOperations
        .filter((item) => files.includes(item.path))
        .map((item) => ({
            path: item.path,
            operation: item.operation
        }));

    emitActivity(
        onActivity,
        "ImpactAnalysisAgent",
        "Analisando impacto."
    );

    const gitBaseline = await inspectGit(
        projectRoot,
        files
    );
    const risks = [];

    if (files.length === 0) {
        risks.push(
            "Nenhum caminho de arquivo pôde ser validado com segurança."
        );
    } else if (files.length >= MAX_PLAN_FILES) {
        risks.push(
            "O escopo atingiu o limite inicial de 5 arquivos e pode precisar ser dividido em etapas."
        );
    } else {
        risks.push(
            "Impacto limitado aos arquivos listados, sujeito à validação do diff após a edição."
        );
    }

    for (const rejection of resolution.rejections) {
        risks.push(
            `Operação rejeitada durante o planejamento: ${rejection}`
        );
    }

    for (const snapshot of snapshots) {
        if (
            snapshot.operation === "create" &&
            snapshot.exists
        ) {
            risks.push(
                `${snapshot.relativePath} já existe e não poderá ser criado sem revisar o plano.`
            );
        }
    }

    if (
        /\b(?:remova|remover|exclua|excluir)\b/.test(
            normalizeText(message)
        )
    ) {
        risks.push(
            "A solicitação envolve remoção; a execução deve permanecer pequena e será rejeitada se caracterizar alteração massiva."
        );
    }

    if (
        gitBaseline.available &&
        gitBaseline.plannedStatus
    ) {
        risks.push(
            "Há alterações Git já existentes em arquivo planejado; a execução será bloqueada para não sobrescrever trabalho do usuário."
        );
    }

    if (!gitBaseline.available) {
        risks.push(
            "O projeto não possui inspeção Git disponível; hashes ainda protegerão contra mudanças após o plano."
        );
    }

    emitActivity(
        onActivity,
        "PlanAgent",
        "Montando plano de implementação."
    );

    const now = new Date().toISOString();
    const plan = {
        id: crypto.randomUUID(),
        projectRoot,
        projectName: path.basename(projectRoot),
        originalRequest: message.trim(),
        objective: message.trim(),
        files,
        fileOperations: safeOperations,
        excludedFiles: [],
        changes: safeOperations.length > 0
            ? safeOperations.map((item) =>
                item.operation === "create"
                    ? `Criar ${item.path} como arquivo de texto, sem sobrescrever destino existente.`
                    : `Atualizar ${item.path} somente no necessário para atender ao objetivo.`
            )
            : [
                "Detalhar o escopo ou indicar um arquivo existente antes da execução."
            ],
        risks,
        tests: safeOperations.some((item) =>
            [".js", ".cjs", ".mjs"].includes(
                path.extname(item.path).toLowerCase()
            )
        )
            ? ["Executar node --check nos arquivos JavaScript alterados."]
            : ["Nenhum comando de teste seguro foi identificado automaticamente."],
        snapshots,
        gitBaseline,
        createdAt: now,
        updatedAt: now,
        status: "pending_approval",
        result: null
    };

    saveImplementationPlan(projectRoot, plan);

    emitActivity(
        onActivity,
        "ImplementationAgent",
        "Plano concluído. Aguardando aprovação.",
        { planId: plan.id, files }
    );

    return buildPlanReport(plan);
}


function isExplicitApproval(message) {
    return APPROVAL_MESSAGES.has(
        normalizeText(message).replace(/[.!]+$/, "")
    );
}


function isExplicitCancellation(message) {
    return CANCELLATION_MESSAGES.has(
        normalizeText(message).replace(/[.!]+$/, "")
    );
}


function isPlanRevision(message) {
    const normalized = normalizeText(message);

    return [
        "ajuste o plano",
        "exclua",
        "inclua",
        "mude o plano",
        "sem alterar"
    ].some((term) => normalized.includes(term));
}


function findExcludedPlanFiles(message, plan) {
    const normalized = normalizeText(message);
    const excluded = [];

    for (const file of plan.files) {
        const normalizedPath = normalizeText(file);
        const baseName = normalizeText(path.basename(file));

        if (
            normalized.includes(`sem alterar ${normalizedPath}`) ||
            normalized.includes(`sem alterar ${baseName}`) ||
            normalized.includes(`exclua ${normalizedPath}`) ||
            normalized.includes(`exclua ${baseName}`)
        ) {
            excluded.push(file);
        }
    }

    return excluded;
}


function cancelPlan(projectRoot, plan) {
    const updated = {
        ...plan,
        status: "cancelled",
        updatedAt: new Date().toISOString(),
        result: "Cancelado pelo usuário antes da execução."
    };

    saveImplementationPlan(projectRoot, updated);

    return [
        "PLANO CANCELADO",
        "",
        `Projeto: ${plan.projectName}`,
        "",
        "Status: CANCELADO",
        "",
        "Nenhum arquivo foi alterado."
    ].join("\n");
}


function revisePlan(projectRoot, plan, message) {
    const excluded = findExcludedPlanFiles(
        message,
        plan
    );
    const excludedSet = new Set(excluded);
    const files = plan.files.filter(
        (file) => !excludedSet.has(file)
    );
    const fileOperations = getFileOperations(plan)
        .filter((item) => files.includes(item.path));
    const now = new Date().toISOString();
    const updated = {
        ...plan,
        files,
        fileOperations,
        excludedFiles: [
            ...new Set([
                ...plan.excludedFiles,
                ...excluded
            ])
        ],
        changes: fileOperations.map((item) =>
            item.operation === "create"
                ? `Criar ${item.path} conforme o objetivo revisado.`
                : `Atualizar ${item.path} somente no necessário para atender ao objetivo revisado.`
        ),
        snapshots: plan.snapshots.filter(
            (snapshot) => files.includes(snapshot.relativePath)
        ),
        originalRequest:
            `${plan.originalRequest}\nAjuste solicitado: ${message.trim()}`,
        updatedAt: now,
        status: "pending_approval",
        result: null
    };

    if (excluded.length === 0) {
        updated.risks = [
            ...plan.risks,
            "O ajuste solicitado não identificou de forma inequívoca um arquivo já presente no plano."
        ];
    }

    saveImplementationPlan(projectRoot, updated);

    return buildPlanReport(updated);
}


function parseGeneratedChanges(response) {
    if (
        response &&
        typeof response === "object" &&
        !Array.isArray(response)
    ) {
        return response;
    }

    if (typeof response !== "string") {
        throw new Error(
            "O gerador não retornou um objeto de alterações válido."
        );
    }

    const withoutFence = response
        .trim()
        .replace(/^```(?:json)?\s*/i, "")
        .replace(/\s*```$/, "");
    const start = withoutFence.indexOf("{");
    const end = withoutFence.lastIndexOf("}");

    if (start < 0 || end <= start) {
        throw new Error(
            "A resposta do gerador não contém JSON válido."
        );
    }

    return JSON.parse(
        withoutFence.slice(start, end + 1)
    );
}


async function defaultGenerateImplementation({
    plan,
    files,
    compileContext = defaultCompileContext,
    llmChat = chat,
    onContextCompiled = null,
    onActivity = null,
    stageContext = null,
    llmRequest = null,
    performanceTrace = null
}) {
    let totalChars = 0;

    for (const file of files) {
        if (
            totalChars + file.content.length >
            MAX_GENERATION_CONTEXT_CHARS
        ) {
            throw new Error(
                `O contexto dos arquivos excede ${MAX_GENERATION_CONTEXT_CHARS} caracteres. Divida o plano em uma etapa menor.`
            );
        }

        totalChars += file.content.length;
    }

    const contextPolicy = getAgentContextPolicy(
        "implementation_generation"
    );
    const compiled = compileContext({
        agentName: "ImplementationAgent",
        contextProfile: contextPolicy.profile,
        projectRoot: plan.projectRoot,
        userMessage: plan.objective,
        projectContext: {
            projectRoot: plan.projectRoot,
            projectName: plan.projectName,
            approvedPlan: {
                objective: plan.objective,
                fileOperations: getFileOperations(plan),
                steps: plan.steps || []
            }
        },
        stageContext,
        relevantFiles: files.map((file) => ({
            relativePath: file.relativePath,
            content: [
                `OPERAÇÃO APROVADA: ${file.operation}`,
                file.content
            ].join("\n")
        })),
        fixedRules: [
            "Gere alterações pequenas e conservadoras.",
            "Responda somente JSON válido no formato:",
            '{"changes":[{"relativePath":"arquivo","operation":"create|modify","content":"conteúdo completo"}]}',
            "Use somente caminhos fornecidos e preserve o restante integralmente."
        ],
        options: {
            budget: contextPolicy.budget
        }
    });
    recordContext(performanceTrace, compiled.metadata);

    if (typeof onContextCompiled === "function") {
        onContextCompiled(compiled.metadata);
    }

    emitActivity(
        onActivity,
        "ContextCompiler",
        `Contexto de geração reduzido para aproximadamente ${compiled.metadata.estimatedTokens} tokens.`,
        compiled.metadata
    );

    const request = llmRequest ||
        createLlmRequest("implementation_generation");

    if (llmRequest) {
        setLlmRequestPolicy(request, "implementation_generation");
    }
    let response;

    try {
        response = await callLlm({
            request,
            reason: "implementation_generation",
            agent: "ImplementationAgent",
            messages: compiled.messages,
            estimatedInputTokens: compiled.metadata.estimatedTokens,
            invoke: llmChat,
            performanceTrace
        });
    } finally {
        if (!llmRequest) {
            finishLlmRequest(request);
        }
    }

    return parseGeneratedChanges(response);
}


function validateGeneratedChanges(
    generated,
    plan
) {
    if (
        !generated ||
        !Array.isArray(generated.changes) ||
        generated.changes.length === 0
    ) {
        throw new Error(
            "Nenhuma alteração válida foi gerada."
        );
    }

    const allowed = new Map(
        getFileOperations(plan).map((item) => [
            item.path,
            item.operation
        ])
    );
    const changes = [];
    const extraFiles = [];

    for (const change of generated.changes) {
        if (
            !change ||
            typeof change.relativePath !== "string" ||
            typeof change.content !== "string"
        ) {
            throw new Error(
                "Uma alteração gerada possui formato inválido."
            );
        }

        if (!allowed.has(change.relativePath)) {
            if (!extraFiles.some((item) =>
                item.path === change.relativePath
            )) {
                extraFiles.push({
                    path: change.relativePath,
                    operation:
                        ["create", "modify"].includes(
                            change.operation
                        )
                            ? change.operation
                            : "create"
                });
            }
            continue;
        }

        const approvedOperation = allowed.get(
            change.relativePath
        );

        if (
            change.operation &&
            change.operation !== approvedOperation
        ) {
            throw new Error(
                `A operação de ${change.relativePath} não corresponde ao plano aprovado.`
            );
        }

        if (changes.some((item) =>
            item.relativePath === change.relativePath
        )) {
            throw new Error(
                `O gerador repetiu o arquivo ${change.relativePath}.`
            );
        }

        changes.push({
            relativePath: change.relativePath,
            operation: approvedOperation,
            content: change.content
        });
    }

    return { changes, extraFiles };
}


function findApparentSecrets(content) {
    const matches = content.match(
        /\b(?:password|passwd|token|api[_-]?key|secret)\s*[:=]\s*["'][^"'\n]{4,}["']/gi
    ) || [];

    return [...new Set(matches)];
}


function validateChangeSafety(
    changes,
    sourceFiles
) {
    const sourceByPath = new Map(
        sourceFiles.map((file) => [
            file.relativePath,
            file.content
        ])
    );

    for (const change of changes) {
        const original = change.operation === "create"
            ? ""
            : sourceByPath.get(
                change.relativePath
            );

        if (typeof original !== "string") {
            throw new Error(
                `Não há conteúdo original validado para ${change.relativePath}.`
            );
        }

        const originalSecrets = new Set(
            findApparentSecrets(original)
        );
        const introducedSecrets =
            findApparentSecrets(change.content)
                .filter((secret) =>
                    !originalSecrets.has(secret)
                );

        if (introducedSecrets.length > 0) {
            throw new Error(
                `A alteração de ${change.relativePath} introduz credencial aparente.`
            );
        }

        const originalLines = original.split(/\r?\n/).length;
        const newLines = change.content.split(/\r?\n/).length;
        const lineDelta = Math.abs(
            newLines - originalLines
        );
        const lengthDelta = Math.abs(
            change.content.length - original.length
        );

        if (
            lineDelta > 200 ||
            (
                original.length > 1000 &&
                lengthDelta > original.length * 0.5
            )
        ) {
            throw new Error(
                `A alteração proposta para ${change.relativePath} excede o limite de mudança desta versão.`
            );
        }
    }
}


async function verifyPlanSnapshots(plan) {
    const changed = [];

    for (const snapshot of plan.snapshots) {
        try {
            if (snapshot.operation === "create") {
                const target =
                    inspectProjectFileCreationTarget(
                        snapshot.relativePath
                    );

                if (
                    snapshot.exists !== false ||
                    target.exists
                ) {
                    changed.push(snapshot.relativePath);
                }

                continue;
            }

            const current = readProjectTextFileForEditing(
                snapshot.relativePath
            );

            if (
                current.size !== snapshot.size ||
                hashContent(current.content) !== snapshot.hash
            ) {
                changed.push(snapshot.relativePath);
            }
        } catch {
            changed.push(snapshot.relativePath);
        }
    }

    return changed;
}


async function revisePlanForExtraFiles(
    projectRoot,
    plan,
    extraFiles
) {
    const snapshots = [...plan.snapshots];
    const files = [...plan.files];
    const fileOperations = [...getFileOperations(plan)];

    for (const extraFile of extraFiles) {
        if (files.length >= MAX_PLAN_FILES) {
            break;
        }

        try {
            let snapshot;

            if (extraFile.operation === "create") {
                const target =
                    inspectProjectFileCreationTarget(
                        extraFile.path
                    );
                snapshot = {
                    relativePath: target.relativePath,
                    operation: "create",
                    exists: target.exists,
                    size: null,
                    hash: null
                };
            } else {
                snapshot = {
                    ...await readPlanningEvidence(
                        extraFile.path
                    ),
                    operation: "modify",
                    exists: true
                };
            }

            addUnique(files, snapshot.relativePath);
            snapshots.push(snapshot);
            fileOperations.push({
                path: snapshot.relativePath,
                operation: extraFile.operation
            });
        } catch {
            continue;
        }
    }

    const added = files.filter(
        (file) => !plan.files.includes(file)
    );
    const updated = {
        ...plan,
        files,
        fileOperations,
        snapshots,
        changes: fileOperations.map((item) =>
            item.operation === "create"
                ? `Criar ${item.path} sem sobrescrever arquivo existente.`
                : `Atualizar ${item.path} somente no necessário para atender ao objetivo.`
        ),
        risks: [
            ...plan.risks,
            added.length > 0
                ? `A execução indicou arquivo(s) adicional(is): ${added.join(", ")}. É necessária nova aprovação.`
                : `A execução indicou arquivo(s) fora do plano que não puderam ser adicionados com segurança: ${extraFiles.map((item) => item.path).join(", ")}.`
        ],
        status: "pending_approval",
        updatedAt: new Date().toISOString(),
        result: null
    };

    saveImplementationPlan(projectRoot, updated);

    return buildPlanReport(updated);
}


function extractChangedGitPaths(status) {
    if (!status.trim()) {
        return [];
    }

    return status
        .split(/\r?\n/)
        .map((line) => line.slice(3).trim())
        .map((file) => file.includes(" -> ")
            ? file.split(" -> ").pop()
            : file
        );
}


function buildExecutionReport({
    plan,
    changes,
    tests,
    review = null,
    gitAfter,
    success,
    reason = null
}) {
    const passedTests = tests.results.filter(
        (test) => test.status === "passed"
    );
    const failedTests = tests.results.filter(
        (test) => [
            "failed", "timeout", "error"
        ].includes(test.status)
    );
    const incompleteTests = tests.results.filter(
        (test) => [
            "unsafe", "unavailable", "not_run"
        ].includes(test.status)
    );

    return [
        success
            ? "IMPLEMENTAÇÃO CONCLUÍDA"
            : review && review.status === "attention_required"
                ? "IMPLEMENTAÇÃO REQUER ATENÇÃO"
                : review && review.status === "failed"
                    ? "IMPLEMENTAÇÃO NÃO CORRESPONDE AO PLANO APROVADO"
                    : "IMPLEMENTAÇÃO INTERROMPIDA",
        "",
        `Projeto: ${plan.projectName}`,
        "",
        "Plano aprovado:",
        `- ${plan.objective}`,
        "",
        "Arquivos alterados:",
        ...(changes.length > 0
            ? changes.map((change) =>
                `- ${change.relativePath} (${change.operation === "create" ? "criado" : "alterado"})`
            )
            : ["- Nenhum arquivo."]),
        "",
        "Alterações realizadas:",
        ...(changes.length > 0
            ? changes.map((change) =>
                `- ${change.relativePath}: ${change.operation === "create" ? "criação exclusiva" : "escrita atômica"} concluída.`
            )
            : ["- Nenhuma."]),
        "",
        "TESTES",
        "Passaram:",
        ...(passedTests.length > 0
            ? passedTests.map((test) =>
                `- ${test.command || test.name}.`
            )
            : ["- Nenhum."]),
        "Falharam:",
        ...(failedTests.length > 0
            ? failedTests.map((test) =>
                `- ${test.command || test.name}: ${test.status}.`
            )
            : ["- Nenhum."]),
        "Não executados/incompletos:",
        ...(incompleteTests.length > 0
            ? incompleteTests.map((test) =>
                `- ${test.command || test.name}: ${test.status}.`
            )
            : ["- Nenhum."]),
        ...(tests.sideEffects.length > 0
            ? [
                `- Efeitos colaterais Git detectados: ${tests.sideEffects.join(", ")}.`
            ]
            : []),
        "",
        "REVISÃO DO DIFF",
        review
            ? `Escopo: ${review.scopeCompliance === "passed" ? "Conforme" : review.scopeCompliance === "failed" ? "Não conforme" : "Revisão incompleta"}.`
            : "Escopo: revisão não concluída.",
        ...(review && review.files.length > 0
            ? review.files.map((file) =>
                `- ${file.path}: ${file.classification}.`
            )
            : ["- Nenhum arquivo classificado."]),
        ...(review && review.findings.length > 0
            ? review.findings.map((finding) =>
                `- Risco ${finding.severity}: ${finding.code}${finding.file ? ` em ${finding.file}` : ""}.`
            )
            : ["- Nenhum risco determinístico encontrado."]),
        "",
        "Git:",
        gitAfter.available
            ? [
                `- Arquivos no status Git: ${(
                    gitAfter.changedPaths ||
                    extractChangedGitPaths(gitAfter.status)
                ).join(", ") || "nenhum"}.`,
                `- Estatística: ${gitAfter.diffStat || "sem diferenças rastreadas"}.`
            ].join("\n")
            : "- Revisão Git indisponível; a validação foi limitada aos hashes e caminhos autorizados.",
        "",
        "Resultado:",
        reason || (
            success
                ? "Alterações aplicadas somente no escopo aprovado e diff revisado."
                : "A execução não foi concluída."
        ),
        "",
        "Commit:",
        "não realizado",
        "",
        "Próximo passo:",
        success
            ? "revisar resultado e decidir se deve ser commitado."
            : "revisar a causa antes de criar um novo plano."
    ].join("\n");
}


function failExecution({
    projectRoot,
    plan,
    reason,
    changes = [],
    tests = {
        status: "not_run",
        results: [],
        sideEffects: []
    },
    gitAfter
}) {
    const failedPlan = {
        ...plan,
        status: "failed",
        updatedAt: new Date().toISOString(),
        result: reason
    };

    saveImplementationPlan(
        projectRoot,
        failedPlan
    );

    return buildExecutionReport({
        plan: failedPlan,
        changes,
        tests,
        gitAfter,
        success: false,
        reason
    });
}


async function executePlan({
    plan,
    onActivity,
    generateImplementation,
    transactionFailureAfter = null,
    reviewImplementation = defaultReviewImplementation,
    compileContext = defaultCompileContext,
    llmChat = chat,
    onContextCompiled = null,
    stageContext = null,
    llmRequest = null,
    performanceTrace = null
}) {
    const projectRoot = getProjectRoot();

    if (
        !projectRoot ||
        plan.projectRoot !== projectRoot
    ) {
        throw new Error(
            "O plano pendente pertence a outro projeto."
        );
    }

    if (plan.files.length === 0) {
        return [
            "EXECUÇÃO BLOQUEADA",
            "",
            "O plano não possui operação de arquivo aprovada.",
            "Nenhum arquivo foi alterado."
        ].join("\n");
    }

    emitActivity(
        onActivity,
        "ImplementationAgent",
        "Validando plano aprovado."
    );

    let updatedPlan = {
        ...plan,
        status: "approved",
        updatedAt: new Date().toISOString()
    };
    saveImplementationPlan(projectRoot, updatedPlan);

    const changedSincePlan = await verifyPlanSnapshots(
        updatedPlan
    );
    const gitBefore = await inspectGit(
        projectRoot,
        updatedPlan.files
    );

    if (
        changedSincePlan.length > 0 ||
        (
            gitBefore.available &&
            gitBefore.plannedStatus
        )
    ) {
        updatedPlan = {
            ...updatedPlan,
            status: "failed",
            updatedAt: new Date().toISOString(),
            result:
                `Plano invalidado. Arquivos alterados ou com mudanças Git: ${[
                    ...new Set([
                        ...changedSincePlan,
                        ...extractChangedGitPaths(
                            gitBefore.plannedStatus
                        )
                    ])
                ].join(", ")}`
        };
        saveImplementationPlan(projectRoot, updatedPlan);

        return buildExecutionReport({
            plan: updatedPlan,
            changes: [],
            tests: {
                status: "not_run",
                results: [],
                sideEffects: []
            },
            gitAfter: gitBefore,
            success: false,
            reason:
                "Os arquivos mudaram ou já possuem alterações Git. O plano antigo foi invalidado e nenhuma escrita foi realizada."
        });
    }

    updatedPlan = {
        ...updatedPlan,
        status: "executing",
        updatedAt: new Date().toISOString()
    };
    saveImplementationPlan(projectRoot, updatedPlan);

    const sourceFiles = getFileOperations(updatedPlan)
        .map((fileOperation) => {
            if (fileOperation.operation === "create") {
                return {
                    relativePath: fileOperation.path,
                    operation: "create",
                    content: ""
                };
            }

            const file = readProjectTextFileForEditing(
                fileOperation.path
            );

            return {
                relativePath: file.relativePath,
                operation: "modify",
                content: file.content
            };
        });

    emitActivity(
        onActivity,
        "EditAgent",
        "Preparando alterações autorizadas."
    );

    let generated;

    try {
        const generator =
            generateImplementation ||
            defaultGenerateImplementation;
        generated = parseGeneratedChanges(
            await generator({
                plan: updatedPlan,
                files: sourceFiles,
                compileContext,
                llmChat,
                onContextCompiled,
                onActivity,
                stageContext,
                llmRequest,
                performanceTrace
            })
        );
    } catch (error) {
        updatedPlan = {
            ...updatedPlan,
            status: "failed",
            updatedAt: new Date().toISOString(),
            result: error.message
        };
        saveImplementationPlan(projectRoot, updatedPlan);

        return buildExecutionReport({
            plan: updatedPlan,
            changes: [],
            tests: {
                status: "not_run",
                results: [],
                sideEffects: []
            },
            gitAfter: gitBefore,
            success: false,
            reason:
                `Não foi possível gerar alterações válidas: ${error.message}. Nenhuma escrita foi realizada.`
        });
    }

    let validated;

    try {
        validated = validateGeneratedChanges(
            generated,
            updatedPlan
        );
    } catch (error) {
        return failExecution({
            projectRoot,
            plan: updatedPlan,
            reason:
                `As alterações geradas foram rejeitadas: ${error.message}. Nenhuma escrita foi realizada.`,
            gitAfter: gitBefore
        });
    }

    if (validated.extraFiles.length > 0) {
        emitActivity(
            onActivity,
            "ImpactAnalysisAgent",
            "Foi identificado arquivo fora do plano aprovado."
        );
        emitActivity(
            onActivity,
            "PlanAgent",
            "Montando plano revisado para nova aprovação."
        );

        return await revisePlanForExtraFiles(
            projectRoot,
            updatedPlan,
            validated.extraFiles
        );
    }

    try {
        validateChangeSafety(
            validated.changes,
            sourceFiles
        );
    } catch (error) {
        return failExecution({
            projectRoot,
            plan: updatedPlan,
            reason:
                `A validação de segurança rejeitou a proposta: ${error.message}. Nenhuma escrita foi realizada.`,
            gitAfter: gitBefore
        });
    }

    let writes = [];
    const applySpan = startSpan(
        performanceTrace,
        "implementation_apply"
    );

    try {
        const transaction = applyFileTransaction({
            fileOperations:
                getFileOperations(updatedPlan),
            changes: validated.changes,
            failAfterOperations:
                transactionFailureAfter
        });
        writes = transaction.applied;
        endSpan(performanceTrace, applySpan);
    } catch (error) {
        const applyDuration = endSpan(
            performanceTrace,
            applySpan
        );
        if (error.rollback) {
            addDuration(
                performanceTrace,
                "rollback",
                applyDuration
            );
        }
        const gitAfterFailure = await inspectGit(
            projectRoot,
            updatedPlan.files
        );

        return failExecution({
            projectRoot,
            plan: updatedPlan,
            reason:
                `A transação de arquivos falhou: ${error.message}${error.rollback ? ` Rollback: ${error.rollback.successful ? "concluído" : "incompleto"}.` : ""}`,
            changes: [],
            gitAfter: gitAfterFailure
        });
    }

    emitActivity(
        onActivity,
        "TestAgent",
        "Executando validações permitidas."
    );

    let tests;

    try {
        tests = await measureAsync(
            performanceTrace,
            "tests",
            () => runTestAgent({ changes: writes })
        );
    } catch (error) {
        const gitAfterFailure = await inspectGit(
            projectRoot,
            updatedPlan.files
        );

        return failExecution({
            projectRoot,
            plan: updatedPlan,
            reason:
                `A execução das validações falhou: ${error.message}.`,
            changes: writes,
            gitAfter: gitAfterFailure
        });
    }

    emitActivity(
        onActivity,
        "DiffReviewAgent",
        "Revisando implementação contra o plano aprovado."
    );

    const gitSnapshotScope =
        createRequestGitSnapshotScope(projectRoot);
    let postTestGit = null;
    let review;

    try {
        review = await measureAsync(
            performanceTrace,
            "diff_review",
            () => reviewImplementation({
                plan: updatedPlan,
                testReport: tests,
                onActivity,
                gitSnapshotProvider: async () => {
                    postTestGit = await inspectGitAfterTests(
                        projectRoot,
                        gitSnapshotScope
                    );

                    return {
                        snapshot: postTestGit.snapshot,
                        scope: gitSnapshotScope
                    };
                }
            })
        );
    } catch (error) {
        review = {
            status: "error",
            scopeCompliance: "error",
            testStatus: tests.status,
            summary: null,
            files: [],
            findings: [{
                code: "DIFF_REVIEW_ERROR",
                severity: "critical",
                file: null,
                message: error.message
            }],
            incomplete: true,
            durationMs: 0
        };
    }

    if (!postTestGit) {
        postTestGit = await inspectGitAfterTests(
            projectRoot,
            gitSnapshotScope
        );
    }

    const gitAfter = postTestGit.gitAfter;

    const success = review.status === "passed" &&
        isSuccessfulTestReport(tests);

    updatedPlan = {
        ...updatedPlan,
        status: success ? "completed" : "failed",
        updatedAt: new Date().toISOString(),
        result: success
            ? "Alterações aplicadas e validadas."
            : review.status === "attention_required"
                ? "Implementação aplicada, mas testes ou revisão requerem atenção."
                : review.status === "error"
                    ? "Implementação aplicada, mas a revisão do diff não pôde ser concluída."
                    : "Implementação não corresponde integralmente ao plano aprovado."
    };
    saveImplementationPlan(projectRoot, updatedPlan);

    emitActivity(
        onActivity,
        "ReportAgent",
        success
            ? "Implementação concluída."
            : "Implementação concluída com falhas de validação."
    );

    return buildExecutionReport({
        plan: updatedPlan,
        changes: writes,
        tests,
        review,
        gitAfter,
        success,
        reason: updatedPlan.result
    });
}


async function handleImplementationFollowUp({
    message,
    onActivity = null,
    generateImplementation = null,
    transactionFailureAfter = null,
    reviewImplementation = defaultReviewImplementation,
    compileContext = defaultCompileContext,
    llmChat = chat,
    onContextCompiled = null,
    stageContext = null,
    llmRequest = null,
    performanceTrace = null
} = {}) {
    const projectRoot = getProjectRoot();
    const plan = projectRoot
        ? getImplementationPlan(projectRoot)
        : null;

    if (
        !plan ||
        plan.projectRoot !== projectRoot ||
        plan.status !== "pending_approval"
    ) {
        return { handled: false, response: null };
    }

    if (isExplicitCancellation(message)) {
        emitActivity(
            onActivity,
            "ImplementationAgent",
            "Cancelando plano pendente."
        );
        return {
            handled: true,
            response: cancelPlan(projectRoot, plan)
        };
    }

    if (isPlanRevision(message)) {
        emitActivity(
            onActivity,
            "PlanAgent",
            "Revisando plano pendente."
        );
        return {
            handled: true,
            response: revisePlan(
                projectRoot,
                plan,
                message
            )
        };
    }

    if (isExplicitApproval(message)) {
        return {
            handled: true,
            response: await executePlan({
                plan,
                onActivity,
                generateImplementation,
                transactionFailureAfter,
                reviewImplementation,
                compileContext,
                llmChat,
                onContextCompiled,
                stageContext,
                llmRequest,
                performanceTrace
            })
        };
    }

    return {
        handled: true,
        response: [
            "PLANO AGUARDANDO DECISÃO",
            "",
            "A mensagem não foi reconhecida como aprovação, cancelamento ou revisão explícita.",
            "Nenhuma geração foi iniciada e nenhum arquivo foi alterado."
        ].join("\n")
    };
}


module.exports = {
    handleImplementationFollowUp,
    isExplicitApproval,
    isExplicitCancellation,
    planImplementation
};
