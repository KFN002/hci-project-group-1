const themeKey = "document-reviewer.theme";
const contextKey = "document-reviewer.context";

/**
 * reads the saved theme
 * @returns {string} the saved theme.
 */
export function getSavedTheme() {
    return localStorage.getItem(themeKey) === "light" ? "light" : "dark";
}

/**
 * puts a theme on the page
 * @param {string} theme the chosen theme.
 */
export function applyTheme(theme) {
    document.documentElement.dataset.theme = theme === "light" ? "light" : "dark";
}

/**
 * saves the chosen theme
 * @param {string} theme the chosen theme.
 */
export function saveTheme(theme) {
    const selectedTheme = theme === "light" ? "light" : "dark";
    localStorage.setItem(themeKey, selectedTheme);
    applyTheme(selectedTheme);
}

/**
 * reads the saved user context
 * @returns {string} the saved context.
 */
export function getSavedContext() {
    return localStorage.getItem(contextKey) || "";
}

/**
 * saves a short note about the user
 * @param {string} context the user note.
 */
export function saveContext(context) {
    localStorage.setItem(contextKey, context);
}
