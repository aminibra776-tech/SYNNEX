# SYNNEX ENGINEERED BY SORA.

SYNNEX is an academic collaboration application built with React, Vite, Capacitor and Supabase. It supports class membership, announcements, discussions, replies, deadlines and a private class resource vault.

The **Synnex 2.0 interface** adds an animated orbital workspace hub, class switching in the top bar and focused full-screen workspaces. This is a presentation and navigation upgrade: existing authentication, Supabase data, membership roles, and academic modules remain the same.

## Architecture

- **Web client:** React + Vite.
- **Android client:** Capacitor Android wrapper around the same web application.
- **Authentication and data:** Supabase Auth, Postgres Row Level Security and Storage.
- **Authorization:** class membership and moderator checks enforced by Postgres policies. Privileged helper functions live in the unexposed `private` schema.
- **Class provisioning:** authenticated RPC functions create a class and its initial representative membership atomically. Joining requires redeeming an invite code.
- **Storage:** objects are isolated by class UUID and protected by Storage RLS. A server-side quota check enforces a 1 GiB class cap.
- **Content integrity:** announcement, discussion, reply and resource uploader labels are derived from the authenticated database identity, not trusted from client input.
- **SYNNEX AI:** a Supabase Edge Function verifies the signed-in user and approved class membership, then reads a bounded snapshot of that class's announcements, deadlines, discussions, replies and resource metadata through the caller's JWT so existing Postgres RLS policies remain in force. Gemini receives this read-only context; uploaded resource file contents are not included.

The browser/mobile client uses only the Supabase publishable key. Never place a Supabase secret or service-role key in Vite variables or Android assets. Store `GEMINI_API_KEY` only as a Supabase Edge Function secret, never in browser code, Vite variables, GitHub source files or Android assets.

## Local development

Requirements: Node.js 24+, Java 21 and Android SDK for native builds.

```bash
npm ci
npm test
npm run lint
npm run build
npm run dev
```

To sync and run on a connected Android device:

```bash
npm run android:run
```

## Database changes and tests

- Apply SQL migrations in `supabase/migrations` in ascending version order.
- `supabase/tests/security_regression.sql` is a rollback-only integration test for class creation, invite redemption, membership escalation, profile visibility, storage authorization and anonymous access. Run it against a disposable/test Supabase database using a privileged database connection:

```bash
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/security_regression.sql
```

- `npm test` runs source-level security contract checks.
- `npm run check` runs regression tests, lint and the production web build.

Do not run experimental migrations against production before reviewing their effects and validating them against a test database.

## Android builds

The regular GitHub Actions workflow runs dependency audit, source-level regression tests, Oxlint, Vite build, Capacitor sync and a debug APK build on pushes and pull requests.

### Signed release build

Release signing keys are intentionally not stored in this repository. Before triggering `.github/workflows/release-android.yml`, create a dedicated Android upload/release keystore and save these repository Actions secrets:

- `ANDROID_KEYSTORE_BASE64`: base64-encoded keystore file.
- `ANDROID_KEYSTORE_PASSWORD`: keystore password.
- `ANDROID_KEY_ALIAS`: key alias.
- `ANDROID_KEY_PASSWORD`: key password.

Keep an encrypted offline backup of the keystore and its passwords. Losing the signing key can prevent future updates to the same Android application identity. Never commit the keystore or its passwords.

Example key creation (run locally and keep the output private):

```bash
keytool -genkeypair -v -keystore synnex-release.jks -alias synnex-release -keyalg RSA -keysize 4096 -validity 10000
base64 -w 0 synnex-release.jks
```

On Windows PowerShell, use the same `keytool` command, then copy the Base64 value to the clipboard:

```powershell
[Convert]::ToBase64String([IO.File]::ReadAllBytes("synnex-release.jks")) | Set-Clipboard
```

Add the four values under **GitHub → Settings → Secrets and variables → Actions**. Then run the release workflow manually from GitHub Actions. It builds a signed APK and Android App Bundle (AAB), verifies the APK signature and uploads both as workflow artifacts.

## Security notes

- RLS is enabled on all application tables.
- Direct membership inserts are disabled; membership requests must use the invite-code RPC.
- Internal authorization helpers are not exposed in the public API schema.
- Authenticated clients do not receive TRUNCATE, REFERENCES or TRIGGER privileges on application tables.
- Class storage quota is checked using Storage object metadata, not client-reported file sizes.
- Leaked-password protection is a Supabase Auth dashboard feature and depends on the Supabase plan. It is currently not enabled on the linked Free project.
