import { get, q } from "./utils/elem.js";
import { escapeHtml, formatBytes, extensionOf, fileIcon } from "./utils/format.js";
import { downloadTextFile, printSummaryPdf } from "./utils/export.js";
import { extractCitationReferences, findSourcePassage, keywords, lastSentenceBoundary, splitSentences } from "./utils/citations.js";
import { applyTheme, getSavedContext, getSavedTheme, saveContext, saveTheme } from "./utils/settings.js";

// elements
const tabs = q(".tab", document, true);
const tab_content = q(".tab-content", document, true);
const documentUpload = get("#document-upload");
const folderUpload = get("#folder-upload");
const newProjectUpload = get("#new-project-upload");
const newProjectFolderUpload = get("#new-project-folder-upload");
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
const acceptedExtensions = new Set(["pdf", "txt", "doc", "docx"]);
const maxFileSize = 25 * 1024 * 1024;

// global constants
let projectNumber = 0;
let projects = [];
let activeProject = null;
let previewUrl = null;
let pendingTheme = getSavedTheme();
let selectedModelId = "llama3.2";
let installedModels = null;
let modelStatusLoaded = false;
let ollamaAvailable = false;

applyTheme(pendingTheme);

// more elements
const fileListActions = get("#file-list-actions");
const addFilesButton = get("#add-files-button");
const addFolderButton = get("#add-folder-button");
const newProjectButton = get("#new-project-button");
const newProjectDialog = get("#new-project-dialog");
const searchButton = get("#search-document-button");
const searchDialog = get("#search-document-dialog");
const searchInput = get("#search-document-input");
const searchResults = get("#search-document-results");
const moreButton = get("#more");
const exportMenu = get("#export-menu");
const exportMarkdownButton = get("#export-markdown");
const exportPdfButton = get("#export-pdf");

function createProject(project) {
    projectNumber += 1;
    project.id = `project-${projectNumber}`;
    const baseName = project.name || `Project${projectNumber}`;
    let name = baseName;
    let suffix = 2;
    while(projects.some(item => item.name === name)) {
        name = `${baseName} (${suffix})`;
        suffix += 1;
    }
    project.name = name;
    projects.push(project);
    activeProject = project;
    return project;
}

function hasAcceptedVersion(project) {
    return Boolean(project?.versions?.some(version => version.status === "accepted"));
}

function updateRunButton() {
    const accepted = hasAcceptedVersion(activeProject);
    const reviewing = Boolean(activeProject?.isReviewing);
    runButton.disabled = !activeProject || accepted || reviewing || !isSelectedModelReady();
    runWrapper.hidden = !activeProject || accepted;
    runButton.title = accepted
        ? "This project already has an accepted summary. Create a new project to run another review."
        : "";
    runButton.setAttribute("aria-description", runButton.title);
    runButton.innerHTML = reviewing
        ? '<i class="fa-solid fa-rotate-right is-spinning"></i> Reviewing...'
        : '<i class="fa-solid fa-rotate-right"></i> Run review';
    addFilesButton.disabled = accepted;
    addFilesButton.title = accepted
        ? "This project has an accepted summary. Create a new project to review additional files."
        : "";
}

function isSelectedModelReady() {
    return Array.isArray(installedModels) && installedModels.includes(selectedModelId);
}

