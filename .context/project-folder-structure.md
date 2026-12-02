# Project - Folder Structure
###  
```
└── AGENTS.md
└── CHANGELOG.md
└── CLAUDE.md
└── CONTRIBUTING.md
└── LICENSE/
└── README.md
└── config.dist.json
└── config.json
└── context.yaml
└── docs/
    ├── agents/
    │   ├── project-manifest/
    │   │   ├── README.md
    │   │   ├── api-surface.md
    │   │   ├── constraints.md
    │   │   ├── curation-log.md
    │   │   ├── data-flows.md
    │   │   ├── gui-frontend.md
    │   │   ├── rest-api.md
    │   │   ├── tech-stack.md
    │   ├── research/
    │   │   └── 2026-04-23-project-list-filtering-sorting.md
    ├── cli-reference.md
    ├── projects/
    │   ├── tool-description.md
    ├── start-with-windows.md
    ├── worktrees-comparison.md
└── gui/
    ├── README.md
    ├── module-context.yaml
    ├── package.json
    ├── public/
    │   └── css/
    │       ├── styles.css
    │       ├── vendor/
    │       │   └── pico.classless.min.css
    │   └── index.html
    │   └── js/
    │       └── __tests__/
    │           ├── dashboard.test.mjs
    │           ├── normalise.test.mjs
    │           ├── styles.info-sync.test.mjs
    │           ├── test-setup.mjs
    │       └── api.config.test.mjs
    │       └── api.directives.test.mjs
    │       └── api.errorLog.test.mjs
    │       └── api.infoSync.test.mjs
    │       └── api.js
    │       └── api.repositoryFiles.test.mjs
    │       └── api.stores.test.mjs
    │       └── api.workspaces.launch.test.mjs
    │       └── app.js
    │       └── components/
    │           ├── branch-quick-switch.js
    │           ├── confirm-dialog.js
    │           ├── confirm-dialog.test.mjs
    │           ├── directive-list-editor.js
    │           ├── directive-list-editor.test.mjs
    │           ├── file-definition-editor.js
    │           ├── file-definition-editor.test.mjs
    │           ├── form-helpers.js
    │           ├── health-alert.js
    │           ├── health-alert.test.mjs
    │           ├── info-commit-dialog.js
    │           ├── info-commit-dialog.test.mjs
    │           ├── modal-shell.js
    │           ├── modal-shell.test.mjs
    │           ├── nav-badge.js
    │           ├── repo-status-cells.js
    │           ├── repo-status-cells.test.mjs
    │           ├── repository-info-import-modal.js
    │           ├── repository-info-import-modal.test.mjs
    │           ├── repository-modal.js
    │           ├── repository-modal.test.mjs
    │           ├── status-badge.js
    │           ├── store-connect-dialog.js
    │           ├── store-connect-dialog.test.mjs
    │           ├── store-form-dialog.js
    │           ├── store-form-dialog.test.mjs
    │           ├── store-materialize-dialog.js
    │           ├── store-materialize-dialog.test.mjs
    │           ├── store-trust-warning.js
    │           ├── store-trust-warning.test.mjs
    │           ├── theme-toggle.js
    │           ├── toast.js
    │       └── router.js
    │       └── utils/
    │           ├── constants.js
    │           ├── constants.test.mjs
    │           ├── dom.js
    │           ├── nav-highlight.js
    │           ├── normalise.js
    │           ├── time.js
    │       └── views/
    │           └── branch-switch.js
    │           └── dashboard.js
    │           └── dashboard.test.mjs
    │           └── docs-git-tokens.js
    │           └── error-log.js
    │           └── error-log.test.mjs
    │           └── notes-collected.js
    │           └── notes-collected.test.mjs
    │           └── project-custom-files.js
    │           └── project-custom-files.test.mjs
    │           └── project-detail.delete-store.test.mjs
    │           └── project-detail.js
    │           └── project-detail.remove-repository.test.mjs
    │           └── project-directives.js
    │           └── project-directives.test.mjs
    │           └── project-repository-roles.js
    │           └── project-repository-roles.test.mjs
    │           └── project-storage-section.js
    │           └── project-storage-section.test.mjs
    │           └── repositories.js
    │           └── repositories.test.mjs
    │           └── repository-detail.js
    │           └── repository-detail.test.mjs
    │           └── repository-files-section.js
    │           └── repository-files-section.test.mjs
    │           └── repository-info-sync-section.js
    │           └── repository-info-sync-section.test.mjs
    │           └── settings-storage.js
    │           └── settings-storage.test.mjs
    │           └── settings-tab.routes.test.mjs
    │           └── settings.js
    │           └── settings.test.mjs
    │           └── workspace-detail.credential-error.test.mjs
    │           └── workspace-detail.description.test.mjs
    │           └── workspace-detail.directives.test.mjs
    │           └── workspace-detail.index-health.test.mjs
    │           └── workspace-detail.js
    │           └── workspace-detail.notes.test.mjs
    │           └── workspace-detail.open-button.test.mjs
    │           └── workspace-detail.terminal-button.test.mjs
    │           └── workspace-detail.vscode-button.test.mjs
    │           └── workspace-directives.js
└── menu.cmd
└── menu.sh
└── package-lock.json
└── package.json
└── src/
    ├── cli/
    │   ├── custom-files.ts
    │   ├── directives.ts
    │   ├── docs.ts
    │   ├── file-command-helpers.ts
    │   ├── menu.ts
    │   ├── regenerate.ts
    │   ├── repo-files.ts
    │   ├── repo-roles.ts
    │   ├── setup.ts
    │   ├── storage.ts
    │   ├── store-services.ts
    │   ├── terminal-safe-io.ts
    │   ├── terminal-ui.ts
    ├── config/
    │   ├── README.md
    │   ├── config.constants.ts
    │   ├── config.ts
    │   ├── config.types.ts
    │   ├── module-context.yaml
    ├── error-log/
    │   ├── README.md
    │   ├── error-log.manager.ts
    │   ├── error-log.types.ts
    │   ├── module-context.yaml
    ├── errors.ts
    ├── git/
    │   ├── README.md
    │   ├── git-branch.ts
    │   ├── git-cli.ts
    │   ├── git-clone.ts
    │   ├── git-commit.ts
    │   ├── git-credentials.ts
    │   ├── git-remote.ts
    │   ├── git-status.ts
    │   ├── git.types.ts
    │   ├── module-context.yaml
    ├── index.ts
    ├── models/
    │   ├── README.md
    │   ├── file-definition.ts
    │   ├── module-context.yaml
    │   ├── project/
    │   │   ├── custom-file.ts
    │   │   ├── directive.ts
    │   │   ├── project.manager.ts
    │   │   ├── project.types.ts
    │   │   ├── repository-role.ts
    │   ├── repository/
    │   │   ├── repository-file.manager.ts
    │   │   ├── repository-file.ts
    │   │   ├── repository.manager.ts
    │   │   ├── repository.types.ts
    │   ├── store/
    │   │   ├── default-project-store.ts
    │   │   ├── folder-project-store.ts
    │   │   ├── project-store-backend.ts
    │   │   ├── repository-alias.ts
    │   │   ├── repository-reference.ts
    │   │   ├── store-local-state.ts
    │   │   ├── store-marker-reader.ts
    │   │   ├── store-marker.ts
    │   │   ├── store-path.ts
    │   │   ├── store-project-file.ts
    │   │   ├── store-registry.ts
    │   │   ├── store-trust.ts
    │   │   ├── store.types.ts
    │   ├── workspace/
    │   │   └── workspace.manager.ts
    │   │   └── workspace.types.ts
    ├── orchestration/
    │   ├── README.md
    │   ├── branch-orchestrator.ts
    │   ├── custom-files.ts
    │   ├── health.types.ts
    │   ├── module-context.yaml
    │   ├── orchestration.types.ts
    │   ├── project-orchestrator.ts
    │   ├── remote-auth.ts
    │   ├── repository-files.ts
    │   ├── repository-info-sync.ts
    │   ├── repository-info.ts
    │   ├── repository-main-folder.ts
    │   ├── repository-orchestrator.ts
    │   ├── store-materialize-orchestrator.ts
    │   ├── store-orchestrator.ts
    │   ├── vscode-workspace.ts
    │   ├── workspace-artifacts.ts
    │   ├── workspace-health.ts
    │   ├── workspace-index.ts
    │   ├── workspace-orchestrator.ts
    ├── server/
    │   ├── README.md
    │   ├── __tests__/
    │   │   ├── app-launcher.test.ts
    │   │   ├── config.notes-display.test.ts
    │   │   ├── helpers/
    │   │   │   ├── mock-error-log-manager.ts
    │   │   │   ├── mock-http.ts
    │   │   ├── index.test.ts
    │   │   ├── pollingManager.errorLog.test.ts
    │   │   ├── pollingManager.test.ts
    │   │   ├── request-guard.test.ts
    │   │   ├── requestUtils.test.ts
    │   │   ├── router.test.ts
    │   │   ├── routes/
    │   │   │   ├── branches.test.ts
    │   │   │   ├── config.test.ts
    │   │   │   ├── error-log.test.ts
    │   │   │   ├── notes.test.ts
    │   │   │   ├── projects.test.ts
    │   │   │   ├── repositories.test.ts
    │   │   │   ├── repository-files.test.ts
    │   │   │   ├── repository-info-sync.test.ts
    │   │   │   ├── status.test.ts
    │   │   │   ├── stores.test.ts
    │   │   │   ├── workspaces-health.test.ts
    │   │   │   ├── workspaces-launch.test.ts
    │   │   │   ├── workspaces.test.ts
    │   │   ├── staticServer.test.ts
    │   ├── app-launcher.ts
    │   ├── index.ts
    │   ├── module-context.yaml
    │   ├── pollingManager.ts
    │   ├── request-guard.ts
    │   ├── requestUtils.ts
    │   ├── router.ts
    │   ├── routes/
    │   │   ├── branches.ts
    │   │   ├── config.ts
    │   │   ├── error-log.ts
    │   │   ├── notes.ts
    │   │   ├── projects.ts
    │   │   ├── repositories.ts
    │   │   ├── repository-files.ts
    │   │   ├── repository-info-sync.ts
    │   │   ├── status.ts
    │   │   ├── stores.ts
    │   │   ├── version.ts
    │   │   ├── workspaces.ts
    │   ├── staticServer.ts
    ├── storage/
    │   ├── README.md
    │   ├── json-storage.ts
    │   ├── module-context.yaml
    │   ├── storage.types.ts
    ├── tests/
    │   ├── README.md
    │   ├── branch-orchestrator.test.ts
    │   ├── cli-custom-files.test.ts
    │   ├── cli-directives.test.ts
    │   ├── cli-help.test.ts
    │   ├── cli-regenerate.test.ts
    │   ├── cli-repo-files.test.ts
    │   ├── cli-repo-roles.test.ts
    │   ├── cli-storage.test.ts
    │   ├── cli-terminal-safe-io.test.ts
    │   ├── config.test.ts
    │   ├── custom-files.test.ts
    │   ├── default-project-store.test.ts
    │   ├── description.test.ts
    │   ├── directive.test.ts
    │   ├── error-log.manager.test.ts
    │   ├── file-command-helpers.test.ts
    │   ├── fixtures/
    │   │   ├── capture-golden.ts
    │   │   ├── default-store-baseline.ts
    │   │   ├── default-store-scenario.ts
    │   │   ├── folder-store-fixture.ts
    │   │   ├── workspace-index-baseline.ts
    │   │   ├── workspace-index-contexts.ts
    │   │   ├── workspace-index-postB.ts
    │   ├── folder-project-store.aliases.test.ts
    │   ├── folder-project-store.test.ts
    │   ├── git-branch.test.ts
    │   ├── git-cli.test.ts
    │   ├── git-clone.test.ts
    │   ├── git-commit.test.ts
    │   ├── git-credentials.test.ts
    │   ├── git-remote.test.ts
    │   ├── git-status.test.ts
    │   ├── json-storage.test.ts
    │   ├── module-context.yaml
    │   ├── own-property.test.ts
    │   ├── path-guard.test.ts
    │   ├── paths.test.ts
    │   ├── project-orchestrator.test.ts
    │   ├── project-store.default-baseline.test.ts
    │   ├── project.manager.directives.test.ts
    │   ├── project.manager.stores.test.ts
    │   ├── project.manager.test.ts
    │   ├── remote-auth.test.ts
    │   ├── repository-alias.test.ts
    │   ├── repository-file.manager.test.ts
    │   ├── repository-file.test.ts
    │   ├── repository-files.test.ts
    │   ├── repository-info-sync.test.ts
    │   ├── repository-info.test.ts
    │   ├── repository-main-folder.test.ts
    │   ├── repository-orchestrator.test.ts
    │   ├── repository-reference.test.ts
    │   ├── repository.manager.test.ts
    │   ├── setup.test.ts
    │   ├── single-paragraph-text.test.ts
    │   ├── slug.test.ts
    │   ├── storage-init.test.ts
    │   ├── store-folder-name.test.ts
    │   ├── store-local-state.test.ts
    │   ├── store-marker-reader.test.ts
    │   ├── store-marker.test.ts
    │   ├── store-materialize-orchestrator.test.ts
    │   ├── store-orchestrator.test.ts
    │   ├── store-path.test.ts
    │   ├── store-project-file.test.ts
    │   ├── store-registry.test.ts
    │   ├── store-services.test.ts
    │   ├── store-trust.test.ts
    │   ├── terminal-text.test.ts
    │   ├── test-helpers.ts
    │   ├── version.test.ts
    │   ├── vscode-workspace.test.ts
    │   ├── workspace-artifacts-chokepoint.test.ts
    │   ├── workspace-artifacts.test.ts
    │   ├── workspace-health.test.ts
    │   ├── workspace-index.golden.test.ts
    │   ├── workspace-index.test.ts
    │   ├── workspace-orchestrator.test.ts
    │   ├── workspace.manager.test.ts
    ├── utils/
    │   └── README.md
    │   └── description.ts
    │   └── module-context.yaml
    │   └── own-property.ts
    │   └── path-guard.ts
    │   └── paths.ts
    │   └── single-paragraph-text.ts
    │   └── slug.ts
    │   └── terminal-text.ts
    │   └── version.ts
└── tsconfig.json

```
---
**File Statistics**
- **Size**: 15.81 KB
- **Lines**: 392
File: `project-folder-structure.md`
