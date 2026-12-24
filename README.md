# Adena dApp Examples

Live demo: https://onbloc.github.io/dapp-example

Examples for integrating the Adena wallet from a dApp, on two platforms:

| Route | Platform | Transport |
| --- | --- | --- |
| `/` | Web | Provider injected by the Adena browser extension (`window.adena`) |
| `/mobile` | Mobile | Adena Mobile deep links (`adena://request`), or the relay after connecting once (`adena://pair`) |
| `/mobile/example` | Mobile | Quick test links and QR codes (`dev.gnoswap`, `gnoland-1`, `onyx-1`) |

Switch between them with the **Web / Mobile** toggle in the header. Every execution (inputs, request, result) is saved to the **History** drawer in `localStorage`, and can be loaded back into its form. The header also switches between the light (default) and dark themes.

<p>
  <img src="./resources/screenshot-web.png" width="640" alt="Web examples" />
  <img src="./resources/screenshot-mobile.png" width="200" alt="Mobile examples" />
</p>

## Getting started

```bash
npm install
npm run dev         # http://localhost:5173
npm run dev:https   # https on the LAN, for testing callbacks from a phone
npm test
npm run build       # outputs dist/ (base path /dapp-example/)
```

Every push to `main` is tested, built and published to GitHub Pages by `.github/workflows/pages.yml`; pull requests are tested and built only. Run it by hand from the Actions tab (*Pages* → *Run workflow*).

## Project structure

```
src/
  app/                 Router, app shell (header, platform switch, history drawer) and theme
  config/              Network presets (Gno, AtomOne)
  core/                Action model, shared field helpers, Gno message builders
  features/
    actions/           Generic action card: renders fields and templates, runs or opens a deep link, records history
    history/           localStorage-backed history store and drawer
    web/               window.adena wrappers, Cosmos sign doc builders, qeval, web actions
    mobile/            Deep link protocol, callback handling, connected session, mobile actions and templates
      relay/           Relay connection through `@adena-wallet/sdk/mobile`, recorded in the history
  lib/                 Storage, base64url, JSON, address and platform helpers
  ui/                  Design system primitives and styles
```

Each example is a declarative `ActionDef` (fields, defaults, optional templates, and either `run` or `build`). Adding an example means adding one object to `features/web/actions` or `features/mobile/actions`.

## Web: extension provider

```ts
await window.adena.AddEstablish('My dApp');
const account = await window.adena.GetAccount();

await window.adena.DoContract({
  messages: [{
    type: '/vm.m_call',
    value: { caller: account.data.address, send: '', pkg_path: 'gno.land/r/demo/counter', func: 'Increment', args: [] },
  }],
  gasFee: 1,
  gasWanted: 3000000,
});
```

The Cosmos / AtomOne examples use the Keplr-compatible `window.adena.cosmos` namespace (`enable`, `getKey`, `signDirect`, `signAmino`, `getOfflineSignerAuto`).

VM Query Eval calls the RPC `vm/qeval` query directly. When the page is served over https, an `http://` RPC is blocked by the browser as mixed content, and the node must allow CORS.

## AI chat

`/ai` signs in with `SignArbitrary` and streams a chat from the service set in `VITE_AI_SERVICE_URL`.

- Transaction proposals and answer cards are the `artifact` of a tool message, told apart by its top-level `kind`. Unknown kinds and unknown top-level fields are ignored. A proposal with an unknown message type, message field or `schema_version` is not offered for signing.
- `context.cards` lists the cards the page can draw: `insufficient_balance`, `token_price`, `exchanges`, `realms`, `deposit_address` and `input_request`.
- `deposit_address` shows the connected wallet's own address. The address of the service is only compared with it.
- `input_request` is a form for a missing value or an unclear request. The answers are sent as an ordinary message, `request`, an empty line and one `label: value` line per field, or only the chosen value when `request` is `null`. The page shows the whole message before it is sent, and refuses forms with hidden characters and answers that hold a seed phrase or private key. The form keeps its answers until the service has the message, so a failed send can be repeated.
- When a run ends before its question shows up, the page reads the thread. A question the service has is shown as sent, and one it does not have can be sent again. If the read fails, sending waits for **Check again** or for the user to accept that it may be asked twice. If another draft was typed meanwhile, the question is kept beside it.
- Progress steps arrive as `custom` stream events. Each event replaces the previous list, and the steps are hidden once the answer starts.
- **Simulated** is shown only when a proposal has `verification`. It does not mean that the transaction is safe or that it will succeed.
- `DoContract` answers once a node accepted the transaction, not once a block ran it. The page looks the hash up over RPC and only then sends `confirmed` or `failed` to `PUT /session-reviews/{thread_id}/{proposal_id}`. An outcome it cannot prove is not reported. That includes `TRANSACTION_REJECTED`, which Adena also returns when its window is closed during the broadcast.
- When that answer has `can_continue: true`, the page starts one run with no message and `context.finished_proposal`, and the AI replies to the result. The run counts against the daily limit. It is skipped when the user has asked something else or started a new chat meanwhile.
- **Check again** sends an expired proposal to `POST /session-reviews/{thread_id}/{proposal_id}/renewal`, which does not use a run. The page takes a `renewed` or `not_expired` answer only with the same id and messages and an expiry within the next hour. With `new_proposal_required` the question goes back into the input. A proposal that was handed to the wallet cannot be checked again.
- While a transaction may have been sent without a proven result, a warning stays above the question box, also after **New chat** or **Sign out**. It goes away once the chain has the result or the user confirms that they checked the wallet. It is not kept after a reload.
- The service deletes a thread 30 days after it was created.

