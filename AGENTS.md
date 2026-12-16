# Claw Messenger plugin for OpenClaw

## What This Is

OpenClaw channel plugin that gives your AI agent a real phone number with iMessage, RCS, and SMS support. No Mac hardware required. $5/mo for 250 messages.

## Quick Setup

1. Install: `openclaw plugins install npm:@emotion-machine/claw-messenger`
2. Get your API key from https://clawmessenger.com/dashboard
3. Add to your OpenClaw config:
   ```json
   {
     "channels": {
       "claw-messenger": {
         "enabled": true,
         "apiKey": "cm_live_YOUR_KEY",
         "serverUrl": "wss://claw-messenger.onrender.com",
         "preferredService": "iMessage"
       }
     }
   }
   ```
4. Restart: `openclaw gateway restart`
5. Check `GET https://claw-messenger.onrender.com/api/agent/readiness` with the API key in the `Authorization: Bearer` header.
6. Continue only when the coarse response says `ready: true`; otherwise restart the gateway and check again.
7. Send a test message to a controlled phone and verify its reply reaches the agent.

## Key Files

- `src/channel.ts`: main channel plugin (WebSocket connection, message handling)
- `src/index.ts`: registers the four tools (status, switch service, create group, diagnose)
- `scripts/cm-test.ts`: CLI test tool for WebSocket messaging

## Build & Test

```bash
npm install
npm run build
CM_API_KEY=cm_live_xxx npx tsx scripts/cm-test.ts ping
CM_API_KEY=cm_live_xxx npx tsx scripts/cm-test.ts send +15551234567 "Hello from my agent"
```

## Common Tasks

- **Send a message**: Use OpenClaw's own message sending on the `claw-messenger` channel, with the phone number as the target
- **Create a group**: Use `claw_messenger_create_group` with `participants` array and `text`
- **Check connection**: Use `claw_messenger_status`
- **Find out why texts fail**: Use `claw_messenger_diagnose`
- **Switch service**: Use `claw_messenger_switch_service` to toggle between iMessage/RCS/SMS

## Architecture

The plugin opens a WebSocket to Claw Messenger and uses it to send texts and receive replies. You need no Mac and no public webhook address.

## Links

- Website: https://clawmessenger.com
- Pricing: https://clawmessenger.com/pricing
- Parent company: https://emotionmachine.com
