import assert from "node:assert/strict";
import { test } from "node:test";
import {
    findSourcePassage, findSuggestedPassage, lastSentenceBoundary, splitSentences,
} from "../src/scripts/utils/citations.js";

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
    assert.equal(findSourcePassage(source, "revenue was 6.25 million."), null);
    assert.equal(findSourcePassage("Wheat stock increased.", "eat stock increased."), null);
});

test("verification preserves original whitespace in the matched source", () => {
    const source = "Report:\nRevenue was\n6.25 million.";
    assert.deepEqual(findSourcePassage(source, "Revenue was 6.25 million."), {
        position: source.indexOf("Revenue"),
        match: "Revenue was\n6.25 million.",
    });
});

test("decimal punctuation does not split a source sentence", () => {
    assert.deepEqual(
        splitSentences("The rate was 4.25%. It increased.").map(sentence => sentence.text.trim()),
        ["The rate was 4.25%.", "It increased."],
    );
});

test("sentence boundaries ignore punctuation inside quoted text", () => {
    const first = "The board quoted “Revenue rose 6.25%. Costs stayed flat” in the review.";
    const second = "The vote followed.";
    const text = `${first} ${second}`;

    assert.deepEqual(splitSentences(text), [
        { text: first, index: 0 },
        { text: ` ${second}`, index: first.length },
    ]);
    assert.equal(
        lastSentenceBoundary('Earlier conclusion. The board called the change "Significant. Still tentative"'),
        "Earlier conclusion".length,
    );
});

test("a possessive apostrophe leaves the next sentence boundary intact", () => {
    assert.deepEqual(
        splitSentences("The analysts' forecast was unchanged. They stayed cautious.").map(sentence => sentence.text.trim()),
        ["The analysts' forecast was unchanged.", "They stayed cautious."],
    );
});
