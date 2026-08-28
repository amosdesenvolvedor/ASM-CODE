const fs = require("fs");
const path = require("path");

const PROJECTS_FILE = path.join(
    __dirname,
    "..",
    "config",
    "projects.json"
);

const MAX_RECENT_PROJECTS = 8;

function loadProjects() {
    try {
        if (!fs.existsSync(PROJECTS_FILE)) {
            return [];
        }

        const content = fs.readFileSync(PROJECTS_FILE, "utf8").trim();

        if (!content) {
            return [];
        }

        const projects = JSON.parse(content);

        if (!Array.isArray(projects)) {
            return [];
        }

        const validProjects = projects.filter((project) => {
            return (
                project &&
                typeof project.name === "string" &&
                typeof project.path === "string" &&
                typeof project.lastOpenedAt === "string" &&
                fs.existsSync(project.path)
            );
        });

        if (validProjects.length !== projects.length) {
            saveProjects(validProjects);
        }

        return validProjects;
    } catch (error) {
        console.error("Erro ao carregar projetos recentes:", error);
        return [];
    }
}

function saveProjects(projects) {
    if (!Array.isArray(projects)) {
        throw new TypeError("A lista de projetos deve ser um array.");
    }

    fs.writeFileSync(
        PROJECTS_FILE,
        JSON.stringify(projects, null, 2) + "\n",
        "utf8"
    );
}

function addRecentProject(projectPath) {
    const realPath = fs.realpathSync(projectPath);

    const project = {
        name: path.basename(realPath),
        path: realPath,
        lastOpenedAt: new Date().toISOString()
    };

    const projects = loadProjects()
        .filter((item) => {
            return item && item.path !== realPath;
        });

    projects.unshift(project);

    const limitedProjects = projects.slice(
        0,
        MAX_RECENT_PROJECTS
    );

    saveProjects(limitedProjects);

    return project;
}

module.exports = {
    loadProjects,
    saveProjects,
    addRecentProject
};