function initialFocusMarkup(project) {
    if(hasAcceptedVersion(project)) return "";
    return `
        <div class="initial-focus">
            <label class="initial-prompt-label" for="initial-prompt">Initial summary focus <span>Optional</span></label>
            <textarea id="initial-prompt" rows="3" placeholder="Focus on risks, key calculations, or missing evidence...">${escapeHtml(project.initialPrompt || "")}</textarea>
        </div>
    `;
}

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
    const totalSize = project.files.reduce((sum, file) => sum + file.size, 0);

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
            ${initialFocusMarkup(project)}
            <div class="overview-section">
                <h4>Files included</h4>
                <div class="review-file-list">
                    ${project.files.map(file => `
                        <div class="review-file">
                            <i class="fa-regular ${fileIcon(file)}"></i>
                            <span>${escapeHtml(file.name)}</span>
                            <small>${formatBytes(file.size)}</small>
                        </div>
                    `).join("")}
                </div>
            </div>
            <p class="review-ready"><i class="fa-solid fa-circle-check"></i> Ready to analyze</p>
        </div>
    `;
}

/**
 * adds a new summary version to a project and renders its history when active.
 */
function addVersion(project, summary, model, confidence, prompt = "") {
    project.versions ||= [];
    const version = {
        id: `${Date.now()}-${project.versions.length}`,
        number: project.versions.length + 1,
        summary,
        model,
        confidence,
        prompt,
        status: "pending",
        previousVersionId: project.activeVersionId || null,
        createdAt: new Date(),
    };
    project.versions.push(version);
    project.activeVersionId = version.id;
    if(project === activeProject) renderHistory(project);
    return version;
}

/**
 * renders the history tab with the history of the active project
 */
function renderHistory(project = activeProject) {
    const historyTab = get("#history-tab");
    if(project !== activeProject) return;
    const versions = project?.versions || [];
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
                <button type="button" class="history-entry history-version ${version.status === "rejected" ? "status-rejected" : ""}" data-version-id="${escapeHtml(version.id)}" ${version.status === "rejected" ? "disabled" : ""}>
                    <span class="history-icon"><i class="fa-solid fa-clock-rotate-left"></i></span>
                    <div>
                        <strong>Version ${version.number} · ${version.status === "rejected" ? "Disabled" : escapeHtml(version.status)}</strong>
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

/**
 * toggles the summary export menu.
 */
function toggleExportMenu(event) {
    event.stopPropagation();
    exportMenu.hidden = !exportMenu.hidden;
}

/**
 * downloads the current Summary.md as a plain md file.
 */
function exportSummaryMarkdown() {
    if(!activeProject?.summaryFile) return;
    downloadTextFile("Summary.md", activeProject.summaryFile.summary);
    exportMenu.hidden = true;
}

/**
 * opens the browser print dialog so the rendered summary can be saved as PDF.
 */
function exportSummaryPdf() {
    if(!activeProject?.summaryFile) return;
    const summaryHtml = renderMarkdown(activeProject.summaryFile.summary);
    printSummaryPdf("Summary.md", summaryHtml);
    exportMenu.hidden = true;
}

/**
 * renders the file list in the left panel for the active project.
 */
function renderFileList(project) {
    fileList.innerHTML = `
        ${projects.length > 1 ? `
            <div class="project-switcher-list" role="group" aria-label="Projects">
                ${projects.map(item => `
                    <button type="button" class="project-switcher ${item.id === project.id ? "active" : ""}" data-project-id="${escapeHtml(item.id)}" aria-pressed="${item.id === project.id}">
                        <i class="fa-solid fa-folder${item.id === project.id ? "-open" : ""}" aria-hidden="true"></i>
                        <span>${escapeHtml(item.name)}</span>
                    </button>
                `).join("")}
            </div>
        ` : ""}
        <h3 class="project-heading">
            <button type="button" class="project-heading-button" title="Return to ${escapeHtml(project.name)} overview">
                <i class="fa-solid fa-folder-open"></i>
                <span>${escapeHtml(project.name)}</span>
            </button>
        </h3>
        <div class="project-files"></div>
    `;
    fileListActions.hidden = false;

    fileList.querySelectorAll(".project-switcher").forEach(button => {
        button.addEventListener("click", () => selectProject(button.dataset.projectId));
    });

    fileList.querySelector(".project-heading-button").addEventListener("click",() => {
        fileList.querySelectorAll(".file-row").forEach(row => row.classList.remove("active"));
        setBreadcrumbs(project.name);
        renderProjectOverview(project);
    });

    // render each file as a button in the file list
    const projectFiles = fileList.querySelector(".project-files");
    project.files.forEach((file, index) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "file-row";
        button.dataset.fileIndex = String(index);
        button.innerHTML = `
            <i class="fa-regular ${fileIcon(file)}"></i>
            <span>${escapeHtml(file.name)}</span>
        `;
        button.addEventListener("click",() => selectFile(index));
        projectFiles.appendChild(button);
    });

    // add special button for Summary.md if it exists in the project
    if(project.summaryFile) {
        const summaryButton = document.createElement("button");
        summaryButton.type = "button";
        summaryButton.className = "file-row summary-row";
        summaryButton.innerHTML = '<i class="fa-solid fa-wand-magic-sparkles"></i><span>Summary.md</span>';
        summaryButton.addEventListener("click", showSummary);
        projectFiles.appendChild(summaryButton);
    }
}

function renderProjectOverview(project) {
    const totalSize = project.files.reduce((sum, file) => sum + file.size, 0);
    documentViewer.innerHTML = `
        <div class="project-overview">
            <div class="project-overview-header">
                <span class="project-overview-icon"><i class="fa-solid fa-folder-open"></i></span>
                <div>
                    <p class="eyebrow">${project.type === "folder" ? "Folder" : "Generated project"}</p>
                    <h2>${escapeHtml(project.name)}</h2>
                    <p>${project.files.length} supported file${project.files.length === 1 ? "" : "s"} · ${formatBytes(totalSize)}</p>
                </div>
            </div>
            <div class="project-file-table">
                <div class="project-file-table-head">
                    <span>File name</span><span>Type</span><span>Size</span>
                </div>
                ${project.files.map((file, index) => `
                    <button type="button" class="project-file-row" data-file-index="${index}">
                        <span><i class="fa-regular ${fileIcon(file)}"></i>${escapeHtml(file.name)}</span>
                        <span>${extensionOf(file).toUpperCase()}</span>
                        <span>${formatBytes(file.size)}</span>
                    </button>
                `).join("")}
            </div>
        </div>
    `;

    documentViewer.querySelectorAll(".project-file-row").forEach(row => {
        row.addEventListener("click",() => selectFile(Number(row.dataset.fileIndex)));
    });
}

function renderReviewResults(project) {
    const activeVersion = project.versions?.find(version => version.id === project.activeVersionId);
    reviewTab.innerHTML = `
        <div class="review-results">
            <div class="review-result-heading">
                <div>
                    <p class="eyebrow">${activeVersion?.status === "accepted" ? "Accepted review" : activeVersion?.status === "rejected" ? "Review rejected" : "Review awaiting decision"}</p>
                    <h3>${escapeHtml(project.name)}</h3>
                </div>
                <div class="confidence-score">${escapeHtml(String(project.summaryFile.confidence))}%<span>Confidence</span></div>
            </div>
            <div class="summary-card">
                <h4>Generated summary</h4>
                <p>The project summary is available in the center panel and as <strong>Summary.md</strong> in the project file list.</p>
            </div>
            ${initialFocusMarkup(project)}
            <div class="overview-section">
                <h4>Supporting evidence</h4>
                ${project.files.map(file => `
                    <div class="evidence-row">
                        <i class="fa-regular ${fileIcon(file)}"></i>
                        <div><strong>${escapeHtml(file.name)}</strong><span>${extensionOf(file).toUpperCase()} · ${formatBytes(file.size)}</span></div>
                    </div>
                `).join("")}
            </div>
        </div>
    `;
}

function selectProject(projectId) {
    const project = projects.find(item => item.id === projectId);
    if(!project || project === activeProject) return;

    const initialPromptInput = get("#initial-prompt");
    if(initialPromptInput && activeProject) {
        activeProject.initialPrompt = initialPromptInput.value.trim();
    }

    activeProject = project;
    renderFileList(project);
    renderHistory(project);
    if(project.summaryFile) {
        showSummary();
        renderReviewResults(project);
    } else {
        renderProjectOverview(project);
        setReviewOverview(project);
    }
    tabs.forEach(tab => tab.classList.toggle("active", tab.dataset.tab === "review"));
    tab_content.forEach(content => content.classList.toggle("hidden", content.id !== "review-tab"));
    reviewStatus.innerHTML = project.isReviewing
        ? "<i></i> Reviewing"
        : project.summaryFile ? "<i></i> Review complete" : "<i></i> Ready for review";
    setBreadcrumbs(project.name);
    moreButton.disabled = !project.summaryFile;
    updateRunButton();
}

function renderDocumentSearch(query = "") {
    const normalizedQuery = query.trim().toLocaleLowerCase();
    const matches = projects.flatMap(project => [
        ...project.files.map((file, index) => ({
            project,
            file,
            index,
            path: file.webkitRelativePath || file.name,
            isSummary: false,
        })),
        ...(project.summaryFile ? [{
            project,
            file: project.summaryFile,
            index: -1,
            path: "Summary.md",
            isSummary: true,
        }] : []),
    ]).filter(item => (
        !normalizedQuery
        || item.file.name.toLocaleLowerCase().includes(normalizedQuery)
        || item.path.toLocaleLowerCase().includes(normalizedQuery)
        || item.project.name.toLocaleLowerCase().includes(normalizedQuery)
    ));

    if(!matches.length) {
        searchResults.innerHTML = '<p class="search-no-results">No files found.</p>';
        return;
    }

    searchResults.innerHTML = matches.map(item => `
        <button type="button" class="search-document-result" role="option" data-project-id="${escapeHtml(item.project.id)}" data-file-index="${item.index}" data-is-summary="${item.isSummary}">
            <i class="fa-regular ${fileIcon(item.file)}" aria-hidden="true"></i>
            <span><strong>${escapeHtml(item.file.name)}</strong><small>${escapeHtml(item.project.name)} · ${escapeHtml(item.path)}</small></span>
            <i class="fa-solid fa-arrow-right" aria-hidden="true"></i>
        </button>
    `).join("");

    searchResults.querySelectorAll(".search-document-result").forEach(button => {
        button.addEventListener("click", () => {
            const projectId = button.dataset.projectId;
            const fileIndex = Number(button.dataset.fileIndex);
            const isSummary = button.dataset.isSummary === "true";
            searchDialog.close();
            if(activeProject?.id !== projectId) selectProject(projectId);
            if(isSummary) showSummary();
            else selectFile(fileIndex);
        });
    });
}

searchButton.addEventListener("click", () => {
    searchInput.value = "";
    renderDocumentSearch();
    searchDialog.showModal();
    searchInput.focus();
});
searchInput.addEventListener("input", () => renderDocumentSearch(searchInput.value));
get("#search-document-close").addEventListener("click", () => searchDialog.close());
searchDialog.addEventListener("click", event => {
    if(event.target === searchDialog) searchDialog.close();
});

/**
 * selects a file from the active project and displays its content in the document viewer.
 * @param {*} index 
 * @returns 
 */
function selectFile(index) {
    // check if active project exists and if the file index is valid
    if(!activeProject) return;
    const file = activeProject.files[index];
    if(!file) return;

    fileList.querySelectorAll(".file-row").forEach((row, rowIndex) => {
        row.classList.toggle("active", rowIndex === index);
    });

    setBreadcrumbs(activeProject.name, file.name);

    if(previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = null;

    // .txt files can be previewed as plain text in a <pre> block
    if(extensionOf(file) === "txt") {
        const reader = new FileReader();
        reader.onload =(event) => {
            documentViewer.innerHTML = `
                <article class="text-preview">
                    <div class="preview-heading">
                        <div><p class="eyebrow">Text document</p><h2>${escapeHtml(file.name)}</h2></div>
                        <span>${formatBytes(file.size)}</span>
                    </div>
                    <pre class="document-text-content">${escapeHtml(String(event.target.result || ""))}</pre>
                </article>
            `;
        };
        reader.readAsText(file);
        return;
    }

    // special handling for PDF files, which can be previewed in an iframe
    if(extensionOf(file) === "pdf") {
        previewUrl = URL.createObjectURL(file);
        documentViewer.innerHTML = `
            <article class="pdf-preview">
                <div class="preview-heading">
                    <div><p class="eyebrow">PDF document</p><h2>${escapeHtml(file.name)}</h2></div>
                    <a class="download-link" href="${previewUrl}" download="${escapeHtml(file.name)}">Download</a>
                </div>
                <iframe src="${previewUrl}" title="${escapeHtml(file.name)}"></iframe>
            </article>
        `;
        return;
    }

    documentViewer.innerHTML = `
        <article class="office-preview">
            <span class="office-icon"><i class="fa-regular ${fileIcon(file)}"></i></span>
            <p class="eyebrow">${extensionOf(file).toUpperCase()} document</p>
            <h2>${escapeHtml(file.name)}</h2>
            <p>${formatBytes(file.size)} · This format is ready for review, but browser-native text preview is unavailable.</p>
            <a class="download-link" href="${URL.createObjectURL(file)}" download="${escapeHtml(file.name)}">Download file</a>
        </article>
    `;
}

/**
 * shows summary of the active project in the document viewer, if it exists.
 * @returns 
 */
function showSummary() {
    if(!activeProject?.summaryFile) return;
    const version = activeProject.versions?.find(item => item.id === activeProject.activeVersionId);
    moreButton.disabled = false;

    fileList.querySelectorAll(".file-row").forEach(row => row.classList.remove("active"));
    fileList.querySelector(".summary-row")?.classList.add("active");
    setBreadcrumbs(activeProject.name, "Summary.md");
    const { summary } = extractCitationReferences(activeProject.summaryFile.summary);
    const renderedSummary = renderMarkdown(summary);
    documentViewer.innerHTML = `
        <article class="text-preview summary-preview">
            <div class="preview-heading">
                <div><p class="eyebrow">Generated summary</p><h2>Summary.md</h2></div>
                <span>${escapeHtml(activeProject.summaryFile.model)}</span>
            </div>
            ${version ? renderVersionDecision(version) : ""}
            <div class="markdown-body summary-markdown">${renderedSummary}</div>
            <form class="summary-prompt" id="summary-prompt">
                <label for="summary-prompt-input">Ask about this summary</label>
                <div class="summary-prompt-row">
                    <input id="summary-prompt-input" name="prompt" type="text" autocomplete="off" placeholder="Ask a follow-up question..." required>
                    <button type="submit" ${isSelectedModelReady() ? "" : "disabled"}><i class="fa-solid fa-arrow-up"></i><span>Send</span></button>
                </div>
            </form>
        </article>
    `;

    const promptForm = get("#summary-prompt");
    promptForm.addEventListener("submit", submitSummaryPrompt);
    documentViewer.querySelectorAll(".decision-button").forEach(button => {
        button.addEventListener("click", () => decideVersion(version.id, button.dataset.decision));
    });
    prepareSummaryHighlights();
}

function renderVersionDecision(version) {
    if(version.status !== "pending") {
        return `<div class="version-decision-status"><span>Version ${version.number}</span><strong class="status-${version.status}">${escapeHtml(version.status)}</strong></div>`;
    }

    return `
        <div class="version-decision">
            <span>Review proposed changes · Version ${version.number}</span>
            <div>
                <button type="button" class="decision-button accept-change" data-decision="accepted"><i class="fa-solid fa-check"></i> Accept</button>
                <button type="button" class="decision-button reject-change" data-decision="rejected"><i class="fa-solid fa-xmark"></i> Reject</button>
            </div>
        </div>
    `;
}

function activateVersion(project, version) {
    project.activeVersionId = version.id;
    project.summaryFile = {
        name: "Summary.md",
        summary: version.summary,
        model: version.model,
        confidence: version.confidence,
        sourceTexts: project.summaryFile?.sourceTexts || [],
        highlights: [],
    };
}

function viewVersion(versionId) {
    const version = activeProject?.versions?.find(item => item.id === versionId);
    if(!version) return;
    activateVersion(activeProject, version);
    moreButton.disabled = false;
    setBreadcrumbs(activeProject.name, "Summary.md", `Version ${version.number}`);

    documentViewer.innerHTML = `
        <section class="version-browser">
            <aside class="version-browser-sidebar">
                <p class="eyebrow">Version history</p>
                <h2>Summary versions</h2>
                <div class="version-list">
                    ${activeProject.versions.slice().reverse().map(item => `
                        <button type="button" class="version-nav-button ${item.id === version.id ? "active" : ""}" data-version-id="${escapeHtml(item.id)}" ${item.status === "rejected" ? "disabled" : ""}>
                            <span>Version ${item.number}</span>
                            <small>${escapeHtml(item.status)} · ${escapeHtml(item.createdAt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }))}</small>
                        </button>
                    `).join("")}
                </div>
            </aside>
            <article class="version-detail">
                <div class="preview-heading">
                    <div><p class="eyebrow">Summary version ${version.number}</p><h2>Summary.md</h2></div>
                    <span class="version-status status-${version.status}">${escapeHtml(version.status)}</span>
                </div>
                <div class="version-metadata">
                    <span><strong>Model</strong>${escapeHtml(version.model)}</span>
                    <span><strong>Confidence</strong>${version.confidence}%</span>
                    <span><strong>Created</strong>${escapeHtml(version.createdAt.toLocaleString())}</span>
                </div>
                <div class="version-prompt"><strong>${version.prompt ? "Refinement prompt" : "Initial review"}</strong><p>${escapeHtml(version.prompt || "Generated from the uploaded documents.")}</p></div>
                ${renderVersionDecision(version)}
                <div class="markdown-body summary-markdown">${renderMarkdown(version.summary)}</div>
            </article>
        </section>
    `;

    documentViewer.querySelectorAll(".version-nav-button").forEach(button => {
        button.addEventListener("click", () => viewVersion(button.dataset.versionId));
    });
    documentViewer.querySelectorAll(".decision-button").forEach(button => {
        button.addEventListener("click", () => decideVersion(version.id, button.dataset.decision));
    });
}

function decideVersion(versionId, decision) {
    const version = activeProject?.versions?.find(item => item.id === versionId);
    if(!version || version.status !== "pending" || !["accepted", "rejected"].includes(decision)) return;

    version.status = decision;
    if(decision === "accepted") {
        activateVersion(activeProject, version);
        showSummary();
    } else {
        const fallback = activeProject.versions.find(item => item.id === version.previousVersionId && item.status === "accepted")
            || activeProject.versions.slice().reverse().find(item => item.status === "accepted");
        if(fallback) {
            activateVersion(activeProject, fallback);
            showSummary();
        } else {
            viewVersion(version.id);
        }
    }
    renderHistory();
    renderReviewResults(activeProject);
    updateRunButton();
}

/**
 * matches a model passage to supporting source text
 *
 * @param {string} sentence summary passage
 * @param {number} index highlight index
 * @returns {object} highlight metadata used by the review tab
 */
function buildHighlight(sentence, index) {
    const summaryWords = keywords(sentence);
    let best = null;

    for(const source of activeProject.summaryFile.sourceTexts || []) {
        const location = findSourcePassage(source.text, "", sentence);
        if(!location) continue;

        const sourceWords = keywords(location.match);
        const overlap = [...summaryWords].filter(word => sourceWords.has(word)).length;
        const score = summaryWords.size ? overlap / summaryWords.size : 0;
        const candidate = { source, score, overlap, location };
        if(!best || candidate.score > best.score || (candidate.score === best.score && candidate.location && !best.location)) {
            best = candidate;
        }
    }

    const hasEvidence = best && best.score >= 0.35 && best.overlap >= 2;
    return {
        id: `highlight-${index}`,
        text: sentence,
        confidence: hasEvidence ? Math.max(52, Math.min(96, Math.round(52 + best.score * 44))) : 0,
        citations: hasEvidence ? [{
            filename: best.source.filename,
            text: best.source.text,
            position: best.location.position,
            end: best.location.position + best.location.match.length,
            match: best.location.match,
        }] : [],
        model: activeProject.summaryFile.model,
    };
}

/** 
 * links a summary claim to its source. 
 */
function buildCitationHighlight(sentence, index, citationNumbers, references) {
    const fallback = buildHighlight(sentence, index);
    const citations = [];
    let confidence = 0;

    citationNumbers.forEach(citation => {
        const number = citation.number;
        const reference = references.get(number) || "";
        const sourceTexts = activeProject.summaryFile.sourceTexts || [];
        const numberedSource = sourceTexts.find(source => String(source.id) === number);
        const namedSource = numberedSource || sourceTexts.find(source => (
            reference.toLowerCase().includes(source.filename.toLowerCase())
        ));

        if(namedSource) {
            const location = findSourcePassage(namedSource.text, citation.quote, sentence);
            if(!location) return;
            const phraseWords = keywords(sentence);
            const sourceWords = keywords(location.match);
            const overlap = [...phraseWords].filter(word => sourceWords.has(word)).length;
            const score = phraseWords.size ? overlap / phraseWords.size : 0;
            citations.push({
                filename: namedSource.filename,
                text: namedSource.text,
                position: location.position,
                end: location.position + location.match.length,
                match: location.match,
            });
            confidence = Math.max(confidence, Math.max(52, Math.min(96, Math.round(52 + score * 44))));
            return;
        }

        if(!reference) return;

        const referenceWords = keywords(citation.quote || reference);
        let best = null;
        for(const source of sourceTexts) {
            const sourceWords = new Set([
                ...keywords(source.text),
                ...keywords(source.filename),
            ]);
            const matches = [...referenceWords].filter(word => sourceWords.has(word));
            const score = referenceWords.size ? matches.length / referenceWords.size : 0;
            const location = findSourcePassage(source.text, citation.quote, sentence);
            if(!location) continue;
            const candidate = { source, score, location };
            if(!best || candidate.score > best.score) best = candidate;
        }

        if(best && best.score >= 0.25 && best.location) {
            citations.push({
                filename: best.source.filename,
                text: best.source.text,
                position: best.location.position,
                end: best.location.position + best.location.match.length,
                match: best.location.match,
            });
            confidence = Math.max(confidence, Math.max(52, Math.min(96, Math.round(52 + best.score * 44))));
        }
    });

    return {
        ...fallback,
        confidence: citations.length ? confidence : citationNumbers.length ? 0 : fallback.confidence,
        citations: citations.length ? citations : citationNumbers.length ? [] : fallback.citations,
    };
}

/** 
 * turns numbered citations into clickable highlights
 */
function highlightInlineCitations(container, references) {
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
            return node.parentElement?.closest("code, pre, a")
                ? NodeFilter.FILTER_REJECT
                : NodeFilter.FILTER_ACCEPT;
        },
    });
    const textNodes = [];
    while(walker.nextNode()) textNodes.push(walker.currentNode);

    textNodes.forEach(node => {
        const text = node.textContent;
        const citationTokens = [...text.matchAll(
            /\[(\d+)(?:\s*:\s*(?:"((?:\\.|[^"\\])*)"|“([^”]*)”|‘([^’]*)’|([^\]]*)))?\]/g,
        )];
        const matches = [];
        citationTokens.forEach(token => {
            const previous = matches.at(-1);
            if(previous && !text.slice(previous.end, token.index).trim()) {
                previous.end = token.index + token[0].length;
                previous.citations.push(token);
            } else {
                matches.push({
                    index: token.index,
                    end: token.index + token[0].length,
                    citations: [token],
                });
            }
        });

        for(let matchIndex = matches.length - 1; matchIndex >= 0; matchIndex -= 1) {
            const match = matches[matchIndex];
            const citationNumbers = match.citations.map(citation => ({
                number: citation[1],
                quote: (citation[2] ?? citation[3] ?? citation[4] ?? citation[5] ?? "")
                    .replace(/\\"/g, '"')
                    .trim(),
            }));
            const citationStart = match.index;
            const prefix = text.slice(0, citationStart);
            const phraseEnd = prefix.trimEnd().length;
            let boundarySearchEnd = phraseEnd;
            let hasTerminalPunctuation = false;
            while(boundarySearchEnd > 0) {
                const character = prefix[boundarySearchEnd - 1];
                if(/[.!?]/.test(character)) {
                    hasTerminalPunctuation = true;
                    boundarySearchEnd -= 1;
                    continue;
                }
                if(/["'’”»)\]}]/.test(character)) {
                    boundarySearchEnd -= 1;
                    continue;
                }
                break;
            }
            const boundaryText = hasTerminalPunctuation
                ? prefix.slice(0, boundarySearchEnd)
                : prefix;
            const boundary = lastSentenceBoundary(boundaryText) + 1;
            const phraseStart = boundary + (boundaryText.slice(boundary).match(/^\s*/)?.[0].length || 0);

            if(phraseStart >= phraseEnd) {
                let previousSibling = node.previousSibling;
                while(previousSibling?.nodeType === Node.TEXT_NODE && !previousSibling.textContent.trim()) {
                    previousSibling = previousSibling.previousSibling;
                }
                if(previousSibling?.nodeType === Node.ELEMENT_NODE && previousSibling.matches(".summary-highlight")) {
                    const existing = activeProject.summaryFile.highlights.find(
                        item => item.id === previousSibling.dataset.highlightId,
                    );
                    if(existing) {
                        const updated = buildCitationHighlight(
                            existing.text,
                            activeProject.summaryFile.highlights.indexOf(existing),
                            citationNumbers,
                            references,
                        );
                        if(updated.citations.length) {
                            existing.citations = updated.citations;
                            existing.confidence = updated.confidence;
                        }
                        previousSibling.title = existing.citations.length
                            ? `${existing.citations.length} supporting source citation(s)`
                            : "No supporting source match found";
                    }
                }
                node.deleteData(citationStart, match.end - citationStart);
                continue;
            }

            const phrase = prefix.slice(phraseStart, phraseEnd).trimEnd();
            if(!phrase) {
                node.deleteData(citationStart, match.end - citationStart);
                continue;
            }

            const highlight = buildCitationHighlight(
                phrase,
                activeProject.summaryFile.highlights.length,
                citationNumbers,
                references,
            );
            activeProject.summaryFile.highlights.push(highlight);

            const mark = document.createElement("mark");
            mark.className = "summary-highlight";
            mark.dataset.highlightId = highlight.id;
            mark.title = highlight.citations.length
                ? `${highlight.citations.length} supporting source citation(s)`
                : "No supporting source match found";

            const range = document.createRange();
            range.setStart(node, phraseStart);
            range.setEnd(node, phraseEnd);
            range.surroundContents(mark);

            const after = mark.nextSibling;
            if(after?.nodeType === Node.TEXT_NODE) {
                const markerOffset = after.textContent.indexOf(text.slice(citationStart, match.end));
                if(markerOffset >= 0) after.deleteData(markerOffset, match.end - citationStart);
                if(!after.textContent) after.remove();
            }
        }
    });
}

/** 
 * finds a few more well supported sentences.
 * @param {HTMLElement} container the container element.
 */
function highlightSupportedStatements(container) {
    const blocks = container.querySelectorAll("p, li, blockquote, td");
    let automaticHighlights = 0;
    blocks.forEach(block => {
        if(automaticHighlights >= 5) return;
        if(block.querySelector(".summary-highlight") || block.childNodes.length !== 1) return;
        const node = block.firstChild;
        if(node.nodeType !== Node.TEXT_NODE) return;

        const sentences = splitSentences(node.textContent);
        for(let index = sentences.length - 1; index >= 0; index -= 1) {
            const sentence = sentences[index];
            const leading = sentence.text.length - sentence.text.trimStart().length;
            const text = sentence.text.trim();
            if(text.length < 35) continue;

            const start = sentence.index + leading;
            const highlight = buildHighlight(text, activeProject.summaryFile.highlights.length);
            if(!highlight.citations.length) continue;
            activeProject.summaryFile.highlights.push(highlight);

            const mark = document.createElement("mark");
            mark.className = "summary-highlight";
            mark.dataset.highlightId = highlight.id;
            mark.title = `${highlight.citations.length} supporting source citation(s)`;
            const range = document.createRange();
            range.setStart(node, start);
            range.setEnd(node, start + text.length);
            range.surroundContents(mark);
            automaticHighlights += 1;
            if(automaticHighlights >= 5) break;
        }
    });
}

/** marks the useful parts of a summary. */
function prepareSummaryHighlights() {
    const container = document.querySelector(".summary-markdown");
    if(!container || !activeProject?.summaryFile) return;

    activeProject.summaryFile.highlights = [];
    const { references } = extractCitationReferences(activeProject.summaryFile.summary);

    container.querySelectorAll(
        "p strong, p b, li strong, li b, blockquote strong, blockquote b, td strong, td b",
    ).forEach((emphasis, index) => {
        const highlight = buildHighlight(emphasis.textContent, index);
        activeProject.summaryFile.highlights.push(highlight);
        const mark = document.createElement("mark");
        mark.className = "summary-highlight";
        mark.dataset.highlightId = highlight.id;
        mark.title = highlight.citations.length
            ? `${highlight.citations.length} supporting source citation(s)`
            : "Model-marked critical section · no supporting source match found";
        emphasis.replaceWith(mark);
        mark.append(emphasis);
    });

    highlightInlineCitations(container, references);
    // highlight supported statements the model left unbolded
    highlightSupportedStatements(container);
    container.querySelectorAll(".summary-highlight").forEach(mark => {
        mark.setAttribute("role", "button");
        mark.tabIndex = 0;
        mark.addEventListener("click", () => showHighlightDetails(mark.dataset.highlightId));
        mark.addEventListener("keydown", event => {
            if(event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                showHighlightDetails(mark.dataset.highlightId);
            }
        });
    });
}

function showHighlightDetails(highlightId) {
    const highlight = activeProject?.summaryFile?.highlights?.find(item => item.id === highlightId);
    if(!highlight) return;

    document.querySelectorAll(".summary-highlight").forEach(mark => mark.classList.toggle("active", mark.dataset.highlightId === highlightId));
    const tabReview = get("#review-tab");
    tabReview.innerHTML = `
        <div class="highlight-details">
            <div class="highlight-detail-heading">
                <p class="eyebrow">Selected summary highlight</p>
                <span class="highlight-confidence">${highlight.confidence ? `${highlight.confidence}%` : "—"}<small>${highlight.confidence ? "Text match" : "No match"}</small></span>
            </div>
            <blockquote>${escapeHtml(highlight.text)}</blockquote>
            <div class="highlight-meta">
                <div><span>Model</span><strong>${escapeHtml(highlight.model)}</strong></div>
                <div><span>Evidence</span><strong>${highlight.citations.length} cited source${highlight.citations.length === 1 ? "" : "s"}</strong></div>
            </div>
            <div class="highlight-citations">
                <h4>Cited sources</h4>
                ${highlight.citations.map((citation, index) => `
                    <button type="button" class="highlight-citation" data-citation-index="${index}">
                        <i class="fa-regular fa-file-lines"></i>
                        <span><strong>${escapeHtml(citation.filename)}</strong><small>Source match · range ${citation.position + 1} to ${citation.end ?? citation.position + citation.match.length}</small></span>
                        <i class="fa-solid fa-arrow-right"></i>
                    </button>
                `).join("") || '<p class="no-citations">No source match was found.</p>'}
            </div>
        </div>
    `;

    tabs.forEach(item => item.classList.toggle("active", item.dataset.tab === "review"));
    tab_content.forEach(content => content.classList.toggle("hidden", content.id !== "review-tab"));
    tabReview.querySelectorAll(".highlight-citation").forEach(button => {
        button.addEventListener("click", () => {
            const citation = highlight.citations[Number(button.dataset.citationIndex)];
            showSourceCitation(citation);
        });
    });
}

function showSourceCitation(citation) {
    if(previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = null;
    setBreadcrumbs(activeProject.name, citation.filename);

    const before = citation.text.slice(Math.max(0, citation.position - 400), citation.position);
    const matchEnd = citation.end ?? citation.position + citation.match.length;
    const matched = citation.text.slice(citation.position, matchEnd);
    const after = citation.text.slice(matchEnd, matchEnd + 400);
    documentViewer.innerHTML = `
        <article class="text-preview source-preview">
            <div class="preview-heading">
                <div><p class="eyebrow">Cited source</p><h2>${escapeHtml(citation.filename)}</h2></div>
                <span>Source range ${citation.position + 1} to ${matchEnd}</span>
            </div>
            <pre id="cited-source-content">${escapeHtml(before)}<mark id="cited-source-match">${escapeHtml(matched || citation.match)}</mark>${escapeHtml(after)}</pre>
        </article>
    `;

    requestAnimationFrame(() => {
        document.getElementById("cited-source-match")?.scrollIntoView({ behavior: "smooth", block: "center" });
    });
}

function renderMarkdown(markdown) {
    if(window.marked && window.DOMPurify) {
        return window.DOMPurify.sanitize(window.marked.parse(markdown || ""));
    }

    return escapeHtml(markdown || "").replace(/\n/g, "<br>");
}

async function submitSummaryPrompt(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const input = form.elements.prompt;
    const prompt = input.value.trim();
    if(!prompt || !activeProject?.summaryFile) return;
    if(!isSelectedModelReady()) {
        updateModelAvailability();
        return;
    }

    const project = activeProject;
    const summaryFile = project.summaryFile;
    const previousVersion = project.versions?.find(version => version.id === project.activeVersionId);
    const submitButton = form.querySelector("button[type='submit']");
    submitButton.disabled = true;
    submitButton.classList.remove("is-success");
    submitButton.classList.add("is-loading");
    submitButton.innerHTML = '<i class="fa-solid fa-arrow-up"></i><span>Sending...</span>';
    showLoadingOverlay("Refining your summary...");

    const formData = new FormData();
    formData.append("prompt", prompt);
    formData.append("summary", summaryFile.summary);
    formData.append("project_name", project.name);
    formData.append(
        "source_catalog",
        (summaryFile.sourceTexts || [])
            .map((source, index) => `## Source [${source.id || index + 1}]: ${source.filename}\n${source.text}`)
            .join("\n"),
    );
    formData.append("user_context", getSavedContext());
    formData.append("model", selectedModelId);

    try {
        const response = await fetch("/api/reviews/followup", { method: "POST", body: formData });
        const data = await response.json();
        if(!response.ok) throw new Error(data.detail || "Follow-up request failed");

        if(previousVersion?.status === "pending") previousVersion.status = "accepted";
        const version = addVersion(
            project,
            data.response.trim(),
            data.model,
            summaryFile.confidence,
            prompt,
        );
        activateVersion(project, version);
        renderHistory(project);
        if(project === activeProject) {
            renderReviewResults(project);
            updateRunButton();
        }
        hideLoadingOverlay();
        submitButton.classList.remove("is-loading");
        submitButton.classList.add("is-success");
        submitButton.innerHTML = '<i class="fa-solid fa-check"></i><span>Sent</span>';
        await new Promise(resolve => setTimeout(resolve, 550));
        if(project === activeProject) showSummary();
    } catch(error) {
        hideLoadingOverlay();
        if(project === activeProject) reviewStatus.innerHTML = "<i></i> Prompt failed";
        const errorElement = document.createElement("p");
        errorElement.className = "prompt-error";
        errorElement.textContent = error.message;
        form.appendChild(errorElement);
        submitButton.disabled = false;
        submitButton.classList.remove("is-loading", "is-success");
        submitButton.innerHTML = '<i class="fa-solid fa-arrow-up"></i><span>Send</span>';
    }
}

