# Daily Placement Boost

Daily Placement Boost is a Node.js app that sends one short placement-prep email every day.

Each email includes:
- a focused study task
- a quick revision topic
- an interview tip
- a DSA problem link
- a YouTube tech link
- a ByteByteGo link
- a daily.dev link
- one extra tech resource

## How It Works

1. Reads config from `.env`
2. Fetches text from `SOURCE_URLS`
3. Generates the main email body with OpenRouter
4. Appends a curated resource pack
5. Sends the email through Resend
6. Falls back to a built-in study email if AI fails

## Tech Stack

- Node.js
- native `fetch`
- OpenRouter
- Resend

## Run Locally

1. Copy the env file:

```powershell
Copy-Item .env.example .env
```

2. Fill these values in `.env`:
- `TARGET_EMAIL`
- `EMAIL_FROM`
- `RESEND_API_KEY`
- `OPENROUTER_API_KEY`
- `DAILY_SEND_TIME`

3. Start the app:

```powershell
npm start
```

## Endpoints

- `GET /preview` previews the email
- `GET /send-now` sends the email immediately
- `GET /health` returns server status

## Important Config

- `OPENROUTER_MODEL`: model used for generation
- `TIMEZONE`: schedule timezone
- `SOURCE_URLS`: comma-separated study links
- `DAY_NUMBER`: increments after successful sends
- `USE_DUMMY_EMAIL=true`: sends a fixed test email

## Notes

- If OpenRouter fails, the app still sends a fallback email.
- Scheduling works only while the Node process is running.
- No external npm packages are required.
