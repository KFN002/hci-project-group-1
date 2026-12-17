import { get, q } from "./utils/elem.js";
import { decodeTextBuffer, escapeHtml, formatBytes, extensionOf, fileIcon } from "./utils/format.js";
import { downloadTextFile, printSummaryPdf } from "./utils/export.js";
import {
    citationContextHint, extractCitationReferences, findSourcePassage, findSuggestedPassage, parseCitationMarkers,
} from "./utils/citations.js";
import {
    acceptedVersion, appendFiles, createProject, currentVersion, decideVersion, pendingVersion, recordVersion,
    removeFile, removeProject, uniqueProjectName, validateProjectName,
} from "./utils/review-state.js";
import { applyTheme, getSavedContext, getSavedTheme, saveContext, saveTheme } from "./utils/settings.js";

// elements
const tabs = q(".tab", document, true);
const tab_content = q(".tab-content", document, true);
const documentUpload = get("#document-upload");
const folderUpload = get("#folder-upload");
const workspaceProjects = get("#workspace-projects");
const fileList = get("#file-list");
const documentViewer = q(".document-viewer");
const reviewTab = get("#review-tab");
const runButton = get("#run");
const runWrapper = q(".run-wrapper");
const reviewStatus = q(".review-status");
const breadcrumbs = q(".breadcrumbs");
const documentPanel = q(".document-panel");
const modelPicker = get("#model-picker");
const modelMenu = get("#model-menu");
const selectedModel = get("#what-model");
const modelWarning = get("#model-warning");
const settingsButton = get("#settings");
const settingsDialog = get("#settings-dialog");
const settingsForm = get("#settings-form");
const settingsContext = get("#user-context");
const themeChoices = q(".theme-option", settingsDialog, true);
const acceptedExtensions = new Set(["pdf", "doc", "docx", "txt", "xlsx", "pptx"]);
const uploadLanding = get("#upload-dropzone").cloneNode(true);
const emptyReview = reviewTab.innerHTML;
let maxFileSize = 25 * 1024 * 1024;
let maxUploadSize = Infinity;
let maxFiles = Infinity;
const projects = [];
const reviewRequests = new WeakMap();
const reviewErrors = new WeakMap();
let activeProject = null;
let pendingDeletion = null;
let previewUrl = null;
let previewGeneration = 0;
let workspaceGeneration = 0;
let defaultModelId = "";
let selectedModelId = "";
let modelInventory = null;
let modelError = "";
let modelCheck = null;
let pendingTheme = getSavedTheme();

applyTheme(pendingTheme);

// more elements
const fileListActions = get("#file-list-actions");
const addFilesButton = get("#add-files-button");
const addFolderButton = get("#add-folder-button");
const newProjectButton = get("#new-project-button");
const newProjectDialog = get("#new-project-dialog");
const newProjectForm = get("#new-project-form");
const projectNameInput = get("#project-name");
const projectNameError = get("#project-name-error");
const deleteProjectButton = get("#delete-project-button");
const deleteWorkspaceDialog = get("#delete-workspace-dialog");
const confirmDeleteButton = get("#confirm-delete-workspace");
const searchButton = get("#search-document-button");
const searchDialog = get("#search-document-dialog");
const searchInput = get("#search-document-input");
const searchResults = get("#search-document-results");
const moreButton = get("#more");
const exportMenu = get("#export-menu");
const exportMarkdownButton = get("#export-markdown");
const exportPdfButton = get("#export-pdf");

/**
 * utility to check if file is supported based on its extension
 * @param {*} file 
 * @returns 
 */
function isSupported(file) {
    return acceptedExtensions.has(extensionOf(file));
}

function showLoadingOverlay(message) {
    hideLoadingOverlay();
    documentPanel.setAttribute("aria-busy", "true");
    const overlay = document.createElement("div");
    overlay.className = "document-loading-overlay";
    overlay.setAttribute("role", "status");
    overlay.setAttribute("aria-live", "polite");
    overlay.innerHTML = `
        <div class="document-loading-content">
            <i class="fa-solid fa-spinner is-spinning" aria-hidden="true"></i>
            <strong>${escapeHtml(message)}</strong>
            <span>This may take a little while.</span>
        </div>
    `;
    documentPanel.append(overlay);
}

function hideLoadingOverlay() {
    documentPanel.querySelector(".document-loading-overlay")?.remove();
    documentPanel.setAttribute("aria-busy", "false");
}

/**
 * marks the chosen theme.
 * @param {string} theme the chosen theme.
 */
function selectTheme(theme) {
    pendingTheme = theme;
    applyTheme(theme);
    themeChoices.forEach(button => {
        const selected = button.dataset.themeChoice === theme;
        button.classList.toggle("selected", selected);
        button.setAttribute("aria-pressed", String(selected));
    });
}

/**
 * opens the settings panel.
 */
function openSettings() {
    settingsContext.value = getSavedContext();
    selectTheme(getSavedTheme());
    settingsDialog.showModal();
}

/**
 * puts the saved theme back after cancel.
 */
function restoreSettingsTheme() {
    selectTheme(getSavedTheme());
}

function setBreadcrumbs(...segments) {
    breadcrumbs.replaceChildren();
    const root = document.createElement("span");
    root.textContent = "My documents";
    breadcrumbs.append(root);

    segments.forEach(segment => {
        const separator = document.createElement("b");
        separator.textContent = "/";
        const item = document.createElement("strong");
        item.textContent = segment;
        breadcrumbs.append(separator, item);
    });
}

/**
 * changes the content of the review tab to show an overview of the project
 * @param {} project 
 */
function setReviewOverview(project) {
    const supported = project.files.length;
    const totalSize = project.files.reduce((sum, { file }) => sum + file.size, 0);

    reviewTab.innerHTML = `
        <div class="review-overview">
            <div class="overview-heading">
                <span class="overview-icon"><i class="fa-solid fa-folder-open"></i></span>
                <div>
                    <p class="eyebrow">${project.type === "folder" ? "Folder overview" : "Project overview"}</p>
                    <h3>${escapeHtml(project.name)}</h3>
                </div>
            </div>
            <div class="overview-stats">
                <div><strong>${supported}</strong><span>Files</span></div>
                <div><strong>${formatBytes(totalSize)}</strong><span>Total size</span></div>
                <div><strong>${project.type === "folder" ? "Folder" : "Project"}</strong><span>Source</span></div>
            </div>
            <div class="initial-focus">
                <label class="initial-prompt-label" for="initial-prompt">Initial summary focus <span>Optional</span></label>
                <textarea id="initial-prompt" rows="3" placeholder="Focus on risks, key calculations, or missing evidence...">${escapeHtml(project.initialPrompt || "")}</textarea>
            </div>
            ${supported ? `<div class="overview-section">
                <h4>Files included</h4>
                <div class="review-file-list">
                    ${project.files.map(({ file, path }) => `
                        <div class="review-file">
                            <i class="fa-regular ${fileIcon(file)}"></i>
                            <span>${escapeHtml(path)}</span>
                            <small>${formatBytes(file.size)}</small>
                        </div>
                    `).join("")}
                </div>
            </div>` : ""}
            <p class="review-ready">${readyStatus(project)}</p>
        </div>
    `;
    reviewTab.querySelector("#initial-prompt")?.addEventListener("input", saveInitialPrompt);
}