function applySelection(files, sourceType) {
    const selected = Array.from(files);
    if(!selected.length) return;

    const supported = selected.filter(file => isSupported(file) && file.size <= maxFileSize);
    if(!supported.length) {
        reviewStatus.innerHTML = "<i></i> Unsupported files";
        return;
    }
    const initialPromptInput = get("#initial-prompt");
    if(initialPromptInput && activeProject) {
        activeProject.initialPrompt = initialPromptInput.value.trim();
    }

    if(sourceType === "folder" || sourceType === "new-project-folder") {
        const relativePath = supported[0].webkitRelativePath || "";
        const folderName = relativePath.split("/")[0] || "Selected folder";
        createProject({ name: folderName, type: "folder", files: supported, initialPrompt: "" });
    } else if(sourceType === "new-project" || !activeProject || activeProject.type !== "file" || hasAcceptedVersion(activeProject)) {
        createProject({
            name: `Project${projectNumber + 1}`,
            type: "file",
            files: supported,
            initialPrompt: "",
        });
    } else {
        const existing = new Set(activeProject.files.map(file => `${file.name}:${file.size}:${file.lastModified}`));
        supported.forEach(file => {
            const key = `${file.name}:${file.size}:${file.lastModified}`;
            if(!existing.has(key)) activeProject.files.push(file);
        });
    }

    renderFileList(activeProject);
    renderProjectOverview(activeProject);
    setReviewOverview(activeProject);
    renderHistory(activeProject);
    updateRunButton();
    reviewStatus.innerHTML = "<i></i> Ready for review";
    setBreadcrumbs(activeProject.name);
    moreButton.disabled = true;

    if(selected.length !== supported.length) {
        const rejected = selected.length - supported.length;
        reviewStatus.innerHTML = `<i></i> ${rejected} file${rejected === 1 ? "" : "s"} skipped`;
    }
}

