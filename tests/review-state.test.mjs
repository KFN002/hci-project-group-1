import assert from "node:assert/strict";
import { test } from "node:test";
import {
    acceptedVersion, appendFiles, createProject, currentVersion, decideVersion, recordVersion,
    removeFile, removeProject, uniqueProjectName, validateProjectName,
} from "../src/scripts/utils/review-state.js";

function document(path) {
    return { file: { size: 10, lastModified: 1 }, path };
}

test("a named project starts empty and normalizes its display name", () => {
    const project = createProject("  Cafe\u0301 review  ");
    const projects = [project];

    assert.equal(project.name, "Café review");
    assert.deepEqual(project.files, []);
    assert.equal(currentVersion(project), undefined);
    assert.throws(() => validateProjectName("   ", projects), /Enter a project name/);
    assert.throws(() => validateProjectName("CAFE\u0301 REVIEW", projects), /already exists/);
    assert.equal(uniqueProjectName("  CAFÉ REVIEW  ", projects), "CAFÉ REVIEW (2)");
});

test("removing a project preserves other projects and never reuses a removed ID", () => {
    const first = createProject("First");
    const removed = createProject("Second");
    const last = createProject("Third");
    const projects = [first, removed, last];

    assert.equal(removeProject(projects, { ...removed }), false);
    assert.equal(removeProject(projects, removed), true);
    assert.deepEqual(projects, [first, last]);
    assert.equal(removeProject(projects, removed), false);
    assert.equal(validateProjectName("Second", projects), "Second");
    const replacement = createProject("Second");
    assert.equal(new Set([first.id, removed.id, last.id, replacement.id]).size, 4);
});

test("rejecting a first draft leaves no active review or export", () => {
    const project = createProject("Project A", "files");
    const draft = recordVersion(project, { summary: "First draft" });

    assert.equal(decideVersion(project, draft, "rejected"), true);
    assert.equal(currentVersion(project), undefined);
    assert.equal(acceptedVersion(project), undefined);
});

test("a draft leaves the accepted export selected until its own acceptance", () => {
    const project = createProject("Project A", "files");
    const accepted = recordVersion(project, { summary: "Accepted summary" });
    assert.equal(decideVersion(project, accepted, "accepted"), true);

    const next = recordVersion(project, { summary: "New draft" });
    assert.equal(currentVersion(project), next);
    assert.equal(acceptedVersion(project), accepted);
    assert.equal(decideVersion(project, next, "rejected"), true);
    assert.equal(currentVersion(project), accepted);
});

test("changing the corpus invalidates active results and preserves their source snapshots", () => {
    const project = createProject("Project A", "folder");
    const files = [document("a/notes.txt"), document("b/notes.txt")];
    assert.equal(appendFiles(project, [...files, files[0]]), true);
    assert.equal(project.files.length, 2);

    const source = { id: "1", text: "Original source" };
    const accepted = recordVersion(project, { sourceTexts: [source] });
    assert.equal(decideVersion(project, accepted, "accepted"), true);

    assert.equal(appendFiles(project, files), false);
    assert.equal(acceptedVersion(project), accepted);
    assert.equal(appendFiles(project, [document("c/notes.txt")]), true);
    source.text = "Changed source";
    assert.equal(acceptedVersion(project), undefined);
    assert.equal(currentVersion(project), undefined);
    assert.equal(project.versions[0].sourceTexts[0].text, "Original source");
    assert.equal(decideVersion(project, accepted, "accepted"), false);
});

test("removing a file invalidates its corpus without changing historical evidence", () => {
    const project = createProject("Project A", "folder");
    const files = [document("a/notes.txt"), document("b/notes.txt")];
    appendFiles(project, files);
    const accepted = recordVersion(project, { sourceTexts: [{ id: "1", text: "Archived source" }] });
    decideVersion(project, accepted, "accepted");
    const pending = recordVersion(project, { sourceTexts: [{ id: "2", text: "Pending source" }] });
    const revision = project.corpusRevision;

    assert.equal(removeFile(project, -1), false);
    assert.equal(removeFile(project, 2), false);
    assert.equal(removeFile(project, 0.5), false);
    assert.equal(project.corpusRevision, revision);
    assert.equal(currentVersion(project), pending);

    assert.equal(removeFile(project, 0), true);
    assert.deepEqual(project.files, [files[1]]);
    assert.equal(project.corpusRevision, revision + 1);
    assert.equal(acceptedVersion(project), undefined);
    assert.equal(currentVersion(project), undefined);
    assert.deepEqual(project.versions, [accepted, pending]);
    assert.equal(accepted.status, "accepted");
    assert.equal(pending.status, "superseded");
    assert.equal(accepted.sourceTexts[0].text, "Archived source");
    assert.equal(pending.sourceTexts[0].text, "Pending source");
    assert.equal(decideVersion(project, pending, "accepted"), false);

    assert.equal(removeFile(project, 0), true);
    assert.deepEqual(project.files, []);
});
