const fs = require("fs");
const path = require("path");

const ALLOWED_ROOTS = [
    path.resolve("/home/linuxlite/IA-local/projects"),
    path.resolve(
        "/home/linuxlite/Documents/SiteOficiais/DownloaderYTube"
    )
];

function isAllowed(targetPath) {
    const resolved = path.resolve(targetPath);

    return ALLOWED_ROOTS.some((root) => {
        return (
            resolved === root ||
            resolved.startsWith(root + path.sep)
        );
    });
}

function ensureAllowed(targetPath) {
    const resolved = path.resolve(targetPath);

    if (!isAllowed(resolved)) {
        throw new Error(
            `Acesso negado fora dos diretórios permitidos: ${resolved}`
        );
    }

    return resolved;
}

function listDirectory(targetPath) {
    const resolved = ensureAllowed(targetPath);

    const entries = fs.readdirSync(resolved, {
        withFileTypes: true
    });

    return entries.map((entry) => ({
        name: entry.name,
        type: entry.isDirectory()
            ? "directory"
            : "file"
    }));
}

function readFile(targetPath, maxChars = 6000) {
    const resolved = ensureAllowed(targetPath);

    const stat = fs.statSync(resolved);

    if (!stat.isFile()) {
        throw new Error(
            "O caminho informado não é um arquivo."
        );
    }

    const content = fs.readFileSync(
        resolved,
        "utf8"
    );

    if (content.length > maxChars) {
        return (
            content.slice(0, maxChars) +
            "\n\n" +
            `[ARQUIVO TRUNCADO]\n` +
            `Total: ${content.length} caracteres.\n` +
            `Foram enviados apenas os primeiros ${maxChars} caracteres.`
        );
    }

    return content;
}

function searchFiles(
    rootPath,
    searchTerm,
    maxResults = 20
) {
    const resolvedRoot = ensureAllowed(rootPath);

    const results = [];

    function walk(currentPath) {
        if (results.length >= maxResults) {
            return;
        }

        const entries = fs.readdirSync(
            currentPath,
            {
                withFileTypes: true
            }
        );

        for (const entry of entries) {
            if (results.length >= maxResults) {
                break;
            }

            if (
                entry.name === "node_modules" ||
                entry.name === ".git" ||
                entry.name === "vendor" ||
                entry.name === "dist" ||
                entry.name === "build" ||
                entry.name === ".venv"
            ) {
                continue;
            }

            const fullPath = path.join(
                currentPath,
                entry.name
            );

            if (entry.isDirectory()) {
                walk(fullPath);
                continue;
            }

            try {
                const content = fs.readFileSync(
                    fullPath,
                    "utf8"
                );

                const term =
                    searchTerm.toLowerCase();

                if (
                    entry.name
                        .toLowerCase()
                        .includes(term) ||
                    content
                        .toLowerCase()
                        .includes(term)
                ) {
                    results.push(fullPath);
                }
            } catch {
                // Ignora arquivos binários ou ilegíveis.
            }
        }
    }

    walk(resolvedRoot);

    return results;
}

module.exports = {
    listDirectory,
    readFile,
    searchFiles
};