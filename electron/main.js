const {
    app,
    BrowserWindow,
    ipcMain,
    dialog
} = require("electron");

const path = require("path");

const {
    getProjectRoot,
    setProjectRoot
} = require("./project-root");

const {
    loadProjects,
    addRecentProject
} = require("./projects-store");

const {
    listProjectDirectory,
    readProjectFileRange,
    readProjectTextFileForEditing,
    searchProjectFilesByName,
    searchProjectText,
    writeExistingProjectTextFile
} = require("./project-files");

const {
    getOrCreateProjectSession
} = require("./sessions-store");

const {
    getOrCreateProjectContext,
    addProjectMessage,
    addRecentProjectFile,
    addRecentToolResult,
    buildProjectContextSnapshot
} = require("./context-store");

const {
    runProjectCommand
} = require("./project-runner");

const {
    processMessage
} = require("../src/agent");

app.disableHardwareAcceleration();
app.commandLine.appendSwitch("disable-gpu");

let mainWindow = null;


function createWindow() {
    mainWindow = new BrowserWindow({
        width: 1200,
        height: 760,
        minWidth: 900,
        minHeight: 600,
        show: false,
        webPreferences: {
            preload: path.join(
                __dirname,
                "preload.js"
            ),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true
        }
    });

    mainWindow.loadFile(
        path.join(
            __dirname,
            "..",
            "ui",
            "index.html"
        )
    );

    mainWindow.once(
        "ready-to-show",
        () => {
            mainWindow.show();
        }
    );

    mainWindow.on(
        "closed",
        () => {
            mainWindow = null;
        }
    );
}


ipcMain.handle(
    "app:ping",
    async () => {
        return {
            success: true,
            message: "IPC funcionando"
        };
    }
);


ipcMain.handle(
    "projects:list-recent",
    async () => {
        return {
            success: true,
            projects: loadProjects()
        };
    }
);


ipcMain.handle(
    "chat:get-context",
    async () => {
        try {
            const projectRoot =
                getProjectRoot();

            if (projectRoot === null) {
                return {
                    success: false,
                    error:
                        "Nenhum projeto ativo."
                };
            }

            const context =
                buildProjectContextSnapshot(
                    projectRoot
                );

            return {
                success: true,
                context
            };
        } catch (error) {
            console.error(
                "Erro ao carregar contexto do chat:",
                error
            );

            return {
                success: false,
                error:
                    error.message
            };
        }
    }
);


ipcMain.handle(
    "chat:add-user-message",
    async (
        _event,
        content
    ) => {
        try {
            const projectRoot =
                getProjectRoot();

            if (projectRoot === null) {
                return {
                    success: false,
                    error:
                        "Nenhum projeto ativo."
                };
            }

            const context =
                addProjectMessage(
                    projectRoot,
                    "user",
                    content
                );

            const message =
                context.messages[
                    context.messages.length - 1
                ];

            return {
                success: true,
                message
            };
        } catch (error) {
            console.error(
                "Erro ao salvar mensagem do chat:",
                error
            );

            return {
                success: false,
                error:
                    error.message
            };
        }
    }
);


ipcMain.handle(
    "chat:send-message",
    async (
        event,
        content
    ) => {
        try {
            const projectRoot =
                getProjectRoot();

            if (projectRoot === null) {
                return {
                    success: false,
                    error:
                        "Nenhum projeto ativo."
                };
            }

            if (
                typeof content !== "string" ||
                !content.trim()
            ) {
                return {
                    success: false,
                    error:
                        "A mensagem não pode estar vazia."
                };
            }

            const normalizedContent =
                content.trim();

            /*
             * O histórico é capturado ANTES de salvar
             * a mensagem atual, porque processMessage()
             * acrescenta a mensagem atual internamente.
             */
            const snapshot =
                buildProjectContextSnapshot(
                    projectRoot
                );

            const history =
                snapshot.messages.map(
                    (message) => ({
                        role:
                            message.role,
                        content:
                            message.content
                    })
                );

            const userContext =
                addProjectMessage(
                    projectRoot,
                    "user",
                    normalizedContent
                );

            const userMessage =
                userContext.messages[
                    userContext.messages.length - 1
                ];

            let response;

            try {
                response =
                    await processMessage(
                        normalizedContent,
                        history,
                        {
                            contextSnapshot:
                                snapshot,
                            onActivity:
                                (activity) => {
                                    if (
                                        !event.sender
                                            .isDestroyed()
                                    ) {
                                        event.sender.send(
                                            "agent:activity",
                                            activity
                                        );
                                    }
                                }
                        }
                    );
            } catch (error) {
                console.error(
                    "Erro no processamento do agente:",
                    error
                );

                return {
                    success: false,
                    userMessage,
                    error:
                        error.message
                };
            }

            if (
                typeof response !== "string" ||
                !response.trim()
            ) {
                return {
                    success: false,
                    userMessage,
                    error:
                        "O agente não retornou uma resposta válida."
                };
            }

            const assistantContext =
                addProjectMessage(
                    projectRoot,
                    "assistant",
                    response.trim()
                );

            const assistantMessage =
                assistantContext.messages[
                    assistantContext.messages.length - 1
                ];

            return {
                success: true,
                userMessage,
                assistantMessage
            };
        } catch (error) {
            console.error(
                "Erro ao enviar mensagem para o agente:",
                error
            );

            return {
                success: false,
                error:
                    error.message
            };
        }
    }
);


