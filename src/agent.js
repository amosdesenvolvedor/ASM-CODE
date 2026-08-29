const path = require("path");

const {
    chat
} = require("./llm");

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
    listProjectDirectory,
    readProjectFileRange,
    searchProjectFilesByName,
    searchProjectText
} = require("../electron/project-files");


const MAX_HISTORY_MESSAGES = 6;
const MAX_HISTORY_CHARS = 6000;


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


function compactHistory(history) {
    if (!Array.isArray(history)) {
        return [];
    }

    const recent =
        history
            .filter((message) => {
                return (
                    message &&
                    (
                        message.role ===
                            "user" ||
                        message.role ===
                            "assistant"
                    ) &&
                    typeof message.content ===
                        "string" &&
                    message.content.trim()
                );
            })
            .slice(
                -MAX_HISTORY_MESSAGES
            );

    let totalChars = 0;

    const compact = [];

    for (
        let index =
            recent.length - 1;
        index >= 0;
        index--
    ) {
        const message =
            recent[index];

        const remaining =
            MAX_HISTORY_CHARS -
            totalChars;

        if (remaining <= 0) {
            break;
        }

        const content =
            message.content
                .trim()
                .slice(
                    0,
                    remaining
                );

        compact.unshift({
            role:
                message.role,
            content
        });

        totalChars +=
            content.length;
    }

    return compact;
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


function buildOneShotSystemPrompt(
    projectRoot
) {
    return `
Você é a IA Local DEV, especializada em programação.

Projeto ativo:
${projectRoot}

REGRAS:

- Responda somente à solicitação atual.
- Seja objetivo.
- Não invente arquivos, resultados ou execuções.
- Você não possui ferramentas nesta chamada.
- Se precisar de um arquivo que não foi fornecido no contexto, diga qual arquivo precisa ser analisado.
- Não afirme que executou comandos.
- Não afirme que leu arquivos que não estejam no contexto recebido.
- Não tente iniciar investigações adicionais.
- Não gere chamadas JSON de ferramentas.
- Trabalhe apenas com o projeto ativo.
`;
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


async function processMessage(
    userMessage,
    history = [],
    options = {}
) {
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
        console.log(
            "Orquestrador > ProjectAnalysisAgent"
        );

        return await analyzeProject({
            onActivity:
                options.onActivity
        });
    }

    if (
        wantsDebugDiagnosis(normalized) &&
        (
            !wantsCodeReview(normalized) ||
            hasStrongDebugIntent(normalized)
        )
    ) {
        console.log(
            "Orquestrador > DebugAgent"
        );

        return await diagnose({
            message: normalizedMessage,
            onActivity:
                options.onActivity
        });
    }

    if (
        wantsCodeReview(
            normalized
        )
    ) {
        console.log(
            "Orquestrador > CodeReviewAgent"
        );

        return await reviewCode({
            message: normalizedMessage,
            onActivity:
                options.onActivity
        });
    }

    const implementationFollowUp =
        await handleImplementationFollowUp({
            message: normalizedMessage,
            onActivity:
                options.onActivity,
            generateImplementation:
                options.generateImplementation,
            transactionFailureAfter:
                options.transactionFailureAfter,
            reviewImplementation:
                options.reviewImplementation
        });

    if (implementationFollowUp.handled) {
        console.log(
            "Orquestrador > ImplementationAgent (plano pendente)"
        );

        return implementationFollowUp.response;
    }

    if (
        wantsImplementation(
            normalized
        )
    ) {
        console.log(
            "Orquestrador > ImplementationAgent"
        );

        return await planImplementation({
            message: normalizedMessage,
            onActivity:
                options.onActivity
        });
    }

    const deterministic =
        await runDeterministicAction(
            normalizedMessage,
            projectRoot
        );

    if (
        deterministic.handled
    ) {
        console.log(
            "Orquestrador > resposta local"
        );

        return deterministic.response;
    }

    console.log(
        "Orquestrador > usando LLM uma única vez"
    );

    const messages = [
        {
            role: "system",
            content:
                buildOneShotSystemPrompt(
                    projectRoot
                )
        },
        ...compactHistory(
            history
        ),
        {
            role: "user",
            content:
                normalizedMessage
        }
    ];

    return await chat(
        messages
    );
}


module.exports = {
    processMessage
};
