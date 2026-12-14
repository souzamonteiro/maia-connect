# References for Validation Before Implementation
- https://developers.facebook.com/docs/whatsapp/cloud-api/ — official Meta contract, webhooks, messages, templates, and versions.
- https://developers.facebook.com/docs/whatsapp/embedded-signup/ — onboarding and coexistence when eligible.
- https://business.whatsapp.com/policy — messaging policy.
- https://owasp.org/www-project-application-security-verification-standard/ — security requirements.
- https://owasp.org/www-project-top-10-for-large-language-model-applications/ — LLM risks.
- https://www.gov.br/anpd/pt-br — LGPD guidance.

Reference links, not an up-to-date audit. Agents must verify current documentation and record version/date and limitations before real integration. Maia RAG, Edge, and Meet contracts depend on inspecting their respective projects.

## F2 ingress references verified on 2026-12-10

- [Meta Webhooks setup and payload validation](https://developers.facebook.com/docs/graph-api/webhooks/getting-started/) documents verification query parameters and the SHA-256 app-secret signature.
- [WhatsApp incoming webhook payload](https://developers.facebook.com/documentation/business-messaging/whatsapp/reference/webhooks/whatsapp-incoming-webhook-payload) defines the WABA entry ID and business phone number ID used to resolve routes.
- [Graph API overview](https://developers.facebook.com/docs/graph-api/) lists v27.0. The inbound webhook does not make versioned Graph API requests. The outbound version and permissions must be confirmed for the staging app before enabling sends.

## Twilio Sandbox references verified on 2026-12-14

- [Sandbox setup and the customer service window](https://www.twilio.com/docs/whatsapp/sandbox)
- [Signed form callbacks and URL validation](https://www.twilio.com/docs/usage/security)
- [Inbound messaging webhook fields](https://www.twilio.com/docs/messaging/guides/webhook-request)
- [Messages resource and status callback fields](https://www.twilio.com/docs/messaging/api/message-resource)
