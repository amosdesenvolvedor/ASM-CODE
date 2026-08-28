const fs = require("fs");
const path = require("path");
const readline = require("readline");

const {
    getProjectRoot,
    isPathInsideProject
} = require("./project-root");


const DEFAULT_READ_LINES = 80;
const MAX_READ_LINES = 200;
const BINARY_SAMPLE_SIZE = 8192;

const DEFAULT_SEARCH_RESULTS = 20;
const MAX_SEARCH_RESULTS = 50;

const MAX_TEXT_SEARCH_FILE_SIZE = 1024 * 1024;
const MAX_TEXT_RESULT_LENGTH = 300;

const MAX_EDIT_FILE_SIZE = 1024 * 1024;
const MAX_EDIT_CONTENT_SIZE = 1024 * 1024;

const IGNORED_DIRECTORIES = new Set([
    "node_modules",
    ".git",
    ".svn",
    ".hg",
    ".cache",
    "dist",
    "build",
    "coverage",
    ".next",
    ".nuxt",
    ".vite",
    ".venv",
    "venv",
    "__pycache__"
]);


function listProjectDirectory(relativePath = "") {
    const projectRoot = getProjectRoot();

    if (projectRoot === null) {
        throw new Error("Nenhum projeto ativo nesta sessão.");
    }

    if (typeof relativePath !== "string") {
        throw new Error("Caminho de diretório inválido.");
    }

    if (!isPathInsideProject(relativePath)) {
        throw new Error("Acesso fora do projeto bloqueado.");
    }

    const absolutePath = path.resolve(
        projectRoot,
        relativePath
    );

    const realPath = fs.realpathSync(absolutePath);

    const stats = fs.statSync(realPath);

    if (!stats.isDirectory()) {
        throw new Error("O caminho solicitado não é um diretório.");
    }

    const entries = fs.readdirSync(realPath, {
        withFileTypes: true
    });

    const items = entries.map((entry) => {
        const entryRelativePath = path.relative(
            projectRoot,
            path.join(realPath, entry.name)
        );

        return {
            name: entry.name,
            type: entry.isDirectory()
                ? "directory"
                : "file",
            relativePath: entryRelativePath
        };
    });

    items.sort((a, b) => {
        if (a.type !== b.type) {
            return a.type === "directory" ? -1 : 1;
        }

        return a.name.localeCompare(
            b.name,
            undefined,
            {
                sensitivity: "base"
            }
        );
    });

    return items;
}


function isProbablyBinaryFile(filePath) {
    const fileDescriptor = fs.openSync(
        filePath,
        "r"
    );

    try {
        const buffer = Buffer.alloc(
            BINARY_SAMPLE_SIZE
        );

        const bytesRead = fs.readSync(
            fileDescriptor,
            buffer,
            0,
            BINARY_SAMPLE_SIZE,
            0
        );

        if (bytesRead === 0) {
            return false;
        }

        for (let index = 0; index < bytesRead; index += 1) {
            if (buffer[index] === 0) {
                return true;
            }
        }

        return false;
    } finally {
        fs.closeSync(fileDescriptor);
    }
}


