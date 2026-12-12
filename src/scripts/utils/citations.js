const stopWords = new Set([
    "about", "after", "also", "among", "an", "and", "are", "as", "at", "be",
    "been", "being", "both", "but", "by", "each", "for", "from", "have", "in",
    "into", "is", "it", "its", "more", "most", "of", "on", "only", "or", "other",
    "over", "same", "some", "such", "than", "that", "the", "their", "them",
    "then", "there", "these", "they", "this", "those", "through", "to", "under",
    "very", "was", "were", "what", "when", "where", "which", "while", "with", "would",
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
    if(character === "\n") return { quote: null, isQuote: false };
    if(isInternalApostrophe(text, index)) return { quote: currentQuote, isQuote: false };
    if(currentQuote) {
        return character === currentQuote
            ? { quote: null, isQuote: true }
            : { quote: currentQuote, isQuote: false };
    }

    if(character === "'" && /[\p{L}\p{N}]/u.test(text[index - 1] || "")) {
        return { quote: null, isQuote: false };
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
        (String(text ?? "").toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) || [])
            .filter(word => !stopWords.has(word)),
    );
}

function isDecimalPoint(text, index) {
    return text[index] === "."
        && /\d/.test(text[index - 1] || "")
        && /\d/.test(text[index + 1] || "");
}

/**
 * Splits sentences without breaking decimal numbers or quoted passages.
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
        if(quote) continue;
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
 * Finds the last sentence boundary outside decimals and quoted passages.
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
 * Finds a verbatim passage, allowing differences in whitespace.
 * @param {string} sourceText the original text
 * @param {string} quote the quoted passage
 * @returns {{position: number, match: string} | null} the passage location
 */
export function findSourcePassage(sourceText, quote) {
    const source = String(sourceText ?? "");
    const exact = String(quote ?? "").trim();
    if(!exact || /^[A-Z][A-Z0-9]*(?:[-_][A-Z0-9]+)+$/.test(exact)) return null;
    const quotePattern = exact
        .split(/\s+/)
        .map(word => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
        .join("\\s+");
    const sourceMatch = source.match(new RegExp(`(?<![\\p{L}\\p{N}_])${quotePattern}(?![\\p{L}\\p{N}_])`, "u"));
    return sourceMatch ? { position: sourceMatch.index, match: sourceMatch[0] } : null;
}

export function findSuggestedPassage(sourceText, hint) {
    const targetWords = keywords(hint);
    if(targetWords.size < 2) return null;

    let best = null;
    for(const sentence of splitSentences(String(sourceText ?? ""))) {
        const passage = sentence.text.trim();
        const passageWords = keywords(passage);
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

    return best && best.overlap >= 2 && best.score >= 0.3
        ? { position: best.position, match: best.match, score: best.score }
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
