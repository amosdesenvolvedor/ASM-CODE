const fs = require("fs");
const path = require("path");

const SESSIONS_FILE = path.join(
    __dirname,
    "..",
    "memory",
    "sessions.json"
);

function loadSessions() {
    try {
        if (!fs.existsSync(SESSIONS_FILE)) {
            return [];
        }

        const content = fs.readFileSync(
            SESSIONS_FILE,
            "utf8"
        ).trim();

        if (!content) {
            return [];
        }

        const sessions = JSON.parse(content);

        if (!Array.isArray(sessions)) {
            return [];
        }

        return sessions.filter((session) => {
            return (
                session &&
                typeof session.projectPath === "string" &&
                typeof session.projectName === "string" &&
                typeof session.createdAt === "string" &&
                typeof session.updatedAt === "string"
            );
        });
    } catch (error) {
        console.error(
            "Erro ao carregar sessões:",
            error
        );

        return [];
    }
}

function saveSessions(sessions) {
    if (!Array.isArray(sessions)) {
        throw new TypeError(
            "A lista de sessões deve ser um array."
        );
    }

    const directory = path.dirname(SESSIONS_FILE);

    fs.mkdirSync(directory, {
        recursive: true
    });

    fs.writeFileSync(
        SESSIONS_FILE,
        JSON.stringify(sessions, null, 2) + "\n",
        "utf8"
    );
}

function getProjectSession(projectPath) {
    if (
        typeof projectPath !== "string" ||
        !projectPath.trim()
    ) {
        throw new TypeError(
            "O caminho do projeto deve ser uma string válida."
        );
    }

    const realPath = fs.realpathSync(projectPath);

    const sessions = loadSessions();

    return (
        sessions.find((session) => {
            return session.projectPath === realPath;
        }) || null
    );
}

function getOrCreateProjectSession(projectPath) {
    if (
        typeof projectPath !== "string" ||
        !projectPath.trim()
    ) {
        throw new TypeError(
            "O caminho do projeto deve ser uma string válida."
        );
    }

    const realPath = fs.realpathSync(projectPath);

    const sessions = loadSessions();

    const existingSession = sessions.find((session) => {
        return session.projectPath === realPath;
    });

    if (existingSession) {
        existingSession.updatedAt = new Date().toISOString();

        saveSessions(sessions);

        return existingSession;
    }

    const now = new Date().toISOString();

    const session = {
        projectPath: realPath,
        projectName: path.basename(realPath),
        createdAt: now,
        updatedAt: now
    };

    sessions.push(session);

    saveSessions(sessions);

    return session;
}

module.exports = {
    loadSessions,
    saveSessions,
    getProjectSession,
    getOrCreateProjectSession
};