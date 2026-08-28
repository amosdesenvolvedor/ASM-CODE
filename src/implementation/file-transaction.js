const {
    createProjectTextFile,
    finalizeCreatedProjectTextFile,
    readProjectTextFileForEditing,
    rollbackCreatedProjectTextFile,
    writeExistingProjectTextFile
} = require("../../electron/project-files");


function validateTransactionInput(
    fileOperations,
    changes
) {
    if (
        !Array.isArray(fileOperations) ||
        !Array.isArray(changes)
    ) {
        throw new TypeError(
            "Operações e alterações da transação devem ser arrays."
        );
    }

    const approved = new Map();

    for (const item of fileOperations) {
        if (
            !item ||
            typeof item.path !== "string" ||
            !["create", "modify"].includes(item.operation) ||
            approved.has(item.path)
        ) {
            throw new Error(
                "Plano contém operação de arquivo inválida ou repetida."
            );
        }

        approved.set(item.path, item.operation);
    }

    const normalizedChanges = [];

    for (const change of changes) {
        const approvedOperation = approved.get(
            change.relativePath
        );

        if (
            !approvedOperation ||
            change.operation !== approvedOperation ||
            typeof change.content !== "string" ||
            normalizedChanges.some((item) =>
                item.relativePath === change.relativePath
            )
        ) {
            throw new Error(
                `Alteração não autorizada ou inválida: ${change.relativePath || "caminho ausente"}.`
            );
        }

        normalizedChanges.push({
            relativePath: change.relativePath,
            operation: change.operation,
            content: change.content
        });
    }

    normalizedChanges.sort((left, right) => {
        const leftIndex = fileOperations.findIndex(
            (item) => item.path === left.relativePath
        );
        const rightIndex = fileOperations.findIndex(
            (item) => item.path === right.relativePath
        );

        return leftIndex - rightIndex;
    });

    return normalizedChanges;
}


function rollbackAppliedOperations(applied) {
    const rollbackResults = [];
    const rollbackErrors = [];

    for (
        let index = applied.length - 1;
        index >= 0;
        index -= 1
    ) {
        const item = applied[index];

        try {
            if (item.operation === "create") {
                rollbackCreatedProjectTextFile(
                    item.creationResult
                );
            } else {
                writeExistingProjectTextFile(
                    item.relativePath,
                    item.originalContent
                );
            }

            rollbackResults.push({
                relativePath: item.relativePath,
                operation: item.operation,
                restored: true
            });
        } catch (error) {
            rollbackErrors.push({
                relativePath: item.relativePath,
                operation: item.operation,
                error: error.message
            });
        }
    }

    return {
        attempted: applied.length > 0,
        successful: rollbackErrors.length === 0,
        results: rollbackResults,
        errors: rollbackErrors
    };
}


function applyFileTransaction({
    fileOperations,
    changes,
    failAfterOperations = null
}) {
    const safeChanges = validateTransactionInput(
        fileOperations,
        changes
    );
    const originals = new Map();

    for (const change of safeChanges) {
        if (change.operation === "modify") {
            const original =
                readProjectTextFileForEditing(
                    change.relativePath
                );

            originals.set(
                change.relativePath,
                original.content
            );
        }
    }

    const applied = [];

    try {
        for (const change of safeChanges) {
            if (change.operation === "create") {
                const creationResult =
                    createProjectTextFile(
                        change.relativePath,
                        change.content
                    );

                applied.push({
                    relativePath:
                        creationResult.relativePath,
                    operation: "create",
                    creationResult
                });
            } else {
                writeExistingProjectTextFile(
                    change.relativePath,
                    change.content
                );
                applied.push({
                    relativePath: change.relativePath,
                    operation: "modify",
                    originalContent:
                        originals.get(
                            change.relativePath
                        )
                });
            }

            if (
                Number.isInteger(failAfterOperations) &&
                failAfterOperations > 0 &&
                applied.length >= failAfterOperations
            ) {
                throw new Error(
                    "Falha controlada da transação."
                );
            }
        }
    } catch (error) {
        const rollback = rollbackAppliedOperations(
            applied
        );
        const transactionError = new Error(
            rollback.successful
                ? `${error.message} Rollback concluído.`
                : `${error.message} Rollback incompleto.`
        );

        transactionError.cause = error;
        transactionError.rollback = rollback;
        transactionError.applied = applied.map((item) => ({
            relativePath: item.relativePath,
            operation: item.operation
        }));

        throw transactionError;
    }

    for (const item of applied) {
        if (item.operation === "create") {
            finalizeCreatedProjectTextFile(
                item.creationResult
            );
        }
    }

    return {
        success: true,
        applied: applied.map((item) => ({
            relativePath: item.relativePath,
            operation: item.operation
        })),
        rollback: {
            attempted: false,
            successful: true,
            results: [],
            errors: []
        }
    };
}


module.exports = {
    applyFileTransaction
};
