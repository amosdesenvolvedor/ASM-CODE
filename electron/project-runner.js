const { spawn } = require("child_process");
const path = require("path");
const { performance } = require("perf_hooks");

const {
    getProjectRoot,
    isPathInsideProject
} = require("./project-root");

const DEFAULT_TIMEOUT_MS = 5000;
const MAX_TIMEOUT_MS = 90 * 1000;

const MAX_STDOUT_BYTES = 64 * 1024;
const MAX_STDERR_BYTES = 64 * 1024;

const ALLOWED_COMMANDS = {
    node: [
        ["--version"],
        ["--test"]
    ],
    php: [],
    python3: [],
    git: [
        ["status", "--porcelain=v1", "--untracked-files=all"]
    ]
};

function validateExecutable(executable) {
    if (
        typeof executable !== "string" ||
        !executable.trim()
    ) {
        throw new Error(
            "Executável inválido."
        );
    }

    const normalizedExecutable =
        executable.trim();

    if (
        !Object.prototype.hasOwnProperty.call(
            ALLOWED_COMMANDS,
            normalizedExecutable
        )
    ) {
        throw new Error(
            `Executável não permitido: ${normalizedExecutable}`
        );
    }

    return normalizedExecutable;
}

function validateArgs(
    executable,
    args
) {
    if (!Array.isArray(args)) {
        throw new Error(
            "Os argumentos devem ser informados como array."
        );
    }

    const normalizedArgs =
        args.map((arg) => {
            if (
                typeof arg !== "string"
            ) {
                throw new Error(
                    "Todos os argumentos devem ser strings."
                );
            }

            return arg;
        });

    const allowedArgumentSets =
        ALLOWED_COMMANDS[
            executable
        ];

    const exactlyAllowed =
        allowedArgumentSets.some(
            (allowedArgs) => {
                if (
                    allowedArgs.length !==
                    normalizedArgs.length
                ) {
                    return false;
                }

                return allowedArgs.every(
                    (
                        allowedArg,
                        index
                    ) => {
                        return (
                            allowedArg ===
                            normalizedArgs[index]
                        );
                    }
                );
            }
        );

    if (exactlyAllowed) {
        return normalizedArgs;
    }

    const isSafeProjectFile = (
        relativePath,
        extensions
    ) => (
        relativePath &&
        !relativePath.startsWith("-") &&
        extensions.includes(
            path.extname(relativePath).toLowerCase()
        ) &&
        isPathInsideProject(relativePath)
    );

    const scriptExtensions = [
        ".js", ".cjs", ".mjs"
    ];
    const isSafeNodeSyntaxCheck =
        executable === "node" &&
        normalizedArgs.length === 2 &&
        normalizedArgs[0] === "--check" &&
        isSafeProjectFile(
            normalizedArgs[1],
            scriptExtensions
        );

    const isSafeNodeTest =
        executable === "node" &&
        normalizedArgs.length >= 2 &&
        normalizedArgs[0] === "--test" &&
        normalizedArgs.slice(1).every((argument) =>
            isSafeProjectFile(
                argument,
                scriptExtensions
            )
        );

    const isSafePhpSyntaxCheck =
        executable === "php" &&
        normalizedArgs.length === 2 &&
        normalizedArgs[0] === "-l" &&
        isSafeProjectFile(
            normalizedArgs[1],
            [".php"]
        );

    const isSafePythonSyntaxCheck =
        executable === "python3" &&
        normalizedArgs.length === 3 &&
        normalizedArgs[0] === "-m" &&
        normalizedArgs[1] === "ast" &&
        isSafeProjectFile(
            normalizedArgs[2],
            [".py"]
        );

    if (
        !isSafeNodeSyntaxCheck &&
        !isSafeNodeTest &&
        !isSafePhpSyntaxCheck &&
        !isSafePythonSyntaxCheck
    ) {
        throw new Error(
            `Argumentos não permitidos para ${executable}.`
        );
    }

    return normalizedArgs;
}

function appendLimitedBuffer(
    currentBuffer,
    chunk,
    maxBytes
) {
    const remaining =
        maxBytes -
        currentBuffer.length;

    if (remaining <= 0) {
        return {
            buffer:
                currentBuffer,
            truncated: true
        };
    }

    if (
        chunk.length <=
        remaining
    ) {
        return {
            buffer:
                Buffer.concat([
                    currentBuffer,
                    chunk
                ]),
            truncated: false
        };
    }

    return {
        buffer:
            Buffer.concat([
                currentBuffer,
                chunk.subarray(
                    0,
                    remaining
                )
            ]),
        truncated: true
    };
}