/**
 * renders the history tab with the history of the active project
 */
function renderHistory() {
    const historyTab = get("#history-tab");
    const versions = activeProject?.versions || [];
    if(!versions.length) {
        historyTab.innerHTML = `
            <div class="insights-empty">
                <i class="fa-solid fa-clock-rotate-left"></i>
                <strong>No changes yet</strong>
                <p>Document review history will appear here.</p>
            </div>
        `;
        return;
    }

    historyTab.innerHTML = `
        <div class="history-list">
            ${versions.slice().reverse().map(version => `
                <button type="button" class="history-entry history-version status-${version.status}" data-version-id="${escapeHtml(version.id)}">
                    <span class="history-icon"><i class="fa-solid fa-clock-rotate-left"></i></span>
                    <div>
                        <strong>Version ${version.number} · ${escapeHtml(version.status)}</strong>
                        <p>${escapeHtml(version.prompt || "Initial document review")}</p>
                        <time>${escapeHtml(version.createdAt.toLocaleString())}</time>
                    </div>
                </button>
            `).join("")}
        </div>
    `;
    historyTab.querySelectorAll(".history-version").forEach(button => {
        button.addEventListener("click", () => viewVersion(button.dataset.versionId));
    });
}

function setExportMenu(open) {
    exportMenu.hidden = !open;
    moreButton.setAttribute("aria-expanded", String(open));
}

function syncExport() {
    moreButton.disabled = !acceptedVersion(activeProject);
    if (moreButton.disabled) setExportMenu(false);
}

function exportSummaryMarkdown() {
    const version = acceptedVersion(activeProject);
    if (!version) return;
    downloadTextFile("Summary.md", version.summary);
    setExportMenu(false);
}

function exportSummaryPdf() {
    const version = acceptedVersion(activeProject);
    if (!version) return;
    printSummaryPdf("Summary.md", renderMarkdown(version.summary));
    setExportMenu(false);
}

function renderWorkspaceProjects() {
    workspaceProjects.hidden = projects.length < 2;
    workspaceProjects.replaceChildren(...projects.map(project => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "workspace-project-button";
        button.setAttribute("aria-pressed", String(project === activeProject));
        button.textContent = project.name;
        button.addEventListener("click", () => {
            selectProject(project);
            workspaceProjects.querySelector('[aria-pressed="true"]').focus();
        });
        return button;
    }));
}

function saveInitialPrompt() {
    const input = get("#initial-prompt");
    if (input && activeProject) activeProject.initialPrompt = input.value.trim();
}

function syncActiveReviewTab() {
    if (!activeProject) return;
    const active = currentVersion(activeProject);
    if (active) {
        renderCoverage(active);
    } else if (!reviewTab.querySelector(".review-overview")) {
        setReviewOverview(activeProject);
        const error = reviewErrors.get(activeProject);
        if (error) showReviewError(error);
    }
}

function selectProject(project) {
    if (project === activeProject) return;
    saveInitialPrompt();
    activeProject = project;
    workspaceGeneration += 1;
    setExportMenu(false);
    renderWorkspaceProjects();
    renderActiveProject();
}

function renderActiveProject() {
    renderFileList(activeProject);
    renderHistory();
    if (currentVersion(activeProject)) {
        showSummary();
    } else {
        renderProjectOverview(activeProject);
        setReviewOverview(activeProject);
        setBreadcrumbs(activeProject.name);
    }
    selectTab("review");
    syncReviewControls();
    syncReviewOverlay();
    const error = reviewErrors.get(activeProject);
    const request = reviewRequests.get(activeProject);
    if (error) {
        showReviewError(error);
    } else {
        reviewStatus.textContent = request?.status
            || (pendingVersion(activeProject) ? "Review ready for a decision"
                : acceptedVersion(activeProject) ? "Version accepted" : readyStatus(activeProject));
    }
}

function readyStatus(project) {
    return project.files.length ? "Ready for review" : "Add documents to review";
}

function registerProject(project) {
    projects.push(project);
    selectProject(project);
}

function invalidateReview(project) {
    cancelReviewRequest(project);
    reviewErrors.delete(project);
}

function requestDeletion(project, entry) {
    if (!project) return;
    pendingDeletion = { project, entry };
    const action = entry ? "Remove file" : "Delete project";
    get("#delete-workspace-title").textContent = action;
    const description = entry
        ? `Remove “${entry.path}” from “${project.name}”?${project.versions.length
            ? " Earlier review versions retain their source excerpts in History." : ""}`
        : `Delete “${project.name}”, its uploaded files, and its review history from this workspace?`;
    get("#delete-workspace-description").textContent = description;
    confirmDeleteButton.textContent = action;
    deleteWorkspaceDialog.showModal();
}

function removeWorkspaceFile(project, entry) {
    const index = project.files.indexOf(entry);
    if (project === activeProject) saveInitialPrompt();
    if (!removeFile(project, index)) return;
    invalidateReview(project);
    if (project !== activeProject) return;
    workspaceGeneration += 1;
    renderActiveProject();
    reviewStatus.textContent = `File removed · ${readyStatus(project)}`;
    const remaining = fileList.querySelectorAll(".remove-file-button");
    const focusTarget = remaining[Math.min(index, remaining.length - 1)] || addFilesButton;
    focusTarget.focus();
}

function deleteWorkspaceProject(project) {
    const index = projects.indexOf(project);
    if (!removeProject(projects, project)) return;
    invalidateReview(project);
    if (project !== activeProject) {
        renderWorkspaceProjects();
        return;
    }

    activeProject = null;
    const next = projects[index] || projects.at(-1);
    if (next) {
        selectProject(next);
        fileList.querySelector(".project-heading-button").focus();
        return;
    }

    workspaceGeneration += 1;
    releasePreview();
    fileList.innerHTML = '<p class="empty-list">Uploaded documents will appear here.</p>';
    fileListActions.hidden = true;
    documentViewer.replaceChildren(uploadLanding.cloneNode(true));
    updateUploadHint();
    setBreadcrumbs("No document selected");
    reviewTab.innerHTML = emptyReview;
    renderHistory();
    renderWorkspaceProjects();
    selectTab("review");
    syncReviewControls();
    syncReviewOverlay();
    reviewStatus.textContent = "Project deleted";
    newProjectButton.focus();
}

