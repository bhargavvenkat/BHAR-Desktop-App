document.addEventListener('DOMContentLoaded', () => {
    // --- DOM Element References ---
    const keySelector = document.getElementById('key-selector');
    // Removed chordSearch reference
    const diatonicTableContainer = document.getElementById('diatonic-table-container');
    const noKeySelectedMessage = document.getElementById('no-key-selected-message');
    // Removed themeToggle reference

    // --- Global Data and State ---
    let diatonicData = []; // Stores data from diatonic.json
    // currentKeyChordRows is no longer strictly needed for search as search is removed,
    // but keeping it simplified as it helps in structuring the table generation.
    let currentKeyChordRows = [];

    /**
     * Fetches diatonic data from the JSON file.
     */
    async function fetchDiatonicData() {
        try {
            const response = await fetch('../json/diatonic.json');
            diatonicData = await response.json();
            // Populate key selector after data is loaded
            populateKeySelector();
            // Optionally, select a default key on load
            if (keySelector.options.length > 1) {
                keySelector.value = "C"; // Set default key to C
                keySelector.dispatchEvent(new Event('change')); // Trigger change event
            } else {
                // If no default selected, show message
                noKeySelectedMessage.style.display = 'block';
            }
        } catch (error) {
            console.error('Error fetching diatonic data:', error);
            diatonicTableContainer.innerHTML = '<p class="error-message">Failed to load chord data. Please try again later.</p>';
        }
    }

    /**
     * Populates the key selector dropdown with options from diatonicData.
     */
    function populateKeySelector() {
        // Clear existing options, except the "Select Key" placeholder
        keySelector.innerHTML = '<option value="">Select Key</option>';
        diatonicData.forEach(keyInfo => {
            const option = document.createElement('option');
            option.value = keyInfo.key;
            option.textContent = `${keyInfo.key} Major`;
            keySelector.appendChild(option);
        });
    }

    /**
     * Renders the diatonic chord table based on the selected key.
     * The `searchTerm` parameter is removed as search functionality is gone.
     * @param {string} selectedKey The root key selected by the user.
     */
    function renderChords(selectedKey) {
        currentKeyChordRows = []; // Reset current chord rows

        if (!selectedKey) {
            diatonicTableContainer.innerHTML = ''; // Clear table
            noKeySelectedMessage.style.display = 'block'; // Show message
            return;
        } else {
            noKeySelectedMessage.style.display = 'none'; // Hide message
        }

        const keyInfo = diatonicData.find(k => k.key === selectedKey);

        if (!keyInfo) {
            diatonicTableContainer.innerHTML = '<p>No data found for the selected key.</p>';
            return;
        }

        // Prepare table header
        let tableHTML = `
            <table id="diatonic-table">
                <thead>
                    <tr>
                        <th>Key</th>
                        <th>Type</th>
                        <th>Chord I</th>
                        <th>Chord II</th>
                        <th>Chord III</th>
                        <th>Chord IV</th>
                        <th>Chord V</th>
                        <th>Chord VI</th>
                        <th>Chord VII</th>
                    </tr>
                </thead>
                <tbody>
        `;

        // Generate rows for Major, Relative Minor, and Parallel Minor
        const addRow = (key, type, chords) => {
            // No search term, so display all chords as-is
            const displayChords = chords;

            const rowData = {
                key: key,
                type: type,
                chords: chords, // Store original chords (not strictly needed without search/detailed cell logic)
                displayChords: displayChords
            };
            currentKeyChordRows.push(rowData);

            tableHTML += `
                <tr data-key="${key}" data-type="${type.replace(/ /g, '-').replace(/\(|\)/g, '')}">
                    <td>${key === selectedKey ? key : ''}</td>
                    <td>${type}</td>
                    ${displayChords.map(chord => `<td>${chord}</td>`).join('')}
                </tr>
            `;
        };

        // Add Major row
        addRow(keyInfo.key, 'Major', keyInfo.major);

        // Add Relative Minor row
        addRow('', `Relative Minor (${keyInfo.relative_minor.tonic.replace(' Minor', 'm')})`, keyInfo.relative_minor.chords);

        // Add Parallel Minor row
        addRow('', `Parallel Minor (${keyInfo.parallel_minor.tonic.replace(' Minor', 'm')})`, keyInfo.parallel_minor.chords);


        tableHTML += `
                </tbody>
            </table>
        `;

        diatonicTableContainer.innerHTML = tableHTML;

        // No need for applyTableSearchFilter as search is removed
    }

    // --- Event Listeners ---

    // Key Selector Change
    keySelector.addEventListener('change', (event) => {
        const selectedKey = event.target.value;
        renderChords(selectedKey); // No search term passed
    });

    // Removed search bar input event listener

    // Table Row Clicks (for active state)
    diatonicTableContainer.addEventListener('click', (event) => {
        const clickedRow = event.target.closest('tr');

        // Remove 'active' class from all rows first
        document.querySelectorAll('#diatonic-table tbody tr.active').forEach(row => {
            row.classList.remove('active');
        });

        if (clickedRow) {
            clickedRow.classList.add('active'); // Add 'active' class to the clicked row
        }
    });

    // Removed theme toggle event listener

    // --- Initialization ---
    fetchDiatonicData(); // Load data on page load
});