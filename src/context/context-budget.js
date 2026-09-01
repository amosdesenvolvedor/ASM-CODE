const DEFAULT_CONTEXT_BUDGET = Object.freeze({
    hardLimit: 30000,
    fixedRules: 3000,
    projectContext: 2500,
    history: 5000,
    files: 16000,
    toolResults: 2500,
    stageContext: 2000,
    maxHistoryMessages: 4,
    maxFiles: 3,
    maxToolResults: 3
});

function normalizePositiveInteger(value, fallback) {
    return Number.isInteger(value) && value > 0
        ? value
        : fallback;
}

function resolveContextBudget(overrides = {}) {
    const resolved = {};

    for (const [key, fallback] of Object.entries(
        DEFAULT_CONTEXT_BUDGET
    )) {
        resolved[key] = normalizePositiveInteger(
            overrides[key],
            fallback
        );
    }

    resolved.hardLimit = Math.min(
        resolved.hardLimit,
        DEFAULT_CONTEXT_BUDGET.hardLimit
    );

    resolved.fixedRules = Math.min(
        resolved.fixedRules,
        resolved.hardLimit
    );

    return resolved;
}

function estimateTokens(chars) {
    return Math.ceil(chars / 4);
}

function truncateText(text, maxChars) {
    const value = typeof text === "string"
        ? text
        : "";

    if (value.length <= maxChars) {
        return {
            text: value,
            truncated: false,
            omittedChars: 0
        };
    }

    if (maxChars <= 0) {
        return {
            text: "",
            truncated: value.length > 0,
            omittedChars: value.length
        };
    }

    const marker = "\n[conteúdo truncado]";
    const kept = Math.max(0, maxChars - marker.length);

    return {
        text: `${value.slice(0, kept)}${marker}`,
        truncated: true,
        omittedChars: value.length - kept
    };
}

module.exports = {
    DEFAULT_CONTEXT_BUDGET,
    estimateTokens,
    resolveContextBudget,
    truncateText
};