deleteProjectButton.addEventListener("click", () => requestDeletion(activeProject));
get("#delete-workspace-cancel").addEventListener("click", () => deleteWorkspaceDialog.close());
deleteWorkspaceDialog.addEventListener("close", () => {
    if (!deleteWorkspaceDialog.open) pendingDeletion = null;
});
get("#delete-workspace-form").addEventListener("submit", event => {
    event.preventDefault();
    const action = pendingDeletion;
    deleteWorkspaceDialog.close();
    if (!action) return;
    if (action.entry) removeWorkspaceFile(action.project, action.entry);
    else deleteWorkspaceProject(action.project);
});

function renderDocumentSearch(query = "") {
    const term = query.trim().toLocaleLowerCase();
    const matches = projects.flatMap(project => {
        const entries = project.files.map(({ file, path }, index) => ({ project, file, path, index }));
        if (currentVersion(project)) {
            entries.push({ project, file: { name: "Summary.md" }, path: "Summary.md", index: -1 });
        }
        return entries;
    }).filter(({ project, path }) => path.toLocaleLowerCase().includes(term)
        || project.name.toLocaleLowerCase().includes(term));

    searchResults.innerHTML = matches.map(({ project, file, path, index }) => `
        <button type="button" class="search-document-result" data-project-id="${project.id}" data-file-index="${index}">
            <i class="fa-regular ${fileIcon(file)}" aria-hidden="true"></i>
            <span><strong>${escapeHtml(file.name)}</strong><small>${escapeHtml(project.name)} · ${escapeHtml(path)}</small></span>
            <i class="fa-solid fa-arrow-right" aria-hidden="true"></i>
        </button>
    `).join("") || '<p class="search-no-results" role="status">No documents found.</p>';
}

searchButton.addEventListener("click", () => {
    searchInput.value = "";
    renderDocumentSearch();
    searchDialog.showModal();
    searchInput.focus();
});
searchInput.addEventListener("input", () => renderDocumentSearch(searchInput.value));
searchInput.addEventListener("keydown", event => {
    if (event.key === "Enter") {
        event.preventDefault();
        searchResults.querySelector(".search-document-result")?.click();
    }
});
get("#search-document-close").addEventListener("click", () => searchDialog.close());
searchDialog.addEventListener("click", event => {
    if (event.target === searchDialog) searchDialog.close();
});
searchResults.addEventListener("click", event => {
    const button = event.target.closest(".search-document-result");
    if (!button) return;
    const project = projects.find(item => item.id === button.dataset.projectId);
    if (!project) return;
    const index = Number(button.dataset.fileIndex);
    searchDialog.close();
    selectProject(project);
    if (index === -1) showSummary();
    else selectFile(index);
    documentViewer.focus();
});

/**
 * renders the file list in the left panel for the active project.
 */
function renderFileList(project) {
    fileList.innerHTML = `
        <h3 class="project-heading">
            <button type="button" class="project-heading-button" title="Return to ${escapeHtml(project.name)} overview">
                <i class="fa-solid fa-folder-open"></i>
                <span>${escapeHtml(project.name)}</span>
            </button>
        </h3>
        <div class="project-files"></div>
    `;
    fileListActions.hidden = false;

    fileList.querySelector(".project-heading-button").addEventListener("click",() => {
        fileList.querySelectorAll(".file-row").forEach(row => row.classList.remove("active"));
        setBreadcrumbs(project.name);
        renderProjectOverview(project);
        syncActiveReviewTab();
    });

    // render each file as a button in the file list
    const projectFiles = fileList.querySelector(".project-files");
    project.files.forEach((entry, index) => {
        const { file, path } = entry;
        const item = document.createElement("div");
        item.className = "file-list-item";
        const button = document.createElement("button");
        button.type = "button";
        button.className = "file-row";
        button.dataset.fileIndex = String(index);
        button.innerHTML = `
            <i class="fa-regular ${fileIcon(file)}"></i>
            <span>${escapeHtml(path)}</span>
        `;
        button.addEventListener("click",() => selectFile(index));
        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "remove-file-button";
        remove.setAttribute("aria-label", `Remove ${path}`);
        remove.setAttribute("aria-haspopup", "dialog");
        remove.setAttribute("aria-controls", deleteWorkspaceDialog.id);
        remove.title = "Remove file";
        remove.innerHTML = '<i class="fa-solid fa-xmark" aria-hidden="true"></i>';
        remove.addEventListener("click", () => requestDeletion(project, entry));
        item.append(button, remove);
        projectFiles.append(item);
    });
    if (!project.files.length) {
        projectFiles.innerHTML = '<p class="empty-list">No files in this project.</p>';
    }

    // add special button for Summary.md if it exists in the project
    if(currentVersion(project)) {
        const summaryButton = document.createElement("button");
        summaryButton.type = "button";
        summaryButton.className = "file-row summary-row";
        summaryButton.innerHTML = '<i class="fa-solid fa-wand-magic-sparkles"></i><span>Summary.md</span>';
        summaryButton.addEventListener("click", showSummary);
        projectFiles.appendChild(summaryButton);
    }
}

function renderProjectOverview(project) {
    releasePreview();
    const totalSize = project.files.reduce((sum, { file }) => sum + file.size, 0);
    documentViewer.innerHTML = `
        <div class="project-overview">
            <div class="project-overview-header">
                <span class="project-overview-icon"><i class="fa-solid fa-folder-open"></i></span>
                <div>
                    <p class="eyebrow">${project.type === "folder" ? "Folder" : "Project"}</p>
                    <h2>${escapeHtml(project.name)}</h2>
                    <p>${project.files.length} supported file${project.files.length === 1 ? "" : "s"} · ${formatBytes(totalSize)}</p>
                </div>
            </div>
            ${project.files.length ? `<div class="project-file-table">
                <div class="project-file-table-head">
                    <span>File name</span><span>Type</span><span>Size</span>
                </div>
                ${project.files.map(({ file, path }, index) => `
                    <button type="button" class="project-file-row" data-file-index="${index}">
                        <span><i class="fa-regular ${fileIcon(file)}"></i>${escapeHtml(path)}</span>
                        <span>${extensionOf(file).toUpperCase()}</span>
                        <span>${formatBytes(file.size)}</span>
                    </button>
                `).join("")}
            </div>` : `
                <div class="project-empty">
                    <p>Add documents to run a review.</p>
                    <div class="upload-actions">
                        <button class="primary-upload" type="button" data-upload-source="file">Choose documents</button>
                        <button class="secondary-upload" type="button" data-upload-source="folder">Choose folder</button>
                    </div>
                    <span class="upload-hint" data-upload-hint></span>
                </div>
            `}
        </div>
    `;

    documentViewer.querySelectorAll(".project-file-row").forEach(row => {
        row.addEventListener("click",() => selectFile(Number(row.dataset.fileIndex)));
    });
    updateUploadHint();
}

