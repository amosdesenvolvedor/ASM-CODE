const path = require("path");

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
    endSpan,
    finishRequest,
    measureAsync,
    recordContext,
    startRequest,
    startSpan
} = require("./performance/profiler");
const {
    callLlm,
    createLlmRequest,
    finishLlmRequest
} = require("./llm/llm-call-controller");

const {
    analyzeProject
} = require("./project-analysis-agent");

const {
    diagnose
} = require("./debug-agent");

const {
    reviewCode
} = require("./code-review-agent");

const {
    handleImplementationFollowUp,
    planImplementation
} = require("./implementation-agent");

const {
    getProjectRoot
} = require("../electron/project-root");
const {
    advanceToNextStage,
    buildStageContext,
    getCurrentStage,
    getProjectStageState
} = require("../electron/stage-store");

const {
    listProjectDirectory,
    readProjectFileRange,
    searchProjectFilesByName,
    searchProjectText
} = require("../electron/project-files");


function normalizeText(text) {
    return text
        .normalize("NFD")
        .replace(
            /[\u0300-\u036f]/g,
            ""
        )
        .toLowerCase()
        .trim();
}


const STAGE_ADVANCE_MESSAGES = new Set([
    "prosseguir",
    "continue",
    "continue para a proxima etapa",
    "inicie a proxima etapa",
    "pode avancar"
]);

function isExplicitStageAdvance(message) {
    const normalized = normalizeText(message)
        .replace(/[.!]+$/, "");

    return (
        STAGE_ADVANCE_MESSAGES.has(normalized) &&
        !/\b(?:nao|nunca|pare|cancel)\b/.test(normalized)
    );
}

function wantsCurrentStage(message) {
    const normalized = normalizeText(message);

    return [
        "qual e a etapa atual",
        "etapa atual",
        "status da etapa",
        "em qual etapa"
    ].some((term) => normalized.includes(term));
}

function wantsNextStage(message) {
    const normalized = normalizeText(message)
        .replace(/[?!.,]+$/, "");
    return normalized === "qual e a proxima etapa" ||
        normalized === "qual a proxima etapa" ||
        normalized === "mostre a proxima etapa";
}

function wantsCompletedStages(message) {
    const normalized = normalizeText(message);
    return normalized.includes("o que ja foi concluido") ||
        normalized.includes("etapas concluidas");
}

function wantsStageReadiness(message) {
    const normalized = normalizeText(message)
        .replace(/[?!.,]+$/, "");
    return normalized === "podemos prosseguir" ||
        normalized === "posso prosseguir";
}

function isNegativeStageAdvance(message) {
    const normalized = normalizeText(message);
    return /\b(?:nao|nunca)\b/.test(normalized) &&
        /\b(?:prosseguir|avancar|continue)\b/.test(normalized);
}

function safeBuildStageContext(projectRoot) {
    try {
        return buildStageContext(projectRoot);
    } catch {
        return null;
    }
}