documentUpload.addEventListener("change",(event) => {
    applySelection(event.target.files, "file");
    event.target.value = "";
});

folderUpload.addEventListener("change",(event) => {
    applySelection(event.target.files, "folder");
    event.target.value = "";
});

newProjectUpload.addEventListener("change",(event) => {
    applySelection(event.target.files, "new-project");
    event.target.value = "";
});

newProjectFolderUpload.addEventListener("change",(event) => {
    applySelection(event.target.files, "new-project-folder");
    event.target.value = "";
});

addFilesButton?.addEventListener("click",() => {
    documentUpload.value = "";
    documentUpload.click();
});

addFolderButton?.addEventListener("click",() => {
    folderUpload.value = "";
    folderUpload.click();
});

newProjectButton?.addEventListener("click",() => {
    newProjectDialog.showModal();
});

get("#new-project-close").addEventListener("click", () => newProjectDialog.close());
get("#choose-project-files").addEventListener("click", () => {
    newProjectDialog.close();
    newProjectUpload.value = "";
    newProjectUpload.click();
});
get("#choose-project-folder").addEventListener("click", () => {
    newProjectDialog.close();
    newProjectFolderUpload.value = "";
    newProjectFolderUpload.click();
});

async function readDroppedEntry(entry, path = "") {
    if(entry.isFile) {
        return new Promise(resolve => {
            entry.file(file => {
                if(!path) Object.defineProperty(file, "webkitRelativePath", { value: file.name });
                resolve([file]);
            });
        });
    }

    if(entry.isDirectory) {
        const reader = entry.createReader();
        const entries = await new Promise(resolve => {
            const collected = [];
            const readBatch =() => reader.readEntries(async batch => {
                if(!batch.length) {
                    resolve(collected);
                    return;
                }
                collected.push(...batch);
                readBatch();
            });
            readBatch();
        });

        const nestedFiles = await Promise.all(entries.map(child => readDroppedEntry(child, `${path}${entry.name}/`)));
        return nestedFiles.flat();
    }

    return [];
}

