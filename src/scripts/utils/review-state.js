let nextProjectId = 1;

function normalizeName(name) {
    return name.trim().normalize("NFC");
}

function hasProjectName(projects, name) {
    const key = name.toLowerCase();
    return projects.some(project => project.name.toLowerCase() === key);
}

export function validateProjectName(name, projects = []) {
    const normalized = normalizeName(name);
    if (!normalized) throw new RangeError("Enter a project name.");
    if (hasProjectName(projects, normalized)) throw new RangeError("A project with this name already exists.");
    return normalized;
}

export function uniqueProjectName(name, projects) {
    const base = normalizeName(name) || "Project";
    let available = base;
    for (let suffix = 2; hasProjectName(projects, available); suffix += 1) {
        available = `${base} (${suffix})`;
    }
    return available;
}

export function createProject(name, type = "file") {
    const normalized = validateProjectName(name);
    const id = String(nextProjectId);
    nextProjectId += 1;
    return {
        id,
        name: normalized,
        type,
        files: [],
        corpusRevision: 0,
        initialPrompt: "",
        versions: [],
        acceptedVersionId: null,
        pendingVersionId: null,
    };
}

export function removeProject(projects, project) {
    const index = projects.indexOf(project);
    if (index === -1) return false;
    projects.splice(index, 1);
    return true;
}

function entryKey({ file, path }) {
    return JSON.stringify([path, file.size, file.lastModified]);
}

export function appendFiles(project, entries, { maxFiles = Infinity, maxUploadSize = Infinity } = {}) {
    const known = new Set(project.files.map(entryKey));
    const additions = [];
    for (const entry of entries) {
        const key = entryKey(entry);
        if (known.has(key)) continue;
        known.add(key);
        additions.push(entry);
    }

    if (!additions.length) return false;
    const files = [...project.files, ...additions];
    if (files.length > maxFiles) throw new RangeError(`The project supports at most ${maxFiles} files.`);
    const totalSize = files.reduce((total, { file }) => total + file.size, 0);
    if (totalSize > maxUploadSize) {
        throw new RangeError(`The combined files exceed the ${maxUploadSize / (1024 * 1024)} MB upload limit.`);
    }

    updateProjectFiles(project, files);
    return true;
}

export function removeFile(project, index) {
    if (!Number.isInteger(index) || index < 0 || index >= project.files.length) return false;
    updateProjectFiles(project, project.files.filter((_, fileIndex) => index !== fileIndex));
    return true;
}

function updateProjectFiles(project, files) {
    project.files = files;
    const pending = pendingVersion(project);
    if (pending) pending.status = "superseded";
    project.corpusRevision += 1;
    project.pendingVersionId = null;
    project.acceptedVersionId = null;
}

function versionForCorpus(project, id) {
    return project?.versions.find(version => version.id === id
        && version.corpusRevision === project.corpusRevision);
}

export function pendingVersion(project) {
    return versionForCorpus(project, project?.pendingVersionId);
}

export function acceptedVersion(project) {
    return versionForCorpus(project, project?.acceptedVersionId);
}

export function currentVersion(project) {
    return pendingVersion(project) || acceptedVersion(project);
}

export function recordVersion(project, result) {
    const previous = currentVersion(project);
    const pending = pendingVersion(project);
    if (pending) pending.status = "superseded";
    const number = project.versions.length + 1;
    const version = {
        ...result,
        id: String(number),
        number,
        corpusRevision: project.corpusRevision,
        status: "pending",
        previousVersionId: previous?.id || null,
        createdAt: new Date(),
        sourceTexts: Object.freeze((result.sourceTexts || []).map(source => Object.freeze({ ...source }))),
        sourceCoverage: Object.freeze((result.sourceCoverage || []).map(source => Object.freeze({ ...source }))),
    };
    project.versions.push(version);
    project.pendingVersionId = version.id;
    return version;
}

export function decideVersion(project, version, status) {
    if (!version || pendingVersion(project) !== version || !["accepted", "rejected"].includes(status)) return false;
    version.status = status;
    project.pendingVersionId = null;
    if (status === "accepted") project.acceptedVersionId = version.id;
    return true;
}
