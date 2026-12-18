/**
 * Post-M1 default-store byte baseline, captured from the unmodified code by
 * `default-store-scenario.ts` (random IDs normalised to <ID-n>).
 * Never overwrite in later work packages.
 */

export interface DefaultStoreBaselineStep {
    label: string;
    index: string | null;
    projects: Record<string, string>;
}

export const DEFAULT_STORE_BASELINE: DefaultStoreBaselineStep[] = [
    {
        "label": "create project",
        "index": "{\n    \"Projects\": [\n        {\n            \"Id\": \"alpha-project\",\n            \"Name\": \"Alpha Project\"\n        }\n    ],\n    \"SchemaVersion\": 1\n}\n",
        "projects": {
            "alpha-project.json": "{\n    \"Id\": \"alpha-project\",\n    \"Name\": \"Alpha Project\",\n    \"Description\": \"First description\",\n    \"DateCreated\": \"2026-01-01T00:00:00.000Z\",\n    \"DateModified\": \"2026-01-01T00:00:00.000Z\",\n    \"Repositories\": [\n        \"alpha\"\n    ],\n    \"Workspaces\": {\n        \"STABLE\": {\n            \"Description\": \"Stable workspace\",\n            \"DateCreated\": \"2026-01-01T00:00:00.000Z\",\n            \"DateModified\": \"2026-01-01T00:00:00.000Z\"\n        }\n    },\n    \"SchemaVersion\": 1\n}\n"
        }
    },
    {
        "label": "update project",
        "index": "{\n    \"Projects\": [\n        {\n            \"Id\": \"alpha-project\",\n            \"Name\": \"Alpha Renamed\"\n        }\n    ],\n    \"SchemaVersion\": 1\n}\n",
        "projects": {
            "alpha-project.json": "{\n    \"Id\": \"alpha-project\",\n    \"Name\": \"Alpha Renamed\",\n    \"Description\": \"Second description\",\n    \"DateCreated\": \"2026-01-01T00:00:00.000Z\",\n    \"DateModified\": \"2026-01-01T00:00:01.000Z\",\n    \"Repositories\": [\n        \"alpha\"\n    ],\n    \"Workspaces\": {\n        \"STABLE\": {\n            \"Description\": \"Stable workspace\",\n            \"DateCreated\": \"2026-01-01T00:00:00.000Z\",\n            \"DateModified\": \"2026-01-01T00:00:00.000Z\"\n        }\n    },\n    \"SchemaVersion\": 1\n}\n"
        }
    },
    {
        "label": "add repository",
        "index": "{\n    \"Projects\": [\n        {\n            \"Id\": \"alpha-project\",\n            \"Name\": \"Alpha Renamed\"\n        }\n    ],\n    \"SchemaVersion\": 1\n}\n",
        "projects": {
            "alpha-project.json": "{\n    \"Id\": \"alpha-project\",\n    \"Name\": \"Alpha Renamed\",\n    \"Description\": \"Second description\",\n    \"DateCreated\": \"2026-01-01T00:00:00.000Z\",\n    \"DateModified\": \"2026-01-01T00:00:02.000Z\",\n    \"Repositories\": [\n        \"alpha\",\n        \"beta\"\n    ],\n    \"Workspaces\": {\n        \"STABLE\": {\n            \"Description\": \"Stable workspace\",\n            \"DateCreated\": \"2026-01-01T00:00:00.000Z\",\n            \"DateModified\": \"2026-01-01T00:00:00.000Z\"\n        }\n    },\n    \"SchemaVersion\": 1\n}\n"
        }
    },
    {
        "label": "set repository role",
        "index": "{\n    \"Projects\": [\n        {\n            \"Id\": \"alpha-project\",\n            \"Name\": \"Alpha Renamed\"\n        }\n    ],\n    \"SchemaVersion\": 1\n}\n",
        "projects": {
            "alpha-project.json": "{\n    \"Id\": \"alpha-project\",\n    \"Name\": \"Alpha Renamed\",\n    \"Description\": \"Second description\",\n    \"DateCreated\": \"2026-01-01T00:00:00.000Z\",\n    \"DateModified\": \"2026-01-01T00:00:03.000Z\",\n    \"Repositories\": [\n        \"alpha\",\n        \"beta\"\n    ],\n    \"Workspaces\": {\n        \"STABLE\": {\n            \"Description\": \"Stable workspace\",\n            \"DateCreated\": \"2026-01-01T00:00:00.000Z\",\n            \"DateModified\": \"2026-01-01T00:00:00.000Z\"\n        }\n    },\n    \"SchemaVersion\": 1,\n    \"RepositoryRoles\": {\n        \"beta\": \"Backend service\"\n    }\n}\n"
        }
    },
    {
        "label": "clear repository role",
        "index": "{\n    \"Projects\": [\n        {\n            \"Id\": \"alpha-project\",\n            \"Name\": \"Alpha Renamed\"\n        }\n    ],\n    \"SchemaVersion\": 1\n}\n",
        "projects": {
            "alpha-project.json": "{\n    \"Id\": \"alpha-project\",\n    \"Name\": \"Alpha Renamed\",\n    \"Description\": \"Second description\",\n    \"DateCreated\": \"2026-01-01T00:00:00.000Z\",\n    \"DateModified\": \"2026-01-01T00:00:04.000Z\",\n    \"Repositories\": [\n        \"alpha\",\n        \"beta\"\n    ],\n    \"Workspaces\": {\n        \"STABLE\": {\n            \"Description\": \"Stable workspace\",\n            \"DateCreated\": \"2026-01-01T00:00:00.000Z\",\n            \"DateModified\": \"2026-01-01T00:00:00.000Z\"\n        }\n    },\n    \"SchemaVersion\": 1\n}\n"
        }
    },
    {
        "label": "set repository role again",
        "index": "{\n    \"Projects\": [\n        {\n            \"Id\": \"alpha-project\",\n            \"Name\": \"Alpha Renamed\"\n        }\n    ],\n    \"SchemaVersion\": 1\n}\n",
        "projects": {
            "alpha-project.json": "{\n    \"Id\": \"alpha-project\",\n    \"Name\": \"Alpha Renamed\",\n    \"Description\": \"Second description\",\n    \"DateCreated\": \"2026-01-01T00:00:00.000Z\",\n    \"DateModified\": \"2026-01-01T00:00:05.000Z\",\n    \"Repositories\": [\n        \"alpha\",\n        \"beta\"\n    ],\n    \"Workspaces\": {\n        \"STABLE\": {\n            \"Description\": \"Stable workspace\",\n            \"DateCreated\": \"2026-01-01T00:00:00.000Z\",\n            \"DateModified\": \"2026-01-01T00:00:00.000Z\"\n        }\n    },\n    \"SchemaVersion\": 1,\n    \"RepositoryRoles\": {\n        \"beta\": \"Backend service\"\n    }\n}\n"
        }
    },
    {
        "label": "remove repository",
        "index": "{\n    \"Projects\": [\n        {\n            \"Id\": \"alpha-project\",\n            \"Name\": \"Alpha Renamed\"\n        }\n    ],\n    \"SchemaVersion\": 1\n}\n",
        "projects": {
            "alpha-project.json": "{\n    \"Id\": \"alpha-project\",\n    \"Name\": \"Alpha Renamed\",\n    \"Description\": \"Second description\",\n    \"DateCreated\": \"2026-01-01T00:00:00.000Z\",\n    \"DateModified\": \"2026-01-01T00:00:06.000Z\",\n    \"Repositories\": [\n        \"alpha\"\n    ],\n    \"Workspaces\": {\n        \"STABLE\": {\n            \"Description\": \"Stable workspace\",\n            \"DateCreated\": \"2026-01-01T00:00:00.000Z\",\n            \"DateModified\": \"2026-01-01T00:00:00.000Z\"\n        }\n    },\n    \"SchemaVersion\": 1\n}\n"
        }
    },
    {
        "label": "add custom file",
        "index": "{\n    \"Projects\": [\n        {\n            \"Id\": \"alpha-project\",\n            \"Name\": \"Alpha Renamed\"\n        }\n    ],\n    \"SchemaVersion\": 1\n}\n",
        "projects": {
            "alpha-project.json": "{\n    \"Id\": \"alpha-project\",\n    \"Name\": \"Alpha Renamed\",\n    \"Description\": \"Second description\",\n    \"DateCreated\": \"2026-01-01T00:00:00.000Z\",\n    \"DateModified\": \"2026-01-01T00:00:07.000Z\",\n    \"Repositories\": [\n        \"alpha\"\n    ],\n    \"Workspaces\": {\n        \"STABLE\": {\n            \"Description\": \"Stable workspace\",\n            \"DateCreated\": \"2026-01-01T00:00:00.000Z\",\n            \"DateModified\": \"2026-01-01T00:00:00.000Z\"\n        }\n    },\n    \"SchemaVersion\": 1,\n    \"CustomFiles\": [\n        {\n            \"Id\": \"<ID-1>\",\n            \"Directory\": \"docs\",\n            \"FileName\": \"NOTES.md\",\n            \"Label\": \"Notes\",\n            \"Description\": \"Shared notes\",\n            \"Content\": \"Hello\\n\",\n            \"ListInAgents\": true,\n            \"LineEnding\": \"lf\",\n            \"DateModified\": \"2026-01-01T00:00:07.000Z\"\n        }\n    ]\n}\n"
        }
    },
    {
        "label": "update custom file",
        "index": "{\n    \"Projects\": [\n        {\n            \"Id\": \"alpha-project\",\n            \"Name\": \"Alpha Renamed\"\n        }\n    ],\n    \"SchemaVersion\": 1\n}\n",
        "projects": {
            "alpha-project.json": "{\n    \"Id\": \"alpha-project\",\n    \"Name\": \"Alpha Renamed\",\n    \"Description\": \"Second description\",\n    \"DateCreated\": \"2026-01-01T00:00:00.000Z\",\n    \"DateModified\": \"2026-01-01T00:00:08.000Z\",\n    \"Repositories\": [\n        \"alpha\"\n    ],\n    \"Workspaces\": {\n        \"STABLE\": {\n            \"Description\": \"Stable workspace\",\n            \"DateCreated\": \"2026-01-01T00:00:00.000Z\",\n            \"DateModified\": \"2026-01-01T00:00:00.000Z\"\n        }\n    },\n    \"SchemaVersion\": 1,\n    \"CustomFiles\": [\n        {\n            \"Id\": \"<ID-1>\",\n            \"Directory\": \"docs\",\n            \"FileName\": \"NOTES.md\",\n            \"Label\": \"Notes v2\",\n            \"Description\": \"Shared notes v2\",\n            \"Content\": \"Hello again\\n\",\n            \"ListInAgents\": false,\n            \"LineEnding\": \"lf\",\n            \"DateModified\": \"2026-01-01T00:00:08.000Z\"\n        }\n    ]\n}\n"
        }
    },
    {
        "label": "remove custom file",
        "index": "{\n    \"Projects\": [\n        {\n            \"Id\": \"alpha-project\",\n            \"Name\": \"Alpha Renamed\"\n        }\n    ],\n    \"SchemaVersion\": 1\n}\n",
        "projects": {
            "alpha-project.json": "{\n    \"Id\": \"alpha-project\",\n    \"Name\": \"Alpha Renamed\",\n    \"Description\": \"Second description\",\n    \"DateCreated\": \"2026-01-01T00:00:00.000Z\",\n    \"DateModified\": \"2026-01-01T00:00:09.000Z\",\n    \"Repositories\": [\n        \"alpha\"\n    ],\n    \"Workspaces\": {\n        \"STABLE\": {\n            \"Description\": \"Stable workspace\",\n            \"DateCreated\": \"2026-01-01T00:00:00.000Z\",\n            \"DateModified\": \"2026-01-01T00:00:00.000Z\"\n        }\n    },\n    \"SchemaVersion\": 1,\n    \"CustomFiles\": []\n}\n"
        }
    },
    {
        "label": "add project directive",
        "index": "{\n    \"Projects\": [\n        {\n            \"Id\": \"alpha-project\",\n            \"Name\": \"Alpha Renamed\"\n        }\n    ],\n    \"SchemaVersion\": 1\n}\n",
        "projects": {
            "alpha-project.json": "{\n    \"Id\": \"alpha-project\",\n    \"Name\": \"Alpha Renamed\",\n    \"Description\": \"Second description\",\n    \"DateCreated\": \"2026-01-01T00:00:00.000Z\",\n    \"DateModified\": \"2026-01-01T00:00:10.000Z\",\n    \"Repositories\": [\n        \"alpha\"\n    ],\n    \"Workspaces\": {\n        \"STABLE\": {\n            \"Description\": \"Stable workspace\",\n            \"DateCreated\": \"2026-01-01T00:00:00.000Z\",\n            \"DateModified\": \"2026-01-01T00:00:00.000Z\"\n        }\n    },\n    \"SchemaVersion\": 1,\n    \"CustomFiles\": [],\n    \"Directives\": [\n        {\n            \"Id\": \"<ID-2>\",\n            \"Text\": \"Always run the tests.\",\n            \"DateModified\": \"2026-01-01T00:00:10.000Z\"\n        }\n    ]\n}\n"
        }
    },
    {
        "label": "update project directive",
        "index": "{\n    \"Projects\": [\n        {\n            \"Id\": \"alpha-project\",\n            \"Name\": \"Alpha Renamed\"\n        }\n    ],\n    \"SchemaVersion\": 1\n}\n",
        "projects": {
            "alpha-project.json": "{\n    \"Id\": \"alpha-project\",\n    \"Name\": \"Alpha Renamed\",\n    \"Description\": \"Second description\",\n    \"DateCreated\": \"2026-01-01T00:00:00.000Z\",\n    \"DateModified\": \"2026-01-01T00:00:11.000Z\",\n    \"Repositories\": [\n        \"alpha\"\n    ],\n    \"Workspaces\": {\n        \"STABLE\": {\n            \"Description\": \"Stable workspace\",\n            \"DateCreated\": \"2026-01-01T00:00:00.000Z\",\n            \"DateModified\": \"2026-01-01T00:00:00.000Z\"\n        }\n    },\n    \"SchemaVersion\": 1,\n    \"CustomFiles\": [],\n    \"Directives\": [\n        {\n            \"Id\": \"<ID-2>\",\n            \"Text\": \"Always run the full tests.\",\n            \"DateModified\": \"2026-01-01T00:00:11.000Z\"\n        }\n    ]\n}\n"
        }
    },
    {
        "label": "add workspace",
        "index": "{\n    \"Projects\": [\n        {\n            \"Id\": \"alpha-project\",\n            \"Name\": \"Alpha Renamed\"\n        }\n    ],\n    \"SchemaVersion\": 1\n}\n",
        "projects": {
            "alpha-project.json": "{\n    \"Id\": \"alpha-project\",\n    \"Name\": \"Alpha Renamed\",\n    \"Description\": \"Second description\",\n    \"DateCreated\": \"2026-01-01T00:00:00.000Z\",\n    \"DateModified\": \"2026-01-01T00:00:12.000Z\",\n    \"Repositories\": [\n        \"alpha\"\n    ],\n    \"Workspaces\": {\n        \"STABLE\": {\n            \"Description\": \"Stable workspace\",\n            \"DateCreated\": \"2026-01-01T00:00:00.000Z\",\n            \"DateModified\": \"2026-01-01T00:00:00.000Z\"\n        },\n        \"DEV\": {\n            \"Description\": \"Development workspace\",\n            \"DateCreated\": \"2026-01-01T00:00:12.000Z\",\n            \"DateModified\": \"2026-01-01T00:00:12.000Z\"\n        }\n    },\n    \"SchemaVersion\": 1,\n    \"CustomFiles\": [],\n    \"Directives\": [\n        {\n            \"Id\": \"<ID-2>\",\n            \"Text\": \"Always run the full tests.\",\n            \"DateModified\": \"2026-01-01T00:00:11.000Z\"\n        }\n    ]\n}\n"
        }
    },
    {
        "label": "add workspace directive",
        "index": "{\n    \"Projects\": [\n        {\n            \"Id\": \"alpha-project\",\n            \"Name\": \"Alpha Renamed\"\n        }\n    ],\n    \"SchemaVersion\": 1\n}\n",
        "projects": {
            "alpha-project.json": "{\n    \"Id\": \"alpha-project\",\n    \"Name\": \"Alpha Renamed\",\n    \"Description\": \"Second description\",\n    \"DateCreated\": \"2026-01-01T00:00:00.000Z\",\n    \"DateModified\": \"2026-01-01T00:00:13.000Z\",\n    \"Repositories\": [\n        \"alpha\"\n    ],\n    \"Workspaces\": {\n        \"STABLE\": {\n            \"Description\": \"Stable workspace\",\n            \"DateCreated\": \"2026-01-01T00:00:00.000Z\",\n            \"DateModified\": \"2026-01-01T00:00:00.000Z\"\n        },\n        \"DEV\": {\n            \"Description\": \"Development workspace\",\n            \"DateCreated\": \"2026-01-01T00:00:12.000Z\",\n            \"DateModified\": \"2026-01-01T00:00:13.000Z\",\n            \"Directives\": [\n                {\n                    \"Id\": \"<ID-3>\",\n                    \"Text\": \"Work on the feature branch.\",\n                    \"DateModified\": \"2026-01-01T00:00:13.000Z\"\n                }\n            ]\n        }\n    },\n    \"SchemaVersion\": 1,\n    \"CustomFiles\": [],\n    \"Directives\": [\n        {\n            \"Id\": \"<ID-2>\",\n            \"Text\": \"Always run the full tests.\",\n            \"DateModified\": \"2026-01-01T00:00:11.000Z\"\n        }\n    ]\n}\n"
        }
    },
    {
        "label": "update workspace directive",
        "index": "{\n    \"Projects\": [\n        {\n            \"Id\": \"alpha-project\",\n            \"Name\": \"Alpha Renamed\"\n        }\n    ],\n    \"SchemaVersion\": 1\n}\n",
        "projects": {
            "alpha-project.json": "{\n    \"Id\": \"alpha-project\",\n    \"Name\": \"Alpha Renamed\",\n    \"Description\": \"Second description\",\n    \"DateCreated\": \"2026-01-01T00:00:00.000Z\",\n    \"DateModified\": \"2026-01-01T00:00:14.000Z\",\n    \"Repositories\": [\n        \"alpha\"\n    ],\n    \"Workspaces\": {\n        \"STABLE\": {\n            \"Description\": \"Stable workspace\",\n            \"DateCreated\": \"2026-01-01T00:00:00.000Z\",\n            \"DateModified\": \"2026-01-01T00:00:00.000Z\"\n        },\n        \"DEV\": {\n            \"Description\": \"Development workspace\",\n            \"DateCreated\": \"2026-01-01T00:00:12.000Z\",\n            \"DateModified\": \"2026-01-01T00:00:14.000Z\",\n            \"Directives\": [\n                {\n                    \"Id\": \"<ID-3>\",\n                    \"Text\": \"Work on the release branch.\",\n                    \"DateModified\": \"2026-01-01T00:00:14.000Z\"\n                }\n            ]\n        }\n    },\n    \"SchemaVersion\": 1,\n    \"CustomFiles\": [],\n    \"Directives\": [\n        {\n            \"Id\": \"<ID-2>\",\n            \"Text\": \"Always run the full tests.\",\n            \"DateModified\": \"2026-01-01T00:00:11.000Z\"\n        }\n    ]\n}\n"
        }
    },
    {
        "label": "update workspace",
        "index": "{\n    \"Projects\": [\n        {\n            \"Id\": \"alpha-project\",\n            \"Name\": \"Alpha Renamed\"\n        }\n    ],\n    \"SchemaVersion\": 1\n}\n",
        "projects": {
            "alpha-project.json": "{\n    \"Id\": \"alpha-project\",\n    \"Name\": \"Alpha Renamed\",\n    \"Description\": \"Second description\",\n    \"DateCreated\": \"2026-01-01T00:00:00.000Z\",\n    \"DateModified\": \"2026-01-01T00:00:15.000Z\",\n    \"Repositories\": [\n        \"alpha\"\n    ],\n    \"Workspaces\": {\n        \"STABLE\": {\n            \"Description\": \"Stable workspace\",\n            \"DateCreated\": \"2026-01-01T00:00:00.000Z\",\n            \"DateModified\": \"2026-01-01T00:00:00.000Z\"\n        },\n        \"DEV\": {\n            \"Description\": \"Development workspace v2\",\n            \"DateCreated\": \"2026-01-01T00:00:12.000Z\",\n            \"DateModified\": \"2026-01-01T00:00:15.000Z\",\n            \"Directives\": [\n                {\n                    \"Id\": \"<ID-3>\",\n                    \"Text\": \"Work on the release branch.\",\n                    \"DateModified\": \"2026-01-01T00:00:14.000Z\"\n                }\n            ],\n            \"Notes\": \"Some notes\"\n        }\n    },\n    \"SchemaVersion\": 1,\n    \"CustomFiles\": [],\n    \"Directives\": [\n        {\n            \"Id\": \"<ID-2>\",\n            \"Text\": \"Always run the full tests.\",\n            \"DateModified\": \"2026-01-01T00:00:11.000Z\"\n        }\n    ]\n}\n"
        }
    },
    {
        "label": "rename workspace",
        "index": "{\n    \"Projects\": [\n        {\n            \"Id\": \"alpha-project\",\n            \"Name\": \"Alpha Renamed\"\n        }\n    ],\n    \"SchemaVersion\": 1\n}\n",
        "projects": {
            "alpha-project.json": "{\n    \"Id\": \"alpha-project\",\n    \"Name\": \"Alpha Renamed\",\n    \"Description\": \"Second description\",\n    \"DateCreated\": \"2026-01-01T00:00:00.000Z\",\n    \"DateModified\": \"2026-01-01T00:00:16.000Z\",\n    \"Repositories\": [\n        \"alpha\"\n    ],\n    \"Workspaces\": {\n        \"STABLE\": {\n            \"Description\": \"Stable workspace\",\n            \"DateCreated\": \"2026-01-01T00:00:00.000Z\",\n            \"DateModified\": \"2026-01-01T00:00:00.000Z\"\n        },\n        \"DEVB\": {\n            \"Description\": \"Development workspace v2\",\n            \"DateCreated\": \"2026-01-01T00:00:12.000Z\",\n            \"DateModified\": \"2026-01-01T00:00:16.000Z\",\n            \"Directives\": [\n                {\n                    \"Id\": \"<ID-3>\",\n                    \"Text\": \"Work on the release branch.\",\n                    \"DateModified\": \"2026-01-01T00:00:14.000Z\"\n                }\n            ],\n            \"Notes\": \"Some notes\"\n        }\n    },\n    \"SchemaVersion\": 1,\n    \"CustomFiles\": [],\n    \"Directives\": [\n        {\n            \"Id\": \"<ID-2>\",\n            \"Text\": \"Always run the full tests.\",\n            \"DateModified\": \"2026-01-01T00:00:11.000Z\"\n        }\n    ]\n}\n"
        }
    },
    {
        "label": "remove workspace directive",
        "index": "{\n    \"Projects\": [\n        {\n            \"Id\": \"alpha-project\",\n            \"Name\": \"Alpha Renamed\"\n        }\n    ],\n    \"SchemaVersion\": 1\n}\n",
        "projects": {
            "alpha-project.json": "{\n    \"Id\": \"alpha-project\",\n    \"Name\": \"Alpha Renamed\",\n    \"Description\": \"Second description\",\n    \"DateCreated\": \"2026-01-01T00:00:00.000Z\",\n    \"DateModified\": \"2026-01-01T00:00:17.000Z\",\n    \"Repositories\": [\n        \"alpha\"\n    ],\n    \"Workspaces\": {\n        \"STABLE\": {\n            \"Description\": \"Stable workspace\",\n            \"DateCreated\": \"2026-01-01T00:00:00.000Z\",\n            \"DateModified\": \"2026-01-01T00:00:00.000Z\"\n        },\n        \"DEVB\": {\n            \"Description\": \"Development workspace v2\",\n            \"DateCreated\": \"2026-01-01T00:00:12.000Z\",\n            \"DateModified\": \"2026-01-01T00:00:17.000Z\",\n            \"Directives\": [],\n            \"Notes\": \"Some notes\"\n        }\n    },\n    \"SchemaVersion\": 1,\n    \"CustomFiles\": [],\n    \"Directives\": [\n        {\n            \"Id\": \"<ID-2>\",\n            \"Text\": \"Always run the full tests.\",\n            \"DateModified\": \"2026-01-01T00:00:11.000Z\"\n        }\n    ]\n}\n"
        }
    },
    {
        "label": "remove project directive",
        "index": "{\n    \"Projects\": [\n        {\n            \"Id\": \"alpha-project\",\n            \"Name\": \"Alpha Renamed\"\n        }\n    ],\n    \"SchemaVersion\": 1\n}\n",
        "projects": {
            "alpha-project.json": "{\n    \"Id\": \"alpha-project\",\n    \"Name\": \"Alpha Renamed\",\n    \"Description\": \"Second description\",\n    \"DateCreated\": \"2026-01-01T00:00:00.000Z\",\n    \"DateModified\": \"2026-01-01T00:00:18.000Z\",\n    \"Repositories\": [\n        \"alpha\"\n    ],\n    \"Workspaces\": {\n        \"STABLE\": {\n            \"Description\": \"Stable workspace\",\n            \"DateCreated\": \"2026-01-01T00:00:00.000Z\",\n            \"DateModified\": \"2026-01-01T00:00:00.000Z\"\n        },\n        \"DEVB\": {\n            \"Description\": \"Development workspace v2\",\n            \"DateCreated\": \"2026-01-01T00:00:12.000Z\",\n            \"DateModified\": \"2026-01-01T00:00:17.000Z\",\n            \"Directives\": [],\n            \"Notes\": \"Some notes\"\n        }\n    },\n    \"SchemaVersion\": 1,\n    \"CustomFiles\": [],\n    \"Directives\": []\n}\n"
        }
    },
    {
        "label": "update last activity",
        "index": "{\n    \"Projects\": [\n        {\n            \"Id\": \"alpha-project\",\n            \"Name\": \"Alpha Renamed\"\n        }\n    ],\n    \"SchemaVersion\": 1\n}\n",
        "projects": {
            "alpha-project.json": "{\n    \"Id\": \"alpha-project\",\n    \"Name\": \"Alpha Renamed\",\n    \"Description\": \"Second description\",\n    \"DateCreated\": \"2026-01-01T00:00:00.000Z\",\n    \"DateModified\": \"2026-01-01T00:00:18.000Z\",\n    \"Repositories\": [\n        \"alpha\"\n    ],\n    \"Workspaces\": {\n        \"STABLE\": {\n            \"Description\": \"Stable workspace\",\n            \"DateCreated\": \"2026-01-01T00:00:00.000Z\",\n            \"DateModified\": \"2026-01-01T00:00:00.000Z\"\n        },\n        \"DEVB\": {\n            \"Description\": \"Development workspace v2\",\n            \"DateCreated\": \"2026-01-01T00:00:12.000Z\",\n            \"DateModified\": \"2026-01-01T00:00:17.000Z\",\n            \"Directives\": [],\n            \"Notes\": \"Some notes\"\n        }\n    },\n    \"SchemaVersion\": 1,\n    \"CustomFiles\": [],\n    \"Directives\": [],\n    \"LastActivity\": \"2026-01-01T00:00:19.000Z\"\n}\n"
        }
    },
    {
        "label": "remove workspace",
        "index": "{\n    \"Projects\": [\n        {\n            \"Id\": \"alpha-project\",\n            \"Name\": \"Alpha Renamed\"\n        }\n    ],\n    \"SchemaVersion\": 1\n}\n",
        "projects": {
            "alpha-project.json": "{\n    \"Id\": \"alpha-project\",\n    \"Name\": \"Alpha Renamed\",\n    \"Description\": \"Second description\",\n    \"DateCreated\": \"2026-01-01T00:00:00.000Z\",\n    \"DateModified\": \"2026-01-01T00:00:20.000Z\",\n    \"Repositories\": [\n        \"alpha\"\n    ],\n    \"Workspaces\": {\n        \"STABLE\": {\n            \"Description\": \"Stable workspace\",\n            \"DateCreated\": \"2026-01-01T00:00:00.000Z\",\n            \"DateModified\": \"2026-01-01T00:00:00.000Z\"\n        }\n    },\n    \"SchemaVersion\": 1,\n    \"CustomFiles\": [],\n    \"Directives\": [],\n    \"LastActivity\": \"2026-01-01T00:00:19.000Z\"\n}\n"
        }
    },
    {
        "label": "rename project",
        "index": "{\n    \"Projects\": [\n        {\n            \"Id\": \"omega-project\",\n            \"Name\": \"Alpha Renamed\"\n        }\n    ],\n    \"SchemaVersion\": 1\n}\n",
        "projects": {
            "omega-project.json": "{\n    \"Id\": \"omega-project\",\n    \"Name\": \"Alpha Renamed\",\n    \"Description\": \"Second description\",\n    \"DateCreated\": \"2026-01-01T00:00:00.000Z\",\n    \"DateModified\": \"2026-01-01T00:00:21.000Z\",\n    \"Repositories\": [\n        \"alpha\"\n    ],\n    \"Workspaces\": {\n        \"STABLE\": {\n            \"Description\": \"Stable workspace\",\n            \"DateCreated\": \"2026-01-01T00:00:00.000Z\",\n            \"DateModified\": \"2026-01-01T00:00:00.000Z\"\n        }\n    },\n    \"SchemaVersion\": 1,\n    \"CustomFiles\": [],\n    \"Directives\": [],\n    \"LastActivity\": \"2026-01-01T00:00:19.000Z\"\n}\n"
        }
    },
    {
        "label": "remove project",
        "index": "{\n    \"Projects\": [],\n    \"SchemaVersion\": 1\n}\n",
        "projects": {}
    }
];
