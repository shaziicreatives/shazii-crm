# Ultimate Esthetics WhatsApp booking bridge

The AI auto-reply can check the clinic's doctors and future slots, then create a
pending appointment request after the customer explicitly confirms the exact
date and time. The CRM uses the same server-side `generateReply` and
`engineSendText` path for each configured AI provider; connector credentials
are never sent to the model or browser.

Configure these values on the `shazii-crm-preview` Cloudflare Worker:

- `UE_BASE_URL`: the HTTPS origin for the Ultimate Esthetics Pages project.
- `ULTIMATE_ESTHETICS_CONNECTOR_TOKEN`: the same secret value configured as
  `AI_AGENT_CONNECTOR_TOKEN` on the Pages project. Do not commit the value.

The CRM posts to `/api/agent/booking` with a Bearer token and one of the portal's
supported actions (`doctors`, `slots`, or `book`). A successful `book` response
must contain an appointment with `status: "pending"`; the assistant must never
describe that request as confirmed. Portal-side slot validation remains
authoritative, including duplicate-booking protection.

No Worker deployment is part of this source change. Apply the secrets and
verify the preview Worker and Pages project before deploying.
