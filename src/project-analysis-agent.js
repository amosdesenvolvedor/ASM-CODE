const path = require("path");

const {
    getProjectRoot
} = require("../electron/project-root");

const {
    listProjectDirectory,
    readProjectFileRange,
    searchProjectFilesByName
} = require("../electron/project-files");


const MAX_FILES_TO_READ = 5;
const MAX_LINES_PER_FILE = 35;
const MAX_ENTRY_FILES = 2;


const PRIORITY_FILES = [
    "README.md",
    "package.json",
    "composer.json",
    "requirements.txt",
    "pyproject.toml",
    "docker-compose.yml",
    "docker-compose.yaml",
    "Dockerfile",
    ".env.example",
    "vite.config.js",
    "vite.config.ts",
    "tsconfig.json"
];


const ENTRY_FILE_NAMES = [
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


function findRootItem(
    rootItems,
    fileName
) {
    return (
        rootItems.find(
            (item) => {
                return (
                    item &&
                    item.type === "file" &&
                    item.name === fileName
                );
            }
        ) || null
    );
}


function addUniqueFile(
    list,
    relativePath
) {
    if (
        typeof relativePath !== "string" ||
        !relativePath.trim()
    ) {
        return;
    }

    if (
        !list.includes(
            relativePath
        )
    ) {
        list.push(
            relativePath
        );
    }
}


function normalizeText(text) {
    if (
        typeof text !== "string"
    ) {
        return "";
    }

    return text
        .toLowerCase()
        .replace(/\s+/g, " ")
        .trim();
}


function compactLine(text) {
    if (
        typeof text !== "string"
    ) {
        return "";
    }

    return text
        .replace(/\s+/g, " ")
        .trim();
}


async function safeReadFile(
    relativePath,
    maxLines =
        MAX_LINES_PER_FILE
) {
    try {
        const result =
            await readProjectFileRange(
                relativePath,
                1,
                maxLines
            );

        const usefulLines =
            result.lines
                .map((line) => {
                    return {
                        lineNumber:
                            line.lineNumber,

                        content:
                            compactLine(
                                line.content
                            )
                    };
                })
                .filter((line) => {
                    return (
                        line.content.length > 0
                    );
                });

        return {
            success: true,

            relativePath:
                result.relativePath,

            startLine:
                result.startLine,

            endLine:
                result.endLine,

            hasMore:
                result.hasMore,

            lines:
                usefulLines,

            content:
                usefulLines
                    .map((line) => {
                        return (
                            `${line.lineNumber}: ` +
                            line.content
                        );
                    })
                    .join("\n")
        };
    } catch (error) {
        return {
            success: false,

            relativePath,

            lines: [],

            content: "",

            error:
                error.message
        };
    }
}


async function discoverEntryFiles(
    rootItems
) {
    const results = [];

    for (
        const fileName of
        ENTRY_FILE_NAMES
    ) {
        if (
            results.length >=
            MAX_ENTRY_FILES
        ) {
            break;
        }

        const rootMatch =
            findRootItem(
                rootItems,
                fileName
            );

        if (rootMatch) {
            addUniqueFile(
                results,
                rootMatch.relativePath
            );
        }
    }

    if (
        results.length >=
        MAX_ENTRY_FILES
    ) {
        return results;
    }

    for (
        const fileName of
        ENTRY_FILE_NAMES
    ) {
        if (
            results.length >=
            MAX_ENTRY_FILES
        ) {
            break;
        }

        let searchResult;

        try {
            searchResult =
                searchProjectFilesByName(
                    fileName,
                    3
                );
        } catch {
            continue;
        }

        if (
            !searchResult ||
            !Array.isArray(
                searchResult.results
            )
        ) {
            continue;
        }

        for (
            const item of
            searchResult.results
        ) {
            if (
                results.length >=
                MAX_ENTRY_FILES
            ) {
                break;
            }

            if (
                item &&
                typeof item.relativePath ===
                    "string"
            ) {
                addUniqueFile(
                    results,
                    item.relativePath
                );
            }
        }
    }

    return results;
}


function detectTechnologies(
    rootItems,
    fileReads
) {
    const technologies =
        new Set();

    const rootNames =
        new Set(
            rootItems.map(
                (item) =>
                    item.name
                        .toLowerCase()
            )
        );

    const allContent =
        normalizeText(
            fileReads
                .filter(
                    (file) =>
                        file.success
                )
                .map(
                    (file) =>
                        file.content
                )
                .join("\n")
        );


    if (
        rootNames.has(
            "package.json"
        )
    ) {
        technologies.add(
            "Node.js / JavaScript"
        );
    }


    if (
        rootNames.has(
            "composer.json"
        ) ||
        allContent.includes(
            "php:"
        ) ||
        allContent.includes(
            "php "
        )
    ) {
        technologies.add(
            "PHP"
        );
    }


    if (
        rootNames.has(
            "requirements.txt"
        ) ||
        rootNames.has(
            "pyproject.toml"
        )
    ) {
        technologies.add(
            "Python"
        );
    }


    if (
        rootNames.has(
            "docker-compose.yml"
        ) ||
        rootNames.has(
            "docker-compose.yaml"
        ) ||
        rootNames.has(
            "dockerfile"
        )
    ) {
        technologies.add(
            "Docker"
        );
    }


    if (
        allContent.includes(
            "mysql"
        )
    ) {
        technologies.add(
            "MySQL"
        );
    }


    if (
        allContent.includes(
            "mariadb"
        )
    ) {
        technologies.add(
            "MariaDB"
        );
    }


    if (
        allContent.includes(
            "postgres"
        )
    ) {
        technologies.add(
            "PostgreSQL"
        );
    }

    if (
        allContent.includes(
            "mongodb"
        )
    ) {
        technologies.add(
            "MongoDB"
        );
    }


    if (
        allContent.includes(
            "express"
        )
    ) {
        technologies.add(
            "Express"
        );
    }


    if (
        allContent.includes(
            "react"
        )
    ) {
        technologies.add(
            "React"
        );
    }


    if (
        allContent.includes(
            "vite"
        )
    ) {
        technologies.add(
            "Vite"
        );
    }


    if (
        allContent.includes(
            "typescript"
        )
    ) {
        technologies.add(
            "TypeScript"
        );
    }


    if (
        allContent.includes(
            "nginx"
        )
    ) {
        technologies.add(
            "Nginx"
        );
    }


    if (
        allContent.includes(
            "apache"
        )
    ) {
        technologies.add(
            "Apache"
        );
    }


    return Array.from(
        technologies
    );
}


function detectInfrastructure(
    rootItems,
    fileReads
) {
    const infrastructure =
        new Set();

    const rootNames =
        new Set(
            rootItems.map(
                (item) =>
                    item.name
                        .toLowerCase()
            )
        );

    const allContent =
        normalizeText(
            fileReads
                .filter(
                    (file) =>
                        file.success
                )
                .map(
                    (file) =>
                        file.content
                )
                .join("\n")
        );


    if (
        rootNames.has(
            "docker-compose.yml"
        ) ||
        rootNames.has(
            "docker-compose.yaml"
        )
    ) {
        infrastructure.add(
            "Docker Compose"
        );
    }


    if (
        rootNames.has(
            "dockerfile"
        )
    ) {
        infrastructure.add(
            "Dockerfile"
        );
    }


    if (
        allContent.includes(
            "mysql"
        )
    ) {
        infrastructure.add(
            "MySQL"
        );
    }


    if (
        allContent.includes(
            "mariadb"
        )
    ) {
        infrastructure.add(
            "MariaDB"
        );
    }


    if (
        allContent.includes(
            "postgres"
        )
    ) {
        infrastructure.add(
            "PostgreSQL"
        );
    }


    if (
        allContent.includes(
            "phpmyadmin"
        )
    ) {
        infrastructure.add(
            "phpMyAdmin"
        );
    }


    if (
        allContent.includes(
            "nginx"
        )
    ) {
        infrastructure.add(
            "Nginx"
        );
    }


    if (
        allContent.includes(
            "apache"
        )
    ) {
        infrastructure.add(
            "Apache"
        );
    }


    if (
        allContent.includes(
            "redis"
        )
    ) {
        infrastructure.add(
            "Redis"
        );
    }


    return Array.from(
        infrastructure
    );
}


function isMarkdownTableOfContentsLine(
    line
) {
    if (
        typeof line !== "string"
    ) {
        return false;
    }

    const trimmed =
        line.trim();

    if (!trimmed) {
        return false;
    }


    /*
    Exemplos ignorados:

    - [Stack do projeto](#stack-do-projeto)
    * [Instalação](#instalacao)
    + [Deploy](#deploy)
    [Pré-requisitos](#pre-requisitos)
    */

    if (
        /^[-*+]\s+\[[^\]]+\]\(#[^)]+\)\s*$/i
            .test(trimmed)
    ) {
        return true;
    }


    if (
        /^\[[^\]]+\]\(#[^)]+\)\s*$/i
            .test(trimmed)
    ) {
        return true;
    }


    return false;
}


function isMarkdownBadgeLine(
    line
) {
    if (
        typeof line !== "string"
    ) {
        return false;
    }

    const trimmed =
        line.trim();


    /*
    Exemplos:

    ![Build](...)
    [![License](...)](...)
    */

    if (
        /^!\[[^\]]*\]\([^)]+\)/i
            .test(trimmed)
    ) {
        return true;
    }


    if (
        /^\[!\[[^\]]*\]\([^)]+\)\]\([^)]+\)/i
            .test(trimmed)
    ) {
        return true;
    }


    return false;
}


