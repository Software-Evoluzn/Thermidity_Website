const THEME_KEY = "thermidity_theme";

// Get previously selected theme
function getSavedTheme() {
    return localStorage.getItem(THEME_KEY) === "dark"
        ? "dark"
        : "light";
}

// Apply and save selected theme
function applyTheme(theme) {
    const isDark = theme === "dark";

    document.documentElement.classList.toggle("dark", isDark);

    document.documentElement.setAttribute(
        "data-theme",
        isDark ? "dark" : "light"
    );

    localStorage.setItem(
        THEME_KEY,
        isDark ? "dark" : "light"
    );

    return isDark;
}

// Switch between dark and light
function toggleTheme() {
    const currentTheme = getSavedTheme();

    return applyTheme(
        currentTheme === "dark" ? "light" : "dark"
    );
}

// Restore saved theme immediately on page load
applyTheme(getSavedTheme());