function getDroppedFolders(items) {
    return Array.from(items)
        .map(item => item.webkitGetAsEntry?.())
        .filter(Boolean);
}

const uploadDropzone = get("#upload-dropzone");
if(uploadDropzone) {
    ["dragenter", "dragover"].forEach(eventName => {
        uploadDropzone.addEventListener(eventName, event => {
            event.preventDefault();
            event.stopPropagation();
            uploadDropzone.classList.add("drag-active");
        });
    });

    ["dragleave", "drop"].forEach(eventName => {
        uploadDropzone.addEventListener(eventName, event => {
            event.preventDefault();
            event.stopPropagation();
            uploadDropzone.classList.remove("drag-active");
        });
    });

    uploadDropzone.addEventListener("drop", async event => {
        const entries = getDroppedFolders(event.dataTransfer.items);
        if(entries.length) {
            const nestedFiles = await Promise.all(entries.map(entry => readDroppedEntry(entry)));
            const folderEntries = entries.filter(entry => entry.isDirectory);
            const files = nestedFiles.flat();
            folderEntries.forEach(folderEntry => {
                files.forEach(file => {
                    if(!file.webkitRelativePath) {
                        Object.defineProperty(file, "webkitRelativePath", {
                            value: `${folderEntry.name}/${file.name}`,
                        });
                    }
                });
            });
            applySelection(files, folderEntries.length ? "folder" : "file");
        } else {
            applySelection(event.dataTransfer.files, "file");
        }
    });
}

