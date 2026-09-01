const {
    DEFAULT_CONTEXT_BUDGET,
    resolveContextBudget
} = require("./context-budget");

const AGENT_CONTEXT_PROFILES = Object.freeze({
    conversation_fallback: Object.freeze({
        hardLimit: 12000,
        fixedRules: 2500,
        projectContext: 1200,
        history: 3500,
        files: 3500,
        toolResults: 800,
        stageContext: 1000,
        maxHistoryMessages: 4,
        maxFiles: 2,
        maxToolResults: 2
    }),
    implementation_generation: Object.freeze({
        hardLimit: 26000,
        fixedRules: 3000,
        projectContext: 1500,
        history: 1000,
        files: 18000,
        toolResults: 500,
        stageContext: 1500,
        maxHistoryMessages: 2,
        maxFiles: 5,
        maxToolResults: 1
    })
});

const PROFILE_PRIORITIES = Object.freeze({
    conversation_fallback: Object.freeze([
        "currentRequest",
        "fixedRules",
        "files",
        "projectContext",
        "stageContext",
        "toolResults",
        "history"
    ]),
    implementation_generation: Object.freeze([
        "currentRequest",
        "fixedRules",
        "targetFiles",
        "approvedPlan",
        "stageContext",
        "toolResults",
        "history"
    ])
});

function getAgentContextPolicy(profile, overrides = {}) {
    const configured = AGENT_CONTEXT_PROFILES[profile];

    if (!configured) {
        throw new Error(`Perfil de contexto desconhecido: ${profile}.`);
    }

    if (
        !overrides ||
        typeof overrides !== "object" ||
        Array.isArray(overrides)
    ) {
        throw new TypeError("Overrides do perfil de contexto inválidos.");
    }

    for (const [key, value] of Object.entries(overrides)) {
        if (
            !Object.hasOwn(configured, key) ||
            !Number.isInteger(value) ||
            value <= 0
        ) {
            throw new TypeError(
                `Override de contexto inválido: ${key}.`
            );
        }
    }

    const budget = resolveContextBudget({
        ...configured,
        ...overrides
    });

    return {
        profile,
        budget,
        hardSafetyLimit: DEFAULT_CONTEXT_BUDGET.hardLimit,
        priorities: [...PROFILE_PRIORITIES[profile]]
    };
}

module.exports = {
    AGENT_CONTEXT_PROFILES,
    PROFILE_PRIORITIES,
    getAgentContextPolicy
};