function isMarkdownNavigationLine(
    line
) {
    if (
        typeof line !== "string"
    ) {
        return false;
    }

    const trimmed =
        line.trim();

    if (!trimmed) {
        return false;
    }


    /*
    Links Markdown isolados não devem
    ser tratados como descrição.

    Exemplo:

    [Documentação](docs/README.md)
    */

    if (
        /^\[[^\]]+\]\([^)]+\)\s*$/i
            .test(trimmed)
    ) {
        return true;
    }


    /*
    Também evita linhas contendo somente
    uma URL.
    */

    if (
        /^https?:\/\/\S+$/i
            .test(trimmed)
    ) {
        return true;
    }


    return false;
}


function extractReadmeDescription(
    readmeFile
) {
    if (
        !readmeFile ||
        !readmeFile.success ||
        !Array.isArray(
            readmeFile.lines
        )
    ) {
        return "";
    }


    const usefulLines = [];

    let insideCodeBlock = false;


    for (
        const line of
        readmeFile.lines
    ) {
        const text =
            compactLine(
                line.content
            );

        if (!text) {
            continue;
        }


        /*
        Ignora início/fim de blocos
        Markdown de código.
        */

        if (
            text.startsWith(
                "```"
            )
        ) {
            insideCodeBlock =
                !insideCodeBlock;

            continue;
        }


        if (insideCodeBlock) {
            continue;
        }


        /*
        Títulos não fazem parte da
        descrição textual.
        */

        if (
            /^#{1,6}\s+/.test(
                text
            )
        ) {
            continue;
        }


        /*
        Separadores Markdown.
        */

        if (
            /^[-*_]{3,}$/.test(
                text
            )
        ) {
            continue;
        }


        /*
        NOVO:
        ignora itens de índice/sumário
        que apontam para âncoras do README.
        */

        if (
            isMarkdownTableOfContentsLine(
                text
            )
        ) {
            continue;
        }


        /*
        NOVO:
        ignora badges de build,
        licença, versão etc.
        */

        if (
            isMarkdownBadgeLine(
                text
            )
        ) {
            continue;
        }


        /*
        NOVO:
        ignora links isolados e URLs
        usadas como navegação.
        */

        if (
            isMarkdownNavigationLine(
                text
            )
        ) {
            continue;
        }


        /*
        Ignora linhas de índice no formato:

        - Introdução
        - Instalação
        - Configuração

        somente quando já existem sinais
        claros de que são navegação curta.

        Não removemos listas comuns do
        README indiscriminadamente para
        evitar perder uma descrição útil.
        */

        const normalized =
            text
                .replace(
                    /^[-*+]\s+/,
                    ""
                )
                .trim();

        if (
            normalized.length < 3
        ) {
            continue;
        }


        usefulLines.push(
            normalized
        );


        /*
        A descrição deve ser curta.

        Duas linhas textuais úteis são
        suficientes para identificar a
        finalidade do projeto sem carregar
        o índice inteiro do README.
        */

        if (
            usefulLines.length >= 2
        ) {
            break;
        }
    }


    return usefulLines
        .join(" ")
        .replace(
            /\s+/g,
            " "
        )
        .trim();
}


