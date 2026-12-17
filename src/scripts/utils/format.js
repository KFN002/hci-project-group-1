/**
 * converts a value to text safe for insertion into HTML
 *
 * @param {*} value value that will be displayed
 * @returns {string} HTML-escaped text
 */
export function escapeHtml(value) {
    return String(value)
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&#039;");
}

/**
 * utility to get formatted size of file size in bytes
 *
 * @param {number} bytes size in bytes
 * @returns {string} the formatted size
 */
export function formatBytes(bytes) {
    if(bytes === 0) return "0 B";

    const units = ["B", "KB", "MB", "GB"];
    const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
    const value = bytes / (1024 ** index);

    return `${value >= 10 || index === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[index]}`;
}

/**
 * utility to get extension of a file object
 *
 * @param {File} file Browser file object.
 * @returns {string} The file extension.
 */
export function extensionOf(file) {
    const base = String(file?.name ?? "").split(/[\\/]/).pop() || "";
    const dot = base.lastIndexOf(".");
    return dot > 0 && dot < base.length - 1 ? base.slice(dot + 1).toLowerCase() : "";
}

/** 
 * returns icon based on file extension
 *
 * @param {File} file Browser file object.
 */
export function fileIcon(file) {
    const extension = extensionOf(file);
    if(extension === "pdf") return "fa-file-pdf";
    if(extension === "txt") return "fa-file-lines";
    if(extension === "doc" || extension === "docx") return "fa-file-word";
    if(extension === "xlsx") return "fa-file-excel";
    if(extension === "pptx") return "fa-file-powerpoint";
    return "fa-file";
}

/**
 * Decodes UTF-8 or UTF-16 (LE/BE) text file bytes cleanly for preview.
 *
 * @param {ArrayBuffer | Uint8Array} buffer Raw file bytes.
 * @returns {string} Decoded text content.
 */
export function decodeTextBuffer(buffer) {
    const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    let encoding = "utf-8";
    if (bytes.length >= 2) {
        if (bytes[0] === 0xff && bytes[1] === 0xfe && (bytes.length < 4 || bytes[2] !== 0x00 || bytes[3] !== 0x00)) {
            encoding = "utf-16le";
        } else if (bytes[0] === 0xfe && bytes[1] === 0xff) {
            encoding = "utf-16be";
        }
    }
    return new TextDecoder(encoding).decode(bytes);
}
