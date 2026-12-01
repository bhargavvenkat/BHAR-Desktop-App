// js/auth.js (Final, Corrected Version)
document.addEventListener('DOMContentLoaded', () => {

    const auth = firebase.auth();
    const db = firebase.firestore();
    const modals = {};
    let errorModal, successModal;

    const setupNotificationModals = () => {
        errorModal = {
            overlay: document.getElementById('error-modal-overlay'),
            title: document.getElementById('error-modal-title'),
            message: document.getElementById('error-modal-message'),
            closeBtn: document.getElementById('close-error-modal')
        };
        successModal = {
            overlay: document.getElementById('success-modal-overlay'),
            title: document.getElementById('success-modal-title'),
            message: document.getElementById('success-modal-message'),
            closeBtn: document.getElementById('close-success-modal')
        };

        const hideError = () => errorModal.overlay?.classList.remove('is-visible');
        const hideSuccess = () => successModal.overlay?.classList.remove('is-visible');

        errorModal.closeBtn?.addEventListener('click', hideError);
        errorModal.overlay?.addEventListener('click', e => e.target === errorModal.overlay && hideError());
        successModal.closeBtn?.addEventListener('click', hideSuccess);
        successModal.overlay?.addEventListener('click', e => e.target === successModal.overlay && hideSuccess());
    };
    
    const showError = (title, message) => {
        if (!errorModal || !errorModal.overlay) return;
        errorModal.title.textContent = title;
        errorModal.message.textContent = message;
        errorModal.overlay.classList.add('is-visible');
    };

    const showSuccess = (title, message) => {
        if (!successModal || !successModal.overlay) return;
        successModal.title.textContent = title;
        successModal.message.textContent = message;
        successModal.overlay.classList.add('is-visible');
    };

    auth.onAuthStateChanged(user => {
        const openBtn = document.getElementById('open-signin-modal-btn');
        if (!openBtn) return; 

        if (user) {
            openBtn.textContent = 'Log Out';
            // MODIFICATION: Added redirect on successful sign-out
            openBtn.onclick = () => {
                auth.signOut().then(() => {
                    // On successful sign-out, redirect to the homepage.
                    // Use a relative path that works from any page.
                    const homePath = window.location.pathname.includes('/pages/') ? '../index.html' : 'index.html';
                    window.location.href = homePath;
                }).catch(error => {
                    console.error("Sign out error:", error);
                    // Optionally show an error message to the user
                    showError('Log Out Failed', 'An error occurred while trying to log out. Please try again.');
                });
            };
        } else {
            openBtn.textContent = 'Sign In';
            openBtn.onclick = () => showModal(modals.signIn);
        }
    });

    // Fetches all five modal files before initializing.
    Promise.all([
        fetch('/pages/sign-in.html').then(response => response.text()),
        fetch('/pages/sign-up.html').then(response => response.text()),
        fetch('/pages/forgot.html').then(response => response.text()),
        fetch('/pages/error-modal.html').then(response => response.text()),
        fetch('/pages/success-modal.html').then(response => response.text())
    ])
    .then(([signInHtml, signUpHtml, forgotHtml, errorHtml, successHtml]) => {
        // Inject all HTML into the body.
        document.body.insertAdjacentHTML('beforeend', signInHtml);
        document.body.insertAdjacentHTML('beforeend', signUpHtml);
        document.body.insertAdjacentHTML('beforeend', forgotHtml);
        document.body.insertAdjacentHTML('beforeend', errorHtml);
        document.body.insertAdjacentHTML('beforeend', successHtml);
        
        // Find main modals after injection.
        modals.signIn = document.getElementById('sign-in-modal-overlay');
        modals.signUp = document.getElementById('sign-up-modal-overlay');
        modals.forgotPassword = document.getElementById('forgot-password-modal-overlay');
        
        // Initialize all event listeners now that all HTML is in the DOM.
        setupEventListeners();
        setupNotificationModals(); 
    })
    .catch(error => console.error("Error loading auth modals:", error));

    function showModal(modal) { if (modal) modal.classList.add('is-visible'); }
    function hideModal(modal) { if (modal) modal.classList.remove('is-visible'); }

    function setupEventListeners() {
        modals.closeSignInBtn = document.getElementById('close-signin-modal-btn');
        modals.closeSignUpBtn = document.getElementById('close-signup-modal-btn');
        modals.closeForgotBtn = document.getElementById('close-forgot-modal-btn');
        modals.goToSignUpLink = document.getElementById('go-to-signup-btn');
        modals.goToSignInLink = document.getElementById('go-to-signin-btn');
        modals.goToForgotLink = document.getElementById('go-to-forgot-btn');
        modals.goToSignInFromForgotLink = document.getElementById('go-to-signin-from-forgot-btn');
        modals.signInForm = document.getElementById('sign-in-form');
        modals.signUpForm = document.getElementById('sign-up-form');
        modals.forgotPasswordForm = document.getElementById('forgot-password-form');
        
        modals.closeSignInBtn?.addEventListener('click', () => hideModal(modals.signIn));
        modals.closeSignUpBtn?.addEventListener('click', () => hideModal(modals.signUp));
        modals.closeForgotBtn?.addEventListener('click', () => hideModal(modals.forgotPassword));
        modals.goToSignUpLink?.addEventListener('click', (e) => { e.preventDefault(); hideModal(modals.signIn); showModal(modals.signUp); });
        modals.goToSignInLink?.addEventListener('click', (e) => { e.preventDefault(); hideModal(modals.signUp); showModal(modals.signIn); });
        modals.goToForgotLink?.addEventListener('click', (e) => { e.preventDefault(); hideModal(modals.signIn); showModal(modals.forgotPassword); });
        modals.goToSignInFromForgotLink?.addEventListener('click', (e) => { e.preventDefault(); hideModal(modals.forgotPassword); showModal(modals.signIn); });

        // Sign-Up Form Submission (uses custom modals)
        modals.signUpForm?.addEventListener('submit', (e) => {
            e.preventDefault();
            const name = document.getElementById('signup-name').value;
            const mobile = document.getElementById('signup-mobile').value;
            const email = document.getElementById('signup-email').value;
            const password = document.getElementById('signup-password').value;

            auth.createUserWithEmailAndPassword(email, password)
                .then(userCredential => {
                    return db.collection('users').doc(userCredential.user.uid).set({
                        name, mobile, email,
                        createdAt: firebase.firestore.FieldValue.serverTimestamp()
                    });
                })
                .then(() => {
                    hideModal(modals.signUp);
                    showSuccess('Account Created!', 'Your account has been created successfully. Please sign in.');
                })
                .catch(error => {
                    let message = 'An unexpected error occurred. Please try again.';
                    if (error.code === 'auth/email-already-in-use') {
                        message = 'This email address is already in use by another account.';
                    } else if (error.code === 'auth/weak-password') {
                        message = 'The password is too weak. Please use at least 6 characters.';
                    }
                    showError('Sign-Up Failed', message);
                });
        });

        // Sign-In Form Submission (uses custom modals)
        modals.signInForm?.addEventListener('submit', (e) => {
            e.preventDefault();
            const email = document.getElementById('email').value;
            const password = document.getElementById('password').value;

            auth.signInWithEmailAndPassword(email, password)
                // MODIFICATION START: Added redirect logic
                .then(() => {
                    // Check if the current page is the landing page
                    const onLandingPage = window.location.pathname.endsWith('/') || window.location.pathname.endsWith('/index.html');
                    if (onLandingPage) {
                        // If so, redirect to the dashboard
                        window.location.href = 'pages/dashboard.html';
                    } else {
                        // Otherwise, just hide the modal (maintains behavior on other pages)
                        hideModal(modals.signIn);
                    }
                })
                // MODIFICATION END
                .catch(error => {
                    let message = "An unexpected error occurred. Please try again.";
                    if (error.code === 'auth/invalid-credential' || error.code === 'auth/user-not-found' || error.code === 'auth/wrong-password') {
                        message = "Incorrect email or password. Please check your credentials and try again.";
                    } else if (error.code === 'auth/too-many-requests') {
                        message = "Access to this account has been temporarily disabled due to many failed login attempts. You can reset your password or try again later.";
                    } else if (error.code === 'auth/network-request-failed') {
                        message = "Could not connect to the server. Please check your internet connection.";
                    }
                    showError('Sign-In Failed', message);
                });
        });

        // Forgot Password Form Submission (uses custom modals)
        modals.forgotPasswordForm?.addEventListener('submit', (e) => {
            e.preventDefault();
            const email = document.getElementById('forgot-email').value;
            auth.sendPasswordResetEmail(email)
                .then(() => {
                    hideModal(modals.forgotPassword);
                    showSuccess('Email Sent!', 'A password reset link has been sent to your email address. Please check your inbox.');
                })
                .catch(error => {
                    let message = 'An unexpected error occurred. Please try again.';
                    if (error.code === 'auth/user-not-found') {
                        message = 'There is no user record corresponding to this email address.';
                    }
                    showError('Request Failed', message);
                });
        });
    }
});
