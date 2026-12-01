// js/action-handler.js
document.addEventListener('DOMContentLoaded', () => {
    const auth = firebase.auth();
    
    // Get DOM elements
    const loadingState = document.getElementById('loading-state');
    const form = document.getElementById('reset-password-form');
    const messageContainer = document.getElementById('message-container');
    const messageTitle = document.getElementById('message-title');
    const messageText = document.getElementById('message-text');
    const newPasswordInput = document.getElementById('new-password');
    const confirmPasswordInput = document.getElementById('confirm-password');

    // Helper to show final messages
    const showMessage = (title, text) => {
        loadingState.style.display = 'none';
        form.style.display = 'none';
        messageContainer.style.display = 'block';
        messageTitle.textContent = title;
        messageText.textContent = text;
    };

    // Get the action code from the URL
    const params = new URLSearchParams(window.location.search);
    const oobCode = params.get('oobCode');

    if (!oobCode) {
        showMessage('Invalid Link', 'The password reset link is missing or malformed. Please request a new one.');
        return;
    }
    
    // 1. Verify the password reset code is valid.
    auth.verifyPasswordResetCode(oobCode)
        .then(email => {
            // Code is valid, show the form.
            loadingState.style.display = 'none';
            form.style.display = 'block';
        })
        .catch(error => {
            // Code is invalid or expired.
            // POLISHED: The redundant 'if' statement was removed as the error message is the same.
            let errorMessage = 'This link is invalid or has expired. Please request a new password reset link.';
            showMessage('Link Expired', errorMessage);
        });
        
    // 2. Handle form submission
    form.addEventListener('submit', (e) => {
        e.preventDefault();

        const newPassword = newPasswordInput.value;
        const confirmPassword = confirmPasswordInput.value;

        // Basic validation
        if (newPassword.length < 6) {
            alert('Password must be at least 6 characters long.');
            return;
        }
        if (newPassword !== confirmPassword) {
            alert('Passwords do not match. Please try again.');
            return;
        }

        // 3. Save the new password.
        auth.confirmPasswordReset(oobCode, newPassword)
            .then(() => {
                showMessage('Success!', 'Your password has been reset. You can now sign in with your new password.');
            })
            .catch(error => {
                // The code might have expired between verification and submission.
                showMessage('Error', 'An unexpected error occurred. The link may have expired. Please try again.');
            });
    });
});