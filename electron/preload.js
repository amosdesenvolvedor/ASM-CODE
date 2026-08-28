const {
    contextBridge,
    ipcRenderer
} = require("electron");

contextBridge.exposeInMainWorld(
    "iaLocal",
    {
        appName: "IA Local DEV",
        version: "0.1.0",

        ping: async () => {
            return await ipcRenderer.invoke(
                "app:ping"
            );
        },

        getRecentProjects: async () => {
            return await ipcRenderer.invoke(
                "projects:list-recent"
            );
        },

        openRecentProject: async (
            projectPath
        ) => {
            return await ipcRenderer.invoke(
                "project:open-recent",
                projectPath
            );
        },

        selectProject: async () => {
            return await ipcRenderer.invoke(
                "project:select"
            );
        },

        getChatContext: async () => {
            return await ipcRenderer.invoke(
                "chat:get-context"
            );
        },

        addChatUserMessage: async (
            content
        ) => {
            return await ipcRenderer.invoke(
                "chat:add-user-message",
                content
            );
        },

        sendChatMessage: async (
            content
        ) => {
            return await ipcRenderer.invoke(
                "chat:send-message",
                content
            );
        },

        onAgentActivity: (
            callback
        ) => {
            if (
                typeof callback !== "function"
            ) {
                throw new TypeError(
                    "O callback de atividade deve ser uma função."
                );
            }

            const listener = (
                _event,
                activity
            ) => {
                callback(
                    activity
                );
            };

            ipcRenderer.on(
                "agent:activity",
                listener
            );

            return () => {
                ipcRenderer.removeListener(
                    "agent:activity",
                    listener
                );
            };
        },

        listProjectDirectory: async (
            relativePath = ""
        ) => {
            return await ipcRenderer.invoke(
                "project:list-directory",
                relativePath
            );
        },

        readProjectFileRange: async (
            relativePath,
            startLine = 1,
            maxLines = 80
        ) => {
            return await ipcRenderer.invoke(
                "project:read-file-range",
                relativePath,
                startLine,
                maxLines
            );
        },

        readProjectTextFileForEditing:
            async (
                relativePath
            ) => {
                return await ipcRenderer.invoke(
                    "project:read-text-file-for-editing",
                    relativePath
                );
            },

        searchProjectFilesByName:
            async (
                searchTerm,
                maxResults = 20
            ) => {
                return await ipcRenderer.invoke(
                    "project:search-files-by-name",
                    searchTerm,
                    maxResults
                );
            },

        searchProjectText: async (
            searchTerm,
            maxResults = 20
        ) => {
            return await ipcRenderer.invoke(
                "project:search-text",
                searchTerm,
                maxResults
            );
        },

        writeExistingProjectTextFile:
            async (
                relativePath,
                content
            ) => {
                return await ipcRenderer.invoke(
                    "project:write-existing-text-file",
                    relativePath,
                    content
                );
            },

        runNodeVersion: async () => {
            return await ipcRenderer.invoke(
                "project:run-node-version"
            );
        }
    }
);