async function readProjectFileRange(
    relativePath,
    startLine = 1,
    maxLines = DEFAULT_READ_LINES
) {
    const projectRoot = getProjectRoot();

    if (projectRoot === null) {
        throw new Error("Nenhum projeto ativo nesta sessão.");
    }

    if (
        typeof relativePath !== "string" ||
        relativePath.trim() === ""
    ) {
        throw new Error("Caminho de arquivo inválido.");
    }

    if (
        !Number.isInteger(startLine) ||
        startLine < 1
    ) {
        throw new Error("Linha inicial inválida.");
    }

    if (
        !Number.isInteger(maxLines) ||
        maxLines < 1 ||
        maxLines > MAX_READ_LINES
    ) {
        throw new Error(
            `Quantidade de linhas inválida. Máximo permitido: ${MAX_READ_LINES}.`
        );
    }

    if (!isPathInsideProject(relativePath)) {
        throw new Error("Acesso fora do projeto bloqueado.");
    }

    const absolutePath = path.resolve(
        projectRoot,
        relativePath
    );

    const realPath = fs.realpathSync(absolutePath);

    const stats = fs.statSync(realPath);

    if (!stats.isFile()) {
        throw new Error("O caminho solicitado não é um arquivo.");
    }

    if (isProbablyBinaryFile(realPath)) {
        throw new Error(
            "Arquivo binário não pode ser lido como texto."
        );
    }

    const input = fs.createReadStream(realPath, {
        encoding: "utf8"
    });

    const reader = readline.createInterface({
        input,
        crlfDelay: Infinity
    });

    const lines = [];

    let currentLine = 0;
    let hasMore = false;

    try {
        for await (const line of reader) {
            currentLine += 1;

            if (currentLine < startLine) {
                continue;
            }

            if (lines.length >= maxLines) {
                hasMore = true;
                break;
            }

            lines.push({
                lineNumber: currentLine,
                content: line
            });
        }
    } finally {
        reader.close();
        input.destroy();
    }

    return {
        relativePath: path.relative(
            projectRoot,
            realPath
        ),
        startLine,
        endLine:
            lines.length > 0
                ? lines[lines.length - 1].lineNumber
                : null,
        lineCount: lines.length,
        hasMore,
        lines
    };
}


function readProjectTextFileForEditing(relativePath) {
    const projectRoot = getProjectRoot();

    if (projectRoot === null) {
        throw new Error("Nenhum projeto ativo nesta sessão.");
    }

    if (
        typeof relativePath !== "string" ||
        relativePath.trim() === ""
    ) {
        throw new Error("Caminho de arquivo inválido.");
    }

    if (!isPathInsideProject(relativePath)) {
        throw new Error("Acesso fora do projeto bloqueado.");
    }

    const absolutePath = path.resolve(
        projectRoot,
        relativePath
    );

    const realPath = fs.realpathSync(absolutePath);

    const stats = fs.statSync(realPath);

    if (!stats.isFile()) {
        throw new Error("O caminho solicitado não é um arquivo.");
    }

    if (stats.size > MAX_EDIT_FILE_SIZE) {
        throw new Error(
            `Arquivo excede o limite permitido para edição de ${MAX_EDIT_FILE_SIZE} bytes.`
        );
    }

    if (isProbablyBinaryFile(realPath)) {
        throw new Error(
            "Arquivo binário não pode ser editado como texto."
        );
    }

    const realRelativePath = path.relative(
        projectRoot,
        realPath
    );

    if (!isPathInsideProject(realRelativePath)) {
        throw new Error("Acesso fora do projeto bloqueado.");
    }

    const content = fs.readFileSync(
        realPath,
        {
            encoding: "utf8"
        }
    );

    return {
        relativePath: realRelativePath,
        content,
        size: stats.size
    };
}


