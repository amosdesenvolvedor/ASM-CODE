const fs = require("fs");
const path = require("path");
const readline = require("readline");
const crypto = require("crypto");
const { performance } = require("perf_hooks");

const {
    fingerprintFromStats,
    getFileRange,
    invalidatePath,
    recordRealReadDuration,
    setFileRange
} = require("../src/cache/file-cache");
const {
    invalidateContextForFile
} = require("../src/cache/context-cache");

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

const creationRollbackReceipts = new Map();

function invalidateCachedProjectFile(projectRoot, relativePath) {
    invalidatePath(projectRoot, relativePath);
    invalidateContextForFile(projectRoot, relativePath);
}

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


function isSensitiveProjectFilePath(relativePath) {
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


function inspectProjectFileCreationTarget(relativePath) {
    const projectRoot = getProjectRoot();

    if (projectRoot === null) {
        throw new Error("Nenhum projeto ativo nesta sessão.");
    }

    if (
        typeof relativePath !== "string" ||
        !relativePath.trim()
    ) {
        throw new Error("Caminho de arquivo inválido.");
    }

    const requestedPath = relativePath.trim();

    if (
        path.isAbsolute(requestedPath) ||
        path.win32.isAbsolute(requestedPath)
    ) {
        throw new Error(
            "A criação exige um caminho relativo dentro do projeto."
        );
    }

    const lexicalTarget = path.resolve(
        projectRoot,
        requestedPath
    );
    const lexicalRelative = path.relative(
        projectRoot,
        lexicalTarget
    );

    if (
        lexicalRelative === "" ||
        lexicalRelative.startsWith("..") ||
        path.isAbsolute(lexicalRelative)
    ) {
        throw new Error(
            "Acesso fora do projeto bloqueado."
        );
    }

    if (isSensitiveProjectFilePath(lexicalRelative)) {
        throw new Error(
            "Criação de arquivo sensível bloqueada."
        );
    }

    const lexicalParent = path.dirname(
        lexicalTarget
    );
    let realParent;

    try {
        realParent = fs.realpathSync(
            lexicalParent
        );
    } catch (error) {
        if (error.code === "ENOENT") {
            throw new Error(
                "Diretório pai não existe."
            );
        }

        throw error;
    }

    const parentRelative = path.relative(
        projectRoot,
        realParent
    );

    if (
        !isPathInsideProject(parentRelative) ||
        !fs.statSync(realParent).isDirectory()
    ) {
        throw new Error(
            "Diretório pai fora do projeto ou inválido."
        );
    }

    const targetPath = path.join(
        realParent,
        path.basename(lexicalTarget)
    );
    const canonicalRelativePath = path.relative(
        projectRoot,
        targetPath
    );
    let exists = false;

    try {
        fs.lstatSync(targetPath);
        exists = true;
    } catch (error) {
        if (error.code !== "ENOENT") {
            throw error;
        }
    }

    return {
        requestedPath,
        relativePath: canonicalRelativePath,
        parentRelativePath: parentRelative,
        exists
    };
}


function createProjectTextFile(
    relativePath,
    content
) {
    if (typeof content !== "string") {
        throw new Error("Conteúdo do arquivo inválido.");
    }

    if (content.includes("\0")) {
        throw new Error(
            "Conteúdo binário não pode ser criado como texto."
        );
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

    const target = inspectProjectFileCreationTarget(
        relativePath
    );

    if (target.exists) {
        throw new Error(
            "Arquivo já existe. Use a operação de edição."
        );
    }

    const projectRoot = getProjectRoot();
    const absolutePath = path.resolve(
        projectRoot,
        target.relativePath
    );
    let fileDescriptor = null;
    let created = false;

    try {
        fileDescriptor = fs.openSync(
            absolutePath,
            "wx",
            0o644
        );
        created = true;

        fs.writeFileSync(
            fileDescriptor,
            content,
            { encoding: "utf8" }
        );
        fs.fsyncSync(fileDescriptor);
        fs.closeSync(fileDescriptor);
        fileDescriptor = null;

        const stats = fs.statSync(absolutePath);
        const rollbackToken =
            crypto.randomUUID();
        const receipt = {
            rollbackToken,
            relativePath: target.relativePath,
            device: stats.dev,
            inode: stats.ino,
            size: stats.size,
            contentHash: crypto
                .createHash("sha256")
                .update(content, "utf8")
                .digest("hex")
        };

        creationRollbackReceipts.set(
            rollbackToken,
            receipt
        );

        invalidateCachedProjectFile(
            projectRoot,
            target.relativePath
        );

        return {
            relativePath: target.relativePath,
            bytesWritten: contentSize,
            success: true,
            rollbackToken
        };
    } catch (error) {
        if (fileDescriptor !== null) {
            try {
                fs.closeSync(fileDescriptor);
            } catch {
                // Ignora falha secundária de fechamento.
            }
        }

        if (created) {
            try {
                fs.unlinkSync(absolutePath);
            } catch {
                // A falha original continua sendo a principal.
            }
        }

        throw error;
    }
}


function rollbackCreatedProjectTextFile(creationResult) {
    if (
        !creationResult ||
        typeof creationResult.rollbackToken !== "string"
    ) {
        throw new Error(
            "Recibo de criação inválido para rollback."
        );
    }

    const receipt = creationRollbackReceipts.get(
        creationResult.rollbackToken
    );

    if (
        !receipt ||
        receipt.relativePath !== creationResult.relativePath
    ) {
        throw new Error(
            "Rollback de criação não autorizado."
        );
    }

    if (!isPathInsideProject(receipt.relativePath)) {
        throw new Error(
            "Arquivo de rollback fora do projeto bloqueado."
        );
    }

    const absolutePath = path.resolve(
        getProjectRoot(),
        receipt.relativePath
    );
    const stats = fs.statSync(absolutePath);
    const currentHash = crypto
        .createHash("sha256")
        .update(
            fs.readFileSync(absolutePath)
        )
        .digest("hex");

    if (
        !stats.isFile() ||
        stats.dev !== receipt.device ||
        stats.ino !== receipt.inode ||
        stats.size !== receipt.size ||
        currentHash !== receipt.contentHash
    ) {
        throw new Error(
            "O arquivo criado mudou e não pode ser removido automaticamente."
        );
    }

    fs.unlinkSync(absolutePath);
    invalidateCachedProjectFile(
        getProjectRoot(),
        receipt.relativePath
    );
    creationRollbackReceipts.delete(
        creationResult.rollbackToken
    );

    return {
        relativePath: receipt.relativePath,
        removed: true
    };
}


function finalizeCreatedProjectTextFile(creationResult) {
    if (
        creationResult &&
        typeof creationResult.rollbackToken === "string"
    ) {
        creationRollbackReceipts.delete(
            creationResult.rollbackToken
        );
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

    const realRelativePath = path.relative(
        projectRoot,
        realPath
    );
    const fingerprint = fingerprintFromStats(stats);
    const cached = getFileRange({
        projectRoot,
        relativePath: realRelativePath,
        startLine,
        maxLines,
        fingerprint
    });

    if (cached) {
        return cached;
    }

    const realReadStartedAt = performance.now();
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

    const result = {
        relativePath: realRelativePath,
        startLine,
        endLine:
            lines.length > 0
                ? lines[lines.length - 1].lineNumber
                : null,
        lineCount: lines.length,
        hasMore,
        lines
    };
    recordRealReadDuration(
        performance.now() - realReadStartedAt
    );

    setFileRange({
        projectRoot,
        relativePath: realRelativePath,
        startLine,
        maxLines,
        fingerprint,
        value: result
    });

    return result;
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

        invalidateCachedProjectFile(
            projectRoot,
            realRelativePath
        );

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
    createProjectTextFile,
    finalizeCreatedProjectTextFile,
    inspectProjectFileCreationTarget,
    isSensitiveProjectFilePath,
    listProjectDirectory,
    readProjectFileRange,
    readProjectTextFileForEditing,
    searchProjectFilesByName,
    searchProjectText,
    rollbackCreatedProjectTextFile,
    writeExistingProjectTextFile
};