async function runProjectCommand(
    executable,
    args = [],
    options = {}
) {
    const projectRoot =
        getProjectRoot();

    if (projectRoot === null) {
        throw new Error(
            "Nenhum projeto ativo nesta sessão."
        );
    }

    const safeExecutable =
        validateExecutable(
            executable
        );

    const safeArgs =
        validateArgs(
            safeExecutable,
            args
        );

    const requestedTimeoutMs =
        Number.isInteger(
            options.timeoutMs
        ) &&
        options.timeoutMs > 0
            ? options.timeoutMs
            : DEFAULT_TIMEOUT_MS;
    const timeoutMs = Math.min(
        requestedTimeoutMs,
        MAX_TIMEOUT_MS
    );

    return new Promise(
        (resolve, reject) => {
            const setupStartedAt = performance.now();
            let spawnedAt = null;
            let outputHandlingMs = 0;
            let stdoutBuffer =
                Buffer.alloc(0);

            let stderrBuffer =
                Buffer.alloc(0);

            let stdoutTruncated =
                false;

            let stderrTruncated =
                false;

            let timedOut =
                false;

            let settled =
                false;

            const child =
                spawn(
                    safeExecutable,
                    safeArgs,
                    {
                        cwd:
                            projectRoot,

                        shell:
                            false,

                        windowsHide:
                            true,

                        stdio: [
                            "ignore",
                            "pipe",
                            "pipe"
                        ],

                        env: {
                            PATH:
                                process.env.PATH
                        }
                    }
                );

            child.once("spawn", () => {
                spawnedAt = performance.now();
            });

            const timeout =
                setTimeout(
                    () => {
                        timedOut =
                            true;

                        child.kill(
                            "SIGKILL"
                        );
                    },
                    timeoutMs
                );

            child.stdout.on(
                "data",
                (chunk) => {
                    const outputStartedAt = performance.now();
                    const result =
                        appendLimitedBuffer(
                            stdoutBuffer,
                            chunk,
                            MAX_STDOUT_BYTES
                        );

                    stdoutBuffer =
                        result.buffer;

                    if (
                        result.truncated
                    ) {
                        stdoutTruncated =
                            true;
                    }
                    outputHandlingMs +=
                        performance.now() - outputStartedAt;
                }
            );

            child.stderr.on(
                "data",
                (chunk) => {
                    const outputStartedAt = performance.now();
                    const result =
                        appendLimitedBuffer(
                            stderrBuffer,
                            chunk,
                            MAX_STDERR_BYTES
                        );

                    stderrBuffer =
                        result.buffer;

                    if (
                        result.truncated
                    ) {
                        stderrTruncated =
                            true;
                    }
                    outputHandlingMs +=
                        performance.now() - outputStartedAt;
                }
            );

            child.on(
                "error",
                (error) => {
                    if (settled) {
                        return;
                    }

                    settled = true;

                    clearTimeout(
                        timeout
                    );

                    reject(
                        error
                    );
                }
            );

            child.on(
                "close",
                (
                    exitCode,
                    signal
                ) => {
                    if (settled) {
                        return;
                    }

                    settled = true;

                    clearTimeout(
                        timeout
                    );

                    const closedAt = performance.now();
                    const setupMs =
                        (spawnedAt || closedAt) - setupStartedAt;
                    const commandMs = spawnedAt
                        ? closedAt - spawnedAt
                        : 0;

                    resolve({
                        executable:
                            safeExecutable,

                        args:
                            safeArgs,

                        cwd:
                            projectRoot,

                        exitCode,

                        signal,

                        timedOut,

                        stdout:
                            stdoutBuffer
                                .toString(
                                    "utf8"
                                ),

                        stderr:
                            stderrBuffer
                                .toString(
                                    "utf8"
                                ),

                        stdoutTruncated,

                        stderrTruncated,

                        timings: {
                            setupMs,
                            commandMs,
                            outputHandlingMs
                        }
                    });
                }
            );
        }
    );
}

module.exports = {
    runProjectCommand
};