documentViewer.addEventListener("dragenter", event => {
    event.preventDefault();
    documentViewer.classList.add("drag-active");
});

documentViewer.addEventListener("dragover", event => {
    event.preventDefault();
});

documentViewer.addEventListener("dragleave", event => {
    if(!documentViewer.contains(event.relatedTarget)) {
        documentViewer.classList.remove("drag-active");
    }
});

documentViewer.addEventListener("drop", event => {
    event.preventDefault();
    documentViewer.classList.remove("drag-active");
    if(!event.dataTransfer?.files?.length) return;
    applySelection(event.dataTransfer.files, "file");
});

runButton.addEventListener("click", async () => {
    const project = activeProject;
    if(!project || project.isReviewing || hasAcceptedVersion(project) || !isSelectedModelReady()) {
        updateModelAvailability();
        return;
    }

    project.initialPrompt = get("#initial-prompt")?.value.trim() || project.initialPrompt || "";
    project.isReviewing = true;
    updateRunButton();
    if(project === activeProject) reviewStatus.innerHTML = "<i></i> Reviewing";
    showLoadingOverlay("Reviewing your documents...");

    const formData = new FormData();
    formData.append("project_name", project.name);
    formData.append("initial_prompt", project.initialPrompt || "");
    formData.append("user_context", getSavedContext());
    formData.append("model", selectedModelId);
    project.files.forEach(file => formData.append("files", file, file.name));

    try {
        const response = await fetch("/api/reviews", { method: "POST", body: formData });
        const data = await response.json();
        if(!response.ok) throw new Error(data.detail || "Review generation failed");

        project.summaryFile = {
            name: data.filename,
            summary: data.summary,
            model: data.model,
            confidence: Number(data.confidence),
            sourceTexts: (data.source_texts || []).map((source, index) => ({
                id: String(source.id || index + 1),
                filename: source.filename,
                text: source.text,
            })),
        };
        const version = addVersion(
            project,
            data.summary,
            data.model,
            Number(data.confidence),
            project.initialPrompt || "",
        );
        activateVersion(project, version);
        project.isReviewing = false;

        if(project === activeProject) {
            renderFileList(project);
            showSummary();
            renderReviewResults(project);
            reviewStatus.innerHTML = "<i></i> Review complete";
        }
    } catch(error) {
        project.isReviewing = false;
        if(project === activeProject) {
            reviewStatus.innerHTML = "<i></i> Review failed";
            reviewTab.innerHTML = `
                <div class="insights-empty">
                    <i class="fa-solid fa-triangle-exclamation"></i>
                    <strong>Could not generate the review</strong>
                    <p>${escapeHtml(error.message)}</p>
                </div>
            `;
        }
    } finally {
        hideLoadingOverlay();
        updateRunButton();
    }
});