function buildRootSummary(
    rootItems
) {
    const directories =
        rootItems
            .filter(
                (item) =>
                    item.type ===
                    "directory"
            )
            .map(
                (item) =>
                    item.name
            );

    const files =
        rootItems
            .filter(
                (item) =>
                    item.type ===
                    "file"
            )
            .map(
                (item) =>
                    item.name
            );


    return {
        directories,
        files
    };
}


function buildFactualReport({
    projectRoot,
    rootItems,
    fileReads,
    technologies,
    infrastructure
}) {
    const projectName =
        path.basename(
            projectRoot
        );

    const rootSummary =
        buildRootSummary(
            rootItems
        );

    const successfulReads =
        fileReads.filter(
            (file) =>
                file.success
        );

    const readmeFile =
        successfulReads.find(
            (file) =>
                path.basename(
                    file.relativePath
                ).toLowerCase() ===
                "readme.md"
        );

    const description =
        extractReadmeDescription(
            readmeFile
        );


    const lines = [
        "RELATÓRIO DO PROJETO",
        "",
        `Projeto: ${projectName}`,
        "",
        "1. Finalidade / descrição encontrada"
    ];


    if (description) {
        lines.push(
            description
        );
    } else {
        lines.push(
            "Não foi encontrada uma descrição textual suficientemente clara nos arquivos analisados."
        );
    }


    lines.push(
        "",
        "2. Tecnologias detectadas"
    );


    if (
        technologies.length > 0
    ) {
        technologies.forEach(
            (technology) => {
                lines.push(
                    `- ${technology}`
                );
            }
        );
    } else {
        lines.push(
            "- Nenhuma tecnologia pôde ser confirmada com os arquivos analisados."
        );
    }


    lines.push(
        "",
        "3. Estrutura da raiz",
        `Diretórios: ${
            rootSummary.directories
                .length > 0
                ? rootSummary
                    .directories
                    .join(", ")
                : "nenhum"
        }`,
        `Arquivos: ${
            rootSummary.files
                .length > 0
                ? rootSummary
                    .files
                    .join(", ")
                : "nenhum"
        }`,
        "",
        "4. Infraestrutura identificada"
    );


    if (
        infrastructure.length > 0
    ) {
        infrastructure.forEach(
            (item) => {
                lines.push(
                    `- ${item}`
                );
            }
        );
    } else {
        lines.push(
            "- Nenhum componente de infraestrutura foi confirmado."
        );
    }


    lines.push(
        "",
        "5. Arquivos analisados"
    );


    if (
        successfulReads.length > 0
    ) {
        successfulReads.forEach(
            (file) => {
                lines.push(
                    `- ${file.relativePath}`
                );
            }
        );
    } else {
        lines.push(
            "- Nenhum arquivo pôde ser lido."
        );
    }


    lines.push(
        "",
        "6. Observações",
        "- Este relatório contém apenas informações confirmadas ou detectadas pelos agentes locais.",
        "- Não foram inferidos riscos de segurança sem evidência suficiente.",
        "- Para análise profunda de código, segurança ou arquitetura, utilize uma solicitação específica."
    );


    return lines.join(
        "\n"
    );
}

