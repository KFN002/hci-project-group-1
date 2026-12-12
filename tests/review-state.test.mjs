import assert from "node:assert/strict";
import { test } from "node:test";
import {
    acceptedVersion, appendFiles, createProject, currentVersion, decideVersion, recordVersion,
} from "../src/scripts/utils/review-state.js";

function document(path) {
    return { file: { size: 10, lastModified: 1 }, path };
}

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
