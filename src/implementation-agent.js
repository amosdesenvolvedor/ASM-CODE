const crypto = require("crypto");
const path = require("path");
const {
    spawn
} = require("child_process");

const {
    chat
} = require("./llm");

const {
    getProjectRoot
} = require("../electron/project-root");

const {
    listProjectDirectory,
    readProjectFileRange,
    readProjectTextFileForEditing,
    searchProjectFilesByName,
    searchProjectText,
    writeExistingProjectTextFile
} = require("../electron/project-files");

const {
    runProjectCommand
} = require("../electron/project-runner");

const {
    getImplementationPlan,
    saveImplementationPlan
} = require("../electron/context-store");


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


function isProtectedImplementationPath(relativePath) {
    const baseName = path.basename(
        relativePath
    ).toLowerCase();

    return (
        baseName === ".env" ||
        baseName.startsWith(".env.") ||
        baseName.includes("credential") ||
        [".key", ".pem", ".p12", ".pfx"].includes(
            path.extname(baseName)
        )
    );
}


function extractFilePaths(message) {
    const files = [];
    const pattern =
        /(?:^|[\s"'`(])([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*\.[A-Za-z0-9_-]+)(?=$|[\s"'`)?,;:])/g;

    for (const match of message.matchAll(pattern)) {
        addUnique(files, match[1]);
    }

    return files;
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
                    !isProtectedImplementationPath(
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
                    !isProtectedImplementationPath(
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
                !isProtectedImplementationPath(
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
                !isProtectedImplementationPath(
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
        ["status", "--porcelain=v1"],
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
            ["status", "--porcelain=v1", "--", ...files],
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


async function readPlanningEvidence(relativePath) {
    const excerpt = await readProjectFileRange(
        relativePath,
        1,
        MAX_READ_LINES
    );
    const editable = readProjectTextFileForEditing(
        relativePath
    );

    return {
        relativePath: editable.relativePath,
        size: editable.size,
        hash: hashContent(editable.content),
        excerptStartLine: excerpt.startLine,
        excerptEndLine: excerpt.endLine,
        excerptHasMore: excerpt.hasMore
    };
}


function buildPlanReport(plan) {
    const files = plan.files.length > 0
        ? plan.files.map((file) => `- ${file}`)
        : ["- Nenhum arquivo existente foi identificado com segurança."];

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
        "Arquivos que serão alterados:",
        ...files,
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
        plan.files.length > 0
            ? "Para executar, confirme explicitamente."
            : "Informe um arquivo existente ou detalhe melhor o escopo antes de aprovar."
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

    const candidates = await resolveRequestedFiles(message);
    const snapshots = [];

    for (const relativePath of candidates) {
        emitActivity(
            onActivity,
            "FileInspectorAgent",
            `Lendo ${relativePath}.`,
            { relativePath }
        );

        try {
            snapshots.push(
                await readPlanningEvidence(relativePath)
            );
        } catch {
            continue;
        }
    }

    const files = snapshots.map(
        (snapshot) => snapshot.relativePath
    );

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
            "Nenhum arquivo existente foi identificado; esta versão não cria arquivos novos automaticamente."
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
        excludedFiles: [],
        changes: files.length > 0
            ? files.map((file) =>
                `Atualizar ${file} somente no necessário para atender ao objetivo.`
            )
            : [
                "Detalhar o escopo ou indicar um arquivo existente antes da execução."
            ],
        risks,
        tests: files.some((file) =>
            [".js", ".cjs", ".mjs"].includes(
                path.extname(file).toLowerCase()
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
    const now = new Date().toISOString();
    const updated = {
        ...plan,
        files,
        excludedFiles: [
            ...new Set([
                ...plan.excludedFiles,
                ...excluded
            ])
        ],
        changes: files.map((file) =>
            `Atualizar ${file} somente no necessário para atender ao objetivo revisado.`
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
    files
}) {
    const fileSections = [];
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
        fileSections.push(
            `ARQUIVO: ${file.relativePath}\n${file.content}`
        );
    }

    const response = await chat([
        {
            role: "system",
            content: [
                "Você gera alterações pequenas e conservadoras.",
                "Responda somente JSON válido no formato:",
                '{"changes":[{"relativePath":"arquivo","content":"conteúdo completo"}]}',
                "Use somente caminhos fornecidos.",
                "Não crie arquivos, não remova funcionalidades não relacionadas e preserve o restante integralmente."
            ].join("\n")
        },
        {
            role: "user",
            content: [
                `OBJETIVO: ${plan.objective}`,
                "",
                ...fileSections
            ].join("\n")
        }
    ]);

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

    const allowed = new Set(plan.files);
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
            addUnique(extraFiles, change.relativePath);
            continue;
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
        const original = sourceByPath.get(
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

    for (const relativePath of extraFiles) {
        if (files.length >= MAX_PLAN_FILES) {
            break;
        }

        try {
            const snapshot = await readPlanningEvidence(
                relativePath
            );
            addUnique(files, snapshot.relativePath);
            snapshots.push(snapshot);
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
        snapshots,
        changes: files.map((file) =>
            `Atualizar ${file} somente no necessário para atender ao objetivo.`
        ),
        risks: [
            ...plan.risks,
            added.length > 0
                ? `A execução indicou arquivo(s) adicional(is): ${added.join(", ")}. É necessária nova aprovação.`
                : `A execução indicou arquivo(s) fora do plano que não puderam ser adicionados com segurança: ${extraFiles.join(", ")}.`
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


async function runPlannedTests(changes) {
    const results = [];

    for (const change of changes) {
        if (![
            ".js", ".cjs", ".mjs"
        ].includes(path.extname(change.relativePath).toLowerCase())) {
            continue;
        }

        const result = await runProjectCommand(
            "node",
            ["--check", change.relativePath],
            { timeoutMs: 5000 }
        );

        results.push({
            command: `node --check ${change.relativePath}`,
            success:
                result.exitCode === 0 &&
                !result.timedOut,
            exitCode: result.exitCode,
            stderr: result.stderr.trim()
        });
    }

    return results;
}


function buildExecutionReport({
    plan,
    changes,
    tests,
    gitAfter,
    success,
    reason = null
}) {
    return [
        success
            ? "IMPLEMENTAÇÃO CONCLUÍDA"
            : "IMPLEMENTAÇÃO INTERROMPIDA",
        "",
        `Projeto: ${plan.projectName}`,
        "",
        "Arquivos alterados:",
        ...(changes.length > 0
            ? changes.map((change) => `- ${change.relativePath}`)
            : ["- Nenhum arquivo."]),
        "",
        "Alterações realizadas:",
        ...(changes.length > 0
            ? changes.map((change) =>
                `- ${change.relativePath}: escrita segura concluída.`
            )
            : ["- Nenhuma."]),
        "",
        "Testes:",
        ...(tests.length > 0
            ? tests.map((test) =>
                `- ${test.command}: ${test.success ? "passou" : "falhou"}.`
            )
            : ["- Nenhum teste permitido aplicável foi identificado."]),
        "",
        "Diff:",
        gitAfter.available
            ? [
                `- Arquivos no status Git: ${extractChangedGitPaths(gitAfter.status).join(", ") || "nenhum"}.`,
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
    tests = [],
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
    generateImplementation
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
            "O plano não possui arquivo existente aprovado.",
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
            tests: [],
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

    const sourceFiles = updatedPlan.files.map((relativePath) => {
        const file = readProjectTextFileForEditing(relativePath);
        return {
            relativePath: file.relativePath,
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
                files: sourceFiles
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
            tests: [],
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

    const writes = [];

    try {
        for (const change of validated.changes) {
            writeExistingProjectTextFile(
                change.relativePath,
                change.content
            );
            writes.push(change);
        }
    } catch (error) {
        const gitAfterFailure = await inspectGit(
            projectRoot,
            updatedPlan.files
        );

        return failExecution({
            projectRoot,
            plan: updatedPlan,
            reason:
                `A escrita segura falhou: ${error.message}. Verifique possíveis alterações parciais antes de replanejar.`,
            changes: writes,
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
        tests = await runPlannedTests(writes);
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
        "Revisando git status e diff."
    );

    const gitAfter = await inspectGit(
        projectRoot,
        updatedPlan.files
    );
    const unexpectedFiles = gitAfter.available
        ? extractChangedGitPaths(gitAfter.status).filter(
            (file) =>
                !updatedPlan.files.includes(file) &&
                !extractChangedGitPaths(
                    updatedPlan.gitBaseline.status
                ).includes(file)
        )
        : [];
    const failedTests = tests.filter(
        (test) => !test.success
    );
    const success =
        unexpectedFiles.length === 0 &&
        failedTests.length === 0;

    updatedPlan = {
        ...updatedPlan,
        status: success ? "completed" : "failed",
        updatedAt: new Date().toISOString(),
        result: success
            ? "Alterações aplicadas e validadas."
            : `Validação falhou. Arquivos inesperados: ${unexpectedFiles.join(", ") || "nenhum"}; testes com falha: ${failedTests.map((test) => test.command).join(", ") || "nenhum"}.`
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
        gitAfter,
        success,
        reason: updatedPlan.result
    });
}


async function handleImplementationFollowUp({
    message,
    onActivity = null,
    generateImplementation = null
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
                generateImplementation
            })
        };
    }

    return { handled: false, response: null };
}


module.exports = {
    handleImplementationFollowUp,
    isExplicitApproval,
    isExplicitCancellation,
    planImplementation
};
