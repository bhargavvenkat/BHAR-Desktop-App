// js/theme.js
(() => {
    // Self-invoking function to avoid polluting the global scope
    
    const themeCheckbox = document.getElementById('theme-checkbox');
    if (!themeCheckbox) {
        // If there's no theme switcher on the page, do nothing.
        return;
    }

    // Function to apply the theme to the body and update the checkbox state
    const applyTheme = (theme) => {
        if (theme === 'light') {
            document.body.classList.add('light-mode');
            themeCheckbox.checked = true;
        } else {
            document.body.classList.remove('light-mode');
            themeCheckbox.checked = false;
        }
    };

    // Apply the saved theme on initial page load
    // It defaults to 'dark' if no theme is saved yet.
    const savedTheme = localStorage.getItem('grammy-theme') || 'dark';
    applyTheme(savedTheme);

    // Add an event listener to the checkbox to handle theme changes
    themeCheckbox.addEventListener('change', () => {
        const newTheme = themeCheckbox.checked ? 'light' : 'dark';
        localStorage.setItem('grammy-theme', newTheme);
        applyTheme(newTheme);
    });
})();