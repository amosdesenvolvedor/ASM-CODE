const {
    runProjectCommand
} = require("../../electron/project-runner");

const SYNTAX_TIMEOUT_MS = 15 * 1000;
const SUITE_TIMEOUT_MS = 60 * 1000;

function formatCommand(executable, args) {
    return [executable, ...args].join(" ");
}

async function executeValidation(
    validation,
    options = {}
) {
    if (!validation.safe && validation.status) {
        return {
            ...validation,
            command: validation.command || null
        };
    }

    const timeoutMs = validation.source === "syntax"
        ? options.syntaxTimeoutMs || SYNTAX_TIMEOUT_MS
        : options.suiteTimeoutMs || SUITE_TIMEOUT_MS;
    const startedAt = Date.now();

    try {
        const result = await runProjectCommand(
            validation.executable,
            validation.args,
            { timeoutMs }
        );
        const durationMs = Date.now() - startedAt;
        let status;

        if (result.timedOut) {
            status = "timeout";
        } else if (result.exitCode === 0) {
            status = "passed";
        } else {
            status = "failed";
        }

        return {
            source: validation.source,
            name: validation.name,
            command: formatCommand(
                result.executable,
                result.args
            ),
            status,
            exitCode: result.exitCode,
            signal: result.signal,
            timedOut: result.timedOut,
            durationMs,
            stdout: result.stdout,
            stderr: result.stderr,
            outputTruncated:
                result.stdoutTruncated ||
                result.stderrTruncated,
            stdoutTruncated: result.stdoutTruncated,
            stderrTruncated: result.stderrTruncated,
            timings: result.timings || null
        };
    } catch (error) {
        const unavailable = error &&
            error.code === "ENOENT";

        return {
            source: validation.source,
            name: validation.name,
            command: formatCommand(
                validation.executable,
                validation.args
            ),
            status: unavailable
                ? "unavailable"
                : "error",
            exitCode: null,
            signal: null,
            timedOut: false,
            durationMs: Date.now() - startedAt,
            stdout: "",
            stderr: error.message,
            outputTruncated: false,
            stdoutTruncated: false,
            stderrTruncated: false
        };
    }
}

module.exports = {
    SUITE_TIMEOUT_MS,
    SYNTAX_TIMEOUT_MS,
    executeValidation
};