function searchProjectFilesByName(
    searchTerm,
    maxResults = DEFAULT_SEARCH_RESULTS
) {
    const projectRoot = getProjectRoot();

    if (projectRoot === null) {
        throw new Error("Nenhum projeto ativo nesta sessão.");
    }

    if (
        typeof searchTerm !== "string" ||
        searchTerm.trim() === ""
    ) {
        throw new Error("Termo de pesquisa inválido.");
    }

    if (
        !Number.isInteger(maxResults) ||
        maxResults < 1 ||
        maxResults > MAX_SEARCH_RESULTS
    ) {
        throw new Error(
            `Quantidade de resultados inválida. Máximo permitido: ${MAX_SEARCH_RESULTS}.`
        );
    }

    const normalizedSearchTerm = searchTerm
        .trim()
        .toLowerCase();

    const results = [];

    function walkDirectory(currentDirectory) {
        if (results.length >= maxResults) {
            return;
        }

        const entries = fs.readdirSync(
            currentDirectory,
            {
                withFileTypes: true
            }
        );

        for (const entry of entries) {
            if (results.length >= maxResults) {
                break;
            }

            if (
                entry.isDirectory() &&
                IGNORED_DIRECTORIES.has(entry.name)
            ) {
                continue;
            }

            const absoluteEntryPath = path.join(
                currentDirectory,
                entry.name
            );

            const relativeEntryPath = path.relative(
                projectRoot,
                absoluteEntryPath
            );

            if (!isPathInsideProject(relativeEntryPath)) {
                continue;
            }

            if (entry.isDirectory()) {
                walkDirectory(absoluteEntryPath);
                continue;
            }

            if (!entry.isFile()) {
                continue;
            }

            if (
                entry.name
                    .toLowerCase()
                    .includes(normalizedSearchTerm)
            ) {
                results.push({
                    name: entry.name,
                    relativePath: relativeEntryPath
                });
            }
        }
    }

    walkDirectory(projectRoot);

    return {
        searchTerm,
        resultCount: results.length,
        maxResults,
        results
    };
}


async function searchProjectText(
    searchTerm,
    maxResults = DEFAULT_SEARCH_RESULTS
) {
    const projectRoot = getProjectRoot();

    if (projectRoot === null) {
        throw new Error("Nenhum projeto ativo nesta sessão.");
    }

    if (
        typeof searchTerm !== "string" ||
        searchTerm.trim() === ""
    ) {
        throw new Error("Termo de pesquisa inválido.");
    }

    if (
        !Number.isInteger(maxResults) ||
        maxResults < 1 ||
        maxResults > MAX_SEARCH_RESULTS
    ) {
        throw new Error(
            `Quantidade de resultados inválida. Máximo permitido: ${MAX_SEARCH_RESULTS}.`
        );
    }

    const normalizedSearchTerm = searchTerm
        .trim()
        .toLowerCase();

    const results = [];

    async function searchFile(
        absoluteFilePath,
        relativeFilePath
    ) {
        if (results.length >= maxResults) {
            return;
        }

        const stats = fs.statSync(
            absoluteFilePath
        );

        if (
            !stats.isFile() ||
            stats.size > MAX_TEXT_SEARCH_FILE_SIZE
        ) {
            return;
        }

        if (isProbablyBinaryFile(absoluteFilePath)) {
            return;
        }

        const input = fs.createReadStream(
            absoluteFilePath,
            {
                encoding: "utf8"
            }
        );

        const reader = readline.createInterface({
            input,
            crlfDelay: Infinity
        });

        let lineNumber = 0;

        try {
            for await (const line of reader) {
                lineNumber += 1;

                if (
                    line
                        .toLowerCase()
                        .includes(normalizedSearchTerm)
                ) {
                    results.push({
                        relativePath: relativeFilePath,
                        lineNumber,
                        content:
                            line.length > MAX_TEXT_RESULT_LENGTH
                                ? `${line.slice(
                                    0,
                                    MAX_TEXT_RESULT_LENGTH
                                )}...`
                                : line
                    });

                    if (results.length >= maxResults) {
                        break;
                    }
                }
            }
        } finally {
            reader.close();
            input.destroy();
        }
    }

    async function walkDirectory(currentDirectory) {
        if (results.length >= maxResults) {
            return;
        }

        const entries = fs.readdirSync(
            currentDirectory,
            {
                withFileTypes: true
            }
        );

        for (const entry of entries) {
            if (results.length >= maxResults) {
                break;
            }

            if (
                entry.isDirectory() &&
                IGNORED_DIRECTORIES.has(entry.name)
            ) {
                continue;
            }

            const absoluteEntryPath = path.join(
                currentDirectory,
                entry.name
            );

            const relativeEntryPath = path.relative(
                projectRoot,
                absoluteEntryPath
            );

            if (!isPathInsideProject(relativeEntryPath)) {
                continue;
            }

            if (entry.isDirectory()) {
                await walkDirectory(
                    absoluteEntryPath
                );

                continue;
            }

            if (!entry.isFile()) {
                continue;
            }

            await searchFile(
                absoluteEntryPath,
                relativeEntryPath
            );
        }
    }

    await walkDirectory(projectRoot);

    return {
        searchTerm,
        resultCount: results.length,
        maxResults,
        results
    };
}


