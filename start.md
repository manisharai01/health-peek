# How to start health-peek
Mental Health Chat Analyzer: a FastAPI + MongoDB backend, a React web frontend and a React Native (Android) app. This folder also holds **ErrorDetectorExtension**, a separate project that is covered in the last section.

| Folder | What it is | Where it runs |
| --- | --- | --- |
| `mental-health-backend` | FastAPI API (Python) | http://localhost:8000 (`/docs`, `/health`) |
| `mental-health-frontend` | React web app (Create React App) | http://localhost:3000 |
| `mental-health-app` | React Native app "Health Peek" (Android; iOS needs a Mac) | phone or emulator, through Metro |
| `ErrorDetectorExtension` | A separate static-analysis tool with its own git repo | see below |
| `alldocumenation` | ARCHITECTURE, FEATURES and SETUP_GUIDE docs (SETUP_GUIDE says `c:\chat_analyzer`; read that as this folder) | — |

**Start order:** database, then backend, then the web frontend and/or the mobile app.

## One-time setup
**Prerequisites**
- **Python.** `render.yaml` pins 3.11, which isn't installed on this PC. The backend was last run here with 3.12 (its `__pycache__` files are `cpython-312`), so use `py -3.12`.
- **Node 22.11 or newer.** The mobile app's `engines` field requires it; the frontend's CI uses Node 20. This PC has v22.18.0.
- **MongoDB.** You need either a local MongoDB Community server or a MongoDB Atlas connection string. No local MongoDB was found on this PC, so use Atlas or install MongoDB.
- **Android only.** You need a JDK (this PC has 17; the files don't pin a version) and the Android SDK with platform 36, build-tools 36.0.0 and NDK 27.1.12297006 (`android/build.gradle`). `ANDROID_HOME` is already set on this PC.

**Backend**
```powershell
cd C:\projects\health-peek\mental-health-backend
py -3.12 -m venv venv
.\venv\Scripts\Activate.ps1
pip install -r requirements.txt          # full install: local AI models + Whisper voice (large, includes torch)
# or the lighter set Render uses (CPU torch, no Whisper):
# pip install -r requirements-deploy.txt
Copy-Item .env.example .env
```
Fill these in `.env`:
- `DATABASE_URL`: defaults to `mongodb://localhost:27017` if left unset.
- `DATABASE_NAME`, `JWT_SECRET` and `DEBUG` (`true` turns on auto-reload).
- `GROQ_API_KEY`: without it, the AI companion is unavailable.
- Add `DISABLE_AI_MODELS=true` to skip downloading the HuggingFace and Whisper models at startup. This one isn't in `.env.example`, but `main.py` reads it.

Two lines in `.env.example` do nothing: the code doesn't read `PORT` (the port is fixed at 8000 in `app/core/config.py`) or the `GOOGLE_*` values.

**Web frontend**
```powershell
cd C:\projects\health-peek\mental-health-frontend
npm install
```
You don't need a `.env` here. `src` reads only `REACT_APP_API_URL`, and it falls back to `http://localhost:8000`. `npm run build` uses the committed `.env.production`.

**Mobile app**
```powershell
cd C:\projects\health-peek\mental-health-app
npm install
```
Then edit `src\config\index.js`. For Android, `DEV_API_URL` is hardcoded to an old LAN IP (`10.83.170.174:8000`). Change it to your PC's current IP (run `ipconfig` to find it).

## Start it
**Terminal 1: database.** Do this only for a local MongoDB; skip it if `DATABASE_URL` points to Atlas. Run in an admin PowerShell:
```powershell
net start MongoDB
```

**Terminal 2: backend**
```powershell
cd C:\projects\health-peek\mental-health-backend
.\venv\Scripts\Activate.ps1
python main.py
```
You should see `Uvicorn running on http://0.0.0.0:8000`. Check that http://localhost:8000/health returns `healthy`; the API docs are at http://localhost:8000/docs.
(This also works: `uvicorn main:app --reload --host 0.0.0.0 --port 8000`.)

**Terminal 3: web frontend**
```powershell
cd C:\projects\health-peek\mental-health-frontend
npm start
```
You should see http://localhost:3000 open in your browser. Sign up and log in, then paste the contents of `C:\projects\health-peek\test-chats\sample_whatsapp.txt` into Bulk Import.

**Terminals 4 and 5: Android app** (phone over USB/ADB, or an emulator)
```powershell
cd C:\projects\health-peek\mental-health-app
npm start                 # terminal 4: Metro bundler
```
```powershell
cd C:\projects\health-peek\mental-health-app
npm run android           # terminal 5: builds and installs the app
```
Debug builds call `DEV_API_URL`. Release builds call the production API, https://health-peek-2.onrender.com.

**All-in-one alternative** (from the root `package.json`):
1. Run `npm install` once in `C:\projects\health-peek` to get `concurrently`.
2. Activate the backend venv: `.\mental-health-backend\venv\Scripts\Activate.ps1`.
3. Run `npm run dev`.

This starts the backend (`uvicorn --reload --port 8000`, reachable only on localhost), the frontend and Metro together. It doesn't start MongoDB or install the Android app.

## Everyday commands
| Task | Folder | Command |
| --- | --- | --- |
| Backend check | backend | `python test_recommendations.py` (a script that prints its results) |
| Frontend tests | frontend | `npm test` (watch mode) |
| Frontend production build | frontend | `npm run build` (creates `build\`) |
| Mobile tests / lint | app | `npm test` / `npm run lint` |
| Deploy frontend | — | Push to `main` with changes under `mental-health-frontend\`. GitHub Actions (`.github/workflows/deploy.yml`) builds the site and publishes it to GitHub Pages: https://manisharai01.github.io/health-peek |
| Deploy backend | — | Render, set up per `mental-health-backend\render.yaml`. It builds with `pip install -r requirements-deploy.txt` and starts with `uvicorn main:app --host 0.0.0.0 --port $PORT`. Set `DATABASE_URL` and `GROQ_API_KEY` in the Render dashboard (`render.yaml` also asks for `GOOGLE_*`, but the code doesn't use them). The repo doesn't record how the Render service is linked to it. |

`keep-alive.yml` pings https://health-peek-2.onrender.com/health every 5 minutes so the free Render instance doesn't sleep.

## If it doesn't start
- **The backend stops with `Failed to connect to MongoDB`.** It won't start without the database. Start MongoDB, or fix `DATABASE_URL` (for Atlas, also allow your IP in the Atlas dashboard).
- **The first backend start is very slow.** Without `DISABLE_AI_MODELS=true`, it downloads the HuggingFace emotion models and Whisper; SETUP_GUIDE says this is 2–3 GB and takes 5–10 minutes.
- **The phone app can't reach the API.** `DEV_API_URL` must be your PC's LAN IP, and the backend must listen on `0.0.0.0`. `python main.py` does; the root `npm run start:backend` doesn't.
- **Port in use.** Ports 3000 and 8000 are the usual clashes, and the ErrorDetector dashboard also uses 3000. Find the process with `netstat -ano | findstr :3000`, then stop it with `taskkill /PID <PID> /F`.

---

## ErrorDetectorExtension (separate project)
**Invisible Errors Detector** is a static-analysis engine with a CLI (`ied`), a VS Code extension, an LSP server and a Next.js dashboard. It has its own git repo (`origin`: github.com/manisharai01/ErrorDetectorExtension), which health-peek's git doesn't track. `DEMO.md` there has a full walkthrough.
It needs Node 18 or newer (20 recommended); the extension needs VS Code 1.85 or newer.

```powershell
cd C:\projects\health-peek\ErrorDetectorExtension
npm ci
npm run build
npm test                                        # 432 tests
node packages\cli\bin\ied.js scan demo          # per-file findings for the demo folder
node packages\cli\bin\ied.js project demo       # import cycles, broken imports, duplicates, unused exports
```
- **VS Code extension:** open the `ErrorDetectorExtension` folder itself in VS Code and press **F5** (Run Extension). Or run `npm run package:vscode`, then `code --install-extension packages\vscode\invisible-errors-detector-0.1.0.vsix`.
- **Dashboard:** run `npm run build:next -w packages/dashboard`, then `npm run start -w packages/dashboard -- -p 3000`, and open http://localhost:3000. This clashes with the web frontend, so pick another `-p` if that is running. The data is in `packages\dashboard\ied-dashboard.db`.
- **`ied ai …` commands** need `$env:ANTHROPIC_API_KEY` to be set.
