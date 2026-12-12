# @offline-sync/protocol

Types, error codes and runtime validators for the OfflineSync sync protocol v1 (`POST /sync/push`, `GET /sync/pull`, `GET /sync/status`). Zero dependencies.

Use it to implement the protocol in a TypeScript backend (Express, NestJS, …) or to validate messages in tests. The normative specification is [docs/architecture/05-sync-protocol.md](../../docs/architecture/05-sync-protocol.md).

```ts
import { validatePushRequest } from '@offline-sync/protocol';

const parsed = validatePushRequest(await req.json(), 500);
if (!parsed.ok)
  return res
    .status(400)
    .json({ error: { code: 'MALFORMED_REQUEST', message: parsed.error, retryable: false } });
```

MIT licensed.
