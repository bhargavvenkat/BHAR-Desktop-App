document.addEventListener('DOMContentLoaded', () => {
    const mainContent = document.querySelector('main.dashboard');
    if (mainContent) mainContent.style.display = 'none';

    const auth = firebase.auth();
    auth.onAuthStateChanged(user => {
        if (user) {
            // User is signed in, show the content and initialize the page
            if (mainContent) mainContent.style.display = 'block';
            initializeComposerPage();
        } else {
            // User is not signed in, show access denied and redirect
            document.body.innerHTML = `<div style="text-align: center; padding: 5rem 1rem; font-family: sans-serif; color: white; background-color: #0D1117; height: 100vh; display: flex; flex-direction: column; justify-content: center; align-items: center;">
                                          <h1>Access Denied</h1>
                                          <p style="margin-bottom: 1rem;">You must be signed in to view this content.</p>
                                          <p>Redirecting to the homepage...</p>
                                       </div>`;
            setTimeout(() => {
                window.location.href = '../index.html';
            }, 3000);
        }
    });
});

function initializeComposerPage() {
    // === Get references to the HTML elements we'll be working with ===
    const composerGrid = document.getElementById('composer-grid');
    const searchInput = document.getElementById('composer-search');
    const categoryFilterDropdown = document.getElementById('category-filter'); // Correctly referenced
    const countElement = document.getElementById('composer-count');

    // If the composerGrid container doesn't exist, we're not on the right page, so stop.
    if (!composerGrid) return;

    // === State variables to hold our data and current filter ===
    let allComposers = [];
    let activeFilter = 'all';

    // === Main function to start everything ===
    async function initializePage() {
        try {
            const response = await fetch('../json/composers.json');

            if (!response.ok) {
                throw new Error(`HTTP error! status: ${response.status}`);
            }

            allComposers = await response.json();

            if (countElement) {
                countElement.textContent = `A collection of ${allComposers.length} influential composers.`;
            }

            renderComposers();
            setupEventListeners(); // This call is essential
        } catch (error) {
            console.error("Could not fetch or parse composer data:", error);
            composerGrid.innerHTML = '<p class="card-placeholder" style="color: #ff8b8b;">Error: Could not load composer data. Please check the console for details.</p>';
            if (countElement) {
                countElement.style.display = 'none';
            }
        }
    }

    // === Function to build the HTML and display the composer cards ===
    function renderComposers() {
        const searchTerm = searchInput.value.toLowerCase().trim();

        const filteredComposers = allComposers.filter(composer => {
            const nameMatch = composer.name.toLowerCase().includes(searchTerm);
            const categoryMatch = activeFilter === 'all' || composer.categories.includes(activeFilter);
            return nameMatch && categoryMatch;
        });

        if (filteredComposers.length === 0) {
            composerGrid.innerHTML = '<p class="card-placeholder">No composers found matching your criteria.</p>';
            return;
        }

        const cardsHtml = filteredComposers.map(composer => {
            const worksHtml = composer.works.map(work => `<li>${work}</li>`).join('');

            return `
                <div class="composer-card" data-category="${composer.categories.join(' ')}" data-name="${composer.name}">
                    <h2>${composer.name}</h2>
                    <div class="composer-meta">
                        <span>${composer.period}</span>
                        <span>${composer.country}</span>
                    </div>
                    <div class="composer-bio">
                        <p><strong>Defining Contribution:</strong> ${composer.contribution}</p>
                    </div>
                    <div class="composer-works">
                        <h3>Key Works:</h3>
                        <ul>
                            ${worksHtml}
                        </ul>
                    </div>
                    <a href="https://www.youtube.com/results?search_query=${encodeURIComponent(composer.youtube_query)}" target="_blank" class="listen-btn">Listen on YouTube</a>
                </div>
            `;
        }).join('');

        composerGrid.innerHTML = cardsHtml;
    }

        // === Function to set up the event listeners for the filter dropdown and search bar ===
    function setupEventListeners() {
        // Event listener for the category filter dropdown
        categoryFilterDropdown.addEventListener('change', (event) => {
            activeFilter = event.target.value;
            renderComposers();
        });

        // Event listener for the search input
        searchInput.addEventListener('input', renderComposers);
    }

    // === Let's go! ===
    initializePage();
}