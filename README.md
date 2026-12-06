# Cogline WA Gateway

Self-hosted multi-project WhatsApp OTP and notification gateway powered by Node.js, Express, and Baileys.

<p>
  <img src="https://img.shields.io/badge/Node.js-20+-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js" />
  <img src="https://img.shields.io/badge/Express-4.x-000000?style=flat-square&logo=express&logoColor=white" alt="Express" />
  <img src="https://img.shields.io/badge/Baileys-6.x-25D366?style=flat-square&logo=whatsapp&logoColor=white" alt="Baileys" />
  <img src="https://img.shields.io/badge/License-TODO-lightgrey?style=flat-square" alt="License" />
</p>

## Key Features

- **Multi-Session Management:** Create, start, logout, and delete multiple WhatsApp sessions (`GET/POST/DELETE /api/sessions`) from one gateway instance.
- **QR Code Pairing & 1-Click Number Reset:** Built-in web dashboard to scan QR codes, monitor real-time connection status, and reset/switch numbers (`POST /api/sessions/:id/logout`).
- **Unified Send Endpoint:** Accepts both standard JSON and Fonnte-compatible payload fields (`target`/`phone`/`to`, `message`/`text`) via `POST /api/send`.
- **Sequential Queue & Health Monitoring:** Per-session message queue, delivery logs (`GET /api/logs`), and service health endpoint (`GET /health`).
- **API & Dashboard Authentication:** Protected by `X-API-Key`, `Authorization: Bearer`, or `X-Admin-Password` loaded strictly from `.env`.

## Tech Stack

- **Runtime:** Node.js
- **Framework:** Express
- **WhatsApp Client:** `@whiskeysockets/baileys`, `qrcode`
- **Logging & Config:** `pino`, `dotenv`, `cors`

## Screenshots

> **TODO:** Add screenshots in `docs/screenshots/*.png` (dashboard QR pairing, session status, and delivery logs).

## Installation & Running

1. Clone the repository:
   ```bash
   git clone https://github.com/albar-syahrurrachman/cogline-wa-gateway.git
   cd cogline-wa-gateway
   ```
2. Install dependencies:
   ```bash
   npm install
   ```
3. Configure environment variables:
   ```bash
   cp .env.example .env
   ```
   Fill in `PORT`, `API_KEY`, `ADMIN_PASSWORD`, and `SEND_DELAY_MS` in `.env`.
4. Start the server:
   ```bash
   npm start
   ```
   For development with auto-reload:
   ```bash
   npm run dev
   ```
5. Open your configured server URL in a browser to sign in and scan the WhatsApp QR code.

## Project Structure

```text
cogline-wa-gateway/
├── public/          # Admin web dashboard UI
├── src/
│   ├── server.js    # Express API routes & auth middleware
│   └── ...          # Baileys session & queue manager
├── .env.example     # Environment variable template
├── .gitignore
└── package.json
```

## License

**TODO:** Add a `LICENSE` file (e.g., MIT or Proprietary).
