export function createProject(name, type) {
    return {
        name,
        type,
        files: [],
        corpusRevision: 0,
        initialPrompt: "",
        versions: [],
        acceptedVersionId: null,
        pendingVersionId: null,
    };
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

    project.files = files;
    const pending = pendingVersion(project);
    if (pending) pending.status = "superseded";
    project.corpusRevision += 1;
    project.pendingVersionId = null;
    project.acceptedVersionId = null;
    return true;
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