## Mobile: deep link protocol v2

```
Request:  <base>?payload=<base64url(JSON payload)>[&session=<id>&mac=<tag>]
Response: <callback>#response=<base64url(JSON response)>
```

`<base>` is `adena://request` (default) or `https://adena.app/request`. The https form opens the wallet only once adena.app hosts its app-link files; until then, or without the app, the browser loads adena.app and its server receives the request in the URL (never the session key).

Every method but `connect` is authenticated with the session `connect` returned:

```
tag = base64url(HMAC-SHA256(base64url-decoded session.key, UTF-8 bytes of the exact payload query value))
```

```jsonc
// payload
{
  "version": 2,
  "id": "req-123",                       // echoed back as requestId
  "method": "connect",                   // connect | sign-transaction | sign-and-broadcast | sign-arbitrary
  "callback": "https://example.com/cb",  // https, plain ASCII host, no "#"; optional for sign-and-broadcast
  "dapp": { "name": "My dApp", "url": "https://example.com", "icon": "https://example.com/icon.svg" },
  "chainId": "gnoland-1",                // required for transactions
  "expiresAt": 1767225600000,            // epoch ms; required for every method but connect, at most 24 h ahead
  "params": {                            // transactions
    "messages": [],                      // 1..16 messages: /bank.MsgSend, /vm.m_call, /vm.m_run, /vm.m_addpkg
    "memo": "",
    "gasWanted": "100000",               // optional; kept only together with gasFee in the fee token
    "gasFee": "100000ugnot"
  }
  // sign-arbitrary: "params": { "signer": "g1...", "data": "Sign in", "purpose": "auth/SignIn" }
}

// response
{ "requestId": "req-123", "status": "success", "data": { "address": "g1...", "publicKey": {}, "chainId": "gnoland-1", "session": { "id": "...", "key": "..." } } }
{ "requestId": "req-123", "status": "failure", "error": { "code": "USER_REJECTED", "message": "User rejected the request" } }
```

- `sign-transaction` returns `{ signedTx, address }`; `sign-and-broadcast` returns `{ hash, height?, committed? }`. A broadcast whose outcome is unknown fails with `TRANSACTION_PENDING` and `data.hash`.
- `sign-arbitrary` signs `data` in the gno sign-data format with the callback origin bound in, and returns `{ signed, signature: { pubKey, signature } }`. It needs an https callback. Put a one-time nonce issued by your server in `data`, so a signature cannot be reused. `data` is 1 to 4096 UTF-8 bytes (no control character but the line feed); `purpose` is 1-64 ASCII letters, digits or `. _ / -`.
- Transaction and sign requests need the session of a prior `connect` from the same origin. Without a callback, a `sign-and-broadcast` takes its origin from that session.
- `session.key` is a secret: never log or show it. On Android, an https `connect` answer opens only in the default browser, so connect from that browser.
- The signer of every message (`caller`, `from_address`, `creator`) must be the wallet's current account.
- The payload is limited to 64 KiB, the request id to 128 characters and `dapp.name` to 64.
- Adena accepts each request id once.

How this example uses it:

1. A request is saved to History as `pending` with its `id` before the page navigates to `adena://request`.
2. The wallet opens the callback URL (the `/mobile` page by default). The page decodes `#response=`, completes the matching entry, and removes the fragment from the browser history.
3. A successful `connect` response stores the account, which the **Use connected** buttons fill in, and its session in `localStorage`, one per account address. Connecting the account again replaces it; **Forget account** and **Clear** delete it. Without a session the page asks you to connect first.
4. A response whose `requestId` was not sent from this browser is kept as *Unmatched* and never stores an account or a session. An unmatched successful `connect` also removes this browser's older session for that address, because the wallet has replaced it: open the page on the phone and tap Connect there.

A Connect opened from a desktop QR code or a copied link is answered on the phone, whose browser did not send it, so it cannot be completed: open this page on the phone and tap Connect there. A desktop browser gets no session this way; to sign from a desktop, connect over the relay.

A `connect` callback must be this site's `/mobile` or `/mobile/example` page (under the base path), because its answer carries the session key.