function releasePreview() {
    previewGeneration += 1;
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = null;
}

async function selectFile(index) {
    const entry = activeProject?.files[index];
    if (!entry) return;
    const { file, path } = entry;
    const extension = extensionOf(file);

    fileList.querySelectorAll(".file-row").forEach((row, rowIndex) => {
        row.classList.toggle("active", rowIndex === index);
    });
    setBreadcrumbs(activeProject.name, path);
    releasePreview();
    syncActiveReviewTab();

    if (extension === "txt") {
        const generation = previewGeneration;
        documentViewer.textContent = "Reading document…";
        try {
            const content = decodeTextBuffer(await file.arrayBuffer());
            if (generation !== previewGeneration) return;
            documentViewer.innerHTML = `
                <article class="text-preview">
                    <div class="preview-heading">
                        <div><p class="eyebrow">Text document</p><h2>${escapeHtml(path)}</h2></div>
                        <span>${formatBytes(file.size)}</span>
                    </div>
                    <pre class="document-text-content">${escapeHtml(content)}</pre>
                </article>
            `;
        } catch {
            if (generation === previewGeneration) documentViewer.textContent = "Could not read this document.";
        }
        return;
    }

    previewUrl = URL.createObjectURL(file);
    if (extension === "pdf") {
        documentViewer.innerHTML = `
            <article class="pdf-preview">
                <div class="preview-heading">
                    <div><p class="eyebrow">PDF document</p><h2>${escapeHtml(path)}</h2></div>
                    <a class="download-link" href="${previewUrl}" download="${escapeHtml(file.name)}">Download</a>
                </div>
                <iframe src="${previewUrl}" title="${escapeHtml(path)}"></iframe>
            </article>
        `;
        return;
    }

    const review = activeProject.versions.findLast(version => version.corpusRevision === activeProject.corpusRevision);
    const source = review?.sourceTexts.find(item => item.id === String(index + 1));
    if (source?.text) {
        documentViewer.innerHTML = `
            <article class="text-preview">
                <div class="preview-heading">
                    <div><p class="eyebrow">${extension.toUpperCase()} extracted text</p><h2>${escapeHtml(path)}</h2></div>
                    <a class="download-link" href="${previewUrl}" download="${escapeHtml(file.name)}">Download file</a>
                </div>
                ${source.extraction_truncated ? "<p>This preview shows the beginning of the extracted text.</p>" : ""}
                <pre class="document-text-content">${escapeHtml(source.text)}</pre>
            </article>
        `;
        return;
    }

    documentViewer.innerHTML = `
        <article class="office-preview">
            <span class="office-icon"><i class="fa-regular ${fileIcon(file)}"></i></span>
            <p class="eyebrow">${extension.toUpperCase()} document</p>
            <h2>${escapeHtml(path)}</h2>
            <p>${formatBytes(file.size)} · ${source ? "No readable text was extracted." : "Run a review to see the extracted text here."}</p>
            <a class="download-link" href="${previewUrl}" download="${escapeHtml(file.name)}">Download file</a>
        </article>
    `;
}

function showSummary() {
    const version = currentVersion(activeProject);
    if (!version) return;
    renderVersion(version, false);
}

function viewVersion(versionId) {
    const version = activeProject?.versions.find(item => item.id === versionId);
    if (!version) return;
    renderVersion(version, true);
}

function renderVersion(version, viewingHistory) {
    saveInitialPrompt();
    releasePreview();
    fileList.querySelectorAll(".file-row").forEach(row => row.classList.remove("active"));
    if (!viewingHistory) fileList.querySelector(".summary-row")?.classList.add("active");
    setBreadcrumbs(activeProject.name, "Summary.md", ...(viewingHistory ? [`Version ${version.number}`] : []));
    const { summary } = extractCitationReferences(version.summary);
    documentViewer.innerHTML = `
        <article class="text-preview summary-preview">
            <div class="preview-heading">
                <div><p class="eyebrow">${viewingHistory ? `Version ${version.number}` : "Generated summary"}</p><h2>Summary.md</h2></div>
                <span>${escapeHtml(version.model)}</span>
            </div>
            ${viewingHistory ? `
                <div class="version-metadata">
                    <span><strong>Created</strong>${escapeHtml(version.createdAt.toLocaleString())}</span>
                    ${version.corpusRevision !== activeProject.corpusRevision ? "<span><strong>Sources</strong>Earlier file set</span>" : ""}
                </div>
                <div class="version-prompt"><strong>${version.previousVersionId ? "Refinement prompt" : "Initial review"}</strong><p>${escapeHtml(version.prompt || "Generated from the uploaded documents.")}</p></div>
            ` : ""}
            ${renderVersionDecision(version)}
            <div class="markdown-body summary-markdown">${renderMarkdown(summary)}</div>
            ${viewingHistory ? "" : `
                <form class="summary-prompt" id="summary-prompt">
                    <label for="summary-prompt-input">Ask about this summary</label>
                    <div class="summary-prompt-row">
                        <input id="summary-prompt-input" name="prompt" type="text" autocomplete="off" placeholder="Ask a follow-up question…" required>
                        <button type="submit"><i class="fa-solid fa-arrow-up" aria-hidden="true"></i><span>Send</span></button>
                    </div>
                    <p class="prompt-error" role="status" hidden></p>
                </form>
            `}
        </article>
    `;
    get("#summary-prompt")?.addEventListener("submit", event => submitSummaryPrompt(event, version));
    const decisions = documentViewer.querySelector(".version-decision");
    if (pendingVersion(activeProject) === version) {
        decisions.querySelectorAll(".decision-button").forEach(button => {
            button.addEventListener("click", () => makeVersionDecision(version, button.dataset.decision));
        });
    }
    prepareSummaryHighlights(version, viewingHistory);
    renderCoverage(version);
    syncReviewControls();
}

function renderVersionDecision(version) {
    if (pendingVersion(activeProject) !== version) {
        return `<div class="version-decision-status"><span>Version ${version.number}</span><strong class="status-${version.status}">${escapeHtml(version.status)}</strong></div>`;
    }
    return `
        <div class="version-decision">
            <span>Review proposed changes · Version ${version.number}</span>
            <div>
                <button type="button" class="decision-button accept-change" data-decision="accepted"><i class="fa-solid fa-check" aria-hidden="true"></i> Accept</button>
                <button type="button" class="decision-button reject-change" data-decision="rejected"><i class="fa-solid fa-xmark" aria-hidden="true"></i> Reject</button>
            </div>
        </div>
    `;
}

