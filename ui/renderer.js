document.addEventListener("DOMContentLoaded", async () => {
    const statusText =
        document.getElementById("status-text");

    const importProjectButton =
        document.getElementById("import-project-button");

    const projectEmptyState =
        document.getElementById("project-empty-state");

    const selectedProject =
        document.getElementById("selected-project");

    const selectedProjectName =
        document.getElementById("selected-project-name");

    const selectedProjectPath =
        document.getElementById("selected-project-path");

    const recentProjectsContainer =
        document.getElementById("recent-projects");

    const projectsSection =
        document.querySelector(".projects-section");

    const pageHeader =
        document.querySelector(".header");

    const workspace =
        document.getElementById("workspace");

    const workspaceProjectName =
        document.getElementById("workspace-project-name");

    const workspaceActiveProjectName =
        document.getElementById(
            "workspace-active-project-name"
        );

    const workspaceActiveProjectPath =
        document.getElementById(
            "workspace-active-project-path"
        );

    const projectFiles =
        document.getElementById("project-files");

    const filesSearchInput =
        document.getElementById(
            "files-search-input"
        );

    const textSearchInput =
        document.getElementById(
            "text-search-input"
        );

    const projectOverview =
        document.getElementById(
            "project-overview"
        );

    const filePreview =
        document.getElementById("file-preview");

    const filePreviewName =
        document.getElementById(
            "file-preview-name"
        );

    const filePreviewInfo =
        document.getElementById(
            "file-preview-info"
        );

    const filePreviewContent =
        document.getElementById(
            "file-preview-content"
        );

    const chatView =
        document.getElementById("chat-view");

    const chatMessages =
        document.getElementById(
            "chat-messages"
        );

    const chatEmptyState =
        document.getElementById(
            "chat-empty-state"
        );

    const chatInput =
        document.getElementById("chat-input");

    const chatSendButton =
        document.getElementById(
            "chat-send-button"
        );

    const sidebarItems =
        Array.from(
            document.querySelectorAll(
                ".sidebar-item"
            )
        );

    const projectSidebarItem =
        sidebarItems[0] || null;

    const chatSidebarItem =
        sidebarItems[1] || null;

    const filesSidebarItem =
        sidebarItems[2] || null;

    let fileEditorContainer = null;

    let currentChatMessages = [];

    let agentActivityEvents = [];
    let agentActivityState = "idle";
    let removeAgentActivityListener = null;


    function setActiveSidebarItem(
        activeItem
    ) {
        sidebarItems.forEach((item) => {
            item.style.background =
                "transparent";

            item.style.color =
                "#969ba6";

            item.style.cursor =
                "pointer";
        });

        if (activeItem) {
            activeItem.style.background =
                "#20242b";

            activeItem.style.color =
                "#e6e8ec";
        }
    }


    function normalizeChatLine(line) {
        return String(line || "")
            .replace(
                /\\_/g,
                "_"
            )
            .replace(
                /\\([#*`[\]()])/g,
                "$1"
            );
    }


    function isReportSectionTitle(line) {
        return /^\d+\.\s+.+/.test(
            line
        );
    }


    function createReportTextElement(
        text
    ) {
        const container =
            document.createElement("div");

        container.style.display =
            "flex";

        container.style.flexDirection =
            "column";

        container.style.gap =
            "0";

        const normalizedText =
            String(text || "")
                .replace(/\r\n/g, "\n")
                .replace(/\r/g, "\n");

        const lines =
            normalizedText.split("\n");

        let list = null;


        function closeList() {
            list = null;
        }


        lines.forEach(
            (originalLine) => {
                const line =
                    normalizeChatLine(
                        originalLine
                    );

                const trimmed =
                    line.trim();

                if (!trimmed) {
                    closeList();

                    const spacer =
                        document.createElement(
                            "div"
                        );

                    spacer.style.height =
                        "8px";

                    container.appendChild(
                        spacer
                    );

                    return;
                }


                if (
                    trimmed ===
                    "RELATÓRIO DO PROJETO"
                ) {
                    closeList();

                    const title =
                        document.createElement(
                            "div"
                        );

                    title.textContent =
                        trimmed;

                    title.style.fontSize =
                        "15px";

                    title.style.fontWeight =
                        "700";

                    title.style.color =
                        "#f0f2f5";

                    title.style.letterSpacing =
                        "0.02em";

                    title.style.marginBottom =
                        "4px";

                    container.appendChild(
                        title
                    );

                    return;
                }


                if (
                    trimmed.startsWith(
                        "Projeto:"
                    )
                ) {
                    closeList();

                    const project =
                        document.createElement(
                            "div"
                        );

                    project.textContent =
                        trimmed;

                    project.style.fontSize =
                        "12px";

                    project.style.color =
                        "#969ba6";

                    project.style.marginBottom =
                        "8px";

                    container.appendChild(
                        project
                    );

                    return;
                }


                if (
                    isReportSectionTitle(
                        trimmed
                    )
                ) {
                    closeList();

                    const section =
                        document.createElement(
                            "div"
                        );

                    section.textContent =
                        trimmed;

                    section.style.fontWeight =
                        "700";

                    section.style.fontSize =
                        "13px";

                    section.style.color =
                        "#e6e8ec";

                    section.style.marginTop =
                        "10px";

                    section.style.marginBottom =
                        "5px";

                    container.appendChild(
                        section
                    );

                    return;
                }


                if (
                    /^[-*]\s+/.test(
                        trimmed
                    )
                ) {
                    if (!list) {
                        list =
                            document.createElement(
                                "ul"
                            );

                        list.style.margin =
                            "2px 0 6px 0";

                        list.style.paddingLeft =
                            "20px";

                        list.style.display =
                            "flex";

                        list.style.flexDirection =
                            "column";

                        list.style.gap =
                            "3px";

                        container.appendChild(
                            list
                        );
                    }

                    const item =
                        document.createElement(
                            "li"
                        );

                    item.textContent =
                        trimmed.replace(
                            /^[-*]\s+/,
                            ""
                        );

                    item.style.color =
                        "#c5cad3";

                    list.appendChild(
                        item
                    );

                    return;
                }


                closeList();

                const paragraph =
                    document.createElement(
                        "div"
                    );

                paragraph.textContent =
                    line;

                paragraph.style.color =
                    "#c5cad3";

                paragraph.style.marginBottom =
                    "3px";

                container.appendChild(
                    paragraph
                );
            }
        );


        return container;
    }


    function createChatMessageElement(
        message
    ) {
        const wrapper =
            document.createElement("div");

        wrapper.style.display =
            "flex";

        wrapper.style.marginBottom =
            "16px";

        wrapper.dataset.chatRole =
            message.role || "message";

        if (message.role === "user") {
            wrapper.style.justifyContent =
                "flex-end";
        } else {
            wrapper.style.justifyContent =
                "flex-start";
        }

        const bubble =
            document.createElement("div");

        bubble.style.maxWidth =
            message.role === "assistant"
                ? "88%"
                : "75%";

        bubble.style.padding =
            message.role === "assistant"
                ? "14px 16px"
                : "10px 12px";

        bubble.style.border =
            "1px solid #292d35";

        bubble.style.borderRadius =
            "8px";

        bubble.style.wordBreak =
            "break-word";

        bubble.style.fontSize =
            "13px";

        bubble.style.lineHeight =
            "1.55";

        if (message.role === "user") {
            bubble.style.background =
                "#242830";

            bubble.style.color =
                "#e6e8ec";
        } else {
            bubble.style.background =
                "#181b21";

            bubble.style.color =
                "#c5cad3";
        }

        const role =
            document.createElement("div");

        role.style.marginBottom =
            "8px";

        role.style.color =
            "#737985";

        role.style.fontSize =
            "11px";

        role.style.fontWeight =
            "600";

        if (message.role === "user") {
            role.textContent =
                "Você";
        } else if (
            message.role === "assistant"
        ) {
            role.textContent =
                "IA Local DEV";
        } else {
            role.textContent =
                message.role ||
                "Mensagem";
        }

        const content =
            document.createElement("div");

        if (
            message.role === "assistant"
        ) {
            const formattedContent =
                createReportTextElement(
                    message.content || ""
                );

            content.appendChild(
                formattedContent
            );
        } else {
            content.textContent =
                message.content || "";

            content.style.whiteSpace =
                "pre-wrap";
        }

        bubble.appendChild(
            role
        );

        bubble.appendChild(
            content
        );

        wrapper.appendChild(
            bubble
        );

        return wrapper;
    }


    function createAgentActivityPanelElement() {
        const panel =
            document.createElement("div");

        panel.dataset.agentActivityPanel =
            "true";

        panel.style.marginBottom =
            "16px";

        panel.style.padding =
            "14px";

        panel.style.border =
            "1px solid #292d35";

        panel.style.borderRadius =
            "8px";

        panel.style.background =
            "#15181d";

        panel.style.color =
            "#c5cad3";

        panel.style.fontSize =
            "12px";

        panel.style.lineHeight =
            "1.5";

        const header =
            document.createElement("div");

        header.style.display =
            "flex";

        header.style.alignItems =
            "center";

        header.style.justifyContent =
            "space-between";

        header.style.gap =
            "12px";

        header.style.marginBottom =
            "12px";

        header.style.paddingBottom =
            "9px";

        header.style.borderBottom =
            "1px solid #242830";

        const title =
            document.createElement(
                "strong"
            );

        title.textContent =
            "Atividade dos agentes";

        title.style.color =
            "#e6e8ec";

        title.style.fontSize =
            "12px";

        const status =
            document.createElement(
                "span"
            );

        if (
            agentActivityState ===
            "completed"
        ) {
            status.textContent =
                "Concluído";
        } else if (
            agentActivityState ===
            "error"
        ) {
            status.textContent =
                "Erro";
        } else {
            status.textContent =
                "Trabalhando...";
        }

        status.style.color =
            "#969ba6";

        status.style.fontSize =
            "11px";

        status.style.padding =
            "3px 7px";

        status.style.border =
            "1px solid #292d35";

        status.style.borderRadius =
            "5px";

        status.style.background =
            "#181b21";

        header.appendChild(
            title
        );

        header.appendChild(
            status
        );

        panel.appendChild(
            header
        );

        const list =
            document.createElement("div");

        list.style.display =
            "flex";

        list.style.flexDirection =
            "column";

        list.style.gap =
            "0";

        agentActivityEvents.forEach(
            (activity, index) => {
                const item =
                    document.createElement(
                        "div"
                    );

                item.style.display =
                    "grid";

                item.style.gridTemplateColumns =
                    "150px minmax(0, 1fr)";

                item.style.gap =
                    "12px";

                item.style.alignItems =
                    "start";

                item.style.padding =
                    "7px 4px";

                if (
                    index <
                    agentActivityEvents.length - 1
                ) {
                    item.style.borderBottom =
                        "1px solid #20242b";
                }

                const agent =
                    document.createElement(
                        "span"
                    );

                agent.textContent =
                    activity.agent ||
                    "Agent";

                agent.style.color =
                    "#e6e8ec";

                agent.style.fontWeight =
                    "600";

                agent.style.wordBreak =
                    "break-word";

                const activityMessage =
                    document.createElement(
                        "span"
                    );

                activityMessage.textContent =
                    activity.message || "";

                activityMessage.style.color =
                    "#969ba6";

                activityMessage.style.wordBreak =
                    "break-word";

                item.appendChild(
                    agent
                );

                item.appendChild(
                    activityMessage
                );

                list.appendChild(
                    item
                );
            }
        );

        panel.appendChild(
            list
        );

        return panel;
    }


    function renderAgentActivityPanel() {
        const previousPanel =
            chatMessages.querySelector(
                '[data-agent-activity-panel="true"]'
            );

        if (previousPanel) {
            previousPanel.remove();
        }

        if (
            agentActivityState === "idle" ||
            agentActivityEvents.length === 0
        ) {
            return;
        }

        const panel =
            createAgentActivityPanelElement();

        if (
            agentActivityState ===
            "completed"
        ) {
            const assistantMessages =
                Array.from(
                    chatMessages.querySelectorAll(
                        '[data-chat-role="assistant"]'
                    )
                );

            const lastAssistant =
                assistantMessages[
                    assistantMessages.length - 1
                ];

            if (lastAssistant) {
                chatMessages.insertBefore(
                    panel,
                    lastAssistant
                );
            } else {
                chatMessages.appendChild(
                    panel
                );
            }
        } else {
            chatMessages.appendChild(
                panel
            );
        }

        chatMessages.scrollTop =
            chatMessages.scrollHeight;
    }


    function startAgentActivity() {
        agentActivityEvents = [];
        agentActivityState =
            "running";

        renderAgentActivityPanel();
    }


    function addAgentActivity(
        activity
    ) {
        if (
            !activity ||
            typeof activity !== "object" ||
            typeof activity.message !==
                "string"
        ) {
            return;
        }

        if (
            agentActivityState === "idle"
        ) {
            agentActivityState =
                "running";
        }

        agentActivityEvents.push({
            agent:
                typeof activity.agent ===
                    "string"
                    ? activity.agent
                    : "Agent",

            message:
                activity.message,

            data:
                activity.data ?? null,

            createdAt:
                activity.createdAt ||
                new Date().toISOString()
        });

        renderAgentActivityPanel();
    }


    function completeAgentActivity() {
        if (
            agentActivityEvents.length === 0
        ) {
            agentActivityState =
                "idle";

            return;
        }

        agentActivityState =
            "completed";

        renderAgentActivityPanel();
    }


    function failAgentActivity() {
        if (
            agentActivityEvents.length === 0
        ) {
            agentActivityState =
                "idle";

            return;
        }

        agentActivityState =
            "error";

        renderAgentActivityPanel();
    }


    function renderChatMessages(
        messages
    ) {
        chatMessages.replaceChildren();

        if (
            !Array.isArray(messages) ||
            messages.length === 0
        ) {
            chatMessages.appendChild(
                chatEmptyState
            );

            return;
        }

        messages.forEach(
            (message) => {
                const element =
                    createChatMessageElement(
                        message
                    );

                chatMessages.appendChild(
                    element
                );
            }
        );

        renderAgentActivityPanel();

        chatMessages.scrollTop =
            chatMessages.scrollHeight;
    }


    async function loadChatContext() {
        try {
            const result =
                await window.iaLocal
                    .getChatContext();

            if (
                !result ||
                !result.success
            ) {
                console.error(
                    result?.error ||
                    "Não foi possível carregar o contexto do chat."
                );

                return;
            }

            const messages =
                result.context &&
                Array.isArray(
                    result.context.messages
                )
                    ? result.context.messages
                    : [];

            currentChatMessages =
                messages;

            renderChatMessages(
                currentChatMessages
            );
        } catch (error) {
            console.error(
                "Erro ao carregar mensagens do chat:",
                error
            );
        }
    }


    async function sendChatMessage() {
        const content =
            chatInput.value.trim();

        if (!content) {
            return;
        }

        chatSendButton.disabled =
            true;

        chatInput.disabled =
            true;

        const previousButtonText =
            chatSendButton.textContent;

        chatSendButton.textContent =
            "Processando...";

        const temporaryUserMessage = {
            role: "user",
            content,
            createdAt:
                new Date().toISOString()
        };

        currentChatMessages.push(
            temporaryUserMessage
        );

        renderChatMessages(
            currentChatMessages
        );

        startAgentActivity();

        chatInput.value = "";

        try {
            const result =
                await window.iaLocal
                    .sendChatMessage(
                        content
                    );

            if (
                !result ||
                !result.success
            ) {
                console.error(
                    result?.error ||
                    "Não foi possível processar a mensagem."
                );

                await loadChatContext();

                failAgentActivity();

                return;
            }

            await loadChatContext();

            completeAgentActivity();
        } catch (error) {
            console.error(
                "Erro ao processar mensagem:",
                error
            );

            await loadChatContext();

            failAgentActivity();
        } finally {
            chatSendButton.disabled =
                false;

            chatInput.disabled =
                false;

            chatSendButton.textContent =
                previousButtonText;

            chatInput.focus();
        }
    }


    function hideChatView() {
        if (chatView) {
            chatView.hidden =
                true;
        }
    }


    function showChatView() {
        removeFileEditor();

        projectOverview.hidden =
            true;

        filePreview.hidden =
            true;

        filePreviewName.textContent =
            "";

        filePreviewInfo.textContent =
            "";

        filePreviewContent.textContent =
            "";

        chatView.hidden =
            false;

        setActiveSidebarItem(
            chatSidebarItem
        );

        loadChatContext();

        if (chatInput) {
            chatInput.focus();
        }
    }


    function removeFileEditor() {
        if (
            fileEditorContainer !== null
        ) {
            fileEditorContainer.remove();

            fileEditorContainer =
                null;
        }

        filePreviewContent.hidden =
            false;
    }


    function showFileEditor(
        result
    ) {
        hideChatView();

        setActiveSidebarItem(
            filesSidebarItem
        );

        removeFileEditor();

        const container =
            document.createElement(
                "div"
            );

        container.style.flex =
            "1";

        container.style.minHeight =
            "0";

        container.style.display =
            "flex";

        container.style.flexDirection =
            "column";

        container.style.background =
            "#111318";

        const toolbar =
            document.createElement(
                "div"
            );

        toolbar.style.display =
            "flex";

        toolbar.style.alignItems =
            "center";

        toolbar.style.justifyContent =
            "space-between";

        toolbar.style.gap =
            "12px";

        toolbar.style.padding =
            "8px 12px";

        toolbar.style.borderBottom =
            "1px solid #292d35";

        toolbar.style.background =
            "#15181d";

        const status =
            document.createElement(
                "span"
            );

        status.textContent =
            `Modo de edição · ${result.size} bytes`;

        status.style.color =
            "#969ba6";

        status.style.fontSize =
            "12px";

        const actions =
            document.createElement(
                "div"
            );

        actions.style.display =
            "flex";

        actions.style.alignItems =
            "center";

        actions.style.gap =
            "8px";

        const saveButton =
            document.createElement(
                "button"
            );

        saveButton.type =
            "button";

        saveButton.textContent =
            "Salvar";

        saveButton.style.padding =
            "6px 10px";

        saveButton.style.border =
            "1px solid #3a3f49";

        saveButton.style.borderRadius =
            "6px";

        saveButton.style.background =
            "#242830";

        saveButton.style.color =
            "#e6e8ec";

        saveButton.style.fontFamily =
            "inherit";

        saveButton.style.fontSize =
            "12px";

        saveButton.style.cursor =
            "pointer";

        const cancelButton =
            document.createElement(
                "button"
            );

        cancelButton.type =
            "button";

        cancelButton.textContent =
            "Cancelar";

        cancelButton.style.padding =
            "6px 10px";

        cancelButton.style.border =
            "1px solid #3a3f49";

        cancelButton.style.borderRadius =
            "6px";

        cancelButton.style.background =
            "#242830";

        cancelButton.style.color =
            "#e6e8ec";

        cancelButton.style.fontFamily =
            "inherit";

        cancelButton.style.fontSize =
            "12px";

        cancelButton.style.cursor =
            "pointer";

        const editor =
            document.createElement(
                "textarea"
            );

        editor.value =
            result.content;

        editor.spellcheck =
            false;

        editor.style.flex =
            "1";

        editor.style.minHeight =
            "0";

        editor.style.width =
            "100%";

        editor.style.resize =
            "none";

        editor.style.padding =
            "16px";

        editor.style.border =
            "0";

        editor.style.outline =
            "none";

        editor.style.background =
            "#111318";

        editor.style.color =
            "#c5cad3";

        editor.style.fontFamily =
            "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";

        editor.style.fontSize =
            "12px";

        editor.style.lineHeight =
            "1.6";

        editor.style.tabSize =
            "4";

        editor.style.whiteSpace =
            "pre";

        saveButton.addEventListener(
            "click",
            async () => {
                saveButton.disabled =
                    true;

                cancelButton.disabled =
                    true;

                editor.disabled =
                    true;

                saveButton.textContent =
                    "Salvando...";

                status.textContent =
                    "Salvando alterações...";

                try {
                    const saveResult =
                        await window.iaLocal
                            .writeExistingProjectTextFile(
                                result.relativePath,
                                editor.value
                            );

                    if (
                        !saveResult ||
                        !saveResult.success
                    ) {
                        status.textContent =
                            saveResult?.error ||
                            "Não foi possível salvar o arquivo.";

                        saveButton.disabled =
                            false;

                        cancelButton.disabled =
                            false;

                        editor.disabled =
                            false;

                        saveButton.textContent =
                            "Salvar";

                        editor.focus();

                        return;
                    }

                    removeFileEditor();

                    await openProjectFile(
                        result.relativePath
                    );

                    filePreviewInfo.textContent =
                        `Salvo · ${saveResult.newSize} bytes`;
                } catch (error) {
                    console.error(
                        "Erro ao salvar arquivo:",
                        error
                    );

                    status.textContent =
                        "Erro ao salvar o arquivo.";

                    saveButton.disabled =
                        false;

                    cancelButton.disabled =
                        false;

                    editor.disabled =
                        false;

                    saveButton.textContent =
                        "Salvar";

                    editor.focus();
                }
            }
        );

        cancelButton.addEventListener(
            "click",
            () => {
                removeFileEditor();

                filePreviewInfo.textContent =
                    "Edição cancelada";
            }
        );

        actions.appendChild(
            saveButton
        );

        actions.appendChild(
            cancelButton
        );

        toolbar.appendChild(
            status
        );

        toolbar.appendChild(
            actions
        );

        container.appendChild(
            toolbar
        );

        container.appendChild(
            editor
        );

        filePreviewContent.hidden =
            true;

        filePreview.appendChild(
            container
        );

        fileEditorContainer =
            container;

        editor.focus();
    }


    function createPreviewEditButton(
        relativePath
    ) {
        const button =
            document.createElement(
                "button"
            );

        button.type =
            "button";

        button.textContent =
            "Editar";

        button.dataset.fileEditButton =
            "true";

        button.style.flexShrink =
            "0";

        button.style.padding =
            "6px 10px";

        button.style.border =
            "1px solid #3a3f49";

        button.style.borderRadius =
            "6px";

        button.style.background =
            "#242830";

        button.style.color =
            "#e6e8ec";

        button.style.fontFamily =
            "inherit";

        button.style.fontSize =
            "12px";

        button.style.cursor =
            "pointer";

        button.addEventListener(
            "click",
            async () => {
                button.disabled =
                    true;

                button.textContent =
                    "Carregando...";

                try {
                    const result =
                        await window.iaLocal
                            .readProjectTextFileForEditing(
                                relativePath
                            );

                    if (
                        !result ||
                        !result.success
                    ) {
                        filePreviewInfo
                            .textContent =
                            result?.error ||
                            "Arquivo indisponível para edição.";

                        return;
                    }

                    showFileEditor(
                        result
                    );
                } catch (error) {
                    console.error(
                        "Erro ao carregar arquivo para edição:",
                        error
                    );

                    filePreviewInfo
                        .textContent =
                        "Erro ao carregar arquivo para edição.";
                } finally {
                    if (
                        button.isConnected
                    ) {
                        button.disabled =
                            false;

                        button.textContent =
                            "Editar";
                    }
                }
            }
        );

        return button;
    }


    function showFilesMessage(
        message
    ) {
        projectFiles.replaceChildren();

        const element =
            document.createElement(
                "div"
            );

        element.className =
            "files-message";

        element.textContent =
            message;

        projectFiles.appendChild(
            element
        );
    }


    function showProjectOverview() {
        hideChatView();

        removeFileEditor();

        projectOverview.hidden =
            false;

        filePreview.hidden =
            true;

        filePreviewName.textContent =
            "";

        filePreviewInfo.textContent =
            "";

        filePreviewContent.textContent =
            "";

        setActiveSidebarItem(
            projectSidebarItem
        );
    }


    function showFilePreviewLoading(
        relativePath
    ) {
        hideChatView();

        setActiveSidebarItem(
            filesSidebarItem
        );

        removeFileEditor();

        projectOverview.hidden =
            true;

        filePreview.hidden =
            false;

        filePreviewName.textContent =
            relativePath;

        filePreviewInfo.textContent =
            "Carregando...";

        filePreviewContent.textContent =
            "";
    }


    function showFilePreviewError(
        relativePath,
        message
    ) {
        hideChatView();

        setActiveSidebarItem(
            filesSidebarItem
        );

        removeFileEditor();

        projectOverview.hidden =
            true;

        filePreview.hidden =
            false;

        filePreviewName.textContent =
            relativePath;

        filePreviewInfo.textContent =
            "Erro";

        filePreviewContent.textContent =
            message;
    }


    function renderFilePreview(
        result
    ) {
        hideChatView();

        setActiveSidebarItem(
            filesSidebarItem
        );

        removeFileEditor();

        projectOverview.hidden =
            true;

        filePreview.hidden =
            false;

        filePreviewName.textContent =
            result.relativePath;

        const header =
            filePreview.querySelector(
                ".file-preview-header"
            );

        const previousEditButton =
            header.querySelector(
                "[data-file-edit-button]"
            );

        if (previousEditButton) {
            previousEditButton.remove();
        }

        const editButton =
            createPreviewEditButton(
                result.relativePath
            );

        header.appendChild(
            editButton
        );

        if (
            result.lineCount === 0
        ) {
            filePreviewInfo.textContent =
                "Arquivo vazio";

            filePreviewContent.textContent =
                "";

            return;
        }

        const rangeText =
            `Linhas ${result.startLine}-${result.endLine}`;

        filePreviewInfo.textContent =
            result.hasMore
                ? `${rangeText} · mais conteúdo disponível`
                : rangeText;

        const content =
            result.lines
                .map((line) => {
                    const lineNumber =
                        String(
                            line.lineNumber
                        ).padStart(
                            4,
                            " "
                        );

                    return (
                        `${lineNumber}  ` +
                        line.content
                    );
                })
                .join("\n");

        filePreviewContent.textContent =
            content;
    }


    async function openProjectFile(
        relativePath,
        startLine = 1
    ) {
        showFilePreviewLoading(
            relativePath
        );

        try {
            const result =
                await window.iaLocal
                    .readProjectFileRange(
                        relativePath,
                        startLine,
                        80
                    );

            if (
                !result ||
                !result.success
            ) {
                showFilePreviewError(
                    relativePath,
                    result?.error ||
                    "Não foi possível ler o arquivo."
                );

                return;
            }

            renderFilePreview(
                result
            );
        } catch (error) {
            console.error(
                "Erro ao abrir arquivo do projeto:",
                error
            );

            showFilePreviewError(
                relativePath,
                "Erro ao ler o arquivo."
            );
        }
    }


    function createFileItem(
        item,
        level = 0
    ) {
        const container =
            document.createElement(
                "div"
            );

        const row =
            document.createElement(
                "div"
            );

        row.className =
            "file-item";

        row.style.paddingLeft =
            `${10 + (level * 14)}px`;

        const symbol =
            document.createElement(
                "span"
            );

        symbol.className =
            "file-item-symbol";

        const name =
            document.createElement(
                "span"
            );

        name.className =
            "file-item-name";

        name.textContent =
            item.name;

        name.title =
            item.relativePath;

        row.appendChild(
            symbol
        );

        row.appendChild(
            name
        );

        container.appendChild(
            row
        );

        if (
            item.type ===
            "directory"
        ) {
            symbol.textContent =
                "▸";

            row.style.cursor =
                "pointer";

            let expanded =
                false;

            let loaded =
                false;

            const childrenContainer =
                document.createElement(
                    "div"
                );

            childrenContainer.hidden =
                true;

            container.appendChild(
                childrenContainer
            );

            row.addEventListener(
                "click",
                async () => {
                    if (expanded) {
                        expanded =
                            false;

                        symbol.textContent =
                            "▸";

                        childrenContainer.hidden =
                            true;

                        return;
                    }

                    expanded =
                        true;

                    symbol.textContent =
                        "▾";

                    childrenContainer.hidden =
                        false;

                    if (loaded) {
                        return;
                    }

                    childrenContainer
                        .replaceChildren();

                    const loading =
                        document.createElement(
                            "div"
                        );

                    loading.className =
                        "files-message";

                    loading.style.paddingLeft =
                        `${24 + (level * 14)}px`;

                    loading.textContent =
                        "Carregando...";

                    childrenContainer
                        .appendChild(
                            loading
                        );

                    try {
                        const result =
                            await window.iaLocal
                                .listProjectDirectory(
                                    item.relativePath
                                );

                        childrenContainer
                            .replaceChildren();

                        if (
                            !result ||
                            !result.success
                        ) {
                            const errorMessage =
                                document.createElement(
                                    "div"
                                );

                            errorMessage.className =
                                "files-message";

                            errorMessage.style.paddingLeft =
                                `${24 + (level * 14)}px`;

                            errorMessage.textContent =
                                result?.error ||
                                "Não foi possível carregar a pasta.";

                            childrenContainer
                                .appendChild(
                                    errorMessage
                                );

                            expanded =
                                false;

                            symbol.textContent =
                                "▸";

                            childrenContainer.hidden =
                                true;

                            return;
                        }

                        if (
                            !Array.isArray(
                                result.items
                            ) ||
                            result.items.length === 0
                        ) {
                            const emptyMessage =
                                document.createElement(
                                    "div"
                                );

                            emptyMessage.className =
                                "files-message";

                            emptyMessage.style.paddingLeft =
                                `${24 + (level * 14)}px`;

                            emptyMessage.textContent =
                                "Pasta vazia.";

                            childrenContainer
                                .appendChild(
                                    emptyMessage
                                );

                            loaded =
                                true;

                            return;
                        }

                        result.items.forEach(
                            (childItem) => {
                                const childElement =
                                    createFileItem(
                                        childItem,
                                        level + 1
                                    );

                                childrenContainer
                                    .appendChild(
                                        childElement
                                    );
                            }
                        );

                        loaded =
                            true;
                    } catch (error) {
                        console.error(
                            "Erro ao expandir diretório:",
                            error
                        );

                        childrenContainer
                            .replaceChildren();

                        const errorMessage =
                            document.createElement(
                                "div"
                            );

                        errorMessage.className =
                            "files-message";

                        errorMessage.style.paddingLeft =
                            `${24 + (level * 14)}px`;

                        errorMessage.textContent =
                            "Erro ao carregar a pasta.";

                        childrenContainer
                            .appendChild(
                                errorMessage
                            );

                        expanded =
                            false;

                        symbol.textContent =
                            "▸";

                        childrenContainer.hidden =
                            true;
                    }
                }
            );
        } else {
            symbol.textContent =
                "·";

            row.style.cursor =
                "pointer";

            row.addEventListener(
                "click",
                async () => {
                    await openProjectFile(
                        item.relativePath
                    );
                }
            );
        }

        return container;
    }

    function renderFileSearchResults(
        results
    ) {
        projectFiles.replaceChildren();

        if (
            !Array.isArray(results) ||
            results.length === 0
        ) {
            showFilesMessage(
                "Nenhum arquivo encontrado."
            );

            return;
        }

        results.forEach((item) => {
            const element =
                createFileItem({
                    name:
                        item.name,
                    type:
                        "file",
                    relativePath:
                        item.relativePath
                });

            projectFiles.appendChild(
                element
            );
        });
    }


    function renderTextSearchResults(
        results
    ) {
        projectFiles.replaceChildren();

        if (
            !Array.isArray(results) ||
            results.length === 0
        ) {
            showFilesMessage(
                "Nenhuma ocorrência encontrada."
            );

            return;
        }

        const resultsContainer =
            document.createElement(
                "div"
            );

        resultsContainer.className =
            "text-search-results";

        results.forEach((item) => {
            const button =
                document.createElement(
                    "button"
                );

            button.type =
                "button";

            button.className =
                "text-search-result";

            const pathElement =
                document.createElement(
                    "span"
                );

            pathElement.className =
                "text-search-result-path";

            pathElement.textContent =
                item.relativePath;

            const lineElement =
                document.createElement(
                    "span"
                );

            lineElement.className =
                "text-search-result-line";

            lineElement.textContent =
                `Linha ${item.lineNumber}`;

            const contentElement =
                document.createElement(
                    "span"
                );

            contentElement.className =
                "text-search-result-content";

            contentElement.textContent =
                item.content;

            button.appendChild(
                pathElement
            );

            button.appendChild(
                lineElement
            );

            button.appendChild(
                contentElement
            );

            button.addEventListener(
                "click",
                async () => {
                    const startLine =
                        Math.max(
                            1,
                            item.lineNumber - 10
                        );

                    await openProjectFile(
                        item.relativePath,
                        startLine
                    );
                }
            );

            resultsContainer
                .appendChild(
                    button
                );
        });

        projectFiles.appendChild(
            resultsContainer
        );
    }


    async function searchFilesByName(
        searchTerm
    ) {
        showFilesMessage(
            "Pesquisando..."
        );

        try {
            const result =
                await window.iaLocal
                    .searchProjectFilesByName(
                        searchTerm,
                        20
                    );

            if (
                !result ||
                !result.success
            ) {
                showFilesMessage(
                    result?.error ||
                    "Não foi possível pesquisar arquivos."
                );

                return;
            }

            renderFileSearchResults(
                result.results
            );
        } catch (error) {
            console.error(
                "Erro ao pesquisar arquivos:",
                error
            );

            showFilesMessage(
                "Erro ao pesquisar arquivos."
            );
        }
    }


    async function searchProjectText(
        searchTerm
    ) {
        showFilesMessage(
            "Pesquisando conteúdo..."
        );

        try {
            const result =
                await window.iaLocal
                    .searchProjectText(
                        searchTerm,
                        20
                    );

            if (
                !result ||
                !result.success
            ) {
                showFilesMessage(
                    result?.error ||
                    "Não foi possível pesquisar o conteúdo."
                );

                return;
            }

            renderTextSearchResults(
                result.results
            );
        } catch (error) {
            console.error(
                "Erro ao pesquisar conteúdo:",
                error
            );

            showFilesMessage(
                "Erro ao pesquisar conteúdo."
            );
        }
    }


    function renderProjectFiles(
        items
    ) {
        projectFiles.replaceChildren();

        if (
            !Array.isArray(items) ||
            items.length === 0
        ) {
            showFilesMessage(
                "Diretório vazio."
            );

            return;
        }

        items.forEach((item) => {
            const element =
                createFileItem(
                    item
                );

            projectFiles.appendChild(
                element
            );
        });
    }


    async function loadProjectRootFiles() {
        showFilesMessage(
            "Carregando..."
        );

        try {
            const result =
                await window.iaLocal
                    .listProjectDirectory(
                        ""
                    );

            if (
                !result ||
                !result.success
            ) {
                showFilesMessage(
                    result?.error ||
                    "Não foi possível carregar os arquivos."
                );

                return;
            }

            renderProjectFiles(
                result.items
            );
        } catch (error) {
            console.error(
                "Erro ao carregar arquivos do projeto:",
                error
            );

            showFilesMessage(
                "Erro ao carregar arquivos."
            );
        }
    }


    function activateProjectInterface(
        project
    ) {
        selectedProjectName.textContent =
            project.name;

        selectedProjectPath.textContent =
            project.path;

        projectEmptyState.hidden =
            true;

        selectedProject.hidden =
            false;

        importProjectButton.disabled =
            true;

        importProjectButton.textContent =
            "Projeto ativo nesta sessão";

        document
            .querySelectorAll(
                ".recent-project-item"
            )
            .forEach((button) => {
                button.disabled =
                    true;
            });

        workspaceProjectName.textContent =
            project.name;

        workspaceActiveProjectName
            .textContent =
            project.name;

        workspaceActiveProjectPath
            .textContent =
            project.path;

        filesSearchInput.value =
            "";

        textSearchInput.value =
            "";

        currentChatMessages =
            [];

        agentActivityEvents =
            [];

        agentActivityState =
            "idle";

        renderChatMessages(
            currentChatMessages
        );

        showProjectOverview();

        document.body.classList.add(
            "workspace-active"
        );

        pageHeader.hidden =
            true;

        projectsSection.hidden =
            true;

        workspace.hidden =
            false;

        loadProjectRootFiles();

        loadChatContext();
    }


    if (projectSidebarItem) {
        projectSidebarItem
            .addEventListener(
                "click",
                () => {
                    showProjectOverview();
                }
            );
    }


    if (chatSidebarItem) {
        chatSidebarItem
            .addEventListener(
                "click",
                () => {
                    showChatView();
                }
            );
    }


    if (filesSidebarItem) {
        filesSidebarItem
            .addEventListener(
                "click",
                () => {
                    hideChatView();

                    removeFileEditor();

                    projectOverview.hidden =
                        false;

                    filePreview.hidden =
                        true;

                    setActiveSidebarItem(
                        filesSidebarItem
                    );
                }
            );
    }


    if (chatSendButton) {
        chatSendButton
            .addEventListener(
                "click",
                async () => {
                    await sendChatMessage();
                }
            );
    }


    if (chatInput) {
        chatInput.addEventListener(
            "keydown",
            async (event) => {
                if (
                    event.key === "Enter" &&
                    !event.shiftKey
                ) {
                    event.preventDefault();

                    await sendChatMessage();
                }
            }
        );
    }


    /*
    ================================================
    ATIVIDADE DOS AGENTES
    ================================================

    O preload não expõe ipcRenderer diretamente.

    Ele entrega apenas onAgentActivity(),
    que registra este callback seguro.

    Cada evento recebido possui:

    {
        agent,
        message,
        data,
        createdAt
    }

    Esses eventos são temporários e não são
    armazenados no histórico do projeto.
    */

    if (
        window.iaLocal &&
        typeof window.iaLocal
            .onAgentActivity === "function"
    ) {
        try {
            removeAgentActivityListener =
                window.iaLocal
                    .onAgentActivity(
                        (activity) => {
                            addAgentActivity(
                                activity
                            );
                        }
                    );
        } catch (error) {
            console.error(
                "Erro ao registrar atividade dos agentes:",
                error
            );
        }
    } else {
        console.warn(
            "API de atividade dos agentes indisponível."
        );
    }


    /*
    Remove o listener quando a página for
    descarregada, evitando listeners órfãos.
    */

    window.addEventListener(
        "beforeunload",
        () => {
            if (
                typeof removeAgentActivityListener ===
                    "function"
            ) {
                removeAgentActivityListener();

                removeAgentActivityListener =
                    null;
            }
        }
    );


    try {
        const response =
            await window.iaLocal.ping();

        if (
            response &&
            response.success
        ) {
            statusText.textContent =
                response.message;
        } else {
            statusText.textContent =
                "Falha na comunicação IPC";
        }
    } catch (error) {
        console.error(
            "Erro no teste IPC:",
            error
        );

        statusText.textContent =
            "Erro na comunicação IPC";
    }


    try {
        const recentProjectsResponse =
            await window.iaLocal
                .getRecentProjects();

        if (
            recentProjectsResponse &&
            recentProjectsResponse.success &&
            Array.isArray(
                recentProjectsResponse.projects
            )
        ) {
            recentProjectsResponse
                .projects
                .forEach((project) => {
                    const item =
                        document.createElement(
                            "button"
                        );

                    item.type =
                        "button";

                    item.className =
                        "recent-project-item";

                    const name =
                        document.createElement(
                            "strong"
                        );

                    name.textContent =
                        project.name;

                    const projectPath =
                        document.createElement(
                            "span"
                        );

                    projectPath.textContent =
                        project.path;

                    item.appendChild(
                        name
                    );

                    item.appendChild(
                        projectPath
                    );

                    item.addEventListener(
                        "click",
                        async () => {
                            try {
                                const result =
                                    await window.iaLocal
                                        .openRecentProject(
                                            project.path
                                        );

                                if (
                                    !result ||
                                    !result.success
                                ) {
                                    console.error(
                                        result?.error ||
                                        "Não foi possível abrir o projeto recente."
                                    );

                                    return;
                                }

                                activateProjectInterface(
                                    result
                                );
                            } catch (error) {
                                console.error(
                                    "Erro ao abrir projeto recente:",
                                    error
                                );
                            }
                        }
                    );

                    recentProjectsContainer
                        .appendChild(
                            item
                        );
                });
        }
    } catch (error) {
        console.error(
            "Erro ao carregar projetos recentes:",
            error
        );
    }


    importProjectButton.addEventListener(
        "click",
        async () => {
            try {
                const result =
                    await window.iaLocal
                        .selectProject();

                if (
                    !result ||
                    result.canceled
                ) {
                    return;
                }

                if (!result.success) {
                    console.error(
                        result.error ||
                        "Não foi possível selecionar o projeto."
                    );

                    return;
                }

                activateProjectInterface(
                    result
                );
            } catch (error) {
                console.error(
                    "Erro ao abrir seletor de projeto:",
                    error
                );
            }
        }
    );


    let fileSearchTimeout =
        null;

    filesSearchInput.addEventListener(
        "input",
        () => {
            const searchTerm =
                filesSearchInput
                    .value
                    .trim();

            if (
                fileSearchTimeout !== null
            ) {
                clearTimeout(
                    fileSearchTimeout
                );

                fileSearchTimeout =
                    null;
            }

            textSearchInput.value =
                "";

            if (
                searchTerm === ""
            ) {
                loadProjectRootFiles();

                return;
            }

            fileSearchTimeout =
                setTimeout(
                    () => {
                        searchFilesByName(
                            searchTerm
                        );

                        fileSearchTimeout =
                            null;
                    },
                    250
                );
        }
    );


    let textSearchTimeout =
        null;

    textSearchInput.addEventListener(
        "input",
        () => {
            const searchTerm =
                textSearchInput
                    .value
                    .trim();

            if (
                textSearchTimeout !== null
            ) {
                clearTimeout(
                    textSearchTimeout
                );

                textSearchTimeout =
                    null;
            }

            filesSearchInput.value =
                "";

            if (
                searchTerm === ""
            ) {
                loadProjectRootFiles();

                return;
            }

            textSearchTimeout =
                setTimeout(
                    () => {
                        searchProjectText(
                            searchTerm
                        );

                        textSearchTimeout =
                            null;
                    },
                    300
                );
        }
    );
});