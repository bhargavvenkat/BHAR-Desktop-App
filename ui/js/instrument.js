document.addEventListener('DOMContentLoaded', () => {

       // Disable right-click, copy, and paste
        document.addEventListener('contextmenu', e => e.preventDefault());
        document.addEventListener('copy', e => e.preventDefault());
        document.addEventListener('cut', e => e.preventDefault());
        document.addEventListener('paste', e => e.preventDefault());
        
    const mainContent = document.querySelector('main.content-wrapper');
    if (mainContent) mainContent.style.display = 'none';

    const auth = firebase.auth();
    auth.onAuthStateChanged(user => {
        if (user) {
            // User is signed in, show the content and initialize the page
            if (mainContent) mainContent.style.display = 'block';

            initializeInstrumentPage();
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

function initializeInstrumentPage() {
    
    // --- Instrument Loading Logic ---
    const gridMappings = {
        Strings: document.getElementById('strings-grid'),
        Woodwind: document.getElementById('woodwind-grid'),
        Brass: document.getElementById('brass-grid'),
        Keys: document.getElementById('keys-grid'),
        Percussion: document.getElementById('percussion-grid')
    };
    
    const sectionElements = {
        Strings: document.getElementById('strings-section'),
        Woodwind: document.getElementById('woodwind-section'),
        Brass: document.getElementById('brass-section'),
        Keys: document.getElementById('keys-section'),
        Percussion: document.getElementById('percussion-section')
    };

    const instrumentCountEl = document.getElementById('instrument-count');
    const searchInput = document.getElementById('instrument-search');
    let allInstruments = [];

    const createSkeletonLoaders = (grid, count = 3) => {
        let skeletons = '';
        for(let i=0; i<count; i++) {
            skeletons += `<div class="card-placeholder"><div class="placeholder-line title"></div><div class="placeholder-line short"></div><div class="placeholder-line"></div><div class="placeholder-line"></div></div>`;
        }
        grid.innerHTML = skeletons;
    };

    async function loadInstruments() {
        Object.values(gridMappings).forEach(grid => { if(grid) createSkeletonLoaders(grid); });

        try {
            const response = await fetch('../json/instrument.json');
            if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
            allInstruments = await response.json();
            
            displayInstruments(allInstruments);
            setupSearchFilter();

        } catch (error) {
            console.error("Could not fetch or process instrument data:", error);
            Object.values(gridMappings).forEach(grid => {
                if(grid) grid.innerHTML = '<p class="error-message">Could not load instruments. Please try again later.</p>';
            });
        }
    }
    
    function displayInstruments(instruments) {
        Object.values(gridMappings).forEach(grid => { if (grid) grid.innerHTML = ''; });

        // REVERTED: This now shows the true count from the JSON file.
        instrumentCountEl.textContent = instruments.length === allInstruments.length ? 
            `Showing ${allInstruments.length} total instruments.` :
            `Showing ${instruments.length} of ${allInstruments.length} instruments.`;
        
        instruments.forEach((instrument, index) => {
            const targetGrid = gridMappings[instrument.category];
            if (targetGrid) {
                const youtubeUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(instrument.name + ' instrument')}`;
                const card = document.createElement('a');
                card.href = youtubeUrl;
                card.target = "_blank";
                card.rel = "noopener noreferrer";
                card.className = 'instrument-card';
                card.style.animationDelay = `${(index % 12) * 50}ms`;
                card.innerHTML = `
                    <h3>${instrument.name}</h3>
                    <div class="instrument-meta">
                        <span>${instrument.family}</span>
                        <span>${instrument.origin}</span>
                    </div>
                    <div class="instrument-artists">
                        <h4>Notable Artists</h4>
                        <ul>${instrument.artists.map(artist => `<li>${artist}</li>`).join('')}</ul>
                    </div>
                `;
                targetGrid.appendChild(card);
            }
        });
        
        updateCategoryVisibility();
    }

    function setupSearchFilter() {
        searchInput.addEventListener('input', (e) => {
            const searchTerm = e.target.value.toLowerCase().trim();
            const filteredInstruments = allInstruments.filter(instrument => {
                const searchableText = [ instrument.name, instrument.origin, instrument.family, ...instrument.artists ].join(' ').toLowerCase();
                return searchableText.includes(searchTerm);
            });
            displayInstruments(filteredInstruments);
        });
    }
    
    function updateCategoryVisibility() {
        Object.keys(sectionElements).forEach(categoryKey => {
            const section = sectionElements[categoryKey];
            const grid = gridMappings[categoryKey];
            if (section && grid) {
                section.classList.toggle('is-hidden', grid.childElementCount === 0);
            }
        });
    }

    loadInstruments();
}
