// --- DOM Elements ---
const questionText = document.getElementById('question-text');
const answerButtonsElement = document.getElementById('answer-buttons');
const nextButton = document.getElementById('next-button');
const restartButton = document.getElementById('restart-button');
const feedbackArea = document.getElementById('feedback-area');
const scoreDisplay = document.getElementById('score-display');
const quizApp = document.getElementById('quiz-app'); // Main container for initial animation

// --- Quiz State Variables ---
let shuffledQuestions = [];
let currentQuestionIndex = 0;
let score = 0;
let quizData = []; // Will be populated from JSON

// --- Helper Functions ---

/**
 * Shuffles an array in place using the Fisher-Yates algorithm.
 * @param {Array} array The array to shuffle.
 */
function shuffleArray(array) {
    for (let i = array.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [array[i], array[j]] = [array[j], array[i]]; // Swap elements
    }
}

/**
 * Clears all status classes (correct, incorrect) from answer buttons.
 */
function clearButtonStatusClasses() {
    Array.from(answerButtonsElement.children).forEach(button => {
        button.classList.remove('correct', 'incorrect');
        button.classList.remove('placeholder-btn'); // Remove placeholder if present
        button.disabled = false; // Re-enable buttons for next question
    });
}

// --- Main Quiz Functions ---

/**
 * Initializes the quiz by fetching data and setting up the first question.
 */
async function startQuiz() {
    // Show quiz elements and hide end-of-quiz message
    quizApp.style.display = 'flex';
    document.querySelector('.quiz-container').classList.remove('hidden');

    // Fetch quiz data if not already loaded
    if (quizData.length === 0) {
        try {
            const response = await fetch('../json/quiz.json');
            quizData = await response.json();
            console.log('Quiz data loaded successfully:', quizData.length, 'questions');
        } catch (error) {
            console.error('Failed to load quiz data:', error);
            questionText.textContent = 'Failed to load quiz. Please try again later.';
            answerButtonsElement.innerHTML = '';
            nextButton.classList.add('hidden');
            restartButton.classList.remove('hidden');
            return; // Stop quiz if data fails to load
        }
    }

    currentQuestionIndex = 0;
    score = 0;
    scoreDisplay.textContent = `Score: ${score}`;
    feedbackArea.textContent = '';
    nextButton.classList.remove('hidden');
    nextButton.disabled = true;
    restartButton.classList.add('hidden');

    // Shuffle all questions once at the start of the quiz
    shuffledQuestions = [...quizData]; // Create a copy to shuffle
    shuffleArray(shuffledQuestions);

    setNextQuestion();
}

/**
 * Displays the next question or ends the quiz if all questions are answered.
 */
function setNextQuestion() {
    clearButtonStatusClasses();
    feedbackArea.textContent = '';
    nextButton.disabled = true;

    // Apply animation for old buttons fading out
    answerButtonsElement.classList.add('animating-out');

    setTimeout(() => {
        // Remove old buttons
        while (answerButtonsElement.firstChild) {
            answerButtonsElement.removeChild(answerButtonsElement.firstChild);
        }
        answerButtonsElement.classList.remove('animating-out'); // Remove class after clearing

        if (currentQuestionIndex < shuffledQuestions.length) {
            showQuestion(shuffledQuestions[currentQuestionIndex]);
        } else {
            endQuiz();
        }
    }, 200); // Allow time for fade-out animation
}

/**
 * Displays a specific question and its answer choices.
 * @param {Object} question The question object to display.
 */
function showQuestion(question) {
    questionText.textContent = question.question;

    // Corrected: Use question.options for all answers
    const answers = [...question.options]; // Create a copy to shuffle
    shuffleArray(answers);

    // Apply animation for new buttons fading in
    answerButtonsElement.classList.add('animating-in');

    answers.forEach(answer => {
        const button = document.createElement('button');
        button.textContent = answer;
        button.classList.add('btn');
        // Corrected: Check against question.answer
        if (answer === question.answer) {
            button.dataset.correct = true; // Mark the correct answer
        }
        button.addEventListener('click', selectAnswer);
        answerButtonsElement.appendChild(button);
    });

    // Remove animating-in class after all buttons are added
    setTimeout(() => {
        answerButtonsElement.classList.remove('animating-in');
    }, 10); // Small delay to ensure class is applied before elements appear
}

/**
 * Handles the user's answer selection.
 * @param {Event} e The click event.
 */
function selectAnswer(e) {
    const selectedButton = e.target;
    const isCorrect = selectedButton.dataset.correct === 'true';

    // Apply styling based on correctness
    if (isCorrect) {
        selectedButton.classList.add('correct');
        score++;
        feedbackArea.textContent = 'Correct!';
        feedbackArea.style.color = 'var(--accent-primary)';
    } else {
        selectedButton.classList.add('incorrect');
        feedbackArea.textContent = 'Incorrect!';
        feedbackArea.style.color = '#ef4444'; // Red color for incorrect feedback
        // Find and highlight the correct answer
        Array.from(answerButtonsElement.children).forEach(button => {
            if (button.dataset.correct === 'true') {
                button.classList.add('correct');
            }
        });
    }

    scoreDisplay.textContent = `Score: ${score} / ${currentQuestionIndex + 1}`;

    // Disable all buttons after an answer is selected
    Array.from(answerButtonsElement.children).forEach(button => {
        button.disabled = true;
    });

    nextButton.disabled = false; // Enable next button
}

/**
 * Ends the quiz, displays final score, and shows restart option.
 */
function endQuiz() {
    questionText.textContent = `Quiz Finished! You scored ${score} out of ${shuffledQuestions.length} questions.`;
    feedbackArea.textContent = ''; // Clear feedback
    scoreDisplay.textContent = `Final Score: ${score} / ${shuffledQuestions.length}`;

    // Hide question and answer buttons
    answerButtonsElement.innerHTML = '';
    nextButton.classList.add('hidden');

    restartButton.classList.remove('hidden'); // Show restart button
}

// --- Event Listeners ---
nextButton.addEventListener('click', () => {
    currentQuestionIndex++;
    setNextQuestion();
});
restartButton.addEventListener('click', startQuiz);

// --- Initial Call to Start the Quiz ---
document.addEventListener('DOMContentLoaded', startQuiz);