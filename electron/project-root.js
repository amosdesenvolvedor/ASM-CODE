const fs = require("fs");
const path = require("path");

let projectRoot = null;

const {
    addRecentProject
} = require("./projects-store");

function getProjectRoot() {
    return projectRoot;
}

function setProjectRoot(selectedPath) {
    if (projectRoot !== null) {
        throw new Error("Já existe um projeto ativo nesta sessão.");
    }

    const realPath = fs.realpathSync(selectedPath);

    projectRoot = realPath;

    return projectRoot;
}

function isPathInsideProject(candidatePath) {
    if (projectRoot === null) {
        throw new Error("Nenhum projeto ativo nesta sessão.");
    }

    const resolvedCandidate = path.resolve(projectRoot, candidatePath);

    const lexicalRelative = path.relative(
        projectRoot,
        resolvedCandidate
    );

    const lexicallyInside =
        lexicalRelative === "" ||
        (
            !lexicalRelative.startsWith("..") &&
            !path.isAbsolute(lexicalRelative)
        );

    if (!lexicallyInside) {
        return false;
    }

    try {
        const realCandidate = fs.realpathSync(resolvedCandidate);

        const realRelative = path.relative(
            projectRoot,
            realCandidate
        );

        return (
            realRelative === "" ||
            (
                !realRelative.startsWith("..") &&
                !path.isAbsolute(realRelative)
            )
        );
    } catch (error) {
        if (error.code === "ENOENT") {
            return false;
        }

        throw error;
    }
}
module.exports = {
    getProjectRoot,
    setProjectRoot,
    isPathInsideProject
};
