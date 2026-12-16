
## Synthesis

### Completion Status
- Date: 2026-12-02
- Status: COMPLETE
- Completed by: Web GUI Specialist Agent
- Research brief: none found
- Archived in Ledger: 2026-12-02

### Outcome Summary

The project Storage section no longer sits above the tab bar as a large card. It now lives in its own Storage tab on the project detail page, which frees the top of the page for the Workspaces tab and the other tabs.

### Interface Implementation Summary
- `project-detail.js` adds a Storage tab and panel, placed before Danger Zone. The tab appears only when a folder store exists, as the section did before.
- The section's content and behaviour are unchanged: current store, move select and Move button, and the link to Settings > Storage.
- The existing per-project active-tab memory covers the new tab, so the page stays on Storage after a move.

### Documentation Updates
- `docs/agents/project-manifest/gui-frontend.md`: the project view row now describes the Storage tab.
- `gui/README.md` and `README.md`: "Storage section" wording now says Storage tab.

### Verification Summary
- Browser checks: NOT RUN. `ai-insights-browser` returned "permission denied" in this environment, so the Storage tab was not viewed in a browser at any viewport. This needs a manual look.
- Accessibility and responsive audit: not run in a browser. The new tab reuses the existing tab-bar markup and CSS (role=tab, aria-selected, aria-controls, visible `.tab-btn` styling, wrapping tab bar), and adds no new motion or colors.
- Tests run: `node --test` on the project-detail and project-storage-section GUI test files. The project-detail test now asserts the Storage tab and panel are present with a folder store and absent without one.
- Static analysis run: none. The project has no frontend lint script.
- Result: PASS for the automated tests. Visual verification is outstanding.

### Interface Insights

#### Implementation Decisions
- [MEDIUM] (decision) gui/public/js/views/project-detail.js: Storage tab is added only when a folder store exists, so default-store-only installs see no empty tab. It sits before Danger Zone so the destructive tab stays last.

#### Follow-Up Items
- [LOW] (accessibility-gap) gui/public/js/views/project-detail.js: tab buttons have no roving tabindex or arrow-key navigation (pre-existing, now includes Storage). Consider the WAI-ARIA tabs keyboard pattern.
- [LOW] (ux-friction) gui/public/js/views/project-detail.js: no deep link to a project tab, so Settings > Storage cannot link back to the project's Storage tab.

### Additional Comments
- Browser verification could not be run here. Please open a project with a folder store and check the Storage tab at desktop and narrow widths.
