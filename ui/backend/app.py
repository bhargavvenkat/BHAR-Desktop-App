# app.py (Final Version for VS Code Live Server)
import os
from flask import Flask, request, jsonify
from flask_cors import CORS
import pyrebase
from dotenv import load_dotenv

load_dotenv()

# --- Firebase Configuration from Environment Variables ---
firebase_config = {
    "apiKey": os.getenv("FIREBASE_API_KEY"),
    "authDomain": os.getenv("FIREBASE_AUTH_DOMAIN"),
    "projectId": os.getenv("FIREBASE_PROJECT_ID"),
    "storageBucket": os.getenv("FIREBASE_STORAGE_BUCKET"),
    "messagingSenderId": os.getenv("FIREBASE_MESSAGING_SENDER_ID"),
    "appId": os.getenv("FIREBASE_APP_ID"),
    "measurementId": os.getenv("FIREBASE_MEASUREMENT_ID"),
    "databaseURL": ""
}

# Validate required config
required_keys = ["apiKey", "authDomain", "projectId", "storageBucket", "messagingSenderId", "appId"]
missing = [k for k in required_keys if not firebase_config.get(k)]
if missing:
    raise RuntimeError(f"Missing required Firebase config: {', '.join(missing)}")

# --- Flask App Initialization ---
app = Flask(__name__)
app.config['SECRET_KEY'] = os.getenv('SECRET_KEY', 'dev-secret-change-in-production')

# --- CORS Configuration ---
allowed_origins = os.getenv('ALLOWED_ORIGINS', '').split(',')
allowed_origins = [o.strip() for o in allowed_origins if o.strip()]
if allowed_origins:
    CORS(app, origins=allowed_origins, supports_credentials=True)
else:
    CORS(app)

# --- Firebase Initialization ---
firebase = pyrebase.initialize_app(firebase_config)
auth = firebase.auth()

# --- Security Headers ---
@app.after_request
def add_security_headers(response):
    response.headers['X-Content-Type-Options'] = 'nosniff'
    response.headers['X-Frame-Options'] = 'DENY'
    response.headers['X-XSS-Protection'] = '1; mode=block'
    response.headers['Referrer-Policy'] = 'strict-origin-when-cross-origin'
    
    # Content Security Policy
    csp = (
        "default-src 'self'; "
        "script-src 'self' 'unsafe-inline' https://www.gstatic.com https://www.googletagmanager.com; "
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
        "font-src 'self' https://fonts.gstatic.com; "
        "img-src 'self' data: https:; "
        "connect-src 'self' https://identitytoolkit.googleapis.com https://firestore.googleapis.com https://www.google-analytics.com https://www.googletagmanager.com; "
        "frame-src 'self'; "
        "worker-src 'self' blob:; "
        "manifest-src 'self';"
    )
    response.headers['Content-Security-Policy'] = csp
    return response

# --- API Endpoints ---

@app.route('/signup', methods=['POST'])
def signup():
    data = request.get_json()
    if not data:
        return jsonify({"success": False, "message": "Invalid JSON"}), 400
    
    email = data.get('email', '').strip()
    password = data.get('password', '')
    
    if not email or not password:
        return jsonify({"success": False, "message": "Email and password are required."}), 400
    
    if len(password) < 6:
        return jsonify({"success": False, "message": "Password must be at least 6 characters."}), 400
    
    try:
        user = auth.create_user_with_email_and_password(email, password)
        return jsonify({"success": True, "message": "User created successfully!"})
    except Exception as e:
        print(f"FIREBASE ERROR: {e}")
        error_msg = "Could not create user."
        if "EMAIL_EXISTS" in str(e):
            error_msg = "Email already in use."
        elif "WEAK_PASSWORD" in str(e):
            error_msg = "Password is too weak."
        return jsonify({"success": False, "message": error_msg}), 400

@app.route('/signin', methods=['POST'])
def signin():
    data = request.get_json()
    if not data:
        return jsonify({"success": False, "message": "Invalid JSON"}), 400
    
    email = data.get('email', '').strip()
    password = data.get('password', '')
    
    if not email or not password:
        return jsonify({"success": False, "message": "Email and password are required."}), 400
    
    try:
        user = auth.sign_in_with_email_and_password(email, password)
        return jsonify({"success": True, "message": "Sign in successful!", "idToken": user['idToken']})
    except Exception as e:
        return jsonify({"success": False, "message": "Invalid email or password."}), 401

# --- Run the App ---
if __name__ == '__main__':
    port = int(os.getenv('PORT', 5000))
    debug = os.getenv('FLASK_DEBUG', '0') == '1'
    app.run(host='0.0.0.0', port=port, debug=debug)