function writeExistingProjectTextFile(
    relativePath,
    content
) {
    const projectRoot = getProjectRoot();

    if (projectRoot === null) {
        throw new Error("Nenhum projeto ativo nesta sessão.");
    }

    if (
        typeof relativePath !== "string" ||
        relativePath.trim() === ""
    ) {
        throw new Error("Caminho de arquivo inválido.");
    }

    if (typeof content !== "string") {
        throw new Error("Conteúdo do arquivo inválido.");
    }

    const contentSize = Buffer.byteLength(
        content,
        "utf8"
    );

    if (contentSize > MAX_EDIT_CONTENT_SIZE) {
        throw new Error(
            `Novo conteúdo excede o limite permitido de ${MAX_EDIT_CONTENT_SIZE} bytes.`
        );
    }

    if (!isPathInsideProject(relativePath)) {
        throw new Error("Acesso fora do projeto bloqueado.");
    }

    const absolutePath = path.resolve(
        projectRoot,
        relativePath
    );

    const realPath = fs.realpathSync(absolutePath);

    const stats = fs.statSync(realPath);

    if (!stats.isFile()) {
        throw new Error("O caminho solicitado não é um arquivo.");
    }

    if (stats.size > MAX_EDIT_FILE_SIZE) {
        throw new Error(
            `Arquivo excede o limite permitido para edição de ${MAX_EDIT_FILE_SIZE} bytes.`
        );
    }

    if (isProbablyBinaryFile(realPath)) {
        throw new Error(
            "Arquivo binário não pode ser editado como texto."
        );
    }

    const realRelativePath = path.relative(
        projectRoot,
        realPath
    );

    if (!isPathInsideProject(realRelativePath)) {
        throw new Error("Acesso fora do projeto bloqueado.");
    }

    const directoryPath = path.dirname(realPath);
    const baseName = path.basename(realPath);

    const temporaryPath = path.join(
        directoryPath,
        `.${baseName}.ia-local-${process.pid}-${Date.now()}.tmp`
    );

    let fileDescriptor = null;
    let temporaryCreated = false;

    try {
        fileDescriptor = fs.openSync(
            temporaryPath,
            "wx",
            stats.mode
        );

        temporaryCreated = true;

        fs.writeFileSync(
            fileDescriptor,
            content,
            {
                encoding: "utf8"
            }
        );

        fs.fsyncSync(fileDescriptor);

        fs.closeSync(fileDescriptor);
        fileDescriptor = null;

        fs.renameSync(
            temporaryPath,
            realPath
        );

        temporaryCreated = false;

        const updatedStats = fs.statSync(realPath);

        return {
            relativePath: realRelativePath,
            previousSize: stats.size,
            newSize: updatedStats.size,
            bytesWritten: contentSize,
            success: true
        };
    } catch (error) {
        if (fileDescriptor !== null) {
            try {
                fs.closeSync(fileDescriptor);
            } catch {
                // Ignora falha secundária ao fechar o temporário.
            }
        }

        if (temporaryCreated) {
            try {
                fs.unlinkSync(temporaryPath);
            } catch {
                // Ignora falha secundária de limpeza.
            }
        }

        throw error;
    }
}


module.exports = {
    listProjectDirectory,
    readProjectFileRange,
    readProjectTextFileForEditing,
    searchProjectFilesByName,
    searchProjectText,
    writeExistingProjectTextFile
};