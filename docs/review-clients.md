# Pair a local review client

Use this route when an editor or assistant can run a local MCP server over standard input and output. A paired client can check its connection, list handoffs you share with it and return an answer. It cannot register a chat, start or interrupt a turn, send room messages, browse work items or approve work.

All chats that can use this particular connector share its access. Use a different pairing for each trust boundary. For a private question meant for a specific conversation, use a verified native route instead.

## Set up

1. Open AgentSpaces Desktop and choose the active project profile on the computer running the companion. Use the owner account on that same computer.
2. From the application directory with Node 24 and the application dependencies installed, run the command below. Replace the state directory with your companion's private state directory. If you already set `AGENTSPACES_STATE`, omit `--state` and its value.
3. Open your client’s local MCP settings and add a new stdio server using the command and arguments printed by the installer. Some clients accept the printed JSON directly. Preserve existing entries. Keep this configuration local.
4. In the client, call `agentspaces_connection_status`. Confirm the expected client name and `connected: true`. The two fields `threadRegistered: false` and `wake: false` are expected for this route.

```sh
node scripts/pair-review-client.mjs --state "/path/to/private/state" --client gemini --label "Review desk"
```

Run `node scripts/pair-review-client.mjs --help` for the available labels. Choose `mcp` for another compatible local client. The label identifies the pairing for your own records. It does not establish the identity of the application or certify any vendor version. Browser-only clients that require a public server cannot use this local configuration.

The setup command checks the running companion, creates a review-only credential and prints a launch configuration with local file paths. Credentials stay in the private user directory. Repeating the command verifies and refreshes that pairing without creating another one. The command never edits the other application's settings.

## Share a question and review its answer

Save a handoff in Coordinator without naming a native recipient. Check the exact text and evidence before sharing. Choose the paired device and confirm. The client can now call `list_shared_handoffs`. Only current, explicitly shared handoffs for that device and profile are visible. No model is started and no reminder is sent.

To reply, call `return_handoff_answer` with the returned `id` and an `answer`. Optional `evidence` and `disputes` fields let the reviewer explain the result. The owner sees the answer on the original work item with its pairing label and unverified chat attribution. The owner still decides what to accept. The same client type can return one answer per revision, even across multiple devices. Repeating the same answer is safe. A changed answer requires a new request.

Shared reviews expire after 24 hours, become inaccessible if the underlying handoff changes and can be withdrawn sooner. Withdrawal cannot erase content a client has already received. Check the client's own retention and data-use policy before sending any proprietary material.

## Disconnect

Withdraw any handoffs you want to close. Run the setup command with the same state and client plus `--unpair`, then remove the launch entry in the client. Unpairing invalidates that device and all its share links. Existing answers stay on the work item for review.

```sh
node scripts/pair-review-client.mjs --state "/path/to/private/state" --client gemini --unpair
```

If the companion address changes, repeat setup against its current private state directory. If the selected profile or device differs, setup refuses to replace the saved credential. Restore the original profile or revoke its device before pairing again. Never send a device file, a companion administrator credential or a machine-specific configuration to another person or a source repository.
