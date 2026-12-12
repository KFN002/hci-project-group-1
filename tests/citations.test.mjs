import assert from "node:assert/strict";
import { test } from "node:test";
import { findSourcePassage, findSuggestedPassage, splitSentences } from "../src/scripts/utils/citations.js";

test("a contradictory passage can be suggested but cannot verify the citation", () => {
    const source = "The committee rejected funding for the research project.";
    const quote = "The committee approved funding for the research project.";

    assert.equal(findSourcePassage(source, quote), null);
    assert.equal(findSuggestedPassage(source, quote).match, source);
});

test("a verified citation returns its original text and position", () => {
    const quote = "Revenue was 6.25 million.";
    const source = `Background. ${quote} Results followed.`;

    assert.deepEqual(findSourcePassage(source, quote), {
        position: source.indexOf(quote),
        match: quote,
    });
    assert.equal(findSourcePassage(source, "Revenue was 6.5 million."), null);
});

test("decimal punctuation does not split a source sentence", () => {
    assert.deepEqual(
        splitSentences("The rate was 4.25%. It increased.").map(sentence => sentence.text.trim()),
        ["The rate was 4.25%.", "It increased."],
    );
});
