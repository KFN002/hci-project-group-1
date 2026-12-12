const stopWords = new Set([
    "about", "after", "also", "among", "been", "being", "both", "each", "from",
    "have", "into", "more", "most", "only", "other", "over", "same", "some",
    "such", "than", "that", "their", "them", "then", "there", "these", "they",
    "this", "those", "through", "under", "very", "were", "what", "when", "where",
    "which", "while", "with", "would",
]);

const quotePairs = new Map([
    ['"', '"'],
    ["'", "'"],
    ["“", "”"],
    ["‘", "’"],
    ["«", "»"],
    ["‹", "›"],
]);

function isInternalApostrophe(text, index) {
    return ["'", "’"].includes(text[index])
        && /[\p{L}\p{N}]/u.test(text[index - 1] || "")
        && /[\p{L}\p{N}]/u.test(text[index + 1] || "");
}

function updateQuoteState(text, index, currentQuote) {
    const character = text[index];
    if(isInternalApostrophe(text, index)) return { quote: currentQuote, isQuote: false };
    if(currentQuote) {
        return character === currentQuote
            ? { quote: null, isQuote: true }
            : { quote: currentQuote, isQuote: false };
    }

    const closingQuote = quotePairs.get(character);
    return closingQuote
        ? { quote: closingQuote, isQuote: true }
        : { quote: null, isQuote: false };
}

/**
 * picks useful words from a sentence
 * @param {string} text text to check
 * @returns {Set<string>} useful words
 */
export function keywords(text) {
    return new Set(
        (String(text).toLowerCase().match(/[a-z0-9]{4,}/g) || [])
            .filter(word => !stopWords.has(word)),
    );
}

function isDecimalPoint(text, index) {
    return text[index] === "."
        && /\d/.test(text[index - 1] || "")
        && /\d/.test(text[index + 1] || "");
}

/**
 * splits sentences without breaking decimal numbers
 * @param {string} text text to split
 * @returns {{text: string, index: number}[]} sentence text and its position
 */
export function splitSentences(text) {
    const sentences = [];
    let start = 0;
    let quote = null;

    for(let index = 0; index < text.length; index += 1) {
        const character = text[index];
        const quoteState = updateQuoteState(text, index, quote);
        quote = quoteState.quote;
        if(quoteState.isQuote) continue;
        if(character !== "\n" && !".!?".includes(character)) continue;
        if(quote && character !== "\n") continue;
        if(character === "." && isDecimalPoint(text, index)) continue;

        let end = index + 1;
        if(character !== "\n") {
            while(end < text.length && /[.!?]/.test(text[end])) end += 1;
            while(end < text.length && /["'’”»)\]}]/.test(text[end])) end += 1;
        }

        const sentenceEnd = character === "\n" ? index : end;
        const sentenceText = text.slice(start, sentenceEnd);
        if(sentenceText.trim()) sentences.push({ text: sentenceText, index: start });
        start = character === "\n" ? index + 1 : end;
        index = start - 1;
    }

    const remaining = text.slice(start);
    if(remaining.trim()) sentences.push({ text: remaining, index: start });
    return sentences;
}

/**
 * finds the last sentence boundary without splitting decimal numbers
 * @param {string} text text to check
 * @returns {number} position of the boundary, or -1
 */
export function lastSentenceBoundary(text) {
    let boundary = -1;
    let quote = null;
    for(let index = 0; index < text.length; index += 1) {
        const quoteState = updateQuoteState(text, index, quote);
        quote = quoteState.quote;
        if(quoteState.isQuote || quote) continue;
        if(!".!?".includes(text[index])) continue;
        if(isDecimalPoint(text, index)) continue;
        boundary = index;
    }
    return boundary;
}

/**
 * finds a close passage in the source
 * @param {string} sourceText the original text
 * @param {string} quote the quoted passage
 * @param {string} claim the summary claim
 * @returns {{position: number, match: string} | null} the passage location
 */
export function findSourcePassage(sourceText, quote, claim) {
    const source = String(sourceText || "");
    const exact = String(quote || "").trim();
    // skip bare labels instead of treating them as evidence
    if(/^[A-Z][A-Z0-9]*(?:[-_][A-Z0-9]+)+$/.test(exact)) return null;

    if(exact) {
        const quotePattern = exact
            .split(/\s+/)
            .map(word => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
            .join("\\s+");
        const sourceMatch = source.match(new RegExp(quotePattern, "i"));
        if(sourceMatch) {
            return { position: sourceMatch.index, match: sourceMatch[0] };
        }
    }

    const targets = [...new Set([exact, String(claim || "").trim()].filter(Boolean))];
    let best = null;
    for(const target of targets) {
        const targetWords = new Set(
            [...keywords(target)].filter(word => !stopWords.has(word)),
        );
        if(targetWords.size < 2) continue;

        for(const sentence of splitSentences(source)) {
            const passage = sentence.text.trim();
            const passageWords = new Set(
                [...keywords(passage)].filter(word => !stopWords.has(word)),
            );
            const overlap = [...targetWords].filter(word => passageWords.has(word)).length;
            const score = overlap / targetWords.size;
            if(!best || score > best.score || (score === best.score && overlap > best.overlap)) {
                const leading = sentence.text.length - sentence.text.trimStart().length;
                best = {
                    position: sentence.index + leading,
                    match: passage,
                    overlap,
                    score,
                };
            }
        }
    }

    return best && best.overlap >= 2 && best.score >= 0.35
        ? { position: best.position, match: best.match }
        : null;
}

/**
 * separates source notes from the summary
 * @param {string} markdown the full summary
 * @returns {{summary: string, references: Map<string, string>}} the summary and notes
 */
export function extractCitationReferences(markdown) {
    const lines = String(markdown || "").split("\n");
    const references = new Map();
    const referenceLines = new Set();
    let index = lines.length - 1;

    while(index >= 0) {
        if(!lines[index].trim()) {
            index -= 1;
            continue;
        }
        const match = lines[index].match(/^\s*\[(\d+)\]\s*:?\s+(.+?)\s*$/);
        if(!match) break;
        references.set(match[1], match[2].trim());
        referenceLines.add(index);
        index -= 1;
    }

    if(referenceLines.size) {
        let precedingLine = index;
        while(precedingLine >= 0 && !lines[precedingLine].trim()) precedingLine -= 1;
        if(precedingLine >= 0 && /^\s*(?:#{1,6}\s*)?(?:sources|references|citations)\s*:?\s*$/i.test(lines[precedingLine])) {
            referenceLines.add(precedingLine);
        }
    }

    return {
        summary: lines.filter((_, lineIndex) => !referenceLines.has(lineIndex)).join("\n").trimEnd(),
        references,
    };
}