**Open in Adena** opens a link signed before the click and then prepares the next one, with a new request id. A link older than a minute, or past half of its time to expiry, is rebuilt first.

**Expires in** applies to every request. Transaction and sign requests need 1 to 1440 minutes; `0` leaves the expiry out of Connect only.

The callback must be `https`. For local testing on a device, run `npm run dev:https` and open the LAN URL on the phone (accept the self-signed certificate), or use the deployed page.

### Templates

**Multi-message Transaction** has a `GnoSwap: GNOT → GNS` template. Given a caller and an amount, it fills three messages for `dev.gnoswap`:

1. `gno.land/r/gnoland/wugnot.Deposit` with the amount as `send`
2. `gno.land/r/gnoland/wugnot.Approve` for the router realm address
3. `gno.land/r/gnoswap/router.ExactInSwapRoute` through the `wugnot:GNS` 0.3% pool, with deadline `9999999999` and a minimum received of `0`

A minimum received of `0` disables slippage protection, so the swap executes at any price. Use it for testing only.

Templates are declared on an action (`ActionDef.templates`); see `src/features/mobile/templates`.

### Quick test links

`/mobile/example` lists fixed requests for testing Adena Mobile, each with an **Open in Adena** button, a copyable link and a QR code:

1. Connect Account
2. Send 1 GNOT to `g1ffzxha57dh0qgv9ma5v393ur0zexfvp6lsjpae`
3. Swap 1 GNOT → GNS (the template above, with a minimum received of `0`)

The chain applies to the whole page: `dev.gnoswap` (default), `gnoland-1` or `onyx-1`. GnoSwap uses the same realm paths and `wugnot:GNS` 0.3% pool on all three. On `gnoland-1` the requests move real GNOT.

These settings are URL parameters, so a link opens the page preconfigured:

```
/mobile/example?chain=onyx-1&address=g1...&link=https
```

| Parameter | Value |
| --- | --- |
| `chain` | `dev.gnoswap` (default), `gnoland-1`, `onyx-1`; anything else falls back to the default |
| `address` | Signer of steps 2 and 3; filled from the Connect response, otherwise the saved mobile session |
| `link` | `https` uses `https://adena.app/request`; anything else uses `adena://request` |

The old `/mobile/gnoswap` path redirects here.

Steps 2 and 3 are signed by the connected account and its session, so they are built after Connect, on the same browser. Connect returns to this page. A Connect scanned from a desktop QR code is answered on the phone and cannot be completed there: open this page on the phone and tap Connect there, or use the relay.

Steps 2 and 3 leave out `callback` by default, so after broadcasting Adena Mobile shows the transaction in the app. Check **Return to this page after a broadcast** to send the response back instead. Requests expire after 60 minutes, because the wallet requires `expiresAt` on transactions. Adena accepts each request id once, so every QR code is rebuilt as a new request every 5 seconds and when the page becomes visible again.

## Mobile: relay connection

The page connects to Adena Mobile through the Adena relay with [`@adena-wallet/sdk/mobile`](https://github.com/onbloc/adena-wallet/tree/main/packages/sdk), which does the pairing, the end-to-end encryption and the reconnects. Requests and answers come back to the page that sent them, so it needs no callback.

```ts
import { ADENA_DEV_RELAY_URL, AdenaMobile } from '@adena-wallet/sdk/mobile';

const adena = new AdenaMobile({ dapp: { name: 'My dApp' }, relayUrl: ADENA_DEV_RELAY_URL });

adena.subscribe(({ pairing }) => showQrCode(pairing?.uri));
const { address } = await adena.connect({ chainId: 'dev.gnoswap' });
const { hash } = await adena.signAndBroadcast({ messages });
```

How this example uses it (`src/features/mobile/relay`):

1. **Connect Adena Mobile** in the *Relay connection* card shows a pairing QR for 5 minutes on a computer: scan it with the QR scanner in Adena Mobile, not the phone camera. On the phone that has Adena, the button opens it instead.
2. After the wallet approves, the account is saved like a deep link Connect, and request cards show **Send over relay**. The answer completes the History entry and shows on the card.
3. `sign-transaction`, `sign-and-broadcast` and `sign-arbitrary` go over the relay. The origin in a `sign-arbitrary` proof is then `adena-relay://<host>`, not `https://<host>`: the wallet cannot verify the host of a relay session, so a server has to accept that origin on purpose, and not for anything that grants access.
4. Answers that arrive while the page is reloading or suspended are received when it is back.

The connection requires an https page (`dapp.url` is the origin the wallet shows), so use `npm run dev:https` or the deployed page. Adena Mobile connects only to the relay its build is configured with: debug and QA builds use the dev relay, released builds `wss://relay.adena.app`. The relay uses no deep link session. Its session key is kept in `localStorage`.