function handleStageIntent(message, projectRoot, onActivity) {
    if (wantsCurrentStage(message)) {
        const current = getCurrentStage(projectRoot);

        if (!current) {
            return {
                handled: true,
                response:
                    "Nenhum plano de etapas configurado para o projeto atual."
            };
        }

        return {
            handled: true,
            response: [
                "ETAPA ATUAL",
                "",
                `${current.number} — ${current.title}`,
                "",
                `Status: ${current.status}`,
                "",
                current.objective
            ].join("\n")
        };
    }

    if (isNegativeStageAdvance(message)) {
        return {
            handled: true,
            response: "Etapa mantida. Nenhum avanço foi realizado."
        };
    }

    if (
        wantsNextStage(message) ||
        wantsCompletedStages(message) ||
        wantsStageReadiness(message)
    ) {
        const state = getProjectStageState(projectRoot);

        if (!state) {
            return {
                handled: true,
                response:
                    "Nenhum plano de etapas configurado para o projeto atual."
            };
        }

        const currentIndex = state.stages.findIndex((stage) =>
            stage.id === state.currentStageId
        );
        const next = state.stages[currentIndex + 1] || null;

        if (wantsCompletedStages(message)) {
            const completed = state.stages.filter((stage) =>
                stage.status === "completed"
            );
            return {
                handled: true,
                response: completed.length > 0
                    ? [
                        "ETAPAS CONCLUÍDAS",
                        "",
                        ...completed.map((stage) =>
                            `${stage.number} — ${stage.title}`
                        )
                    ].join("\n")
                    : "Nenhuma etapa foi concluída até o momento."
            };
        }

        if (wantsStageReadiness(message)) {
            const current = state.stages[currentIndex];
            return {
                handled: true,
                response: current.status === "completed" && next &&
                    next.status === "ready"
                    ? `Sim. A etapa ${next.number} — ${next.title} está pronta e aguarda autorização explícita.`
                    : "Ainda não é possível prosseguir: a etapa atual precisa estar concluída e a próxima precisa estar pronta."
            };
        }

        return {
            handled: true,
            response: next
                ? [
                    "PRÓXIMA ETAPA",
                    "",
                    `${next.number} — ${next.title}`,
                    "",
                    `Status: ${next.status}`,
                    "",
                    next.objective
                ].join("\n")
                : "Não existe próxima etapa configurada."
        };
    }

    if (!isExplicitStageAdvance(message)) {
        return { handled: false, response: null };
    }

    const state = getProjectStageState(projectRoot);

    if (!state) {
        return {
            handled: true,
            response:
                "Nenhum plano de etapas configurado para o projeto atual."
        };
    }

    try {
        const next = advanceToNextStage(projectRoot);

        if (typeof onActivity === "function") {
            try {
                onActivity({
                    agent: "StageManager",
                    message:
                        `Etapa ${next.number} iniciada após autorização explícita.`,
                    data: {
                        stageId: next.id,
                        status: next.status
                    },
                    createdAt: new Date().toISOString()
                });
            } catch {
                // O painel não pode invalidar uma transição persistida.
            }
        }

        return {
            handled: true,
            response: [
                "PRÓXIMA ETAPA INICIADA",
                "",
                `${next.number} — ${next.title}`,
                "",
                `Status: ${next.status}`,
                "",
                next.objective
            ].join("\n")
        };
    } catch (error) {
        return {
            handled: true,
            response:
                `Não foi possível avançar a etapa: ${error.message}`
        };
    }
}