async function analyzeProject({
    onActivity = null
} = {}) {
    const startedAt =
        Date.now();

    const projectRoot =
        getProjectRoot();

    if (!projectRoot) {
        throw new Error(
            "Nenhum projeto ativo nesta sessão."
        );
    }


    emitActivity(
        onActivity,
        "ProjectAnalysisAgent",
        "Iniciando diagnóstico."
    );


    emitActivity(
        onActivity,
        "ExplorerAgent",
        "Mapeando estrutura do projeto."
    );


    const rootItems =
    listProjectDirectory(
        ""
    );


    emitActivity(
        onActivity,
        "ExplorerAgent",
        `${rootItems.length} item(ns) encontrados na raiz.`,
        {
            itemCount:
                rootItems.length
        }
    );


    emitActivity(
        onActivity,
        "CodeDiscoveryAgent",
        "Procurando arquivos principais."
    );


    const selectedFiles = [];


    for (
        const fileName of
        PRIORITY_FILES
    ) {
        if (
            selectedFiles.length >=
            MAX_FILES_TO_READ
        ) {
            break;
        }

        const item =
            findRootItem(
                rootItems,
                fileName
            );

        if (item) {
            addUniqueFile(
                selectedFiles,
                item.relativePath
            );
        }
    }


    const entryFiles =
        await discoverEntryFiles(
            rootItems
        );


    for (
        const relativePath of
        entryFiles
    ) {
        if (
            selectedFiles.length >=
            MAX_FILES_TO_READ
        ) {
            break;
        }

        addUniqueFile(
            selectedFiles,
            relativePath
        );
    }


    const fileReads = [];


    for (
        const relativePath of
        selectedFiles
    ) {
        emitActivity(
            onActivity,
            "FileInspectorAgent",
            `Lendo ${relativePath}.`,
            {
                relativePath
            }
        );


        const result =
            await safeReadFile(
                relativePath
            );


        fileReads.push(
            result
        );


        if (!result.success) {
            emitActivity(
                onActivity,
                "FileInspectorAgent",
                `Não foi possível ler ${relativePath}: ${result.error}`,
                {
                    relativePath,
                    error:
                        result.error
                }
            );
        }
    }


    emitActivity(
        onActivity,
        "TechnologyAgent",
        "Detectando tecnologias."
    );


    const technologies =
        detectTechnologies(
            rootItems,
            fileReads
        );


    emitActivity(
        onActivity,
        "TechnologyAgent",
        `${technologies.length} tecnologia(s) detectada(s).`,
        {
            technologies
        }
    );


    emitActivity(
        onActivity,
        "InfrastructureAgent",
        "Detectando infraestrutura."
    );


    const infrastructure =
        detectInfrastructure(
            rootItems,
            fileReads
        );


    emitActivity(
        onActivity,
        "InfrastructureAgent",
        `${infrastructure.length} componente(s) de infraestrutura detectado(s).`,
        {
            infrastructure
        }
    );


    emitActivity(
        onActivity,
        "ReportAgent",
        "Montando relatório factual."
    );


    const report =
        buildFactualReport({
            projectRoot,
            rootItems,
            fileReads,
            technologies,
            infrastructure
        });


    const elapsedSeconds =
        (
            (
                Date.now() -
                startedAt
            ) /
            1000
        ).toFixed(2);


    emitActivity(
        onActivity,
        "ReportAgent",
        `Relatório concluído em ${elapsedSeconds}s.`,
        {
            elapsedSeconds:
                Number(
                    elapsedSeconds
                ),

            filesRead:
                fileReads
                    .filter(
                        (file) =>
                            file.success
                    )
                    .map(
                        (file) =>
                            file.relativePath
                    ),

            technologies,

            infrastructure
        }
    );


    return report;
}


async function runProjectAnalysisAgent(
    options = {}
) {
    return await analyzeProject(
        options
    );
}


module.exports = {
    analyzeProject,
    runProjectAnalysisAgent
};