moreButton.addEventListener("click", toggleExportMenu);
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

modelPicker.addEventListener("click", () => {
    modelMenu.hidden = !modelMenu.hidden;
    modelPicker.setAttribute("aria-expanded", String(!modelMenu.hidden));
});

function updateModelAvailability() {
    modelMenu.querySelectorAll(".model-option").forEach(option => {
        const installed = installedModels?.includes(option.dataset.model) || false;
        const note = option.querySelector("small");
        option.disabled = !installed;
        option.setAttribute("aria-disabled", String(!installed));
        note.textContent = !modelStatusLoaded
            ? "Checking local model..."
            : installed
                ? "Installed · local"
                : ollamaAvailable
                    ? `Not installed · ollama pull ${option.dataset.model}`
                    : "Ollama is unavailable";
    });

    if(!modelStatusLoaded) {
        modelWarning.hidden = true;
    } else if(!ollamaAvailable) {
        modelWarning.textContent = "Ollama is unavailable. Start Ollama and run 'ollama pull llama3.2' to initialize Ollama 3.2.";
        modelWarning.hidden = false;
    } else if(!isSelectedModelReady()) {
        modelWarning.textContent = `Ollama model '${selectedModelId}' is not initialized. Run 'ollama pull ${selectedModelId}' before reviewing.`;
        modelWarning.hidden = false;
    } else {
        modelWarning.textContent = "";
        modelWarning.hidden = true;
    }

    const followupButton = get("#summary-prompt")?.querySelector("button[type='submit']");
    if(followupButton && !followupButton.classList.contains("is-loading")) {
        followupButton.disabled = !isSelectedModelReady();
    }
    updateRunButton();
}

