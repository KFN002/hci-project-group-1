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
 * @param {number} includedLength end of the model's excerpt in JavaScript string offsets
 * @returns {{position: number, match: string} | null} the passage location
 */
export function findSourcePassage(sourceText, quote, includedLength = Infinity) {
    const source = String(sourceText ?? "");
    const exact = String(quote ?? "").trim();
    if(!exact || !includedLength || /^[A-Z][A-Z0-9]*(?:[-_][A-Z0-9]+)+$/.test(exact)) return null;
    const quotePattern = exact
        .split(/\s+/)
        .map(word => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
        .join("\\s+");
    let leadingBoundary = /^[\p{L}\p{N}_]/u.test(exact) ? "(?<![\\p{L}\\p{N}_])" : "";
    let trailingBoundary = /[\p{L}\p{N}_]$/u.test(exact) ? "(?![\\p{L}\\p{N}_])" : "";
    // Decimal and grouping separators are part of the number on either side.
    if (/^\d/.test(exact)) leadingBoundary += "(?<!\\d[.,])";
    if (/^[.,]\d/.test(exact)) leadingBoundary += "(?<!\\d)";
    if (/\d$/.test(exact)) trailingBoundary += "(?![.,]\\d)";
    if (/\d[.,]$/.test(exact)) trailingBoundary += "(?!\\d)";
    const sourceMatch = source.match(new RegExp(`${leadingBoundary}${quotePattern}${trailingBoundary}`, "u"));
    // Check boundaries against the full source even when the excerpt ends mid-number.
    if (!sourceMatch || sourceMatch.index + sourceMatch[0].length > includedLength) return null;
    return { position: sourceMatch.index, match: sourceMatch[0] };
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

const citationMarkerPattern = /\[(\d+)(?:\s*:\s*(?:"([^"]{1,600})"|“([^”]{1,600})”|'([^']{1,600})'|‘([^’]{1,600})’|«([^»]{1,600})»|([^\]]+))\s*)?\]/g;

/**
 * Extracts inline `[n]` and `[n: "quote"]` markers from text.
 * @param {string} text text to scan
 * @returns {{raw: string, number: string, quote: string, index: number}[]} parsed markers
 */
export function parseCitationMarkers(text) {
    const value = String(text ?? "");
    return Array.from(value.matchAll(citationMarkerPattern), match => {
        const rawQuote = match[2] ?? match[3] ?? match[4] ?? match[5] ?? match[6] ?? match[7] ?? "";
        const quote = rawQuote.trim().replace(/^(?:"|'|“|‘|«)([\s\S]*)(?:"|'|”|’|»)$/, "$1").trim();
        return {
            raw: match[0],
            number: match[1],
            quote,
            index: match.index,
        };
    });
}

/**
 * Extracts the surrounding claim sentence for a bare `[n]` citation without inline quote text.
 * @param {string} blockText enclosing paragraph or list-item text
 * @param {number} markerIndex character offset of the citation marker within blockText
 * @returns {string} cleaned sentence text without citation brackets
 */
export function citationContextHint(blockText, markerIndex = 0) {
    const text = String(blockText ?? "");
    if(!text.trim()) return "";
    const sentences = splitSentences(text);
    const index = sentences.findIndex(sentence =>
        markerIndex >= sentence.index && markerIndex < sentence.index + sentence.text.length,
    );
    let chosen = sentences[index] || sentences.at(-1);
    if (index > 0) {
        const previous = sentences[index - 1];
        const gap = text.slice(previous.index + previous.text.length, markerIndex);
        // A trailing citation can sit just beyond the sentence's final period.
        if (!gap.includes("\n") && !gap.replace(citationMarkerPattern, "").trim()) chosen = previous;
    }
    return (chosen ? chosen.text : text)
        .replace(citationMarkerPattern, "")
        .replace(/\s+([.,;:!?])/g, "$1")
        .replace(/\s+/g, " ")
        .trim();
}

/**
 * separates source notes from the summary
 * @param {string} markdown the full summary
 * @param {{id: string, filename: string}[]} sources uploaded documents for this version
 * @returns {{summary: string, references: Map<string, string>}} the summary and notes
 */
export function extractCitationReferences(markdown, sources = []) {
    const lines = String(markdown || "").replace(/\r\n?/g, "\n").split("\n");
    const references = new Map();
    const candidates = [];
    let index = lines.length - 1;

    while(index >= 0) {
        if(!lines[index].trim()) {
            index -= 1;
            continue;
        }
        const match = lines[index].match(/^\s*(?:[-*+]\s+)?\[(\d+)\]\s*:?\s+(.+?)\s*$/);
        if(!match) break;
        candidates.push({ index, id: match[1], filename: match[2].trim() });
        index -= 1;
    }

    const hasHeading = index >= 0
        && /^\s*(?:#{1,6}\s*)?[*_]*(?:sources|references|citations)[*_]*\s*:?\s*[*_]*\s*$/i.test(lines[index]);
    let end = lines.length;
    for (const candidate of candidates) {
        // Without a heading, "[1] ..." may be a finding rather than a source note.
        const { id, filename } = candidate;
        if (!hasHeading && !sources.some(source => source.id === id && source.filename === filename)) break;
        references.set(id, filename);
        end = hasHeading ? index : candidate.index;
    }

    return {
        summary: lines.slice(0, end).join("\n").trimEnd(),
        references,
    };
}
