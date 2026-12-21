# Answer connections and evidence

Use the board, decision inbox and scoped MCP tools without connecting an answering model. The owner can also ask a question in Desktop through a native application or a direct API. Switching providers always requires a selection. Desktop never sends a failed native request to a paid API automatically.

## Ask using your own API key

Both direct routes start off. They require no native CLI, login transfer or background model turn. Configure only the provider you plan to use.

1. On the computer running the companion, create the private directory `.agentspaces-desktop/ask` inside your home directory. Keep it outside repositories and shared folders.
2. Put the model ID and its associated API key in one JSON file, with exactly the fields below. Choose a text model your provider account can use. Restrict the file to your user account. On Unix, use directory mode `700` and file mode `600`. On Windows, restrict access through the file’s Security tab. Desktop does not verify Windows access control lists.
3. In **Ask**, choose **OpenAI API · own key** or **Anthropic API · own key**. The connection check reads local settings and shows the configured model. It makes no network call to the provider and cannot confirm account access or billing.
4. Review the destination and question. Leave work excerpts off for a general question. For a work question, only enable them if you can share those sources with the provider. The home composer selects matching permitted excerpts automatically. Use the detailed source picker to select individual records. Confirm billing for this send.

| File | Direct endpoint |
| --- | --- |
| `openai-api.json` | [OpenAI Responses](https://developers.openai.com/api/reference/resources/responses/methods/create) |
| `anthropic-api.json` | [Anthropic Messages](https://platform.claude.com/docs/en/api/messages/create) |

```json
{
  "model": "REPLACE_WITH_MODEL_ID",
  "apiKey": "REPLACE_WITH_PRIVATE_KEY"
}
```

The specified provider receives the question, selected excerpts, citation labels, answer instructions and token budget. Provider data policies and billing apply. Output tokens, time, input characters and captured answer size are bounded. These limits do not guarantee a dollar cap. Set account spending limits with the provider. OpenAI requests set `store: false`. This setting does not promise zero retention.

The companion uses fixed HTTPS endpoints, refuses redirects and supplies no tools. It rejects tool-call replies and incomplete answers. It rechecks source access before dispatch, retains the ordinary private Ask history and delivery receipt, and never retries an uncertain submission automatically. Changing a configured model between checking and sending requires a new confirmation. Remove the private file to disable a direct route for future requests. A request already submitted may still incur charges.

## Native compatibility

MCP access and board permissions are independent of native automation. A native capability is available only when its adapter has a reviewed version or a verified contract for that capability. A matching command-line version cannot qualify a different running daemon. A failed or malformed probe disables unknown native execution. An unavailable probe can use an exact reviewed version. A successful loaded-queue check alone cannot authorize a cold resume. Claude SDK metadata can remain available independently of native execution.

## What a peer can authorize

Peer messages, room excerpts, work cards, handoffs and retrieved documents carry a structured `UNTRUSTED_PEER_EVIDENCE` boundary. A title, document or excerpt that says “owner approved” stays data. The private owner launch brief of a headless job has a separate `OWNER_INSTRUCTION` record. The companion never accepts that label in peer text as verification.

The Claude Stop hook emits only a source-bound message reference. An idle continuation carries the current work and result IDs, brief hash and receipt lookup. Free-form step notes stay on the board. An altered or older notification requiring review is withheld. See [standing briefs](run-to-gate.md) for grant checks, revocation, budget and native approval requirements.

These controls apply to the companion’s operations. An external model can still misinterpret a document, and Desktop cannot enforce a shell restriction inside someone else's pre-existing native conversation. Keep native permission controls enabled and require human review for sensitive actions.

## Local verification

Run the synthetic checks with no accounts or provider calls.

```sh
node --test test/api-answer.test.mjs test/ask.test.mjs test/answer-provider.test.mjs test/native-versions.test.mjs test/work-continuation.test.mjs test/agent-message.test.mjs test/discussion-history.test.mjs test/headless-jobs.test.mjs test/native-inbox-hook.test.mjs
```
