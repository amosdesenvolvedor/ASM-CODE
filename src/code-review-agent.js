const path = require("path");

const {
    getProjectRoot
} = require("../electron/project-root");

const {
    listProjectDirectory,
    readProjectFileRange,
    searchProjectFilesByName
} = require("../electron/project-files");


const MAX_GENERAL_FILES = 6;
const MAX_RELATED_FILES = 2;
const GENERAL_READ_LINES = 160;
const SPECIFIC_READ_LINES = 200;
const MAX_FINDINGS = 24;

const PRIORITY_FILES = [
    "package.json",
    "composer.json",
    "app.js",
    "server.js",
    "index.js",
    "main.js",
    "app.ts",
    "server.ts",
    "index.ts",
    "main.ts",
    "app.py",
    "main.py"
];

const DISCOVERY_TERMS = [
    "route",
    "controller",
    "service",
    "handler",
    "middleware"
];

const ARCHITECTURE_DIRECTORIES = [
    "route",
    "controller",
    "service",
    "handler",
    "middleware",
    "src",
    "app"
];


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


function addUnique(list, value) {
    if (
        typeof value === "string" &&
        value.trim() &&
        !list.includes(value.trim())
    ) {
        list.push(value.trim());
    }
}


function extractRequestedFile(message) {
    const quoted = message.match(
        /["'`]([^"'`]+\.[A-Za-z0-9_-]+)["'`]/
    );

    if (quoted && quoted[1]) {
        return quoted[1].trim();
    }

    const match = message.match(
        /(?:^|\s)([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*\.[A-Za-z0-9_-]+)(?=$|[\s?!.:,;])/i
    );

    return match && match[1]
        ? match[1].trim()
        : null;
}


function referencesUnspecifiedFile(message) {
    const normalized = message
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase();

    return [
        "desse arquivo",
        "deste arquivo",
        "esse arquivo",
        "este arquivo",
        "nesse arquivo",
        "neste arquivo"
    ].some((term) => normalized.includes(term));
}


function compactLine(content) {
    return content
        .replace(/\s+/g, " ")
        .trim();
}


function redactEvidence(content) {
    return compactLine(content).replace(
        /((?:password|passwd|token|api[_-]?key|secret)\s*[:=]\s*["'])[^"']+(["'])/gi,
        "$1[REDACTED]$2"
    );
}


async function safeReadFile(
    relativePath,
    maxLines
) {
    try {
        const result = await readProjectFileRange(
            relativePath,
            1,
            maxLines
        );

        return {
            success: true,
            relativePath: result.relativePath,
            startLine: result.startLine,
            endLine: result.endLine,
            hasMore: result.hasMore,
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


function findRootFile(rootItems, fileName) {
    return rootItems.find((item) => {
        return (
            item &&
            item.type === "file" &&
            item.name.toLowerCase() === fileName.toLowerCase()
        );
    }) || null;
}


function discoverGeneralFiles() {
    const selected = [];
    const rootItems = listProjectDirectory("");

    for (const fileName of PRIORITY_FILES) {
        const item = findRootFile(rootItems, fileName);

        if (item) {
            addUnique(selected, item.relativePath);
        }

        if (selected.length >= MAX_GENERAL_FILES) {
            return selected;
        }
    }

    for (const directory of rootItems) {
        if (
            directory.type !== "directory" ||
            !ARCHITECTURE_DIRECTORIES.some(
                (term) =>
                    directory.name.toLowerCase().includes(term)
            )
        ) {
            continue;
        }

        let children;

        try {
            children = listProjectDirectory(
                directory.relativePath
            );
        } catch {
            continue;
        }

        for (const child of children) {
            if (child.type === "file") {
                addUnique(selected, child.relativePath);
            }

            if (selected.length >= MAX_GENERAL_FILES) {
                return selected;
            }
        }
    }

    for (const term of DISCOVERY_TERMS) {
        let result;

        try {
            result = searchProjectFilesByName(
                term,
                MAX_GENERAL_FILES
            );
        } catch {
            continue;
        }

        for (const item of result.results) {
            addUnique(selected, item.relativePath);

            if (selected.length >= MAX_GENERAL_FILES) {
                return selected;
            }
        }
    }

    if (selected.length === 0) {
        for (const item of rootItems) {
            if (item.type === "file") {
                addUnique(selected, item.relativePath);
            }

            if (selected.length >= MAX_GENERAL_FILES) {
                break;
            }
        }
    }

    return selected;
}


async function resolveSpecificFile(
    requestedFile,
    onInspect
) {
    if (requestedFile.includes("/")) {
        onInspect(requestedFile);

        const read = await safeReadFile(
            requestedFile,
            SPECIFIC_READ_LINES
        );

        if (read.success) {
            return {
                read,
                suggestions: [],
                ambiguous: false
            };
        }

        let suggestionResult;

        try {
            suggestionResult = searchProjectFilesByName(
                path.basename(requestedFile),
                5
            );
        } catch {
            suggestionResult = { results: [] };
        }

        return {
            read: null,
            suggestions: suggestionResult.results.map(
                (item) => item.relativePath
            ),
            ambiguous: false
        };
    }

    const baseName = path.basename(requestedFile);
    let searchResult;

    try {
        searchResult = searchProjectFilesByName(
            baseName,
            8
        );
    } catch {
        searchResult = { results: [] };
    }

    const exactMatches = searchResult.results.filter((item) => {
        return item.name.toLowerCase() === baseName.toLowerCase();
    });

    if (exactMatches.length === 1) {
        onInspect(
            exactMatches[0].relativePath
        );

        return {
            read: await safeReadFile(
                exactMatches[0].relativePath,
                SPECIFIC_READ_LINES
            ),
            suggestions: [],
            ambiguous: false
        };
    }

    return {
        read: null,
        suggestions: searchResult.results
            .slice(0, 5)
            .map((item) => item.relativePath),
        ambiguous: exactMatches.length > 1,
        exactMatches: exactMatches.map(
            (item) => item.relativePath
        )
    };
}


function extractRelativeImports(fileRead) {
    const imports = [];
    const parentDirectory = path.dirname(
        fileRead.relativePath
    );
    const sourceExtension = path.extname(
        fileRead.relativePath
    );
    const importPattern =
        /(?:require\s*\(\s*["'](\.[^"']+)["']\s*\)|from\s+["'](\.[^"']+)["'])/g;

    for (const line of fileRead.lines) {
        for (const match of line.content.matchAll(importPattern)) {
            const imported = match[1] || match[2];
            const resolved = path.normalize(
                path.join(parentDirectory, imported)
            );

            if (!path.extname(resolved)) {
                if (
                    sourceExtension === ".js" ||
                    sourceExtension === ".ts"
                ) {
                    addUnique(
                        imports,
                        `${resolved}${sourceExtension}`
                    );
                } else {
                    addUnique(imports, `${resolved}.js`);
                    addUnique(imports, `${resolved}.ts`);
                }
            } else {
                addUnique(imports, resolved);
            }
        }
    }

    return imports;
}


async function readRelatedFiles(
    primaryRead,
    onInspect
) {
    const related = [];
    const candidates = extractRelativeImports(primaryRead);

    for (const candidate of candidates) {
        if (related.length >= MAX_RELATED_FILES) {
            break;
        }

        onInspect(candidate);

        const read = await safeReadFile(
            candidate,
            GENERAL_READ_LINES
        );

        if (read.success) {
            related.push(read);
        }
    }

    return related;
}


function makeFinding({
    severity,
    title,
    file,
    lineNumber,
    evidence,
    impact,
    recommendation
}) {
    return {
        severity,
        title,
        file,
        lineNumber,
        evidence: redactEvidence(evidence),
        impact,
        recommendation
    };
}


function addFinding(findings, finding) {
    if (findings.length >= MAX_FINDINGS) {
        return;
    }

    const duplicate = findings.some((item) => {
        return (
            item.title === finding.title &&
            item.file === finding.file &&
            item.lineNumber === finding.lineNumber
        );
    });

    if (!duplicate) {
        findings.push(finding);
    }
}


function findEmptyCatch(lines, index) {
    const current = lines[index].content;

    if (/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(current)) {
        return true;
    }

    if (!/catch\s*(?:\([^)]*\))?\s*\{\s*$/.test(current)) {
        return false;
    }

    for (
        let nextIndex = index + 1;
        nextIndex < Math.min(lines.length, index + 4);
        nextIndex += 1
    ) {
        const next = lines[nextIndex].content.trim();

        if (!next || next.startsWith("//")) {
            continue;
        }

        return next === "}" || next === "};";
    }

    return false;
}


function findLargeFunctions(fileRead, findings) {
    const lines = fileRead.lines;

    for (let index = 0; index < lines.length; index += 1) {
        const content = lines[index].content;
        const isFunctionStart =
            /^\s*(?:async\s+)?function\s+[A-Za-z_$][\w$]*\s*\(/.test(content) ||
            /^\s*(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/.test(content);

        if (!isFunctionStart) {
            continue;
        }

        let balance = 0;
        let foundOpeningBrace = false;

        for (let end = index; end < lines.length; end += 1) {
            const inspected = lines[end].content;
            const openings = (inspected.match(/\{/g) || []).length;
            const closings = (inspected.match(/\}/g) || []).length;

            if (openings > 0) {
                foundOpeningBrace = true;
            }

            balance += openings - closings;

            if (
                foundOpeningBrace &&
                balance <= 0
            ) {
                const length = end - index + 1;

                if (length > 60) {
                    addFinding(findings, makeFinding({
                        severity: "MÉDIO",
                        title: "Função extensa",
                        file: fileRead.relativePath,
                        lineNumber: lines[index].lineNumber,
                        evidence:
                            `${compactLine(content)} (${length} linhas no trecho analisado)`,
                        impact:
                            "Funções longas tendem a dificultar testes, leitura e manutenção.",
                        recommendation:
                            "Avaliar a separação em responsabilidades menores, preservando o comportamento atual."
                    }));
                }

                index = end;
                break;
            }
        }
    }
}


function analyzeFile(fileRead, findings) {
    const importOccurrences = new Map();
    let commentLines = 0;

    for (let index = 0; index < fileRead.lines.length; index += 1) {
        const line = fileRead.lines[index];
        const content = line.content;
        const trimmed = content.trim();
        const common = {
            file: fileRead.relativePath,
            lineNumber: line.lineNumber,
            evidence: content
        };

        if (
            trimmed.startsWith("//") ||
            trimmed.startsWith("/*") ||
            trimmed.startsWith("*")
        ) {
            commentLines += 1;
        }

        if (/\b(?:TODO|FIXME)\b/i.test(content)) {
            addFinding(findings, makeFinding({
                ...common,
                severity: "BAIXO",
                title: "Pendência registrada no código",
                impact:
                    "A pendência pode representar trabalho incompleto ou dívida técnica.",
                recommendation:
                    "Registrar a pendência no fluxo de trabalho e removê-la do código quando resolvida."
            }));
        }

        if (/\bconsole\.log\s*\(/.test(content)) {
            addFinding(findings, makeFinding({
                ...common,
                severity: "BAIXO",
                title: "Log de depuração em código de aplicação",
                impact:
                    "Pode gerar ruído, expor dados no console ou dificultar observabilidade estruturada.",
                recommendation:
                    "Remover o log de depuração ou substituí-lo pelo mecanismo de logging do projeto."
            }));
        }

        if (findEmptyCatch(fileRead.lines, index)) {
            addFinding(findings, makeFinding({
                ...common,
                severity: "MÉDIO",
                title: "Bloco catch vazio",
                impact:
                    "Falhas podem ser ocultadas sem registro ou tratamento observável.",
                recommendation:
                    "Tratar, registrar ou propagar o erro de maneira explícita."
            }));
        }

        if (/\beval\s*\(/.test(content)) {
            addFinding(findings, makeFinding({
                ...common,
                severity: "ALTO",
                title: "Uso de eval",
                impact:
                    "Se o conteúdo avaliado puder ser influenciado externamente, há risco de execução de código não confiável.",
                recommendation:
                    "Substituir por parsing ou despacho explícito apropriado ao formato esperado."
            }));
        }

        if (/\bnew\s+Function\s*\(/.test(content)) {
            addFinding(findings, makeFinding({
                ...common,
                severity: "ALTO",
                title: "Construção dinâmica de função",
                impact:
                    "Se o texto vier de fonte não confiável, pode permitir execução de código arbitrário.",
                recommendation:
                    "Evitar Function dinâmica e usar operações explicitamente permitidas."
            }));
        }

        if (
            /\bchild_process\s*\.\s*exec\s*\(/.test(content) ||
            /\bexec\s*\(.*(?:\$\{|\+|request|req\.|input|params|body)/.test(content)
        ) {
            addFinding(findings, makeFinding({
                ...common,
                severity: "ALTO",
                title: "Comando de shell potencialmente dinâmico",
                impact:
                    "Se partes do comando vierem de entrada não confiável, pode haver injeção de comandos.",
                recommendation:
                    "Preferir spawn/execFile sem shell e validar argumentos com uma allowlist."
            }));
        }

        if (/\bshell\s*:\s*true\b/.test(content)) {
            addFinding(findings, makeFinding({
                ...common,
                severity: "ALTO",
                title: "Execução com shell habilitado",
                impact:
                    "Argumentos dinâmicos podem adquirir semântica de shell e ampliar risco de injeção.",
                recommendation:
                    "Desabilitar shell e passar executável e argumentos separadamente."
            }));
        }

        if (
            /\b(?:query|execute)\s*\(.*(?:\+|`[^`]*\$\{)/i.test(content) ||
            /\b(?:sql|query)\s*=.*(?:\+|`[^`]*\$\{)/i.test(content)
        ) {
            addFinding(findings, makeFinding({
                ...common,
                severity: "ALTO",
                title: "SQL construído dinamicamente",
                impact:
                    "Se valores interpolados vierem de entrada não confiável, há risco de SQL Injection.",
                recommendation:
                    "Usar parâmetros preparados fornecidos pelo driver de banco."
            }));
        }

        if (
            /\b(?:password|passwd|token|api[_-]?key|secret)\s*[:=]\s*["'][^"']{4,}["']/i.test(content) &&
            !/process\.env|example|placeholder|changeme|test/i.test(content)
        ) {
            addFinding(findings, makeFinding({
                ...common,
                severity: "ALTO",
                title: "Credencial aparente definida no código",
                impact:
                    "Um valor sensível versionado pode ser exposto a todos que acessam o código ou histórico.",
                recommendation:
                    "Confirmar se o valor é real, removê-lo do código e carregá-lo de configuração segura."
            }));
        }

        if (
            /\b(?:host|baseUrl|baseURL|endpoint|url)\s*[:=]\s*["']https?:\/\//.test(content) &&
            !/localhost|127\.0\.0\.1|example\./i.test(content)
        ) {
            addFinding(findings, makeFinding({
                ...common,
                severity: "BAIXO",
                title: "Endpoint fixo no código",
                impact:
                    "Configuração fixa dificulta alternar ambientes sem modificar o código.",
                recommendation:
                    "Avaliar mover o endpoint para a configuração do ambiente."
            }));
        }

        if (/\b(?:debug|APP_DEBUG)\s*[:=]\s*true\b/i.test(content)) {
            addFinding(findings, makeFinding({
                ...common,
                severity: "MÉDIO",
                title: "Modo de depuração habilitado",
                impact:
                    "Em produção, depuração pode aumentar logs ou revelar informações internas.",
                recommendation:
                    "Controlar o modo de depuração por ambiente e mantê-lo desabilitado em produção."
            }));
        }

        if (/^(?:const|let|var)\s+.+require\s*\(|^import\s+/.test(trimmed)) {
            const normalizedImport = trimmed.replace(/\s+/g, " ");
            const previousLine = importOccurrences.get(normalizedImport);

            if (previousLine) {
                addFinding(findings, makeFinding({
                    ...common,
                    severity: "BAIXO",
                    title: "Importação repetida",
                    evidence:
                        `${content} (também encontrada na linha ${previousLine})`,
                    impact:
                        "A repetição adiciona ruído e pode indicar organização inconsistente do módulo.",
                    recommendation:
                        "Manter uma única importação e reutilizar a referência."
                }));
            } else {
                importOccurrences.set(
                    normalizedImport,
                    line.lineNumber
                );
            }
        }
    }

    if (
        fileRead.lines.length >= 40 &&
        commentLines / fileRead.lines.length > 0.35
    ) {
        addFinding(findings, makeFinding({
            severity: "INFORMATIVO",
            title: "Alta proporção de comentários no trecho",
            file: fileRead.relativePath,
            lineNumber: fileRead.startLine,
            evidence:
                `${commentLines} de ${fileRead.lines.length} linhas lidas são comentários isolados.`,
            impact:
                "Pode indicar documentação útil, mas também código antigo comentado ou excesso de explicação.",
            recommendation:
                "Revisar se os comentários continuam atuais e remover código desativado, se houver."
        }));
    }

    if (fileRead.hasMore) {
        addFinding(findings, makeFinding({
            severity: "INFORMATIVO",
            title: "Arquivo maior que o trecho revisado",
            file: fileRead.relativePath,
            lineNumber: null,
            evidence:
                `A leitura foi limitada às primeiras ${fileRead.endLine} linhas e há conteúdo adicional.`,
            impact:
                "Achados existentes após o limite de leitura podem não aparecer nesta revisão.",
            recommendation:
                "Fazer uma revisão específica de regiões adicionais se este arquivo for crítico."
        }));
    }

    findLargeFunctions(fileRead, findings);
}


function formatFinding(finding, index) {
    return [
        `${index + 1}. [${finding.severity}] ${finding.title}`,
        "",
        "Arquivo:",
        finding.file,
        ...(finding.lineNumber
            ? ["", "Linha/região:", `linha ${finding.lineNumber}`]
            : []),
        "",
        "Evidência:",
        finding.evidence,
        "",
        "Impacto:",
        finding.impact,
        "",
        "Recomendação:",
        finding.recommendation
    ].join("\n");
}


function buildMissingFileReport({
    projectRoot,
    requestedFile,
    resolution
}) {
    const details = resolution.ambiguous
        ? [
            `Foram encontrados vários arquivos chamados ${path.basename(requestedFile)}:`,
            ...resolution.exactMatches.map((item) => `- ${item}`),
            "Informe o caminho relativo exato para evitar revisar o arquivo errado."
        ]
        : [
            `O arquivo solicitado não foi encontrado: ${requestedFile}`,
            ...(resolution.suggestions.length > 0
                ? [
                    "",
                    "Arquivos de nome semelhante:",
                    ...resolution.suggestions.map((item) => `- ${item}`)
                ]
                : [])
        ];

    return [
        "REVISÃO DE CÓDIGO",
        "",
        `Projeto: ${path.basename(projectRoot)}`,
        "",
        "Escopo analisado:",
        "- Nenhum arquivo.",
        "",
        "Resumo:",
        ...details,
        "",
        "ACHADOS",
        "",
        "Nenhuma análise estática foi executada porque o arquivo exato não foi localizado.",
        "",
        "LIMITAÇÕES DA REVISÃO",
        "",
        "- Nenhum arquivo foi lido.",
        "- Nenhum arquivo alternativo foi escolhido automaticamente.",
        "",
        "PRÓXIMOS PASSOS",
        "",
        `- Informe o caminho correto de ${path.basename(requestedFile)}.`
    ].join("\n");
}


function buildUnspecifiedFileReport(projectRoot) {
    return [
        "REVISÃO DE CÓDIGO",
        "",
        `Projeto: ${path.basename(projectRoot)}`,
        "",
        "Escopo analisado:",
        "- Nenhum arquivo.",
        "",
        "Resumo:",
        "A solicitação referencia um arquivo, mas não informa seu caminho.",
        "",
        "ACHADOS",
        "",
        "Nenhuma análise estática foi executada sem um arquivo identificado.",
        "",
        "LIMITAÇÕES DA REVISÃO",
        "",
        "- Nenhum arquivo foi lido.",
        "- Nenhum arquivo foi escolhido automaticamente.",
        "",
        "PRÓXIMOS PASSOS",
        "",
        "- Informe o caminho relativo do arquivo que deve ser revisado."
    ].join("\n");
}


function buildReviewReport({
    projectRoot,
    fileReads,
    findings
}) {
    const severityCounts = new Map();

    for (const finding of findings) {
        severityCounts.set(
            finding.severity,
            (severityCounts.get(finding.severity) || 0) + 1
        );
    }

    const summary = findings.length === 0
        ? "Nenhum problema objetivo foi identificado nos arquivos analisados."
        : `${findings.length} achado(s) objetivo(s) ou heurístico(s) foram registrados: ${[
            "CRÍTICO", "ALTO", "MÉDIO", "BAIXO", "INFORMATIVO"
        ]
            .filter((severity) => severityCounts.has(severity))
            .map((severity) => `${severity}: ${severityCounts.get(severity)}`)
            .join(", ")}.`;

    const hasDynamicExecution = findings.some((finding) => {
        return (
            finding.title === "Uso de eval" ||
            finding.title === "Construção dinâmica de função" ||
            finding.title === "Comando de shell potencialmente dinâmico"
        );
    });

    const positives = [];

    if (!hasDynamicExecution) {
        positives.push(
            "Nos trechos analisados não foram encontradas chamadas a eval, Function dinâmica ou comando de shell claramente dinâmico."
        );
    }

    if (!findings.some((finding) => finding.title === "Credencial aparente definida no código")) {
        positives.push(
            "Nenhuma credencial aparente foi identificada nos trechos analisados."
        );
    }

    return [
        "REVISÃO DE CÓDIGO",
        "",
        `Projeto: ${path.basename(projectRoot)}`,
        "",
        "Escopo analisado:",
        ...fileReads.map((file) => `- ${file.relativePath}`),
        "",
        "Resumo:",
        summary,
        "",
        "ACHADOS",
        "",
        ...(findings.length > 0
            ? findings.map(formatFinding)
            : ["Nenhum problema objetivo foi identificado nos arquivos analisados."]),
        "",
        "PONTOS POSITIVOS CONFIRMADOS",
        "",
        ...positives.map((item) => `- ${item}`),
        "",
        "LIMITAÇÕES DA REVISÃO",
        "",
        `- Foram analisados ${fileReads.length} arquivo(s).`,
        "- A análise é baseada somente nos trechos listados no escopo.",
        "- Esta revisão não representa auditoria integral do projeto nem prova ausência de bugs ou vulnerabilidades.",
        "",
        "PRÓXIMOS PASSOS",
        "",
        ...(findings.length > 0
            ? ["- Validar primeiro os achados de maior severidade no contexto de execução."]
            : ["- Ampliar o escopo somente para módulos críticos ou fluxos que precisem de maior confiança."])
    ].join("\n");
}


async function reviewCode({
    message,
    onActivity = null
} = {}) {
    if (
        typeof message !== "string" ||
        !message.trim()
    ) {
        throw new TypeError(
            "A mensagem de revisão deve ser uma string válida."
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
        "CodeReviewAgent",
        "Iniciando revisão."
    );

    const requestedFile = extractRequestedFile(message);
    let fileReads = [];
    const announceFileRead = (relativePath) => {
        emitActivity(
            onActivity,
            "FileInspectorAgent",
            `Lendo ${relativePath}.`,
            { relativePath }
        );
    };

    emitActivity(
        onActivity,
        "CodeDiscoveryAgent",
        requestedFile
            ? `Localizando ${requestedFile}.`
            : "Localizando arquivos relevantes.",
        { requestedFile }
    );

    if (
        !requestedFile &&
        referencesUnspecifiedFile(message)
    ) {
        const report = buildUnspecifiedFileReport(
            projectRoot
        );
        const elapsedSeconds = (
            (Date.now() - startedAt) / 1000
        ).toFixed(2);

        emitActivity(
            onActivity,
            "ReportAgent",
            `Revisão concluída em ${elapsedSeconds}s.`,
            { filesRead: [], elapsedSeconds: Number(elapsedSeconds) }
        );

        return report;
    }

    if (requestedFile) {
        const resolution = await resolveSpecificFile(
            requestedFile,
            announceFileRead
        );

        if (!resolution.read || !resolution.read.success) {
            const report = buildMissingFileReport({
                projectRoot,
                requestedFile,
                resolution
            });
            const elapsedSeconds = (
                (Date.now() - startedAt) / 1000
            ).toFixed(2);

            emitActivity(
                onActivity,
                "ReportAgent",
                `Revisão concluída em ${elapsedSeconds}s.`,
                { filesRead: [], elapsedSeconds: Number(elapsedSeconds) }
            );

            return report;
        }

        fileReads.push(resolution.read);

        const relatedReads = await readRelatedFiles(
            resolution.read,
            announceFileRead
        );

        fileReads.push(...relatedReads);
    } else {
        const selectedFiles = discoverGeneralFiles();

        for (const relativePath of selectedFiles) {
            announceFileRead(relativePath);

            const read = await safeReadFile(
                relativePath,
                GENERAL_READ_LINES
            );

            if (read.success) {
                fileReads.push(read);
            }
        }
    }

    emitActivity(
        onActivity,
        "CodeDiscoveryAgent",
        `${fileReads.length} arquivo(s) selecionado(s).`,
        {
            files: fileReads.map((file) => file.relativePath)
        }
    );

    emitActivity(
        onActivity,
        "StaticAnalysisAgent",
        "Executando verificações locais."
    );

    const findings = [];

    for (const fileRead of fileReads) {
        analyzeFile(fileRead, findings);
    }

    emitActivity(
        onActivity,
        "CodeReviewAgent",
        "Avaliando evidências.",
        { findingCount: findings.length }
    );

    const report = buildReviewReport({
        projectRoot,
        fileReads,
        findings
    });
    const elapsedSeconds = (
        (Date.now() - startedAt) / 1000
    ).toFixed(2);

    emitActivity(
        onActivity,
        "ReportAgent",
        `Revisão concluída em ${elapsedSeconds}s.`,
        {
            elapsedSeconds: Number(elapsedSeconds),
            filesRead: fileReads.map((file) => file.relativePath),
            findingCount: findings.length
        }
    );

    return report;
}


module.exports = {
    extractRequestedFile,
    reviewCode
};
