# ChatX Deployment Guide

## 1. Required External Credentials & Secrets

Before deploying to production, provision and configure the following secrets (never commit them to git):

### Firebase Authentication & Cloud Firestore (`AUTH_MODE=firebase`, `FIRESTORE_SYNC_ENABLED=true`)
1. Create a Firebase project in the Firebase Console and enable **Cloud Firestore** (`(default)` database).
2. Go to **Authentication -> Sign-in method -> Email/Password** and enable **Email/Password** (leave Google & Phone disabled).
3. Under **Authentication -> Settings -> Authorized domains**, add your production domain (e.g. `chatx.your-domain.com`), `localhost`, and `127.0.0.1`.
4. Deploy Firestore Security Rules & Indexes (`firebase.json`, `firestore.rules`, `firestore.indexes.json`):
   ```bash
   npx -y firebase-tools@latest deploy --only firestore:rules,firestore:indexes,auth --project <YOUR_PROJECT_ID>
   ```
5. Obtain & set:
   - `FIREBASE_PROJECT_ID`
   - `FIREBASE_WEB_API_KEY`
   - `FIRESTORE_SYNC_ENABLED=true`
   - `FIRESTORE_DATABASE_ID=(default)`
   - Service Account credentials (`GOOGLE_APPLICATION_CREDENTIALS=/path/to/service-account.json` locally, OR `FIREBASE_SA_CLIENT_EMAIL` + `FIREBASE_SA_PRIVATE_KEY` via `wrangler secret put` on Cloudflare Workers).

### Private Hugging Face Image Storage (Required for `STORAGE_MODE=huggingface`)
1. Create a **Private Dataset** repository on Hugging Face (e.g. `your-org/chatx-ephemeral-media`).
2. Generate a fine-grained Access Token with write permission scoped only to that repository.
3. Obtain:
   - `HF_TOKEN`
   - `HF_REPO_ID` (e.g. `your-org/chatx-ephemeral-media`)
   - `HF_REPO_TYPE=dataset`
   - `MEDIA_SIGNING_SECRET` (generate via `openssl rand -hex 32`)
   *(Alternative: set `STORAGE_MODE=r2`, uncomment `r2_buckets` in `wrangler.jsonc`, and create an R2 bucket `chatx-ephemeral-media`.)*

### WebRTC TURN & Group Video SFU (Required for restrictive NATs & multi-party video)
- `TURN_URLS` (e.g. `turn:turn.your-domain.com:3478,turns:turn.your-domain.com:5349`)
- `TURN_SHARED_SECRET` (coturn `use-auth-secret` shared secret)
- `SFU_PROVIDER` (`livekit` or `cloudflare-calls`)
- If `livekit`: `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`
- If `cloudflare-calls`: `CF_CALLS_APP_ID`, `CF_CALLS_APP_SECRET`

### Admin Access (Optional)
- `ADMIN_EMAILS`: Comma-separated Firebase email addresses granted the `admin` role upon registration/login.
- `ADMIN_UIDS`: Optional comma-separated Firebase UIDs.

---

## 2. Deploy Backend + Web PWA to Cloudflare Workers

```bash
npm install
npx wrangler login
npx wrangler d1 create chatx-db
# Update database_id in wrangler.jsonc, then migrate:
npx wrangler d1 migrations apply chatx-db --remote

# Configure production secrets
npx wrangler secret put FIREBASE_PROJECT_ID
npx wrangler secret put FIREBASE_WEB_API_KEY
npx wrangler secret put HF_TOKEN
npx wrangler secret put HF_REPO_ID
npx wrangler secret put MEDIA_SIGNING_SECRET
npx wrangler secret put TURN_URLS
npx wrangler secret put TURN_SHARED_SECRET
npx wrangler secret put LIVEKIT_URL
npx wrangler secret put LIVEKIT_API_KEY
npx wrangler secret put LIVEKIT_API_SECRET
npx wrangler secret put ADMIN_EMAILS

# Generate Wrangler types and deploy
npx wrangler types
npx wrangler deploy
```

## 3. Android & iOS Builds (Capacitor)

```bash
cd mobile/capacitor
npm install
npx cap add android
npx cap add ios
# Merge mobile/capacitor/android-permissions.xml into android/app/src/main/AndroidManifest.xml
# Merge mobile/capacitor/ios-Info.plist.snippet into ios/App/App/Info.plist
# Set server.url in capacitor.config.json to your deployed HTTPS Worker URL for remote API/WS access
npx cap sync
npx cap open android   # Build APK/AAB in Android Studio
npx cap open ios       # Build IPA in Xcode
```

## 4. Windows / macOS / Linux Desktop Build (Electron)

```bash
cd desktop/electron
npm install
CHATX_DESKTOP_URL=https://your-chatx-worker-url.workers.dev npm start
# Package installer:
npm run build:win
```
