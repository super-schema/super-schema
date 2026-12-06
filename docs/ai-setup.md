# AI assistant setup

Natural-language entity creation and field suggestions call the AI endpoint configured by a platform administrator in **Admin > AI**. Domain and entity context is sent to that endpoint.

## Providers

| Provider | Configuration | Request |
| --- | --- | --- |
| Ollama | Server root and optional model (default llama3) | POST /api/generate |
| vLLM / OpenAI-compatible | Server root and optional model | POST /v1/completions |
| Custom | Full Chat Completions endpoint and required model | POST to the exact endpoint |

Ollama and vLLM base URLs have trailing slashes and /v1 removed. Custom endpoints retain their path and non-secret query parameters, including API-version parameters.

## Custom integration

1. Select **Custom provider** and enter the full endpoint, for example https://gateway.example.com/v1/chat/completions.
2. Enter the model identifier accepted by the integration.
3. Optionally enter a bearer API key. For other authentication schemes, project IDs, or organization IDs, supply **Additional headers** as a JSON object with string values.
4. **Test connection** submits a small chat request using the current form values. It checks endpoint, model, and authentication together and may consume a small number of tokens.
5. **Save** makes the configuration available to entity creation, field suggestions, and AI import enhancement.

Custom generation omits `temperature` by default, matching the connection test, because some models reject sampling parameters. Internal callers can explicitly supply a temperature for endpoints that support it.

Custom integrations must implement the [OpenAI Chat Completions request and response format](https://developers.openai.com/api/reference/resources/chat). Other protocols or automatic OAuth token exchange require an adapter. Custom requests and their connection tests time out after 30 seconds. Ollama/vLLM model-list tests time out after 3 seconds. Custom requests and connection tests do not follow redirects.

## Credentials

Custom keys and integration headers are encrypted at rest using the existing secret-box mechanism: SECRETS_ENCRYPTION_KEY, falling back to AUTH_SECRET / NEXTAUTH_SECRET. Reads return presence flags; saved secrets are never shown in the form or included in audit entries.

- Leave credential fields blank to keep the saved values for the same endpoint.
- Enter {} in Additional headers to clear the headers.
- Choose **Remove saved credentials on save** to clear the saved key and headers.
- Changing endpoint or provider discards its saved credentials. Enter credentials again for the new endpoint.
- A saved custom endpoint never receives AI_API_KEY implicitly.
- Place secrets in credential fields or headers; URL credentials, secret query parameters, and fragments are rejected.

Deploy the additive credentials migration before using the updated application:

    npm run db:deploy

## Environment configuration

| Variable | Meaning |
| --- | --- |
| AI_PROVIDER | ollama, vllm, or custom (case-insensitive) |
| AI_BASE_URL | Server root for Ollama/vLLM; full endpoint for custom |
| AI_MODEL | Model identifier, default llama3 for Ollama/vLLM; required for custom |
| AI_API_KEY | Optional bearer token for environment configuration and legacy provider overrides |
| OLLAMA_HOST | Ollama fallback when AI_BASE_URL is unset; accepts host:port or a URL |
| OPENAI_BASE_URL | vLLM fallback when AI_BASE_URL is unset |

OPENAI_API_KEY and ANTHROPIC_API_KEY are not read automatically.

A complete saved configuration wins over the environment. Otherwise AI_PROVIDER plus AI_BASE_URL applies, followed by the Ollama/vLLM fallback. If the database cannot be read, the environment decides. If saved credentials cannot be decrypted, AI is unavailable until the credentials are repaired. **Clear saved settings** removes the override and its credentials.

Changes are audited with provider, URL, and model only. Editing the endpoint requires ai.manage (a platform administrator); the server fetches the configured HTTP(S) address.

## How on-device entity authoring works

With the built-in engine (Chrome's on-device model), Super Schema runs entity authoring itself. The model is asked only where judgment is
needed. All of it happens in the browser, and nothing the person types leaves the device.

- **Super Schema MCP.** Every step is a named Super Schema operation: enterprise field and entity search, field usage, dictionary lookup,
  reading the entity, and staging edits. The model is reached only through one operation, and its answer must be one of the values the other
  operations returned. So it never invents an enterprise field or a type. Each phrase records the operations it ran (shown in Admin › AI
  bench, playground).
- **Usage ranking.** When two enterprise fields match equally well, the one more enterprise entities use wins. Usage never turns a weak match
  into a confident one and never overrides a stated or implied type.
- **One lookup.** When no candidate fits, the model may suggest one different search term instead of picking. Super Schema searches, and the
  model picks once more from the new candidates.
- **Where a field came from.** In the review, each generated field is labelled *Enterprise match*, *AI suggestion* or *From your
  description*. Enterprise matches show where they are used ("Used in 40 enterprise entities: Customer, Account, +38"). The labels are not
  saved.
- **A description that names no fields** ("create a customer entity") opens the review with a choice, *Fields from*:
  - **Enterprise model.** Super Schema proposes the fields of the closest enterprise entities and the model drops the ones that do not fit.
    This is unavailable with "No enterprise model", "Enterprise search unavailable" or "No close enterprise entity".
  - **AI suggestions.** The model proposes fields and Super Schema matches each one to the enterprise model. This is unavailable with
    "On-device model unavailable".

  Switching regenerates the list. If the list was edited, the person is asked first.

Admin › AI bench scores this on uploaded eval sets (tenant data is never stored): enterprise matching, with usage ranking on or off, and
whole-entity proposals in both modes.
