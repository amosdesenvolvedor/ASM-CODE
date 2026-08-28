require("dotenv").config({ quiet: true });

const readline = require("readline");
const { processMessage } = require("./agent");

const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: true
});

let buffer = [];
let processing = false;

function showHeader() {
    console.log("");
    console.log("======================================");
    console.log("       IA LOCAL - DEV AGENT");
    console.log("======================================");
    console.log("");
    console.log("LLM: Qwen2.5-Coder-3B");
    console.log("Motor: llama.cpp");
    console.log("");
    console.log("Digite ou cole sua mensagem.");
    console.log("Linhas vazias fazem parte do prompt.");
    console.log("");
    console.log("Comandos:");
    console.log("  /enviar  envia a mensagem");
    console.log("  /limpar  apaga o prompt atual");
    console.log("  /sair    encerra a IA");
    console.log("");
}

function showPrompt() {
    if (!processing) {
        rl.setPrompt("Você > ");
        rl.prompt();
    }
}

async function sendMessage(message) {
    processing = true;

    console.log("");
    console.log("IA > Processando...");
    console.log("");

    try {
        const response = await processMessage(message);

        console.log("");
        console.log("IA >");
        console.log(response);
        console.log("");
    } catch (error) {
        console.error("");
        console.error("Erro ao processar mensagem:");

        if (error.response) {
            console.error(
                JSON.stringify(error.response.data, null, 2)
            );
        } else {
            console.error(error.message);
        }

        console.error("");
    } finally {
        processing = false;
        showPrompt();
    }
}

showHeader();

rl.on("line", async (line) => {
    const trimmed = line.trim();

    if (processing) {
        console.log(
            "IA ainda está processando a mensagem anterior."
        );
        return;
    }

    if (trimmed === "/sair") {
        console.log("");
        console.log("Encerrando IA Local.");
        rl.close();
        return;
    }

    if (trimmed === "/limpar") {
        buffer = [];

        console.log("");
        console.log("Prompt apagado.");
        console.log("");

        showPrompt();
        return;
    }

    if (trimmed === "/enviar") {
        const message = buffer.join("\n").trim();

        if (!message) {
            console.log("");
            console.log("Nenhuma mensagem para enviar.");
            console.log("");

            showPrompt();
            return;
        }

        buffer = [];

        await sendMessage(message);

        return;
    }

    buffer.push(line);

    showPrompt();
});

rl.on("close", () => {
    console.log("");
    process.exit(0);
});

showPrompt();