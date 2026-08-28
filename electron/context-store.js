const fs = require("fs");
const path = require("path");

const CONTEXTS_FILE = path.join(
    __dirname,
    "..",
    "memory",
    "contexts.json"
);

const CONTEXTS_BACKUP_FILE =
    `${CONTEXTS_FILE}.bak`;

const MAX_MESSAGES = 40;
const MAX_MESSAGE_CHARS = 8000;

const MAX_RECENT_FILES = 20;
const MAX_FILE_SUMMARY_CHARS = 1000;

const MAX_RECENT_TOOL_RESULTS = 20;
const MAX_TOOL_RESULT_SUMMARY_CHARS = 2000;

const MAX_IMPLEMENTATION_PLAN_CHARS = 32000;
const IMPLEMENTATION_PLAN_STATUSES = new Set([
    "pending_approval",
    "approved",
    "executing",
    "completed",
    "failed",
    "cancelled"
]);

function isValidContext(context) {
    return (
        context &&
        typeof context.projectPath === "string" &&
        Array.isArray(context.messages) &&
        Array.isArray(context.recentFiles) &&
        Array.isArray(context.recentToolResults) &&
        typeof context.createdAt === "string" &&
        typeof context.updatedAt === "string"
    );
}

function parseContextsFile(filePath) {
    if (!fs.existsSync(filePath)) {
        return [];
    }

    const content = fs.readFileSync(
        filePath,
        "utf8"
    ).trim();

    if (!content) {
        return [];
    }

    const contexts =
        JSON.parse(content);

    if (!Array.isArray(contexts)) {
        throw new Error(
            "O arquivo de contextos não contém um array válido."
        );
    }

    return contexts.filter(
        isValidContext
    );
}

function loadContexts() {
    try {
        return parseContextsFile(
            CONTEXTS_FILE
        );
    } catch (error) {
        console.error(
            "Erro ao carregar contextos:",
            error
        );

        try {
            const backupContexts =
                parseContextsFile(
                    CONTEXTS_BACKUP_FILE
                );

            console.warn(
                "Contextos recuperados do backup."
            );

            return backupContexts;
        } catch (backupError) {
            console.error(
                "Erro ao carregar backup dos contextos:",
                backupError
            );

            return [];
        }
    }
}