ipcMain.handle(
    "project:list-directory",
    async (
        _event,
        relativePath = ""
    ) => {
        try {
            const items =
                listProjectDirectory(
                    relativePath
                );

            return {
                success: true,
                items
            };
        } catch (error) {
            console.error(
                "Erro ao listar diretório do projeto:",
                error
            );

            return {
                success: false,
                error: error.message
            };
        }
    }
);


ipcMain.handle(
    "project:read-file-range",
    async (
        _event,
        relativePath,
        startLine = 1,
        maxLines = 80
    ) => {
        try {
            const result =
                await readProjectFileRange(
                    relativePath,
                    startLine,
                    maxLines
                );

            const projectRoot =
                getProjectRoot();

            if (projectRoot !== null) {
                addRecentProjectFile(
                    projectRoot,
                    result.relativePath,
                    {
                        startLine:
                            result.startLine,
                        endLine:
                            result.endLine,
                        summary:
                            `Leitura de ${result.lineCount} linha(s).`
                    }
                );
            }

            return {
                success: true,
                ...result
            };
        } catch (error) {
            if (
                error.message ===
                "Arquivo binário não pode ser lido como texto."
            ) {
                return {
                    success: false,
                    binary: true,
                    error:
                        "Arquivo binário — visualização textual indisponível."
                };
            }

            console.error(
                "Erro ao ler arquivo do projeto:",
                error
            );

            return {
                success: false,
                error: error.message
            };
        }
    }
);

ipcMain.handle(
    "project:read-text-file-for-editing",
    async (
        _event,
        relativePath
    ) => {
        try {
            const result =
                readProjectTextFileForEditing(
                    relativePath
                );

            return {
                success: true,
                ...result
            };
        } catch (error) {
            if (
                error.message ===
                "Arquivo binário não pode ser editado como texto."
            ) {
                return {
                    success: false,
                    binary: true,
                    error:
                        "Arquivo binário — edição textual indisponível."
                };
            }

            console.error(
                "Erro ao carregar arquivo para edição:",
                error
            );

            return {
                success: false,
                error: error.message
            };
        }
    }
);


ipcMain.handle(
    "project:search-files-by-name",
    async (
        _event,
        searchTerm,
        maxResults = 20
    ) => {
        try {
            const result =
                searchProjectFilesByName(
                    searchTerm,
                    maxResults
                );

            const projectRoot =
                getProjectRoot();

            if (projectRoot !== null) {
                addRecentToolResult(
                    projectRoot,
                    "search_files_by_name",
                    `Pesquisa por nome "${result.searchTerm}": ${result.resultCount} resultado(s).`
                );
            }

            return {
                success: true,
                ...result
            };
        } catch (error) {
            console.error(
                "Erro ao pesquisar arquivos por nome:",
                error
            );

            return {
                success: false,
                error: error.message
            };
        }
    }
);


ipcMain.handle(
    "project:search-text",
    async (
        _event,
        searchTerm,
        maxResults = 20
    ) => {
        try {
            const result =
                await searchProjectText(
                    searchTerm,
                    maxResults
                );

            const projectRoot =
                getProjectRoot();

            if (projectRoot !== null) {
                addRecentToolResult(
                    projectRoot,
                    "search_text",
                    `Pesquisa textual "${result.searchTerm}": ${result.resultCount} resultado(s).`
                );
            }

            return {
                success: true,
                ...result
            };
        } catch (error) {
            console.error(
                "Erro ao pesquisar texto no projeto:",
                error
            );

            return {
                success: false,
                error: error.message
            };
        }
    }
);


