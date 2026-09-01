const fs = require("fs");
const http = require("http");
const path = require("path");
const {
    spawn
} = require("child_process");

require("dotenv").config({
    path: path.join(__dirname, "..", ".env"),
    quiet: true
});


const PROJECT_DIRECTORY = path.join(__dirname, "..");
const HEALTH_INTERVAL_MS = 500;
const HEALTH_REQUEST_TIMEOUT_MS = 1000;
const DEFAULT_START_TIMEOUT_MS = 120000;
const CHILD_STOP_TIMEOUT_MS = 5000;

let llamaProcess = null;
let electronProcess = null;
let ownsLlamaProcess = false;
let shuttingDown = false;
let shutdownPromise = null;
let requestedExitCode = null;
let llamaFailedAfterStartup = false;


function requiredEnvironmentPath(name) {
    const value = process.env[name];

    if (
        typeof value !== "string" ||
        !value.trim()
    ) {
        throw new Error(
            `Configuração obrigatória ausente no .env: ${name}`
        );
    }

    return path.resolve(value.trim());
}


function getServerConfiguration() {
    const llmUrlValue = process.env.LLM_URL;

    if (
        typeof llmUrlValue !== "string" ||
        !llmUrlValue.trim()
    ) {
        throw new Error(
            "Configuração obrigatória ausente no .env: LLM_URL"
        );
    }

    const llmUrl = new URL(llmUrlValue.trim());

    if (llmUrl.protocol !== "http:") {
        throw new Error(
            "LLM_URL deve usar http para o servidor local."
        );
    }

    if (
        llmUrl.hostname !== "127.0.0.1" &&
        llmUrl.hostname !== "localhost"
    ) {
        throw new Error(
            "LLM_URL deve apontar para 127.0.0.1 ou localhost."
        );
    }

    const port = Number(
        llmUrl.port || 80
    );

    if (
        !Number.isInteger(port) ||
        port < 1 ||
        port > 65535
    ) {
        throw new Error(
            "A porta configurada em LLM_URL é inválida."
        );
    }

    const startTimeoutMs = Number(
        process.env.LLM_START_TIMEOUT_MS ||
        DEFAULT_START_TIMEOUT_MS
    );

    const parallelSlots = Number(
        process.env.LLM_PARALLEL_SLOTS || 1
    );
    const threads = Number(
        process.env.LLM_THREADS || 4
    );
    const threadsBatch = Number(
        process.env.LLM_THREADS_BATCH || threads
    );

    if (
        !Number.isInteger(startTimeoutMs) ||
        startTimeoutMs < 1000
    ) {
        throw new Error(
            "LLM_START_TIMEOUT_MS deve ser um inteiro de pelo menos 1000 ms."
        );
    }

    for (const [name, value] of [
        ["LLM_PARALLEL_SLOTS", parallelSlots],
        ["LLM_THREADS", threads],
        ["LLM_THREADS_BATCH", threadsBatch]
    ]) {
        if (!Number.isInteger(value) || value < 1 || value > 64) {
            throw new Error(
                `${name} deve ser um inteiro entre 1 e 64.`
            );
        }
    }

    return {
        host: llmUrl.hostname,
        port,
        healthUrl:
            `http://${llmUrl.hostname}:${port}/health`,
        startTimeoutMs,
        parallelSlots,
        threads,
        threadsBatch
    };
}


function validateLlamaFiles() {
    const serverPath = requiredEnvironmentPath(
        "LLAMA_SERVER_PATH"
    );
    const modelPath = requiredEnvironmentPath(
        "LLM_MODEL_PATH"
    );

    try {
        fs.accessSync(
            serverPath,
            fs.constants.X_OK
        );
    } catch {
        throw new Error(
            `llama-server não encontrado ou não executável: ${serverPath}`
        );
    }

    let modelStats;

    try {
        modelStats = fs.statSync(modelPath);
    } catch {
        throw new Error(
            `Modelo GGUF não encontrado: ${modelPath}`
        );
    }

    if (!modelStats.isFile()) {
        throw new Error(
            `O caminho do modelo não é um arquivo: ${modelPath}`
        );
    }

    return {
        serverPath,
        modelPath
    };
}


function isServerHealthy(healthUrl) {
    return new Promise((resolve) => {
        const request = http.get(
            healthUrl,
            (response) => {
                response.resume();
                resolve(
                    response.statusCode >= 200 &&
                    response.statusCode < 300
                );
            }
        );

        request.setTimeout(
            HEALTH_REQUEST_TIMEOUT_MS,
            () => request.destroy()
        );

        request.on(
            "error",
            () => resolve(false)
        );
    });
}


function prefixOutput(stream, prefix) {
    let pending = "";

    stream.setEncoding("utf8");
    stream.on("data", (chunk) => {
        pending += chunk;
        const lines = pending.split(/\r?\n/);
        pending = lines.pop();

        for (const line of lines) {
            if (line) {
                console.log(`${prefix} ${line}`);
            }
        }
    });

    stream.on("end", () => {
        if (pending) {
            console.log(`${prefix} ${pending}`);
        }
    });
}


function waitForSpawn(child, label) {
    return new Promise((resolve, reject) => {
        child.once("spawn", resolve);
        child.once("error", (error) => {
            reject(
                new Error(`${label} não iniciou: ${error.message}`)
            );
        });
    });
}


