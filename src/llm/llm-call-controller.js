const crypto = require("crypto");
const { performance } = require("perf_hooks");
const {
    addDuration
} = require("../performance/profiler");

const CALL_POLICIES = Object.freeze({
    deterministic: Object.freeze({ maxLlmCalls: 0 }),
    conversational: Object.freeze({ maxLlmCalls: 1 }),
    implementation_generation: Object.freeze({ maxLlmCalls: 1 })
});

const ALLOWED_REASONS = new Set([
    "conversation_fallback",
    "implementation_generation"
]);

const inFlight = new Map();
const metrics = {
    totalRequests: 0,
    requestsWithoutLlm: 0,
    requestsWithLlm: 0,
    llmCalls: 0,
    blockedByBudget: 0,
    deduplicatedCalls: 0,
    failedCalls: 0,
    callsByReason: Object.create(null),
    recentCalls: []
};

function createLlmRequest(policyName = "conversational") {
    const policy = CALL_POLICIES[policyName];

    if (!policy) {
        throw new Error(`Política de LLM desconhecida: ${policyName}.`);
    }

    metrics.totalRequests += 1;

    return {
        policyName,
        maxLlmCalls: policy.maxLlmCalls,
        usedLlmCalls: 0,
        finished: false
    };
}

function finishLlmRequest(request) {
    if (!request || request.finished) return;
    request.finished = true;

    if (request.usedLlmCalls > 0) {
        metrics.requestsWithLlm += 1;
    } else {
        metrics.requestsWithoutLlm += 1;
    }
}

function setLlmRequestPolicy(request, policyName) {
    const policy = CALL_POLICIES[policyName];

    if (!request || request.finished || request.usedLlmCalls > 0) {
        throw new Error("A política do request LLM não pode mais ser alterada.");
    }

    if (!policy) {
        throw new Error(`Política de LLM desconhecida: ${policyName}.`);
    }

    request.policyName = policyName;
    request.maxLlmCalls = policy.maxLlmCalls;
    return request;
}

function inferenceKey({ agent, reason, messages }) {
    return crypto.createHash("sha256")
        .update(JSON.stringify({ agent, reason, messages }))
        .digest("hex");
}

function recordCall(record) {
    metrics.recentCalls.push(record);
    if (metrics.recentCalls.length > 100) {
        metrics.recentCalls = metrics.recentCalls.slice(-100);
    }
}

async function callLlm({
    request,
    reason,
    agent,
    messages,
    estimatedInputTokens = null,
    invoke,
    performanceTrace = null
}) {
    if (!request || request.finished) {
        throw new Error("Contexto de request LLM inválido ou encerrado.");
    }

    if (!ALLOWED_REASONS.has(reason)) {
        throw new Error(`Motivo de chamada LLM não autorizado: ${reason}.`);
    }

    if (typeof invoke !== "function") {
        throw new TypeError("Cliente LLM inválido.");
    }

    if (!Array.isArray(messages) || typeof agent !== "string") {
        throw new TypeError("Metadados da chamada LLM inválidos.");
    }

    if (request.usedLlmCalls >= request.maxLlmCalls) {
        metrics.blockedByBudget += 1;
        const error = new Error(
            `Orçamento de chamadas LLM excedido para ${request.policyName}.`
        );
        error.code = "LLM_CALL_BUDGET_EXCEEDED";
        throw error;
    }

    request.usedLlmCalls += 1;
    const key = inferenceKey({ agent, reason, messages });
    const existing = inFlight.get(key);

    if (existing) {
        metrics.deduplicatedCalls += 1;
        const startedAt = performance.now();
        try {
            const result = await existing;
            const durationMs = performance.now() - startedAt;
            addDuration(performanceTrace, "llm_wait", durationMs);
            recordCall({
                reason,
                agent,
                durationMs,
                success: true,
                deduplicated: true,
                budgetUsed: request.usedLlmCalls,
                estimatedInputTokens,
                timestamp: new Date().toISOString()
            });
            return result;
        } catch (error) {
            const durationMs = performance.now() - startedAt;
            addDuration(performanceTrace, "llm_wait", durationMs);
            recordCall({
                reason,
                agent,
                durationMs,
                success: false,
                deduplicated: true,
                budgetUsed: request.usedLlmCalls,
                estimatedInputTokens,
                timestamp: new Date().toISOString()
            });
            throw error;
        }
    }

    metrics.llmCalls += 1;
    metrics.callsByReason[reason] =
        (metrics.callsByReason[reason] || 0) + 1;
    const startedAt = performance.now();
    const promise = (async () => {
        try {
            const result = await invoke(messages);
            const durationMs = performance.now() - startedAt;
            addDuration(performanceTrace, "llm_wait", durationMs);
            recordCall({
                reason,
                agent,
                durationMs,
                success: true,
                deduplicated: false,
                budgetUsed: request.usedLlmCalls,
                estimatedInputTokens,
                timestamp: new Date().toISOString()
            });
            return result;
        } catch (error) {
            metrics.failedCalls += 1;
            const durationMs = performance.now() - startedAt;
            addDuration(performanceTrace, "llm_wait", durationMs);
            recordCall({
                reason,
                agent,
                durationMs,
                success: false,
                deduplicated: false,
                budgetUsed: request.usedLlmCalls,
                estimatedInputTokens,
                timestamp: new Date().toISOString()
            });
            throw error;
        } finally {
            inFlight.delete(key);
        }
    })();

    inFlight.set(key, promise);
    return await promise;
}

function getLlmCallMetrics() {
    const completed =
        metrics.requestsWithoutLlm + metrics.requestsWithLlm;

    return JSON.parse(JSON.stringify({
        ...metrics,
        inFlight: inFlight.size,
        zeroCallRate: completed > 0
            ? metrics.requestsWithoutLlm / completed
            : 0
    }));
}

function resetLlmCallMetricsForTests() {
    inFlight.clear();
    metrics.totalRequests = 0;
    metrics.requestsWithoutLlm = 0;
    metrics.requestsWithLlm = 0;
    metrics.llmCalls = 0;
    metrics.blockedByBudget = 0;
    metrics.deduplicatedCalls = 0;
    metrics.failedCalls = 0;
    metrics.callsByReason = Object.create(null);
    metrics.recentCalls = [];
}

module.exports = {
    CALL_POLICIES,
    callLlm,
    createLlmRequest,
    finishLlmRequest,
    getLlmCallMetrics,
    resetLlmCallMetricsForTests,
    setLlmRequestPolicy
};
