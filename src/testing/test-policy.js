const path = require("path");

const SAFE_SCRIPT_NAMES = new Set([
    "test",
    "test:unit",
    "test:integration",
    "lint",
    "typecheck",
    "check"
]);

const SHELL_SYNTAX_PATTERN = /(?:&&|\|\||[|;<>`]|\$\(|\r|\n)/;
const FORBIDDEN_PROGRAMS = new Set([
    "bash", "sh", "zsh", "fish",
    "npm", "npx", "yarn", "pnpm",
    "composer", "pip", "pip3"
]);

function unsafe(reason, command = null) {
    return {
        status: "unsafe",
        safe: false,
        command,
        reason
    };
}

function tokenizeSimpleCommand(command) {
    if (
        typeof command !== "string" ||
        !command.trim()
    ) {
        return unsafe("Comando vazio ou inválido.", command);
    }

    if (SHELL_SYNTAX_PATTERN.test(command)) {
        return unsafe(
            "Sintaxe de shell não é permitida.",
            command
        );
    }

    if (/["'\\]/.test(command)) {
        return unsafe(
            "Aspas e escapes não são aceitos pela política simples.",
            command
        );
    }

    return {
        safe: true,
        tokens: command.trim().split(/\s+/)
    };
}

function isSafeRelativeTestPath(value) {
    return (
        typeof value === "string" &&
        value.length > 0 &&
        !value.startsWith("-") &&
        !path.isAbsolute(value) &&
        !path.win32.isAbsolute(value) &&
        !value.split(/[\\/]/).includes("..") &&
        [".js", ".cjs", ".mjs"].includes(
            path.extname(value).toLowerCase()
        )
    );
}

function classifyPackageScript(name, command) {
    if (!SAFE_SCRIPT_NAMES.has(name)) {
        return unsafe(
            `Script não autorizado pelo nome: ${name}.`,
            command
        );
    }

    const tokenized = tokenizeSimpleCommand(command);

    if (!tokenized.safe) {
        return tokenized;
    }

    const [program, ...args] = tokenized.tokens;

    if (FORBIDDEN_PROGRAMS.has(program)) {
        return unsafe(
            `Programa não permitido em script: ${program}.`,
            command
        );
    }

    if (
        program === "node" &&
        args[0] === "--test" &&
        args.slice(1).every(isSafeRelativeTestPath)
    ) {
        return {
            status: "not_run",
            safe: true,
            source: "package_script",
            name,
            command,
            executable: "node",
            args
        };
    }

    if (
        program === "node" &&
        args.length === 2 &&
        args[0] === "--check" &&
        isSafeRelativeTestPath(args[1])
    ) {
        return {
            status: "not_run",
            safe: true,
            source: "package_script",
            name,
            command,
            executable: "node",
            args
        };
    }

    return unsafe(
        "O script não corresponde a um runner permitido.",
        command
    );
}

function classifyRequestedCommand(executable, args) {
    if (!Array.isArray(args)) {
        return unsafe("Argumentos inválidos.");
    }

    if (
        executable === "node" &&
        args.length === 2 &&
        args[0] === "--check" &&
        isSafeRelativeTestPath(args[1])
    ) {
        return { safe: true, executable, args };
    }

    if (
        executable === "php" &&
        args.length === 2 &&
        args[0] === "-l" &&
        path.extname(args[1]).toLowerCase() === ".php" &&
        !path.isAbsolute(args[1]) &&
        !path.win32.isAbsolute(args[1]) &&
        !args[1].split(/[\\/]/).includes("..")
    ) {
        return { safe: true, executable, args };
    }

    if (
        executable === "python3" &&
        args.length === 3 &&
        args[0] === "-m" &&
        args[1] === "ast" &&
        path.extname(args[2]).toLowerCase() === ".py" &&
        !path.isAbsolute(args[2]) &&
        !path.win32.isAbsolute(args[2]) &&
        !args[2].split(/[\\/]/).includes("..")
    ) {
        return { safe: true, executable, args };
    }

    return unsafe(
        `Comando não permitido: ${executable} ${args.join(" ")}.`
    );
}

module.exports = {
    SAFE_SCRIPT_NAMES,
    classifyPackageScript,
    classifyRequestedCommand
};