function makeVersionDecision(version, decision) {
    if (!decideVersion(activeProject, version, decision)) return;
    cancelReviewRequest(activeProject);
    reviewErrors.delete(activeProject);
    renderFileList(activeProject);
    renderHistory();
    syncReviewControls();
    if (currentVersion(activeProject)) {
        showSummary();
    } else {
        setBreadcrumbs(activeProject.name);
        renderProjectOverview(activeProject);
        setReviewOverview(activeProject);
    }
    selectTab("review");
    reviewStatus.textContent = decision === "accepted" ? "Version accepted" : "Version rejected";
}

const coverageLabels = {
    included: "Included in model input",
    partial: "Partly included in model input",
    omitted: "Omitted from model input",
    no_text: "No text could be extracted",
};

function renderCoverage(version) {
    const coverage = version.sourceCoverage;
    const contextTruncation = version.contextTruncation || {};
    const notices = [];
    if (coverage.some(source => source.extraction_truncated)) {
        notices.push("Extracted text was shortened for some sources.");
    }
    if (contextTruncation.user_context) notices.push("Your background note was shortened.");
    if (contextTruncation.previous_summary) notices.push("The previous summary was shortened in model input.");
    if (version.outputTruncated) notices.push("The model stopped before completing the summary.");

    reviewTab.innerHTML = `
        <div class="review-results">
            <div class="summary-card">
                <h3>Source coverage</h3>
                <p>${coverage.length ? `${coverage.filter(source => source.status === "included").length} of ${coverage.length} sources included in full from extracted text.` : "Coverage is unavailable for this version."}</p>
                ${notices.map(notice => `<p>${notice}</p>`).join("")}
            </div>
            <div class="overview-section">
                ${coverage.map(source => `
                    <div class="evidence-row">
                        <i class="fa-regular fa-file-lines" aria-hidden="true"></i>
                        <div>
                            <strong>${escapeHtml(source.filename)}</strong>
                            <span>${coverageLabels[source.status] || "Coverage unavailable"}</span>
                            ${source.status === "partial" ? `<span>${source.included_characters.toLocaleString()} of ${source.total_characters.toLocaleString()} extracted characters</span>` : ""}
                        </div>
                    </div>
                `).join("")}
            </div>
            ${!currentVersion(activeProject) ? '<button type="button" class="show-coverage return-overview">Project overview</button>' : ""}
        </div>
    `;
    reviewTab.querySelector(".return-overview")?.addEventListener("click", () => {
        setReviewOverview(activeProject);
        reviewTab.focus();
    });
}

function citedInput(source, version) {
    const coverage = version.sourceCoverage.find(item => item.id === source.id);
    if (!coverage || coverage.status === "included") return source.text;
    if (coverage.status !== "partial") return "";
    return [...source.text].slice(0, coverage.included_characters).join("");
}

function prepareSummaryHighlights(version, viewingHistory = false) {
    const container = documentViewer.querySelector(".summary-markdown");
    for (const link of container.querySelectorAll("a[href]")) {
        link.target = "_blank";
        link.rel = "noopener noreferrer";
    }
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
            return node.parentElement?.closest("code, pre, a")
                ? NodeFilter.FILTER_REJECT
                : NodeFilter.FILTER_ACCEPT;
        },
    });
    const textNodes = [];
    while (walker.nextNode()) textNodes.push(walker.currentNode);

    for (const node of textNodes) {
        const markers = parseCitationMarkers(node.textContent);
        if (!markers.length) continue;
        const block = node.parentElement;
        const blockText = block?.textContent || node.textContent;
        let nodeStart = 0;
        if (block) {
            const blockWalker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
            while (blockWalker.nextNode() && blockWalker.currentNode !== node) {
                nodeStart += blockWalker.currentNode.textContent.length;
            }
        }
        const fragment = document.createDocumentFragment();
        let offset = 0;
        for (const marker of markers) {
            const { number, quote, raw, index } = marker;
            const source = version.sourceTexts.find(item => item.id === number);
            const location = source && findSourcePassage(citedInput(source, version), quote);
            const hint = quote || citationContextHint(blockText, nodeStart + index) || `Citation [${number}]`;
            const citation = document.createElement("button");
            citation.type = "button";
            citation.className = "summary-highlight citation-marker";
            citation.dataset.verified = String(Boolean(location));
            citation.textContent = `[${number}]`;
            citation.setAttribute("aria-label", `Citation ${number}: ${location ? "quote matched" : "unverified"}`);
            citation.addEventListener("click", () => showHighlightDetails(
                version, citation, hint, source, location, viewingHistory,
            ));
            fragment.append(node.textContent.slice(offset, index), citation);
            offset = index + raw.length;
        }
        if (offset > 0) {
            fragment.append(node.textContent.slice(offset));
            node.replaceWith(fragment);
        }
    }

    for (const emphasis of container.querySelectorAll("p strong, li strong, blockquote strong, td strong")) {
        if (emphasis.closest("pre, code, a") || emphasis.querySelector("button, a")) continue;
        const highlight = document.createElement("button");
        highlight.type = "button";
        highlight.className = "summary-highlight";
        highlight.setAttribute("aria-label", `Find related source text: ${emphasis.textContent}`);
        emphasis.replaceWith(highlight);
        highlight.append(emphasis);
        highlight.addEventListener("click", () => showHighlightDetails(
            version, highlight, emphasis.textContent, undefined, undefined, viewingHistory,
        ));
    }
}

function showHighlightDetails(version, button, text, source, exactLocation, viewingHistory = false) {
    let passage = exactLocation ? { source, ...exactLocation } : null;
    if (!passage) {
        const candidates = source ? [source] : version.sourceTexts;
        for (const candidate of candidates) {
            const location = findSuggestedPassage(citedInput(candidate, version), text);
            if (location && (!passage || location.score > passage.score)) {
                passage = { source: candidate, ...location };
            }
        }
    }

    documentViewer.querySelector(".summary-highlight.active")?.classList.remove("active");
    button.classList.add("active");
    reviewTab.innerHTML = `
        <div class="highlight-details">
            <h3>${exactLocation ? "Quote matched" : "Unverified evidence"}</h3>
            <blockquote>${escapeHtml(text)}</blockquote>
            ${passage ? `
                <button type="button" class="highlight-citation">
                    <i class="fa-regular fa-file-lines" aria-hidden="true"></i>
                    <span>
                        <strong>${escapeHtml(passage.source.filename)}</strong>
                        <small>${exactLocation ? "Open quoted source passage" : "Open suggested passage"}</small>
                    </span>
                    <i class="fa-solid fa-arrow-right" aria-hidden="true"></i>
                </button>
            ` : "<p>No source passage matched.</p>"}
            <button type="button" class="show-coverage">Source coverage</button>
        </div>
    `;
    selectTab("review");
    reviewTab.querySelector(".highlight-citation")?.addEventListener("click", () => showSourceCitation(
        passage, version, viewingHistory,
    ));
    reviewTab.querySelector(".show-coverage").addEventListener("click", () => {
        renderCoverage(version);
        reviewTab.focus();
    });
}

