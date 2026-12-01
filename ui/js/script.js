document.addEventListener('DOMContentLoaded', function() {

    // --- Page Elements ---
    const landingPage = document.getElementById('landing-page');
    const enterButton = document.getElementById('enter-button');
    
    // This function handles the logic for the enter button and keypress
    const handleEnterAction = () => {
        // Desktop/offline build: no authentication required.
        window.location.href = 'pages/dashboard.html';
    };
    
    // This handles the 'Enter' button for a first-time visit.
    if (landingPage && enterButton) {
        enterButton.addEventListener('click', handleEnterAction);

        // REFINEMENT: Assign "Enter" key to the main enter button
        document.addEventListener('keydown', (e) => {
            // Check if the landing page is still visible and the key is "Enter"
            if (!landingPage.classList.contains('hidden') && e.key === 'Enter') {
                e.preventDefault(); // Prevent any default "Enter" key behavior
                handleEnterAction();
            }
        });
    }
});