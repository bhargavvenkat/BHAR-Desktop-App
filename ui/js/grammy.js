document.addEventListener('DOMContentLoaded', () => {
    const mainContent = document.querySelector('main');
    if (mainContent) mainContent.style.display = 'none';

    const auth = firebase.auth();
    auth.onAuthStateChanged(user => {
        if (user) {
            // User is signed in, show the content and initialize the page
            if (mainContent) mainContent.style.display = 'block';
            initializeGrammyPage();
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

function initializeGrammyPage() {
    const grammyGrid = document.getElementById('grammy-grid');
    const songSearch = document.getElementById('song-search');
    const decadeFilterDropdown = document.getElementById('decade-filter-dropdown');
    let allSongs = [], currentDecade = 'all', currentSearchTerm = '';

    async function main() {
        renderSkeletonLoaders();
        try {
            const response = await fetch('../json/grammy.json');
            if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
            allSongs = await response.json();
            setupDecadeFilters(allSongs);
            setupEventListeners();
            renderFilteredSongs();
        } catch (error) {
            console.error("Failed to load song data:", error);
            grammyGrid.innerHTML = `<p class="error-message">Could not load song data. Please try refreshing the page.</p>`;
        }
    }

    function renderSkeletonLoaders() {
        grammyGrid.innerHTML = Array(9).fill(`
            <div class="card-placeholder">
                <div class="placeholder-line title"></div>
                <div class="placeholder-line meta"></div>
                <div class="placeholder-line"></div>
                <div class="placeholder-line short"></div>
            </div>`).join('');
    }

    function createSongCardHTML(song) {
        return `
            <a href="${song.youtubeLink}" target="_blank" rel="noopener noreferrer" class="grammy-card" style="--animation-delay: ${song.id % 6 * 0.05}s">
                <h2>${song.songName}</h2>
                <div class="grammy-meta">
                    <span class="artist">${song.artist}</span>
                    <span class="year">${song.year}</span>
                </div>
                <div class="grammy-description">
                    <p>${song.description}</p>
                </div>
            </a>`;
    }

    function renderFilteredSongs() {
        let filteredSongs = allSongs.filter(song => 
            (currentDecade === 'all' || song.decade === currentDecade) &&
            (song.songName.toLowerCase().includes(currentSearchTerm) ||
             song.artist.toLowerCase().includes(currentSearchTerm) ||
             String(song.year).includes(currentSearchTerm))
        );
        if (filteredSongs.length > 0) {
            grammyGrid.innerHTML = filteredSongs.map(createSongCardHTML).join('');
        } else {
            grammyGrid.innerHTML = `<p class="no-results-message">No songs match your criteria.</p>`;
        }
    }

    function setupDecadeFilters(songs) {
    const decades = [...new Set(songs.map(song => song.decade))].sort();
    let optionsHtml = `<option value="all">All Decades</option>`; // Default option
    optionsHtml += decades.map(d => `<option value="${d}">${d}</option>`).join('');
    decadeFilterDropdown.innerHTML = optionsHtml;
}

    function setupEventListeners() {
        songSearch.addEventListener('input', e => {
            currentSearchTerm = e.target.value.toLowerCase().trim();
            renderFilteredSongs();
        });
        decadeFilterDropdown.addEventListener('change', e => {
    currentDecade = e.target.value; // Get the selected value from the dropdown
    renderFilteredSongs();
});
    }

    main();
}
