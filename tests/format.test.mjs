import assert from "node:assert/strict";
import { test } from "node:test";

import { decodeTextBuffer, escapeHtml, extensionOf, fileIcon, formatBytes } from "../src/scripts/utils/format.js";

test("Excel and PowerPoint files get distinct icons regardless of extension case", () => {
    assert.equal(fileIcon({ name: "Budget.XLSX" }), "fa-file-excel");
    assert.equal(fileIcon({ name: "Kickoff.pptx" }), "fa-file-powerpoint");
});

test("extensionOf matches real suffixes and rejects dotless or hidden dotfile names", () => {
    assert.equal(extensionOf({ name: "xlsx" }), "");
    assert.equal(extensionOf({ name: ".pptx" }), "");
    assert.equal(extensionOf({ name: "report.PDF" }), "pdf");
    assert.equal(extensionOf({ name: "archive/2026.final.docx" }), "docx");
    assert.equal(extensionOf({ name: "txt" }), "");
    assert.equal(extensionOf({ name: "pdf" }), "");
    assert.equal(extensionOf({ name: "README" }), "");
    assert.equal(extensionOf({ name: ".txt" }), "");
    assert.equal(extensionOf({ name: "folder/.pdf" }), "");
    assert.equal(extensionOf({ name: "report." }), "");
});

test("fileIcon falls back to generic file icon when filename has no real extension", () => {
    assert.equal(fileIcon({ name: "notes" }), "fa-file");
    assert.equal(fileIcon({ name: "report.pdf" }), "fa-file-pdf");
    assert.equal(fileIcon({ name: "notes.txt" }), "fa-file-lines");
    assert.equal(fileIcon({ name: "memo.docx" }), "fa-file-word");
    assert.equal(fileIcon({ name: "pdf" }), "fa-file");
    assert.equal(fileIcon({ name: ".docx" }), "fa-file");
});

test("formatBytes and escapeHtml format sizes and escape unsafe characters", () => {
    assert.equal(formatBytes(0), "0 B");
    assert.equal(formatBytes(512), "512 B");
    assert.equal(formatBytes(1536), "1.5 KB");
    assert.equal(escapeHtml('<script>"alert(\'&x\')"</script>'), "&lt;script&gt;&quot;alert(&#039;&amp;x&#039;)&quot;&lt;/script&gt;");
});

test("decodeTextBuffer decodes UTF-8, UTF-8 BOM, UTF-16 LE, and UTF-16 BE cleanly", () => {
    assert.equal(decodeTextBuffer(new TextEncoder().encode("Plain UTF-8")), "Plain UTF-8");
    assert.equal(decodeTextBuffer(new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode("BOM UTF-8")])), "BOM UTF-8");
    const utf16le = new Uint8Array([0xff, 0xfe, 0x48, 0x00, 0x69, 0x00]);
    const utf16be = new Uint8Array([0xfe, 0xff, 0x00, 0x48, 0x00, 0x69]);
    assert.equal(decodeTextBuffer(utf16le), "Hi");
    assert.equal(decodeTextBuffer(utf16be), "Hi");
});