async function checkInstalledModels() {
    try {
        const response = await fetch("/api/models");
        const data = await response.json();
        if(!response.ok) throw new Error(data.detail || "Could not check Ollama models");
        if(!Array.isArray(data.models)) throw new Error("Ollama returned an invalid model list");
        installedModels = data.models;
        ollamaAvailable = true;
    } catch(error) {
        installedModels = [];
        ollamaAvailable = false;
    }
    modelStatusLoaded = true;
    updateModelAvailability();
}

modelMenu.querySelectorAll(".model-option").forEach(option => {
    option.addEventListener("click", () => {
        if(!installedModels?.includes(option.dataset.model)) return;
        selectedModelId = option.dataset.model;
        selectedModel.textContent = option.dataset.modelLabel;
        modelMenu.querySelectorAll(".model-option").forEach(item => {
            const selected = item === option;
            item.classList.toggle("selected", selected);
            item.setAttribute("aria-checked", String(selected));
        });
        modelMenu.hidden = true;
        modelPicker.setAttribute("aria-expanded", "false");
        updateModelAvailability();
    });
});

checkInstalledModels();

document.addEventListener("click", event => {
    if(!exportMenu.hidden && !exportMenu.contains(event.target) && event.target !== moreButton) {
        exportMenu.hidden = true;
    }
    if(!modelMenu.hidden && !modelMenu.contains(event.target) && !modelPicker.contains(event.target)) {
        modelMenu.hidden = true;
        modelPicker.setAttribute("aria-expanded", "false");
    }
});

document.addEventListener("keydown", event => {
    if(event.key === "Escape" && !modelMenu.hidden) {
        modelMenu.hidden = true;
        modelPicker.setAttribute("aria-expanded", "false");
        modelPicker.focus();
    }
});

/**
 * add click event for each tab to show the matching content and hide the others
 */
tabs.forEach(tab => {
    tab.addEventListener("click",() => {
        // remove any active class from the tabs and hide the content
        tabs.forEach(item => {
            item.classList.remove("active")
        });

        tab_content.forEach(content => {
            content.classList.add("hidden");
        });

        // add this tab as active
        tab.classList.add("active");
        get(`#${tab.dataset.tab}-tab`).classList.remove("hidden");
    });
});