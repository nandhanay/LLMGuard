# Setup & Demo Guide (Switching from Mock to Real Ollama)

Follow these steps after pulling the repository onto the laptop where **Ollama** is installed.

---

## 1. Check Ollama & Model

The gateway defaults to:
- **URL:** `http://localhost:11434` (`OLLAMA_BASE_URL` env var)
- **Model:** `llama3.2:3b` (`OLLAMA_MODEL` env var)

1. Start Ollama (if not already running in your system tray):
   ```powershell
   ollama serve
   ```
2. Pull the 3B model (one-time):
   ```powershell
   ollama pull llama3.2:3b
   ```
   > **Using a different pulled model?** Set `$env:OLLAMA_MODEL="your-model-name"` before starting the backend (or edit `OLLAMA_MODEL` in `gateway/main.py`).

---

## 2. Install Dependencies (One-Time)

From the project root:

```powershell
pip install -r requirements.txt
python -m spacy download en_core_web_lg
cd frontend
npm install
cd ..
```

---

## 3. Run in Real LLM Mode (For Presentation)

Open **two terminals** in the project root.

**Terminal 1 — FastAPI Backend (Real Ollama Mode):**
```powershell
# Make sure LLMGUARD_MOCK_LLM is NOT set (or explicitly clear it):
Remove-Item Env:LLMGUARD_MOCK_LLM -ErrorAction SilentlyContinue
python -m uvicorn gateway.main:app --reload --port 8000
```

**Terminal 2 — React + Vite Frontend:**
```powershell
cd frontend
npm run dev
```

Open **`http://localhost:5173`** in your browser.
- Top-right status pill should be **green** and show **`ok | llama3.2:3b`** (without `(smart mock)`).

---

## 4. Fallback: Smart Mock Mode (No Ollama Required)

If Ollama isn't installed or Wi-Fi/laptop issues happen during the demo, run Terminal 1 with:

```powershell
$env:LLMGUARD_MOCK_LLM="1"; python -m uvicorn gateway.main:app --reload --port 8000
```

In Smart Mock mode, **all real PII detection, policy blocking, vault storage, placeholder restoration, and PDF/DOCX/TXT document sanitization still run locally** — only the LLM generation step is simulated using the masked placeholders.

---

## 5. Connecting Two Laptops Over Wi-Fi (Optional)

If Ollama is on Laptop A and the app runs on Laptop B:

**On Laptop A (with Ollama):**
```powershell
$env:OLLAMA_HOST="0.0.0.0"; ollama serve
ipconfig   # Note the Wi-Fi IPv4 address, e.g. 192.168.1.45
```

**On Laptop B (running the backend):**
```powershell
$env:OLLAMA_BASE_URL="http://192.168.1.45:11434"
python -m uvicorn gateway.main:app --reload --port 8000
```

---

## 6. Quick Demo Flow for Presentation

1. **Protected Chat**:
   - Click **"PII: Name + Email + Phone"** (or type any prompt with name/email/phone/PAN).
   - Click **"What the LLM saw"** on the reply to prove raw PII was replaced with `PERSON_1`, `EMAIL_ADDRESS_1`, `PHONE_NUMBER_1` before reaching the LLM, then restored in the UI.
   - Click **"Policy Block (403 Credit Card)"** to show the `403` hard block before the LLM is even called.
2. **Document Upload + Chat Together (ChatGPT-style)**:
   - Click the **📎** button (or drag and drop `data/sample_rental_agreement.docx` / `.txt` / any PDF up to 5 MB / 20 pages) directly into the chat composer.
   - Optionally type a question (even with a person's name/PAN!) and press **Send**.
   - The AI responds in the chat thread with restored details. Click **"What the LLM saw"** to inspect **From Your Chat Message** and **From Uploaded Document** separately, or click **Preview Sanitized** / **Download**.
