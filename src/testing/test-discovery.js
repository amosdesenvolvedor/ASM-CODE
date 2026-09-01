const fs = require("fs");
const path = require("path");

const {
    getProjectRoot
} = require("../../electron/project-root");
const {
    readProjectTextFileForEditing
} = require("../../electron/project-files");
const {
    SAFE_SCRIPT_NAMES,
    classifyPackageScript
} = require("./test-policy");

function syntaxValidationFor(relativePath) {
    const extension = path.extname(
        relativePath
    ).toLowerCase();

    if ([".js", ".cjs", ".mjs"].includes(extension)) {
        return {
            source: "syntax",
            name: `JavaScript: ${relativePath}`,
            executable: "node",
            args: ["--check", relativePath]
        };
    }

    if (extension === ".php") {
        return {
            source: "syntax",
            name: `PHP: ${relativePath}`,
            executable: "php",
            args: ["-l", relativePath]
        };
    }

    if (extension === ".py") {
        return {
            source: "syntax",
            name: `Python: ${relativePath}`,
            executable: "python3",
            args: ["-m", "ast", relativePath]
        };
    }

    return null;
}

function discoverPackageScripts() {
    const projectRoot = getProjectRoot();
    const packagePath = path.join(
        projectRoot,
        "package.json"
    );

    if (!fs.existsSync(packagePath)) {
        return [];
    }

    let parsed;

    try {
        parsed = JSON.parse(
            readProjectTextFileForEditing(
                "package.json"
            ).content
        );
    } catch (error) {
        return [{
            source: "package_script",
            name: "package.json",
            command: null,
            status: "error",
            safe: false,
            reason: `package.json inválido: ${error.message}`
        }];
    }

    const scripts = parsed && parsed.scripts;

    if (!scripts || typeof scripts !== "object") {
        return [];
    }

    return Object.entries(scripts)
        .filter(([name]) => SAFE_SCRIPT_NAMES.has(name))
        .map(([name, command]) =>
            classifyPackageScript(name, command)
        );
}

function discoverValidations(changes = []) {
    const validations = [];
    const seen = new Set();

    for (const change of changes) {
        const relativePath = typeof change === "string"
            ? change
            : change && change.relativePath;

        if (
            typeof relativePath !== "string" ||
            seen.has(relativePath)
        ) {
            continue;
        }

        seen.add(relativePath);
        const validation = syntaxValidationFor(
            relativePath
        );

        if (validation) {
            validations.push(validation);
        }
    }

    validations.push(...discoverPackageScripts());

    const commandKeys = new Set();

    return validations.filter((validation) => {
        if (
            typeof validation.executable !== "string" ||
            !Array.isArray(validation.args)
        ) {
            return true;
        }

        const key = JSON.stringify([
            validation.executable,
            validation.args
        ]);

        if (commandKeys.has(key)) {
            return false;
        }

        commandKeys.add(key);
        return true;
    });
}

module.exports = {
    discoverPackageScripts,
    discoverValidations,
    syntaxValidationFor
};
