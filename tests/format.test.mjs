import assert from "node:assert/strict";
import { test } from "node:test";

import { extensionOf, fileIcon } from "../src/scripts/utils/format.js";

test("Excel and PowerPoint files get distinct icons regardless of extension case", () => {
    assert.equal(fileIcon({ name: "Budget.XLSX" }), "fa-file-excel");
    assert.equal(fileIcon({ name: "Kickoff.pptx" }), "fa-file-powerpoint");
});

test("names without a filename suffix do not look like supported files", () => {
    assert.equal(extensionOf({ name: "xlsx" }), "");
    assert.equal(extensionOf({ name: ".pptx" }), "");
    assert.equal(fileIcon({ name: "notes" }), "fa-file");
});
