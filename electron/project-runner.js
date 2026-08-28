const { spawn } = require("child_process");
const path = require("path");

const {
    getProjectRoot,
    isPathInsideProject
} = require("./project-root");

const DEFAULT_TIMEOUT_MS = 5000;

const MAX_STDOUT_BYTES = 64 * 1024;
const MAX_STDERR_BYTES = 64 * 1024;

const ALLOWED_COMMANDS = {
    node: [
        ["--version"]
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

    const isSafeNodeSyntaxCheck =
        executable === "node" &&
        normalizedArgs.length === 2 &&
        normalizedArgs[0] === "--check" &&
        [".js", ".cjs", ".mjs"].includes(
            path.extname(
                normalizedArgs[1]
            ).toLowerCase()
        ) &&
        isPathInsideProject(
            normalizedArgs[1]
        );

    if (!isSafeNodeSyntaxCheck) {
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

    const timeoutMs =
        Number.isInteger(
            options.timeoutMs
        ) &&
        options.timeoutMs > 0
            ? options.timeoutMs
            : DEFAULT_TIMEOUT_MS;

    return new Promise(
        (resolve, reject) => {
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
                }
            );

            child.stderr.on(
                "data",
                (chunk) => {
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

                        stderrTruncated
                    });
                }
            );
        }
    );
}

module.exports = {
    runProjectCommand
};