async function startLlama(configuration) {
    const {
        serverPath,
        modelPath
    } = validateLlamaFiles();

    console.log("[LLM] iniciando Qwen2.5-Coder-1.5B...");

    llamaProcess = spawn(
        serverPath,
        [
            "--model",
            modelPath,
            "--host",
            configuration.host,
            "--port",
            String(configuration.port),
            "--parallel",
            String(configuration.parallelSlots),
            "--threads",
            String(configuration.threads),
            "--threads-batch",
            String(configuration.threadsBatch)
        ],
        {
            cwd: path.dirname(serverPath),
            detached: true,
            stdio: ["ignore", "pipe", "pipe"]
        }
    );
    ownsLlamaProcess = true;

    prefixOutput(llamaProcess.stdout, "[LLM]");
    prefixOutput(llamaProcess.stderr, "[LLM]");

    await waitForSpawn(
        llamaProcess,
        "llama-server"
    );
}


function delay(milliseconds) {
    return new Promise((resolve) => {
        setTimeout(resolve, milliseconds);
    });
}


async function waitForHealthyServer(configuration) {
    console.log("[LLM] aguardando servidor...");

    const deadline =
        Date.now() + configuration.startTimeoutMs;

    while (Date.now() < deadline) {
        if (
            llamaProcess &&
            llamaProcess.exitCode !== null
        ) {
            throw new Error(
                `llama-server encerrou antes de ficar pronto (código ${llamaProcess.exitCode}).`
            );
        }

        if (
            await isServerHealthy(
                configuration.healthUrl
            )
        ) {
            console.log(
                `[LLM] servidor pronto em ${configuration.healthUrl.replace(/\/health$/, "")}`
            );
            return;
        }

        await delay(HEALTH_INTERVAL_MS);
    }

    throw new Error(
        `llama-server não ficou saudável em ${configuration.startTimeoutMs} ms.`
    );
}


async function terminateOwnedChild(child, label) {
    if (
        !child ||
        child.exitCode !== null ||
        child.signalCode !== null
    ) {
        return;
    }

    console.log(`${label} encerrando...`);

    const exited = new Promise((resolve) => {
        child.once("exit", resolve);
    });

    try {
        process.kill(-child.pid, "SIGTERM");
    } catch (error) {
        if (error.code !== "ESRCH") {
            console.error(
                `${label} falha ao enviar SIGTERM: ${error.message}`
            );
        }
    }

    const stopped = await Promise.race([
        exited.then(() => true),
        delay(CHILD_STOP_TIMEOUT_MS).then(() => false)
    ]);

    if (!stopped) {
        try {
            process.kill(-child.pid, "SIGKILL");
            await exited;
        } catch (error) {
            if (error.code !== "ESRCH") {
                console.error(
                    `${label} falha ao enviar SIGKILL: ${error.message}`
                );
            }
        }
    }
}


async function startElectron() {
    const electronPath = require("electron");
    const electronEnvironment = {
        ...process.env
    };

    delete electronEnvironment.ELECTRON_RUN_AS_NODE;

    console.log("[APP] iniciando IA Local DEV...");

    electronProcess = spawn(
        electronPath,
        [PROJECT_DIRECTORY],
        {
            cwd: PROJECT_DIRECTORY,
            detached: true,
            env: electronEnvironment,
            stdio: "inherit"
        }
    );

    await waitForSpawn(
        electronProcess,
        "Electron"
    );

    return await new Promise((resolve) => {
        electronProcess.once(
            "exit",
            (code, signal) => resolve({ code, signal })
        );
    });
}


function shutdown(exitCode = 0) {
    if (shutdownPromise) {
        return shutdownPromise;
    }

    shuttingDown = true;
    requestedExitCode = exitCode;

    shutdownPromise = (async () => {
        await terminateOwnedChild(
            electronProcess,
            "[APP]"
        );

        if (ownsLlamaProcess) {
            console.log(
                "[LLM] encerrando servidor iniciado por esta sessão..."
            );
            await terminateOwnedChild(
                llamaProcess,
                "[LLM]"
            );
        }
    })();

    return shutdownPromise;
}


function registerSignalHandlers() {
    process.on("SIGINT", () => {
        shutdown(130).catch((error) => {
            console.error(`[DEV] ${error.message}`);
        });
    });

    process.on("SIGTERM", () => {
        shutdown(143).catch((error) => {
            console.error(`[DEV] ${error.message}`);
        });
    });
}


async function main() {
    registerSignalHandlers();

    const configuration = getServerConfiguration();

    console.log("[LLM] verificando servidor...");

    if (
        await isServerHealthy(
            configuration.healthUrl
        )
    ) {
        console.log(
            `[LLM] servidor já está ativo na porta ${configuration.port}.`
        );
    } else {
        await startLlama(configuration);
        await waitForHealthyServer(configuration);

        llamaProcess.once("exit", (code, signal) => {
            if (!shuttingDown) {
                llamaFailedAfterStartup = true;
                console.error(
                    `[LLM] servidor encerrou inesperadamente (${signal || code}).`
                );
                shutdown(1).catch((error) => {
                    console.error(`[DEV] ${error.message}`);
                });
            }
        });
    }

    if (shuttingDown) {
        return;
    }

    const electronResult = await startElectron();

    if (
        electronResult.signal ||
        (
            electronResult.code !== null &&
            electronResult.code !== 0
        )
    ) {
        requestedExitCode =
            electronResult.code || 1;
    }

    if (!llamaFailedAfterStartup) {
        console.log(
            `[APP] Electron encerrado${electronResult.signal
                ? ` por ${electronResult.signal}`
                : ` com código ${electronResult.code ?? 0}`}.`
        );
    }
}


main()
    .catch((error) => {
        requestedExitCode = 1;
        console.error(`[DEV] erro: ${error.message}`);
    })
    .finally(async () => {
        await shutdown(
            requestedExitCode ??
            (llamaFailedAfterStartup ? 1 : 0)
        );
        console.log("[DEV] finalizado.");
        process.exitCode = requestedExitCode ??
            (llamaFailedAfterStartup ? 1 : 0);
    });
