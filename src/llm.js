const path = require("path");

require("dotenv").config({
    path: path.join(
        __dirname,
        "..",
        ".env"
    ),
    quiet: true
});

const axios = require("axios");


function getRequiredEnvironmentVariable(name) {
    const value =
        process.env[name];

    if (
        typeof value !== "string" ||
        !value.trim()
    ) {
        throw new Error(
            `Variável de ambiente obrigatória não configurada: ${name}`
        );
    }

    return value.trim();
}


async function chat(messages) {
    try {
        if (!Array.isArray(messages)) {
            throw new TypeError(
                "messages deve ser um array."
            );
        }

        const llmUrl =
            getRequiredEnvironmentVariable(
                "LLM_URL"
            );

        const llmModel =
            getRequiredEnvironmentVariable(
                "LLM_MODEL"
            );

        const response =
            await axios.post(
                llmUrl,
                {
                    model:
                        llmModel,

                    messages,

                    temperature:
                        Number(
                            process.env
                                .LLM_TEMPERATURE ||
                            0.2
                        ),

                    max_tokens:
                        Number(
                            process.env
                                .LLM_MAX_TOKENS ||
                            512
                        )
                },
                {
                    headers: {
                        "Content-Type":
                            "application/json"
                    },

                    timeout:
                        600000
                }
            );

        const content =
            response?.data
                ?.choices?.[0]
                ?.message?.content;

        if (
            typeof content !== "string"
        ) {
            throw new Error(
                "Resposta inválida recebida do LLM."
            );
        }

        return content;
    } catch (error) {
        if (error.response) {
            throw new Error(
                `Erro do LLM: ${error.response.status} - ` +
                JSON.stringify(
                    error.response.data
                )
            );
        }

        throw new Error(
            `Falha ao conectar ao LLM: ${error.message}`
        );
    }
}


module.exports = {
    chat
};