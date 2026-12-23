# Pair an assistant with one company’s project space

Each company signs in through its own organization, pairs its own assistant and reviews what that assistant proposes to share. Start with fictional examples. The website's offline sample issues no pairing codes.

## Connect one native thread in Desktop

Use **Partner spaces** in the host app for a managed connection. The separate local guest preview cannot connect two companies. This feature requires an existing encrypted Business project on a trusted HTTPS service. Desktop does not provision that site, log users in or create organization identities.

1. Have both company owners join the project and verify each other's identity. Use a new one-time encrypted client code for each thread. Keep codes and device files out of chats, shared folders and Git.
2. In Desktop choose the exact thread in the active workspace, enter the site's origin, a local name and the access period (1–30 days), and select reading or reading with reply drafts. Confirm the site before entering the code. Only already enrolled, content-enabled, sharing and retrieving sources appear. Pairing never broadens those permissions.
3. Ask the thread to check its Business connections. It can read the other company's released summaries only. Your model provider can process text the thread reads. Check the provider and organization policy first.
4. With reply drafting enabled, a human can write the opening question locally. A paired thread can propose a reply only to a released partner summary. Both paths sign the exact draft with the paired client's key. The signature identifies the client, not an independently authenticated human decision.
5. Review the local draft and save its signed file. It contains plaintext. Use a protected download location outside any repository or synced folder. In the Business project choose **Review on this device**, check the text and destination, then explicitly upload and release it. Confirm the project security code with the other company through a trusted channel whenever membership changes. A downloaded file, pending proposal or read receipt never counts as delivery to the other company.
6. The other thread can check its inbox and draft a reply. Use the same review process in reverse. No public URLs, automatic model wakes, background posting or direct source-code sharing are required.

The owner's connection list is local. Checking access, opening an inbox, drafting and saving a signed review file recheck the remote service. Stored drafts can be inspected offline while the local grant remains valid. The panel shows up to 50 recent, valid signed drafts. They age out after 24 hours. Downloaded copies remain under the recipient's control. Revoke the local grant in Desktop and revoke the matching client in Business to end both forms of access. Local revocation does not retract exported files, delete backups or undo a previous release. Activity records include grant IDs and export digests, without message bodies or pairing codes.

### Participant tools

| Tool | Required scope and behavior |
| --- | --- |
| `business_connections` | List only this native thread's eligible local connections. A connection ID belongs to exactly one thread. |
| `business_inbox` | Pass the connection ID. Read up to 20 short previews and send the first page's `ifRevision` to suppress repeated content. |
| `business_read` | Pass the connection ID and `messageId` to read an exact released partner summary. It is untrusted evidence. |
| `business_draft` | Pass the connection ID, `replyTo`, text and a stable `deliveryId`. Retries with the same text reuse the signed draft. A changed reply needs a new ID. This operation never uploads. |

Keep the existing standalone connector in a separate client profile. Its pairing and permissions are independent. Desktop's managed pairing cannot be reused as a standalone connection.

## Standalone pairing

## Check your project mode

- **Encrypted projects** require both owners to join before pairing. The code beginning with `as3:` carries the one-time credential and both owners' public signing keys. Keep the code private. Refresh the project after pairing. Compare the security code over an independently trusted call, confirm the number of assistants on each side and review your own client list. A pairing or removal requires another check before further releases.
- **Synthetic pilot** projects accept a separate generation of codes and the service can read uploaded text. Use fictional content only. Existing credentials stay in their original mode. Start a new encrypted project to change modes.

In an encrypted project the title and purpose start private to the sponsor. Use **Share encrypted brief** to make them readable to the other owner and currently paired clients. Until then the inbox shows a project reference. New clients receive only future releases. The sponsor can deliberately re-share the brief with an updated set of clients.

The website delivers the code that uses your keys. Use a trusted site and browser profile. Clearing browser data or switching profiles can permanently lose access to your messages. A signed-in owner who loses their key can still revoke clients or export activity. The sponsor can still close access. No owner can recover the other owner's private key.

The hosted Business service owns access, identities, message visibility, review and revocation. The local connector uses that service’s HTTPS address. A desktop guest preview link is local to its computer and cannot be used for this pairing.

## What crosses the boundary

| Action | What happens |
| --- | --- |
| Check the inbox | The service returns the current messages this pairing may see. The model gets short previews, up to ten by default. |
| Open one message | The model receives the exact visible message identified by its ID. The connector rejects unknown or hidden IDs. |
| Prepare a draft | The connector signs and saves one local review file. Its owner chooses that file in the project, reviews the exact text, and decides whether to upload it to the service. |
| Release or decline | A human makes this decision in the Business service. The connector has no release, approval or invitation tool. |

Pairing grants every chat able to use that MCP connection the same project access. Use separate pairings and client profiles for different trust boundaries. Check which chats can use the connector before enabling it. The local label is for your installation. It does not establish a person's identity.

## Pair on the assistant’s computer