function showSourceCitation(passage, version, viewingHistory = false) {
    releasePreview();
    const { source, position, match } = passage;
    const end = position + match.length;
    const fileIndex = activeProject ? activeProject.files.findIndex(item => item.path === source.filename) : -1;
    fileList.querySelectorAll(".file-row").forEach((row, rowIndex) => {
        row.classList.toggle("active", rowIndex === fileIndex);
    });
    setBreadcrumbs(activeProject.name, source.filename);
    documentViewer.innerHTML = `
        <article class="text-preview source-preview">
            <div class="preview-heading">
                <div><p class="eyebrow">Source passage</p><h2>${escapeHtml(source.filename)}</h2></div>
                ${version ? '<button type="button" class="show-coverage back-to-summary">Back to summary</button>' : ""}
            </div>
            <pre id="cited-source-content">${escapeHtml(source.text.slice(Math.max(0, position - 400), position))}<mark id="cited-source-match" tabindex="-1">${escapeHtml(match)}</mark>${escapeHtml(source.text.slice(end, end + 400))}</pre>
        </article>
    `;
    documentViewer.querySelector(".back-to-summary")?.addEventListener("click", () => renderVersion(version, viewingHistory));
    get("#cited-source-match").focus();
}

function renderMarkdown(markdown) {
    if(window.marked && window.DOMPurify) {
        return window.DOMPurify.sanitize(window.marked.parse(markdown || ""), {
            FORBID_TAGS: ["img", "picture", "source", "button", "form", "input", "select", "textarea"],
            FORBID_ATTR: ["id", "name"],
        });
    }

    return escapeHtml(markdown || "").replace(/\n/g, "<br>");
}

function selectTab(name) {
    for (const tab of tabs) {
        const selected = tab.dataset.tab === name;
        tab.classList.toggle("active", selected);
        tab.setAttribute("aria-selected", String(selected));
        tab.tabIndex = selected ? 0 : -1;
    }
    for (const content of tab_content) content.hidden = content.id !== `${name}-tab`;
}

function syncReviewControls() {
    const request = reviewRequests.get(activeProject);
    const available = isSelectedModelReady();
    runWrapper.hidden = Boolean(currentVersion(activeProject));
    runButton.disabled = !activeProject?.files.length || Boolean(request) || !available;
    const busy = Boolean(request) && !runWrapper.hidden;
    const runLabel = runButton.querySelector("span");
    if (runLabel) runLabel.textContent = busy ? "Reviewing…" : "Run review";
    else runButton.textContent = busy ? "Reviewing…" : "Run review";
    runButton.querySelector("i")?.classList.toggle("is-spinning", busy);
    const submit = documentViewer.querySelector("#summary-prompt button[type='submit']");
    if (submit) {
        submit.disabled = Boolean(request) || !available;
        submit.querySelector("span").textContent = request ? "Sending…" : "Send";
    }
    syncExport();
}

function syncReviewOverlay() {
    const request = reviewRequests.get(activeProject);
    if (request) showLoadingOverlay(request.message);
    else hideLoadingOverlay();
}

function beginReviewRequest(project, message, status) {
    const request = {
        project,
        corpusRevision: project.corpusRevision,
        controller: new AbortController(),
        message,
        status,
    };
    reviewRequests.set(project, request);
    reviewErrors.delete(project);
    reviewStatus.textContent = status;
    syncReviewOverlay();
    syncReviewControls();
    return request;
}

function requestIsCurrent(request) {
    return reviewRequests.get(request.project) === request
        && request.corpusRevision === request.project.corpusRevision;
}

function finishReviewRequest(request) {
    if (reviewRequests.get(request.project) !== request) return;
    reviewRequests.delete(request.project);
    if (request.project === activeProject) {
        syncReviewOverlay();
        syncReviewControls();
    }
}

function cancelReviewRequest(project) {
    const request = reviewRequests.get(project);
    if (!request) return;
    request.controller.abort();
    finishReviewRequest(request);
}

async function postReview(url, body, request) {
    const response = await fetch(url, { method: "POST", body, signal: request.controller.signal });
    const data = await response.json().catch(() => null);
    if (!response.ok) {
        const detail = data?.detail;
        const message = Array.isArray(detail) ? detail.map(issue => issue.msg).join(". ") : detail;
        throw new Error(message || `Review request failed (HTTP ${response.status}).`);
    }
    if (!data) throw new Error("The server returned an invalid review.");
    return data;
}

function applyReviewResponse(project, result) {
    recordVersion(project, result);
    if (project !== activeProject) return;
    renderFileList(activeProject);
    renderHistory();
    showSummary();
    selectTab("review");
    reviewStatus.textContent = "Review ready for a decision";
}

function showReviewError(error) {
    reviewStatus.textContent = error.status;
    const formError = get("#summary-prompt")?.querySelector(".prompt-error");
    const element = formError || reviewTab.querySelector(".prompt-error") || document.createElement("p");
    element.className = "prompt-error";
    element.textContent = error.message;
    element.hidden = false;
    if (!formError && !element.isConnected) reviewTab.append(element);
}

function reportReviewError(project, status, message) {
    const error = { status, message };
    reviewErrors.set(project, error);
    if (project === activeProject) {
        showReviewError(error);
        selectTab("review");
    }
}

async function submitSummaryPrompt(event, version) {
    event.preventDefault();
    const form = event.currentTarget;
    const project = activeProject;
    const prompt = form.elements.prompt.value.trim();
    if (!prompt || currentVersion(project) !== version || reviewRequests.has(project) || !isSelectedModelReady()) return;
    form.querySelector(".prompt-error").hidden = true;

    const formData = new FormData();
    formData.append("prompt", prompt);
    formData.append("summary", version.summary);
    formData.append("project_name", project.name);
    formData.append("sources", JSON.stringify(version.sourceTexts));
    formData.append("user_context", getSavedContext());
    if (selectedModelId) formData.append("model", selectedModelId);

    const request = beginReviewRequest(project, "Refining your summary…", "Refining summary");
    try {
        const data = await postReview("/api/reviews/followup", formData, request);
        if (!requestIsCurrent(request)) return;
        applyReviewResponse(project, {
            summary: data.response,
            model: data.model,
            prompt,
            sourceTexts: version.sourceTexts,
            ...responseCoverage(data),
        });
    } catch (error) {
        if (!requestIsCurrent(request)) return;
        reportReviewError(project, "Follow-up failed", error.message);
    } finally {
        finishReviewRequest(request);
    }
}

function responseCoverage(data) {
    return {
        sourceCoverage: data.source_coverage,
        contextTruncation: data.context_truncation,
        outputTruncated: data.output_truncated,
    };
}

