const path = require("path");

const {
    getProjectRoot
} = require("../electron/project-root");

const {
    readProjectFileRange,
    searchProjectFilesByName,
    searchProjectText
} = require("../electron/project-files");


const MAX_SEARCH_TERMS = 4;
const MAX_RESULTS_PER_TERM = 8;
const MAX_FILES_TO_READ = 4;
const CONTEXT_LINES_BEFORE = 8;
const CONTEXT_LINE_COUNT = 28;

const GENERIC_TERMS = new Set([
    "api",
    "bug",
    "codigo",
    "erro",
    "error",
    "falha",
    "investigue",
    "problema",
    "rota"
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
        createdAt:
            new Date().toISOString()
    };

    console.log(
        `${agent} > ${message}`
    );

    if (
        typeof onActivity === "function"
    ) {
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
        .toLowerCase();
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


function extractSignals(message) {
    const terms = [];
    const filePaths = [];
    const routes = [];
    const errorMessages = [];

    const filePattern =
        /(?:^|[\s"'`(])([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*\.[A-Za-z0-9_-]+)(?=$|[\s"'`)?,;:])/g;

    for (const match of message.matchAll(filePattern)) {
        addUnique(filePaths, match[1]);
    }

    const routePattern =
        /(?:^|\s)(\/[A-Za-z0-9_~!$&'()*+,;=:@%.-]+(?:\/[A-Za-z0-9_~!$&'()*+,;=:@%.-]+)*)/g;

    for (const match of message.matchAll(routePattern)) {
        addUnique(
            routes,
            match[1].replace(/[.,;:!?]+$/, "")
        );
    }

    const quotedPattern = /["'`]([^"'`]{3,160})["'`]/g;

    for (const match of message.matchAll(quotedPattern)) {
        const value = match[1].trim();

        if (
            /(?:error|erro|exception|typeerror|referenceerror|fatal|failed|falha)/i.test(value)
        ) {
            addUnique(errorMessages, value);
        }
    }

    const explicitErrors = message.match(
        /(?:TypeError|ReferenceError|SyntaxError|RangeError|[A-Za-z]+Exception)(?::\s*[^\n.!?]{1,140})?/gi
    ) || [];

    for (const value of explicitErrors) {
        addUnique(errorMessages, value);
    }

    for (const route of routes) {
        addUnique(terms, route);

        const segments = route
            .split("/")
            .filter(Boolean)
            .reverse();

        if (segments[0]) {
            addUnique(terms, segments[0]);
        }
    }

    for (const errorMessage of errorMessages) {
        addUnique(terms, errorMessage);
    }

    const normalized = normalizeText(message);
    const words = normalized.match(/[a-z_][a-z0-9_-]{3,}/g) || [];
    const stopWords = new Set([
        "dando", "descubra", "esta", "gerando", "investigar",
        "investigue", "minha", "porque", "retornando", "salvar",
        "sobre", "funciona", "parou"
    ]);

    for (const word of words) {
        if (
            terms.length >= MAX_SEARCH_TERMS ||
            GENERIC_TERMS.has(word) ||
            stopWords.has(word) ||
            /^\d+$/.test(word)
        ) {
            continue;
        }

        addUnique(terms, word);
    }

    return {
        filePaths,
        routes,
        errorMessages,
        terms: terms.slice(0, MAX_SEARCH_TERMS)
    };
}


function compactLine(text) {
    return text
        .replace(/\s+/g, " ")
        .trim();
}


async function inspectFile(relativePath, lineNumber = 1) {
    const startLine = Math.max(
        1,
        lineNumber - CONTEXT_LINES_BEFORE
    );

    try {
        const result = await readProjectFileRange(
            relativePath,
            startLine,
            CONTEXT_LINE_COUNT
        );

        return {
            success: true,
            relativePath: result.relativePath,
            startLine: result.startLine,
            endLine: result.endLine,
            lines: result.lines
        };
    } catch (error) {
        return {
            success: false,
            relativePath,
            error: error.message,
            lines: []
        };
    }
}


function findSuspiciousLines(fileReads) {
    const suspiciousPattern =
        /\b(?:throw|catch|error|exception|abort|die|fail|status\s*\(\s*500|http_response_code\s*\(\s*500)\b/i;
    const results = [];

    for (const file of fileReads) {
        if (!file.success) {
            continue;
        }

        for (const line of file.lines) {
            if (suspiciousPattern.test(line.content)) {
                results.push({
                    relativePath: file.relativePath,
                    lineNumber: line.lineNumber,
                    content: compactLine(line.content)
                });
            }
        }
    }

    return results.slice(0, 6);
}


function buildReport({
    projectRoot,
    signals,
    searchHits,
    fileReads,
    suspiciousLines
}) {
    const confirmed = [];
    const evidence = [];

    if (signals.routes.length > 0) {
        confirmed.push(
            `A solicitação menciona a rota ${signals.routes.join(", ")}.`
        );
    }

    if (signals.errorMessages.length > 0) {
        confirmed.push(
            `A mensagem de erro informada é: ${signals.errorMessages.join("; ")}.`
        );
    }

    for (const hit of searchHits.slice(0, 8)) {
        evidence.push(
            `${hit.relativePath}:${hit.lineNumber} — ${compactLine(hit.content)}`
        );
    }

    for (const item of suspiciousLines) {
        const formatted =
            `${item.relativePath}:${item.lineNumber} — ${item.content}`;

        if (!evidence.includes(formatted)) {
            evidence.push(formatted);
        }
    }

    if (fileReads.some((file) => file.success)) {
        confirmed.push(
            `${fileReads.filter((file) => file.success).length} arquivo(s) relacionado(s) foram inspecionados em trechos limitados.`
        );
    }

    if (confirmed.length === 0) {
        confirmed.push(
            "A solicitação descreve um comportamento inesperado, mas não traz mensagem de erro, rota ou arquivo específico."
        );
    }

    let probableCause =
        "Não há evidência suficiente para apontar uma causa sem especulação.";
    let nextStep =
        "Forneça a mensagem completa do erro, o stack trace e os passos para reproduzir o problema.";

    if (suspiciousLines.length > 0) {
        const first = suspiciousLines[0];
        probableCause =
            `Há um ponto de tratamento ou geração de erro em ${first.relativePath}:${first.lineNumber}, mas a relação causal ainda precisa ser confirmada em execução.`;
        nextStep =
            `Reproduza o erro e compare o stack trace/log com ${first.relativePath}:${first.lineNumber}.`;
    } else if (searchHits.length > 0) {
        const first = searchHits[0];
        nextStep =
            `Inspecione o fluxo que chega a ${first.relativePath}:${first.lineNumber} e capture o erro completo durante a reprodução.`;
    }

    return [
        "DIAGNÓSTICO",
        "",
        `Projeto: ${path.basename(projectRoot)}`,
        "",
        "Confirmado:",
        ...confirmed.map((item) => `- ${item}`),
        "",
        "Evidências:",
        ...(evidence.length > 0
            ? evidence.map((item) => `- ${item}`)
            : ["- Nenhuma referência correspondente foi encontrada com os sinais disponíveis."]),
        "",
        "Causa provável:",
        probableCause,
        "",
        "Próximo passo:",
        nextStep
    ].join("\n");
}


async function diagnose({
    message,
    onActivity = null
} = {}) {
    if (
        typeof message !== "string" ||
        !message.trim()
    ) {
        throw new TypeError(
            "A mensagem de diagnóstico deve ser uma string válida."
        );
    }

    const startedAt = Date.now();
    const projectRoot = getProjectRoot();

    if (!projectRoot) {
        throw new Error(
            "Nenhum projeto ativo nesta sessão."
        );
    }

    emitActivity(
        onActivity,
        "DebugAgent",
        "Iniciando diagnóstico."
    );

    const signals = extractSignals(message);
    const candidates = [];
    const searchHits = [];

    emitActivity(
        onActivity,
        "SearchAgent",
        "Procurando referências relevantes.",
        { terms: signals.terms }
    );

    for (const relativePath of signals.filePaths) {
        addUnique(candidates, relativePath);
    }

    for (const term of signals.terms) {
        let result;

        try {
            result = await searchProjectText(
                term,
                MAX_RESULTS_PER_TERM
            );
        } catch {
            continue;
        }

        for (const hit of result.results) {
            searchHits.push(hit);
            addUnique(candidates, hit.relativePath);
        }

        if (candidates.length >= MAX_FILES_TO_READ) {
            break;
        }
    }

    if (candidates.length < MAX_FILES_TO_READ) {
        for (const term of signals.terms) {
            let result;

            try {
                result = searchProjectFilesByName(
                    term.replace(/^\//, ""),
                    MAX_RESULTS_PER_TERM
                );
            } catch {
                continue;
            }

            for (const hit of result.results) {
                addUnique(candidates, hit.relativePath);
            }

            if (candidates.length >= MAX_FILES_TO_READ) {
                break;
            }
        }
    }

    emitActivity(
        onActivity,
        "SearchAgent",
        `${candidates.length} arquivo(s) candidato(s) encontrado(s).`,
        { candidates: candidates.slice(0, MAX_FILES_TO_READ) }
    );

    const fileReads = [];

    for (const relativePath of candidates.slice(0, MAX_FILES_TO_READ)) {
        const matchingHit = searchHits.find(
            (hit) => hit.relativePath === relativePath
        );

        emitActivity(
            onActivity,
            "FileInspectorAgent",
            `Lendo trecho de ${relativePath}.`,
            { relativePath }
        );

        fileReads.push(
            await inspectFile(
                relativePath,
                matchingHit ? matchingHit.lineNumber : 1
            )
        );
    }

    emitActivity(
        onActivity,
        "DebugAgent",
        "Analisando evidências."
    );

    const suspiciousLines = findSuspiciousLines(fileReads);
    const report = buildReport({
        projectRoot,
        signals,
        searchHits,
        fileReads,
        suspiciousLines
    });
    const elapsedSeconds = (
        (Date.now() - startedAt) / 1000
    ).toFixed(2);

    emitActivity(
        onActivity,
        "ReportAgent",
        `Diagnóstico concluído em ${elapsedSeconds}s.`,
        {
            elapsedSeconds: Number(elapsedSeconds),
            filesRead: fileReads
                .filter((file) => file.success)
                .map((file) => file.relativePath),
            evidenceCount: searchHits.length
        }
    );

    return report;
}


module.exports = {
    diagnose,
    extractSignals
};