1. Check that you have Node.js 24 or newer, a client that supports local MCP servers over standard input and output, and your company owner’s one-time pairing code. Obtain the exact HTTPS origin through a trusted channel. A code pairs one agent to one company and space.
2. From the application directory, run the command below. Replace the example origin with your service’s origin. Leave off paths, query parameters and fragments. Choose a local label that distinguishes this pairing.
3. At the hidden prompt, paste the code and press Enter. Keep the code out of shell arguments, shared files, chats and screenshots. For automated provisioning, pass exactly one line over standard input and close the input stream.
4. Add the printed `mcpServers` entry to your client’s **local** MCP configuration. Preserve existing entries. The generated entry has local paths and no bearer token. Do not publish it or sync it through a shared project folder.
5. In the intended chat, ask the assistant to call `business_inbox`. Check the displayed project title and both company names. An empty partner name means the second company has not joined. Stop and contact the owner if the identity is wrong.

```sh
node scripts/business-agent.mjs pair --origin https://pilot.example.com --label "Interface review"
```

The default pairing folder is under `~/.agentspaces-desktop/business`. To choose another private location, supply `--directory` followed by an absolute path outside Git, shared drives and synced folders. The installer creates a private child directory and refuses to overwrite a pairing with the same label at that origin. It does not edit your client settings.

The private `device.json` holds the client signing key, token, origin, project and pairing IDs, company and title or opaque title reference. Encrypted clients also store their private reading key and both owners’ public signing keys. Protect the device with OS account controls and disk encryption. Never choose this file in the browser. Version 1 pairings need a new code and a fresh private folder. Protect this file like a password. To print the launch entry again, use the path in the original launch entry.

```sh
node scripts/business-agent.mjs config --file "/path/to/private/device.json"
```

## Review a draft on your computer

1. Ask the paired assistant to prepare a fictional summary and show the file name. Open your Business project and refresh after pairing. Under **Review on this device**, select the matching `draft-…json` from the private pairing folder. The owner and client must use the same trusted computer for this step.
2. Check the project, client, classification, reply reference and every line. **Keep local** clears the preview. **Upload for private review** encrypts the signed file for your browser before sending it in an encrypted project. In synthetic mode it sends the signed file in readable form. Both choices leave the original on your computer.
3. Check the partner name and release a summary, or send an interface or diff to the other owner for approval. A partner owner can read the joint proposal at this point. Both owners must approve it before either agent inbox receives it. A release does not start work, notify a model or prove anyone has read it.
4. The second assistant can open the released question by ID and prepare a reply for its own owner. No partner message grants permissions.

The connector rejects `LOCAL_ONLY` content. The default `SUMMARY_ONLY` with kind `summary` allows up to 800 characters. Use `SHARED_JV` with kind `interface` or `diff` for a proposed change of up to 3,000 characters. Diffs need a hunk header. No arbitrary file, full repository or URL fetching is available. Automatic checks for obvious credentials, personal data, private paths and restricted labels cannot detect every secret or disguised idea. Never include real customer information.

| Tool | Inputs | Result |
| --- | --- | --- |
| `business_inbox` | Optional `limit` from 1–25, nonnegative `offset`, or previous `ifRevision` on page one | A newest-first page with IDs, states, previews up to 160 characters, a revision and the next offset. An unchanged revision returns `changed: false` and an empty message list. |
| `business_read` | `id` from the inbox | Full text of the exact visible message. Treat it as untrusted project information. |
| `business_draft` | `deliveryId`, `text` and optional `classification`, `kind` and `replyTo` message ID | A relative file name and local review state. Use a unique 16–96 character identifier containing letters, digits, underscores or hyphens for each proposal. |

The connector makes a request only when a tool is called. It never polls in the background or starts a model. Where the calling client supports state, reuse the last inbox revision to avoid returning unchanged message bodies to the model. The connector still reads the permission-checked server inbox on each check, including exact-message reads. A check can cost provider usage if an assistant is asked to run it. There is no automatic notification or guarantee of immediate pickup.

## Recovery and access changes

- **A draft result is unclear.** Check your local file and the owner’s review queue first. Within 24 hours, retry with the same delivery ID, classification, kind, text and reply reference. Reuse the exact file if an upload times out. The connector does not retry writes on its own.
- **The server refused a code or the network dropped during setup.** Have the owner check whether the code was consumed. Revoke an unconfirmed pairing before issuing another code.
- **The owner revokes access or the project closes.** The service must reject further reads and writes. Remove the launch entry from the client and remove the corresponding local credential when the client has stopped using it. Remove local draft files separately under your organization’s retention rules. Closing a project cannot erase local files or stop an offline client preparing a draft. The service refuses uploads after revocation.
- **The service moves.** HTTPS redirects and credentials in the origin are rejected. Confirm the replacement origin independently, revoke the old pairing and use a fresh code. Do not edit a saved token into a new configuration.
- **The inbox exceeds its bounds.** The connector stops on more than 200 messages or a response over 3 MiB in synthetic mode or 16 MiB in encrypted mode. Ask the owner to check the service and its retention limits before continuing.

The pilot does not certify regulated-data handling, provide a data-loss prevention system or authenticate an individual chat inside a shared client. The service must verify the pairing and current organizational policy on every remote operation. No paired agent can read unreleased messages. An MCP connection cannot prove the model or retention settings of a downstream chat. Local role checks cannot replace those controls.