ipcMain.handle(
    "project:write-existing-text-file",
    async (
        _event,
        relativePath,
        content
    ) => {
        try {
            const result =
                writeExistingProjectTextFile(
                    relativePath,
                    content
                );

            const projectRoot =
                getProjectRoot();

            if (projectRoot !== null) {
                addRecentToolResult(
                    projectRoot,
                    "write_existing_text_file",
                    `Arquivo "${result.relativePath}" editado com sucesso. Tamanho anterior: ${result.previousSize} byte(s). Novo tamanho: ${result.newSize} byte(s). Bytes gravados: ${result.bytesWritten}.`
                );
            }

            return {
                success: true,
                ...result
            };
        } catch (error) {
            if (
                error.message ===
                "Arquivo binário não pode ser editado como texto."
            ) {
                return {
                    success: false,
                    binary: true,
                    error:
                        "Arquivo binário — edição textual indisponível."
                };
            }

            console.error(
                "Erro ao editar arquivo do projeto:",
                error
            );

            return {
                success: false,
                error: error.message
            };
        }
    }
);


ipcMain.handle(
    "project:run-node-version",
    async () => {
        try {
            const result =
                await runProjectCommand(
                    "node",
                    ["--version"]
                );

            const projectRoot =
                getProjectRoot();

            if (projectRoot !== null) {
                addRecentToolResult(
                    projectRoot,
                    "run_node_version",
                    `Comando controlado "node --version" concluído com exitCode ${result.exitCode}. Timeout: ${result.timedOut ? "sim" : "não"}.`
                );
            }

            return {
                success: true,
                ...result
            };
        } catch (error) {
            console.error(
                "Erro ao executar comando controlado:",
                error
            );

            return {
                success: false,
                error: error.message
            };
        }
    }
);


ipcMain.handle(
    "project:open-recent",
    async (
        _event,
        requestedPath
    ) => {
        try {
            if (
                getProjectRoot() !== null
            ) {
                return {
                    success: false,
                    locked: true,
                    error:
                        "Já existe um projeto ativo nesta sessão."
                };
            }

            if (
                typeof requestedPath !==
                    "string" ||
                !requestedPath.trim()
            ) {
                return {
                    success: false,
                    error:
                        "Projeto recente inválido."
                };
            }

            const projects =
                loadProjects();

            const recentProject =
                projects.find(
                    (project) => {
                        return (
                            project &&
                            typeof project.path ===
                                "string" &&
                            project.path ===
                                requestedPath
                        );
                    }
                );

            if (!recentProject) {
                return {
                    success: false,
                    error:
                        "Projeto não encontrado na lista de recentes."
                };
            }

            const projectRoot =
                setProjectRoot(
                    recentProject.path
                );

            addRecentProject(
                projectRoot
            );

            const projectSession =
                getOrCreateProjectSession(
                    projectRoot
                );

            const projectContext =
                getOrCreateProjectContext(
                    projectRoot
                );

            return {
                success: true,
                path: projectRoot,
                name:
                    path.basename(
                        projectRoot
                    ),
                session:
                    projectSession,
                context:
                    projectContext
            };
        } catch (error) {
            console.error(
                "Erro ao abrir projeto recente:",
                error
            );

            return {
                success: false,
                error:
                    "Não foi possível abrir o projeto recente."
            };
        }
    }
);


ipcMain.handle(
    "project:select",
    async () => {
        try {
            if (
                getProjectRoot() !== null
            ) {
                return {
                    success: false,
                    canceled: false,
                    locked: true,
                    error:
                        "Já existe um projeto ativo nesta sessão."
                };
            }

            const result =
                await dialog.showOpenDialog(
                    mainWindow,
                    {
                        title:
                            "Selecionar projeto",
                        properties: [
                            "openDirectory"
                        ]
                    }
                );

            if (
                result.canceled ||
                result.filePaths.length === 0
            ) {
                return {
                    success: false,
                    canceled: true
                };
            }

            const selectedPath =
                result.filePaths[0];

            const projectRoot =
                setProjectRoot(
                    selectedPath
                );

            addRecentProject(
                projectRoot
            );

            const projectSession =
                getOrCreateProjectSession(
                    projectRoot
                );

            const projectContext =
                getOrCreateProjectContext(
                    projectRoot
                );

            return {
                success: true,
                canceled: false,
                path:
                    projectRoot,
                name:
                    path.basename(
                        projectRoot
                    ),
                session:
                    projectSession,
                context:
                    projectContext
            };
        } catch (error) {
            console.error(
                "Erro ao selecionar projeto:",
                error
            );

            return {
                success: false,
                canceled: false,
                error:
                    "Não foi possível selecionar o projeto."
            };
        }
    }
);


app.whenReady().then(
    () => {
        createWindow();

        app.on(
            "activate",
            () => {
                if (
                    BrowserWindow
                        .getAllWindows()
                        .length === 0
                ) {
                    createWindow();
                }
            }
        );
    }
);


app.on(
    "window-all-closed",
    () => {
        if (
            process.platform !==
                "darwin"
        ) {
            app.quit();
        }
    }
);