function fileEntries(files) {
    return Array.from(files, file => ({ file, path: file.webkitRelativePath || file.name }));
}

function applySelection(entries, sourceType) {
    if (!entries.length) return;
    const supported = entries.filter(({ file }) => isSupported(file) && file.size <= maxFileSize);
    if (!supported.length) {
        reviewStatus.textContent = "No supported files within the size limit";
        return;
    }

    const creating = !activeProject;
    const project = activeProject || createProject(uploadProjectName(supported, sourceType), sourceType);
    saveInitialPrompt();
    try {
        if (!appendFiles(project, supported, { maxFiles, maxUploadSize })) {
            if (!reviewRequests.has(project)) reviewStatus.textContent = "These files are already in the project";
            return;
        }
    } catch (error) {
        reviewStatus.textContent = error.message;
        return;
    }

    if (creating) {
        registerProject(project);
    } else {
        invalidateReview(project);
        renderActiveProject();
    }
    const skipped = entries.length - supported.length;
    reviewStatus.textContent = skipped
        ? `Ready for review · ${skipped} file${skipped === 1 ? "" : "s"} skipped`
        : "Ready for review";
}

function uploadProjectName(files, type) {
    const roots = new Set(files.filter(item => item.path.includes("/")).map(item => item.path.split("/")[0]));
    const folderName = roots.size === 1 ? [...roots][0] : "Selected folders";
    const base = type === "folder" ? folderName : `Project${projects.length + 1}`;
    return uniqueProjectName(base, projects);
}

function chooseFiles(input) {
    input.value = "";
    input.click();
}

documentUpload.addEventListener("change", event => applySelection(fileEntries(event.target.files), "file"));
folderUpload.addEventListener("change", event => applySelection(fileEntries(event.target.files), "folder"));
addFilesButton.addEventListener("click", () => chooseFiles(documentUpload));
addFolderButton.addEventListener("click", () => chooseFiles(folderUpload));
documentViewer.addEventListener("click", event => {
    const source = event.target.closest("[data-upload-source]")?.dataset.uploadSource;
    if (source) chooseFiles(source === "folder" ? folderUpload : documentUpload);
});

function clearProjectNameError() {
    projectNameInput.removeAttribute("aria-invalid");
    projectNameError.hidden = true;
    projectNameError.textContent = "";
}

newProjectButton.addEventListener("click", () => {
    newProjectForm.reset();
    clearProjectNameError();
    newProjectDialog.showModal();
    projectNameInput.focus();
});
get("#new-project-close").addEventListener("click", () => newProjectDialog.close());
projectNameInput.addEventListener("input", clearProjectNameError);
newProjectForm.addEventListener("submit", event => {
    event.preventDefault();
    let name;
    try {
        name = validateProjectName(projectNameInput.value, projects);
    } catch (error) {
        projectNameInput.setAttribute("aria-invalid", "true");
        projectNameError.textContent = error.message;
        projectNameError.hidden = false;
        projectNameInput.focus();
        return;
    }

    const action = event.submitter?.value;
    newProjectDialog.close();
    registerProject(createProject(name, action === "folder" ? "folder" : "file"));
    if (action === "folder") chooseFiles(folderUpload);
    else if (action === "file") chooseFiles(documentUpload);
    else documentViewer.querySelector("[data-upload-source='file']").focus();
});

async function readDroppedEntry(entry, parent = "") {
    const path = parent + entry.name;
    if (entry.isFile) {
        const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
        return [{ file, path }];
    }
    if (!entry.isDirectory) return [];

    const reader = entry.createReader();
    const files = [];
    while (true) {
        const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
        if (!batch.length) return files;
        const nested = await Promise.all(batch.map(child => readDroppedEntry(child, `${path}/`)));
        files.push(...nested.flat());
    }
}

for (const name of ["dragenter", "dragover"]) {
    documentViewer.addEventListener(name, event => {
        event.preventDefault();
        documentViewer.classList.add("drag-active");
    });
}

documentViewer.addEventListener("dragleave", event => {
    if (!documentViewer.contains(event.relatedTarget)) documentViewer.classList.remove("drag-active");
});

documentViewer.addEventListener("drop", async event => {
    event.preventDefault();
    documentViewer.classList.remove("drag-active");
    if (!event.dataTransfer) return;

    const generation = workspaceGeneration;
    const directFiles = fileEntries(event.dataTransfer.files);
    const droppedEntries = Array.from(event.dataTransfer.items)
        .map(item => item.webkitGetAsEntry?.())
        .filter(Boolean);
    try {
        const entries = droppedEntries.length
            ? (await Promise.all(droppedEntries.map(entry => readDroppedEntry(entry)))).flat()
            : directFiles;
        if (generation !== workspaceGeneration) return;
        applySelection(entries, droppedEntries.some(entry => entry.isDirectory) ? "folder" : "file");
    } catch {
        if (generation === workspaceGeneration) reviewStatus.textContent = "Could not read the dropped files";
    }
});

runButton.addEventListener("click", async () => {
    const project = activeProject;
    if (!project?.files.length || reviewRequests.has(project) || currentVersion(project) || !isSelectedModelReady()) return;
    saveInitialPrompt();
    const prompt = project.initialPrompt;
    reviewTab.querySelector(".prompt-error")?.remove();
    const formData = new FormData();
    formData.append("project_name", project.name);
    formData.append("initial_prompt", prompt);
    formData.append("user_context", getSavedContext());
    if (selectedModelId) formData.append("model", selectedModelId);
    project.files.forEach(({ file, path }) => formData.append("files", file, path));

    const request = beginReviewRequest(project, "Reviewing your documents…", "Reviewing documents");
    try {
        const data = await postReview("/api/reviews", formData, request);
        if (!requestIsCurrent(request)) return;
        applyReviewResponse(project, {
            summary: data.summary,
            model: data.model,
            prompt,
            sourceTexts: data.source_texts,
            ...responseCoverage(data),
        });
    } catch (error) {
        if (!requestIsCurrent(request)) return;
        reportReviewError(project, "Review failed", error.message);
    } finally {
        finishReviewRequest(request);
    }
});

moreButton.addEventListener("click", () => setExportMenu(exportMenu.hidden));
exportMarkdownButton.addEventListener("click", exportSummaryMarkdown);
exportPdfButton.addEventListener("click", exportSummaryPdf);

settingsButton.addEventListener("click", openSettings);
get("#settings-close").addEventListener("click", () => settingsDialog.close());
get("#settings-cancel").addEventListener("click", () => settingsDialog.close());
settingsDialog.addEventListener("close", restoreSettingsTheme);
themeChoices.forEach(button => {
    button.addEventListener("click", () => selectTheme(button.dataset.themeChoice));
});
settingsForm.addEventListener("submit", event => {
    event.preventDefault();
    saveContext(settingsContext.value.trim());
    saveTheme(pendingTheme);
    settingsDialog.close();
});