function saveContexts(contexts) {
    if (!Array.isArray(contexts)) {
        throw new TypeError(
            "A lista de contextos deve ser um array."
        );
    }

    const directory =
        path.dirname(CONTEXTS_FILE);

    fs.mkdirSync(directory, {
        recursive: true
    });

    const serialized =
        JSON.stringify(
            contexts,
            null,
            2
        ) + "\n";

    const temporaryFile =
        `${CONTEXTS_FILE}.tmp`;

    let fileDescriptor = null;

    try {
        fileDescriptor =
            fs.openSync(
                temporaryFile,
                "w"
            );

        fs.writeFileSync(
            fileDescriptor,
            serialized,
            "utf8"
        );

        fs.fsyncSync(
            fileDescriptor
        );

        fs.closeSync(
            fileDescriptor
        );

        fileDescriptor = null;

        fs.renameSync(
            temporaryFile,
            CONTEXTS_FILE
        );

        fs.copyFileSync(
            CONTEXTS_FILE,
            CONTEXTS_BACKUP_FILE
        );
    } catch (error) {
        if (
            fileDescriptor !== null
        ) {
            try {
                fs.closeSync(
                    fileDescriptor
                );
            } catch {
                // Ignora erro secundário de fechamento.
            }
        }

        try {
            if (
                fs.existsSync(
                    temporaryFile
                )
            ) {
                fs.unlinkSync(
                    temporaryFile
                );
            }
        } catch {
            // Ignora erro secundário de limpeza.
        }

        throw error;
    }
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

function createEmptyContext(realPath) {
    const now =
        new Date().toISOString();

    return {
        projectPath: realPath,
        messages: [],
        recentFiles: [],
        recentToolResults: [],
        implementationPlan: null,
        createdAt: now,
        updatedAt: now
    };
}

function getProjectContext(projectPath) {
    const realPath =
        validateProjectPath(projectPath);

    const contexts =
        loadContexts();

    return (
        contexts.find((context) => {
            return (
                context.projectPath ===
                realPath
            );
        }) || null
    );
}

function getOrCreateProjectContext(projectPath) {
    const realPath =
        validateProjectPath(projectPath);

    const contexts =
        loadContexts();

    const existingContext =
        contexts.find((context) => {
            return (
                context.projectPath ===
                realPath
            );
        });

    if (existingContext) {
        existingContext.updatedAt =
            new Date().toISOString();

        saveContexts(contexts);

        return existingContext;
    }

    const context =
        createEmptyContext(realPath);

    contexts.push(context);

    saveContexts(contexts);

    return context;
}

function addProjectMessage(
    projectPath,
    role,
    content
) {
    const realPath =
        validateProjectPath(projectPath);

    if (
        typeof role !== "string" ||
        !role.trim()
    ) {
        throw new TypeError(
            "O papel da mensagem deve ser uma string válida."
        );
    }

    if (
        typeof content !== "string" ||
        !content.trim()
    ) {
        throw new TypeError(
            "O conteúdo da mensagem deve ser uma string válida."
        );
    }

    if (
        content.length >
        MAX_MESSAGE_CHARS
    ) {
        throw new Error(
            `Mensagem excede o limite de ${MAX_MESSAGE_CHARS} caracteres.`
        );
    }

    const contexts =
        loadContexts();

    let context =
        contexts.find((item) => {
            return (
                item.projectPath ===
                realPath
            );
        });

    if (!context) {
        context =
            createEmptyContext(realPath);

        contexts.push(context);
    }

    context.messages.push({
        role: role.trim(),
        content,
        createdAt:
            new Date().toISOString()
    });

    if (
        context.messages.length >
        MAX_MESSAGES
    ) {
        context.messages =
            context.messages.slice(
                -MAX_MESSAGES
            );
    }

    context.updatedAt =
        new Date().toISOString();

    saveContexts(contexts);

    return context;
}

function addRecentProjectFile(
    projectPath,
    relativePath,
    options = {}
) {
    const realPath =
        validateProjectPath(projectPath);

    if (
        typeof relativePath !== "string" ||
        !relativePath.trim()
    ) {
        throw new TypeError(
            "O caminho relativo do arquivo deve ser uma string válida."
        );
    }

    const normalizedRelativePath =
        relativePath.trim();

    const startLine =
        Number.isInteger(options.startLine) &&
        options.startLine > 0
            ? options.startLine
            : null;

    const endLine =
        Number.isInteger(options.endLine) &&
        options.endLine > 0
            ? options.endLine
            : null;

    let summary = "";

    if (
        typeof options.summary === "string"
    ) {
        summary =
            options.summary.trim();
    }

    if (
        summary.length >
        MAX_FILE_SUMMARY_CHARS
    ) {
        throw new Error(
            `Resumo de arquivo excede o limite de ${MAX_FILE_SUMMARY_CHARS} caracteres.`
        );
    }

    const contexts =
        loadContexts();

    let context =
        contexts.find((item) => {
            return (
                item.projectPath ===
                realPath
            );
        });

    if (!context) {
        context =
            createEmptyContext(realPath);

        contexts.push(context);
    }

    context.recentFiles =
        context.recentFiles.filter(
            (item) => {
                return (
                    item.relativePath !==
                    normalizedRelativePath
                );
            }
        );

    context.recentFiles.push({
        relativePath:
            normalizedRelativePath,
        startLine,
        endLine,
        summary,
        accessedAt:
            new Date().toISOString()
    });

    if (
        context.recentFiles.length >
        MAX_RECENT_FILES
    ) {
        context.recentFiles =
            context.recentFiles.slice(
                -MAX_RECENT_FILES
            );
    }

    context.updatedAt =
        new Date().toISOString();

    saveContexts(contexts);

    return context;
}

function addRecentToolResult(
    projectPath,
    tool,
    summary
) {
    const realPath =
        validateProjectPath(projectPath);

    if (
        typeof tool !== "string" ||
        !tool.trim()
    ) {
        throw new TypeError(
            "O nome da ferramenta deve ser uma string válida."
        );
    }

    if (
        typeof summary !== "string" ||
        !summary.trim()
    ) {
        throw new TypeError(
            "O resumo do resultado deve ser uma string válida."
        );
    }

    if (
        summary.length >
        MAX_TOOL_RESULT_SUMMARY_CHARS
    ) {
        throw new Error(
            `Resumo de resultado excede o limite de ${MAX_TOOL_RESULT_SUMMARY_CHARS} caracteres.`
        );
    }

    const contexts =
        loadContexts();

    let context =
        contexts.find((item) => {
            return (
                item.projectPath ===
                realPath
            );
        });

    if (!context) {
        context =
            createEmptyContext(realPath);

        contexts.push(context);
    }

    context.recentToolResults.push({
        tool: tool.trim(),
        summary: summary.trim(),
        createdAt:
            new Date().toISOString()
    });

    if (
        context.recentToolResults.length >
        MAX_RECENT_TOOL_RESULTS
    ) {
        context.recentToolResults =
            context.recentToolResults.slice(
                -MAX_RECENT_TOOL_RESULTS
            );
    }

    context.updatedAt =
        new Date().toISOString();

    saveContexts(contexts);

    return context;
}

function getImplementationPlan(projectPath) {
    const context = getProjectContext(
        projectPath
    );

    if (
        !context ||
        !context.implementationPlan
    ) {
        return null;
    }

    return JSON.parse(
        JSON.stringify(
            context.implementationPlan
        )
    );
}

function saveImplementationPlan(
    projectPath,
    plan
) {
    const realPath = validateProjectPath(
        projectPath
    );

    if (
        !plan ||
        typeof plan !== "object" ||
        Array.isArray(plan)
    ) {
        throw new TypeError(
            "O plano de implementação deve ser um objeto válido."
        );
    }

    if (
        plan.projectRoot !== realPath ||
        !IMPLEMENTATION_PLAN_STATUSES.has(
            plan.status
        )
    ) {
        throw new Error(
            "Plano de implementação incompatível com o projeto ou status inválido."
        );
    }

    const serialized = JSON.stringify(plan);

    if (
        serialized.length >
        MAX_IMPLEMENTATION_PLAN_CHARS
    ) {
        throw new Error(
            `Plano de implementação excede o limite de ${MAX_IMPLEMENTATION_PLAN_CHARS} caracteres.`
        );
    }

    const contexts = loadContexts();
    let context = contexts.find((item) => {
        return item.projectPath === realPath;
    });

    if (!context) {
        context = createEmptyContext(realPath);
        contexts.push(context);
    }

    context.implementationPlan =
        JSON.parse(serialized);
    context.updatedAt =
        new Date().toISOString();

    saveContexts(contexts);

    return JSON.parse(serialized);
}

function buildProjectContextSnapshot(projectPath) {
    const realPath =
        validateProjectPath(projectPath);

    const contexts =
        loadContexts();

    const context =
        contexts.find((item) => {
            return (
                item.projectPath ===
                realPath
            );
        });

    if (!context) {
        return {
            projectPath: realPath,
            messages: [],
            recentFiles: [],
            recentToolResults: [],
            createdAt: null,
            updatedAt: null
        };
    }

    return {
        projectPath:
            context.projectPath,

        messages:
            context.messages
                .slice(-MAX_MESSAGES)
                .map((message) => ({
                    role:
                        message.role,
                    content:
                        message.content,
                    createdAt:
                        message.createdAt
                })),

        recentFiles:
            context.recentFiles
                .slice(-MAX_RECENT_FILES)
                .map((file) => ({
                    relativePath:
                        file.relativePath,
                    startLine:
                        file.startLine,
                    endLine:
                        file.endLine,
                    summary:
                        file.summary,
                    accessedAt:
                        file.accessedAt
                })),

        recentToolResults:
            context.recentToolResults
                .slice(
                    -MAX_RECENT_TOOL_RESULTS
                )
                .map((result) => ({
                    tool:
                        result.tool,
                    summary:
                        result.summary,
                    createdAt:
                        result.createdAt
                })),

        createdAt:
            context.createdAt,

        updatedAt:
            context.updatedAt
    };
}

module.exports = {
    MAX_MESSAGES,
    MAX_MESSAGE_CHARS,
    MAX_RECENT_FILES,
    MAX_FILE_SUMMARY_CHARS,
    MAX_RECENT_TOOL_RESULTS,
    MAX_TOOL_RESULT_SUMMARY_CHARS,
    MAX_IMPLEMENTATION_PLAN_CHARS,
    loadContexts,
    saveContexts,
    getProjectContext,
    getOrCreateProjectContext,
    addProjectMessage,
    addRecentProjectFile,
    addRecentToolResult,
    getImplementationPlan,
    saveImplementationPlan,
    buildProjectContextSnapshot
};