function extractQuotedValue(text) {
    const patterns = [
        /"([^"]+)"/,
        /'([^']+)'/,
        /`([^`]+)`/
    ];

    for (
        const pattern of
        patterns
    ) {
        const match =
            text.match(
                pattern
            );

        if (
            match &&
            match[1] &&
            match[1].trim()
        ) {
            return match[1].trim();
        }
    }

    return null;
}


function extractLikelyFilePath(text) {
    const quoted =
        extractQuotedValue(
            text
        );

    if (
        quoted &&
        (
            quoted.includes("/") ||
            quoted.includes(".")
        )
    ) {
        return quoted;
    }

    const match =
        text.match(
            /(?:^|\s)([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*\.[A-Za-z0-9_-]+)(?:\s|$|[?.!,;:])/
        );

    if (
        match &&
        match[1]
    ) {
        return match[1];
    }

    return null;
}


function wantsProjectAnalysis(
    normalized
) {
    const analysisTerms = [
        "analise o projeto",
        "analisar o projeto",
        "analisa o projeto",
        "entenda o projeto",
        "entender o projeto",
        "entenda ele",
        "relatorio do projeto",
        "relatorio sobre o projeto",
        "auditoria do projeto",
        "arquitetura do projeto",
        "para que serve o projeto",
        "o que esse projeto faz",
        "o que o projeto faz"
    ];

    return analysisTerms.some(
        (term) =>
            normalized.includes(
                term
            )
    );
}


function wantsDebugDiagnosis(
    normalized
) {
    const debugTerms = [
        "bug",
        "comportamento inesperado",
        "descubra por que",
        "diagnostique",
        "erro",
        "falha",
        "investigue",
        "nao funciona",
        "parou de funcionar",
        "problema",
        "stack trace",
        "stacktrace",
        "typeerror",
        "referenceerror",
        "syntaxerror"
    ];

    return debugTerms.some(
        (term) =>
            normalized.includes(term)
    );
}


function wantsCodeReview(
    normalized
) {
    const explicitReviewTerms = [
        "code review",
        "qualidade deste modulo",
        "qualidade desse modulo",
        "revisao de codigo",
        "revisao do codigo",
        "revise este projeto",
        "revise o codigo",
        "revise o projeto",
        "revise esse arquivo",
        "revise este arquivo",
        "codigo problematico",
        "procurando problemas",
        "procure problemas"
    ];

    if (
        explicitReviewTerms.some(
            (term) => normalized.includes(term)
        )
    ) {
        return true;
    }

    const hasReviewVerb =
        normalized.includes("revise") ||
        normalized.includes("revisar") ||
        normalized.includes("analise");

    return (
        hasReviewVerb &&
        extractLikelyFilePath(normalized) !== null
    );
}


function hasStrongDebugIntent(
    normalized
) {
    const terms = [
        "bug",
        "diagnostique",
        "erro",
        "falha",
        "investigue",
        "stack trace",
        "stacktrace",
        "typeerror",
        "referenceerror",
        "syntaxerror"
    ];

    return terms.some(
        (term) => normalized.includes(term)
    );
}


function wantsImplementation(
    normalized
) {
    if (
        normalized.startsWith("como ") ||
        normalized.includes("como eu poderia") ||
        normalized.includes("explique como")
    ) {
        return false;
    }

    const implementationVerbs = [
        "adicione",
        "adicionar",
        "altere",
        "alterar",
        "atualize",
        "atualizar",
        "corrija",
        "corrigir",
        "crie",
        "criar",
        "implemente",
        "implementar",
        "migre",
        "migrar",
        "modifique",
        "modificar",
        "refatore",
        "refatorar",
        "remova",
        "remover"
    ];

    return implementationVerbs.some(
        (verb) =>
            normalized === verb ||
            normalized.startsWith(`${verb} `)
    );
}


function wantsActiveProject(
    normalized
) {
    return (
        normalized.includes(
            "projeto ativo"
        ) ||
        normalized.includes(
            "qual projeto"
        ) ||
        normalized.includes(
            "projeto aberto"
        ) ||
        normalized.includes(
            "qual e o projeto"
        )
    );
}


function wantsRootListing(
    normalized
) {
    const asksList =
        normalized.includes("liste") ||
        normalized.includes("listar") ||
        normalized.includes("mostre") ||
        normalized.includes("mostrar");

    const asksRoot =
        normalized.includes(
            "arquivos da raiz"
        ) ||
        normalized.includes(
            "arquivos na raiz"
        ) ||
        normalized.includes(
            "raiz do projeto"
        ) ||
        normalized.includes(
            "estrutura da raiz"
        );

    return (
        asksList &&
        asksRoot
    );
}


function wantsFileRead(
    normalized,
    original
) {
    const filePath =
        extractLikelyFilePath(
            original
        );

    if (!filePath) {
        return false;
    }

    return (
        normalized.includes(
            "leia"
        ) ||
        normalized.includes(
            "ler arquivo"
        ) ||
        normalized.includes(
            "abra o arquivo"
        ) ||
        normalized.includes(
            "conteudo do arquivo"
        )
    );
}


function wantsFileNameSearch(
    normalized
) {
    const asksSearch =
        normalized.includes(
            "procure"
        ) ||
        normalized.includes(
            "buscar"
        ) ||
        normalized.includes(
            "busque"
        ) ||
        normalized.includes(
            "encontre"
        ) ||
        normalized.includes(
            "pesquise"
        );

    const mentionsFile =
        normalized.includes(
            "arquivo"
        ) ||
        normalized.includes(
            "nome do arquivo"
        );

    return (
        asksSearch &&
        mentionsFile
    );
}


function wantsTextSearch(
    normalized
) {
    const asksSearch =
        normalized.includes(
            "procure"
        ) ||
        normalized.includes(
            "buscar"
        ) ||
        normalized.includes(
            "busque"
        ) ||
        normalized.includes(
            "pesquise"
        ) ||
        normalized.includes(
            "onde aparece"
        ) ||
        normalized.includes(
            "onde esta"
        );

    const mentionsContent =
        normalized.includes(
            "conteudo"
        ) ||
        normalized.includes(
            "texto"
        ) ||
        normalized.includes(
            "ocorrencia"
        ) ||
        normalized.includes(
            "codigo"
        );

    return (
        asksSearch &&
        mentionsContent
    );
}


function formatRootListing(
    projectRoot,
    items
) {
    const projectName =
        path.basename(
            projectRoot
        );

    if (
        !Array.isArray(items) ||
        items.length === 0
    ) {
        return (
            `O projeto ativo é "${projectName}".\n\n` +
            "A raiz do projeto está vazia."
        );
    }

    const lines =
        items.map((item) => {
            const prefix =
                item.type === "directory"
                    ? "[diretório]"
                    : "[arquivo]";

            return (
                `${prefix} ${item.name}`
            );
        });

    return (
        `O projeto ativo é "${projectName}".\n\n` +
        "Arquivos e diretórios da raiz:\n\n" +
        lines.join("\n")
    );
}


function formatFileSearchResult(
    term,
    result
) {
    if (
        !result ||
        !Array.isArray(
            result.results
        ) ||
        result.results.length === 0
    ) {
        return (
            `Nenhum arquivo foi encontrado para "${term}".`
        );
    }

    const lines =
        result.results.map(
            (item) =>
                `- ${item.relativePath}`
        );

    return (
        `Encontrei ${result.resultCount} resultado(s) ` +
        `para "${term}":\n\n` +
        lines.join("\n")
    );
}


function formatTextSearchResult(
    term,
    result
) {
    if (
        !result ||
        !Array.isArray(
            result.results
        ) ||
        result.results.length === 0
    ) {
        return (
            `Nenhuma ocorrência de "${term}" foi encontrada no projeto.`
        );
    }

    const lines =
        result.results.map(
            (item) => {
                return (
                    `- ${item.relativePath}:${item.lineNumber}` +
                    ` — ${item.content}`
                );
            }
        );

    return (
        `Encontrei ${result.resultCount} ocorrência(s) ` +
        `de "${term}":\n\n` +
        lines.join("\n")
    );
}


async function runDeterministicAction(
    userMessage,
    projectRoot
) {
    const normalized =
        normalizeText(
            userMessage
        );

    const asksProject =
        wantsActiveProject(
            normalized
        );

    const asksRoot =
        wantsRootListing(
            normalized
        );

    if (
        asksProject &&
        asksRoot
    ) {
        const items =
            listProjectDirectory(
                ""
            );

        return {
            handled: true,
            response:
                formatRootListing(
                    projectRoot,
                    items
                )
        };
    }

    if (
        asksProject &&
        !asksRoot
    ) {
        return {
            handled: true,
            response:
                `O projeto ativo é "${path.basename(projectRoot)}".\n` +
                projectRoot
        };
    }

    if (asksRoot) {
        const items =
            listProjectDirectory(
                ""
            );

        return {
            handled: true,
            response:
                formatRootListing(
                    projectRoot,
                    items
                )
        };
    }

    if (
        wantsFileRead(
            normalized,
            userMessage
        )
    ) {
        const relativePath =
            extractLikelyFilePath(
                userMessage
            );

        const result =
            await readProjectFileRange(
                relativePath,
                1,
                80
            );

        const content =
            result.lines
                .map((line) => {
                    return (
                        `${line.lineNumber}: ` +
                        line.content
                    );
                })
                .join("\n");

        return {
            handled: true,
            response:
                `Arquivo: ${result.relativePath}\n` +
                `Linhas ${result.startLine}-${result.endLine}\n\n` +
                content +
                (
                    result.hasMore
                        ? "\n\n[Há mais conteúdo disponível.]"
                        : ""
                )
        };
    }

    if (
        wantsTextSearch(
            normalized
        )
    ) {
        const term =
            extractQuotedValue(
                userMessage
            );

        if (term) {
            const result =
                await searchProjectText(
                    term,
                    10
                );

            return {
                handled: true,
                response:
                    formatTextSearchResult(
                        term,
                        result
                    )
            };
        }
    }

    if (
        wantsFileNameSearch(
            normalized
        )
    ) {
        const term =
            extractQuotedValue(
                userMessage
            );

        if (term) {
            const result =
                searchProjectFilesByName(
                    term,
                    10
                );

            return {
                handled: true,
                response:
                    formatFileSearchResult(
                        term,
                        result
                    )
            };
        }
    }

    return {
        handled: false,
        response: null
    };
}


async function processMessageCore(
    userMessage,
    history = [],
    options = {}
) {
    const performanceTrace = options.performanceTrace || null;
    let routingSpan = startSpan(performanceTrace, "routing");
    const finishRouting = () => {
        if (routingSpan !== null) {
            endSpan(performanceTrace, routingSpan);
            routingSpan = null;
        }
    };
    if (
        typeof userMessage !== "string" ||
        !userMessage.trim()
    ) {
        throw new TypeError(
            "A mensagem do usuário deve ser uma string válida."
        );
    }

    const projectRoot =
        getProjectRoot();

    if (projectRoot === null) {
        throw new Error(
            "Nenhum projeto ativo nesta sessão."
        );
    }

    const normalizedMessage =
        userMessage.trim();

    const normalized =
        normalizeText(
            normalizedMessage
        );

    if (
        wantsProjectAnalysis(
            normalized
        )
    ) {
        finishRouting();
        console.log(
            "Orquestrador > ProjectAnalysisAgent"
        );

        return await measureAsync(
            performanceTrace,
            "project_analysis",
            () => analyzeProject({
                onActivity: options.onActivity
            })
        );
    }

    if (
        wantsDebugDiagnosis(normalized) &&
        (
            !wantsCodeReview(normalized) ||
            hasStrongDebugIntent(normalized)
        )
    ) {
        finishRouting();
        console.log(
            "Orquestrador > DebugAgent"
        );

        return await measureAsync(
            performanceTrace,
            "debug",
            () => diagnose({
                message: normalizedMessage,
                onActivity: options.onActivity
            })
        );
    }

    if (
        wantsCodeReview(
            normalized
        )
    ) {
        finishRouting();
        console.log(
            "Orquestrador > CodeReviewAgent"
        );

        return await measureAsync(
            performanceTrace,
            "code_review",
            () => reviewCode({
                message: normalizedMessage,
                onActivity: options.onActivity
            })
        );
    }

    finishRouting();
    const implementationFollowUp =
        await measureAsync(
            performanceTrace,
            "implementation",
            () => handleImplementationFollowUp({
            message: normalizedMessage,
            onActivity:
                options.onActivity,
            generateImplementation:
                options.generateImplementation,
            transactionFailureAfter:
                options.transactionFailureAfter,
            reviewImplementation:
                options.reviewImplementation,
            compileContext:
                options.compileContext,
            llmChat:
                options.llmChat,
            llmRequest:
                options.llmRequest,
            performanceTrace,
            onContextCompiled:
                options.onContextCompiled,
            stageContext:
                options.stageContext !== undefined
                    ? options.stageContext
                    : safeBuildStageContext(projectRoot)
            })
        );

    if (implementationFollowUp.handled) {
        console.log(
            "Orquestrador > ImplementationAgent (plano pendente)"
        );

        return implementationFollowUp.response;
    }

    routingSpan = startSpan(performanceTrace, "routing");

    finishRouting();
    const stageSpan = startSpan(performanceTrace, "stage_lookup");
    const stageIntent = handleStageIntent(
        normalizedMessage,
        projectRoot,
        options.onActivity
    );
    endSpan(performanceTrace, stageSpan);

    if (stageIntent.handled) {
        console.log("Orquestrador > StageManager");
        return stageIntent.response;
    }

    routingSpan = startSpan(performanceTrace, "routing");

    if (
        wantsImplementation(
            normalized
        )
    ) {
        finishRouting();
        console.log(
            "Orquestrador > ImplementationAgent"
        );

        return await measureAsync(
            performanceTrace,
            "implementation_planning",
            () => planImplementation({
                message: normalizedMessage,
                onActivity: options.onActivity
            })
        );
    }

    finishRouting();
    const deterministic = await measureAsync(
        performanceTrace,
        "deterministic",
        () => runDeterministicAction(
            normalizedMessage,
            projectRoot
        )
    );

    if (
        deterministic.handled
    ) {
        console.log(
            "Orquestrador > resposta local"
        );

        return deterministic.response;
    }

    routingSpan = startSpan(performanceTrace, "routing");

    console.log(
        "Orquestrador > usando LLM uma única vez"
    );
    finishRouting();

    const contextSnapshot =
        options.contextSnapshot || {};
    const compileContext =
        options.compileContext ||
        defaultCompileContext;
    const contextPolicy = getAgentContextPolicy(
        "conversation_fallback"
    );
    const compiled = compileContext({
        agentName: "GeneralAgent",
        contextProfile: contextPolicy.profile,
        projectRoot,
        userMessage: normalizedMessage,
        history,
        projectContext: { projectRoot },
        recentFiles:
            contextSnapshot.recentFiles,
        recentToolResults:
            contextSnapshot.recentToolResults,
        stageContext:
            options.stageContext !== undefined
                ? options.stageContext
                : safeBuildStageContext(projectRoot),
        fixedRules: [
            "Se precisar de arquivo não fornecido, informe qual precisa ser analisado.",
            "Não afirme que executou comandos ou leu conteúdo ausente.",
            "Você não possui ferramentas nesta chamada."
        ],
        options: {
            budget: contextPolicy.budget
        }
    });
    recordContext(performanceTrace, compiled.metadata);

    if (typeof options.onContextCompiled === "function") {
        options.onContextCompiled(compiled.metadata);
    }

    if (typeof options.onActivity === "function") {
        try {
            options.onActivity({
                agent: "ContextCompiler",
                message:
                    `Contexto reduzido para aproximadamente ${compiled.metadata.estimatedTokens} tokens.`,
                data: compiled.metadata,
                createdAt: new Date().toISOString()
            });
        } catch {
            // O painel não pode interromper a chamada ao LLM.
        }
    }

    const llmChat = options.llmChat || chat;

    return await callLlm({
        request: options.llmRequest,
        reason: "conversation_fallback",
        agent: "GeneralAgent",
        messages: compiled.messages,
        estimatedInputTokens: compiled.metadata.estimatedTokens,
        invoke: llmChat,
        performanceTrace
    });
}

async function processMessage(userMessage, history = [], options = {}) {
    const request = createLlmRequest("conversational");
    const performanceTrace = startRequest({
        profilingEnabled: options.profilingEnabled
    });

    try {
        return await processMessageCore(
            userMessage,
            history,
            {
                ...options,
                llmRequest: request,
                performanceTrace
            }
        );
    } finally {
        finishLlmRequest(request);
        const performanceRecord = finishRequest(performanceTrace);
        if (typeof options.onPerformance === "function") {
            options.onPerformance(performanceRecord);
        }
    }
}


module.exports = {
    processMessage
};
