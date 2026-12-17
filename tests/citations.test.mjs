import assert from "node:assert/strict";
import { test } from "node:test";
import {
    citationContextHint, extractCitationReferences, findSourcePassage, findSuggestedPassage,
    lastSentenceBoundary, parseCitationMarkers, splitSentences,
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
    assert.deepEqual(
        findSourcePassage("Revenue was 6.25 million.Results followed.", "Revenue was 6.25 million."),
        { position: 0, match: "Revenue was 6.25 million." },
    );
    assert.deepEqual(
        findSourcePassage("Total($6.25M) reported.", "($6.25M)"),
        { position: 5, match: "($6.25M)" },
    );
});

test("verification cannot cut a number at a decimal or thousands separator", () => {
    const source = "Rate fell to 4.25%. Profit was 1,000.50.";
    for (const quote of ["Rate fell to 4", "Rate fell to 4.", "25%.", ".25%", "Profit was 1", "000.50"]) {
        assert.equal(findSourcePassage(source, quote), null, quote);
    }
    assert.equal(findSourcePassage(source, "1,000.50").match, "1,000.50");
    const later = source + " Rate fell to 4.";
    assert.equal(findSourcePassage(later, "Rate fell to 4.").position, source.length + 1);
});

test("the end of a model excerpt cannot create a new word or numeric boundary", () => {
    const source = "Total: 4.25 units.";
    assert.equal(findSourcePassage(source, "Total: 4", 8), null);
    assert.equal(findSourcePassage(source, "Total: 4.25", 8), null);
    assert.equal(findSourcePassage(source, "Total: 4.25", 11).match, "Total: 4.25");
    assert.equal(findSourcePassage(source, "units", 11), null);
    assert.equal(findSourcePassage(source, "Total", 0), null);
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

test("extractCitationReferences strips bulleted and bold-headed Sources lists without eating body bullets", () => {
    const bulleted = "# Summary\nRevenue grew.\r\n\r\n## Sources\r\n- [1] report_2026.pdf\r\n* [2]: notes.txt\r\n";
    const parsedBulleted = extractCitationReferences(bulleted);
    assert.equal(parsedBulleted.summary, "# Summary\nRevenue grew.");
    assert.deepEqual(Object.fromEntries(parsedBulleted.references), {
        1: "report_2026.pdf",
        2: "notes.txt",
    });

    const boldHeading = "Summary body.\n\n**Sources:**\n- [1] memo.docx";
    assert.equal(extractCitationReferences(boldHeading).summary, "Summary body.");

    const bodyBullet = "## Key Findings\n- [1] Revenue rose 12% in Q4.";
    const preserved = extractCitationReferences(bodyBullet);
    assert.equal(preserved.summary, bodyBullet);
    assert.equal(preserved.references.size, 0);
});

test("unheaded findings that begin with citations stay in the summary", () => {
    const body = "## Findings\n[1] Profit rose.\n[2] Costs fell.";
    assert.equal(extractCitationReferences(body).summary, body);
    const sources = [{ id: "1", filename: "reports/Q4 figures.xlsx" }];
    const parsed = extractCitationReferences(body + "\n\n[1] reports/Q4 figures.xlsx", sources);
    assert.equal(parsed.summary, body);
    assert.deepEqual(Object.fromEntries(parsed.references), { 1: "reports/Q4 figures.xlsx" });
});

test("parseCitationMarkers handles single quotes, nested brackets inside quotes, and bare markers", () => {
    const text = `First [1: 'Operating costs decreased by 4.2%.'] and [2: "See Table [A] for 2026."] plus bare [1].`;
    assert.deepEqual(parseCitationMarkers(text).map(({ number, quote }) => ({ number, quote })), [
        { number: "1", quote: "Operating costs decreased by 4.2%." },
        { number: "2", quote: "See Table [A] for 2026." },
        { number: "1", quote: "" },
    ]);
});

test("bare citations after punctuation refer to the preceding claim on the same line", () => {
    const block = "Profit rose. [1] [2] Costs fell. [3]\n[4] Tax stayed flat.";
    for (const marker of ["[1]", "[2]"]) {
        assert.equal(citationContextHint(block, block.indexOf(marker)), "Profit rose.");
    }
    assert.equal(citationContextHint(block, block.indexOf("[3]")), "Costs fell.");
    assert.equal(citationContextHint(block, block.indexOf("[4]")), "Tax stayed flat.");
    assert.equal(citationContextHint("Profit rose. [1]", 13), "Profit rose.");
});

test("citationContextHint isolates the enclosing sentence for bare citations", () => {
    const block = "Revenue reached 6.25 million in 2026 [1]. Operating costs decreased by 4.2% [2].";
    const firstHint = citationContextHint(block, block.indexOf("[1]"));
    const secondHint = citationContextHint(block, block.indexOf("[2]"));

    assert.equal(firstHint, "Revenue reached 6.25 million in 2026.");
    assert.equal(secondHint, "Operating costs decreased by 4.2%.");
    assert.equal(
        findSuggestedPassage("Intro. Revenue was 6.25 million in 2026. Operating costs decreased by 4.2%.", secondHint).match,
        "Operating costs decreased by 4.2%.",
    );
});
