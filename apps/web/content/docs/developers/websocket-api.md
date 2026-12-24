AI tasks run over a WebSocket so you get progress as it happens. Connect to the WebSocket URL from `config.json` with your ID token:

```
wss://<websocket url>?token=<id token>
```

The connection is refused with 401 (bad token), 403 (account closed) or 429 (more than 30 connection attempts a minute). Connections last up to about 2 hours; reconnect if one drops. A task keeps running if you disconnect; fetch its result with `GET /projects/{projectId}/generations`.

## Messages you send

Every message is JSON with an `action`.

### generate

Starts a task (chat or agent, Codaq decides).

```json
{ "action": "generate", "projectId": "p_123", "prompt": "Add a contact form", "model": "auto", "autonomy": "ask" }
```

| Field | Notes |
| --- | --- |
| `projectId` | Required |
| `prompt` | 1–8,000 characters |
| `model` | `auto` (default) or a model id from `GET /me` |
| `autonomy` | `ask` (default) or `auto` for autonomous mode |
| `fixError` | Optional error text (up to 4,000 characters) when asking for a fix |

### steer

Sends a message to a running task. It's read before the agent's next step, and it's also how you answer a `question`.

```json
{ "action": "steer", "generationId": "g_456", "clientId": "m-1", "text": "Use blue for the buttons" }
```

### stop

```json
{ "action": "stop", "generationId": "g_456" }
```

### permission

Answers a `permission_request`.

```json
{ "action": "permission", "generationId": "g_456", "requestId": "r_789", "decision": "approved" }
```

`decision` is `approved` or `denied`.

### secret

Answers a `secret_request`. The value is stored encrypted in the project's environment variables and never sent to the model. Send `null` to skip.

```json
{ "action": "secret", "generationId": "g_456", "requestId": "r_790", "value": "sk_test_..." }
```

## Events you receive

Each event has a `type` and usually a `generationId`.

| Type | Meaning |
| --- | --- |
| `status` | Progress: the model chosen, the plan, a step starting or finishing |
| `delta` | A piece of streamed text or file content |
| `balance` | Your new balance after charges |
| `permission_request` / `permission_resolved` | The agent asks to do something, and the answer |
| `question` / `question_resolved` | The agent asks a question with `options`; answer with `steer` |
| `secret_request` / `secret_resolved` | The agent asks for an API key (`name`, `description`, `link`, `expiresAt`), and whether it was saved |
| `steer_ack` | Your steer message was received |
| `notice` | Information, such as an expired request |
| `done` | The task finished: `chargedMicro`, `balanceMicro`, `files` (the files that changed), `mode` (`chat` or `agent`), `message` (the reply or summary), `security` (scan findings), `checks` and `intent` |
| `error` | The task couldn't start or stopped: `code` and `message` |

Error codes sent over the WebSocket include `INSUFFICIENT_BALANCE`, `AGENT_NOT_IN_PLAN`, `MODEL_NOT_IN_PLAN`, `INVALID_MODEL`, `TOO_MANY_CONCURRENT`, `RATE_LIMITED`, `ACCOUNT_BLOCKED`, `ACCOUNT_FLAGGED`, `LOOP_DETECTED`, `CAPACITY`, `FREE_CAPACITY`, `CONTENT_BLOCKED`, `FEATURE_DISABLED`, `AGENT_ERROR` and `TASK_INTERRUPTED`. See [Error codes](/docs/developers/error-codes).