function currentModelId() {
    return selectedModelId || defaultModelId;
}

function isSelectedModelReady() {
    return modelInventory?.models.includes(currentModelId()) || false;
}

function modelOptions() {
    return [...modelMenu.querySelectorAll(".model-option")];
}

function focusModelOption(id = currentModelId()) {
    const options = modelOptions();
    const target = options.find(option => option.dataset.model === id) || options[0];
    target?.focus();
}

function setModelMenu(open) {
    modelMenu.hidden = !open;
    modelPicker.setAttribute("aria-expanded", String(open));
    if (open) {
        focusModelOption();
        checkInstalledModels();
    }
}

function renderModelPicker() {
    const current = currentModelId();
    const focused = document.activeElement;
    const focusedModel = focused?.dataset.model;
    const restoreFocus = focused === modelPicker || modelMenu.contains(focused);
    selectedModel.textContent = current || (modelError ? "Unavailable" : "Loading…");
    modelPicker.setAttribute("aria-label", `Model selection, ${selectedModel.textContent}`);

    const ids = modelInventory?.supported_models || (defaultModelId ? [defaultModelId] : []);
    modelMenu.innerHTML = ids.map(id => {
        const installed = modelInventory?.models.includes(id) || false;
        const selected = id === current;
        const status = installed ? "Installed locally"
            : modelInventory ? "Not installed" : modelError ? "Status unavailable" : "Checking installation…";
        return `
            <button type="button" class="model-option${selected ? " selected" : ""}" data-model="${escapeHtml(id)}"
                role="menuitemradio" aria-checked="${selected}" aria-disabled="${!installed}" tabindex="-1">
                <span><strong>${escapeHtml(id)}</strong><small>${status}</small></span>
                ${selected ? '<i class="fa-solid fa-check" aria-hidden="true"></i>' : ""}
            </button>
        `;
    }).join("");
    if (!ids.length) {
        const status = document.createElement("p");
        status.className = "model-menu-heading";
        status.textContent = modelError ? "Model availability could not be checked." : "Checking local models…";
        modelMenu.append(status);
    }

    modelWarning.textContent = modelError || (modelInventory && !isSelectedModelReady()
        ? `Model ${current} is not installed. Choose an installed model or pull it in Ollama, then reopen the menu.`
        : "");
    modelWarning.hidden = !modelWarning.textContent;
    syncReviewControls();
    if (!modelMenu.hidden && restoreFocus) focusModelOption(focusedModel);
}

function checkInstalledModels() {
    if (modelCheck) return modelCheck;
    modelCheck = fetch("/api/models").then(async response => {
        const data = await response.json().catch(() => null);
        if (!response.ok || !Array.isArray(data?.models) || !Array.isArray(data.supported_models)
            || typeof data.default_model !== "string") {
            throw new Error(typeof data?.detail === "string" ? data.detail : "Could not check installed Ollama models.");
        }
        defaultModelId = data.default_model;
        modelInventory = data;
        if (selectedModelId && !data.supported_models.includes(selectedModelId)) selectedModelId = "";
        modelError = "";
    }).catch(error => {
        modelInventory = null;
        modelError = error.message;
    }).finally(() => {
        modelCheck = null;
        renderModelPicker();
    });
    return modelCheck;
}

modelPicker.addEventListener("click", () => setModelMenu(modelMenu.hidden));
modelPicker.addEventListener("keydown", event => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    setModelMenu(true);
    if (event.key === "ArrowUp") modelOptions().at(-1)?.focus();
});
modelMenu.addEventListener("click", event => {
    const option = event.target.closest(".model-option");
    const id = option?.dataset.model;
    if (!id || !modelInventory?.models.includes(id)) return;
    selectedModelId = id === defaultModelId ? "" : id;
    setModelMenu(false);
    renderModelPicker();
    modelPicker.focus();
});
modelMenu.addEventListener("keydown", event => {
    if (event.key === "Tab") {
        modelPicker.focus();
        setModelMenu(false);
        return;
    }
    const options = modelOptions();
    const index = options.indexOf(document.activeElement);
    const destinations = {
        ArrowDown: (index + 1) % options.length,
        ArrowUp: (index + options.length - 1) % options.length,
        Home: 0,
        End: options.length - 1,
    };
    if (!options.length || !Object.hasOwn(destinations, event.key)) return;
    event.preventDefault();
    options[destinations[event.key]].focus();
});

document.addEventListener("click", event => {
    if (!exportMenu.hidden && !exportMenu.contains(event.target) && !moreButton.contains(event.target)) {
        setExportMenu(false);
    }
    if (!modelMenu.hidden && !modelMenu.contains(event.target) && !modelPicker.contains(event.target)) {
        setModelMenu(false);
    }
});

document.addEventListener("keydown", event => {
    if (event.key !== "Escape") return;
    if (!modelMenu.hidden) {
        setModelMenu(false);
        modelPicker.focus();
    } else if (!exportMenu.hidden) {
        setExportMenu(false);
        moreButton.focus();
    }
});

tabs.forEach((tab, index) => {
    tab.addEventListener("click", () => selectTab(tab.dataset.tab));
    tab.addEventListener("keydown", event => {
        const destinations = {
            ArrowLeft: (index + tabs.length - 1) % tabs.length,
            ArrowRight: (index + 1) % tabs.length,
            Home: 0,
            End: tabs.length - 1,
        };
        if (!Object.hasOwn(destinations, event.key)) return;
        event.preventDefault();
        const next = tabs[destinations[event.key]];
        selectTab(next.dataset.tab);
        next.focus();
    });
});

function updateUploadHint() {
    const hint = documentViewer.querySelector("[data-upload-hint]");
    if (hint) hint.textContent = `${[...acceptedExtensions].map(ext => ext.toUpperCase()).join(", ")} · ${formatBytes(maxFileSize)} per file`;
}

async function loadConfiguration() {
    try {
        const response = await fetch("/api/config");
        if (!response.ok) throw new Error();
        const config = await response.json();
        if (!defaultModelId) defaultModelId = config.model;
        maxFileSize = config.max_file_bytes;
        maxUploadSize = config.max_upload_bytes;
        maxFiles = config.max_files;
        acceptedExtensions.clear();
        config.supported_extensions.forEach(extension => acceptedExtensions.add(extension.slice(1)));
        for (const input of [documentUpload, folderUpload]) {
            input.accept = config.supported_extensions.join(",");
        }
    } catch {
        // The API still validates uploads when its configuration cannot be read.
    }
    updateUploadHint();
    renderModelPicker();
}

updateUploadHint();
loadConfiguration();
checkInstalledModels();
