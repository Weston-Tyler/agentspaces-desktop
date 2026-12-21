# Private local relay for a test group

This optional Node tool serves a test group on IPv4 loopback with the installed AgentSpaces TLS listener. The normal Desktop experience needs no relay. This is a signed record exchange check, not a Business workspace, an automatic cross-company tunnel or a durable message archive.

1. Use a private test profile on each endpoint. Verify each participant's public PeerID independently with its operator. For a fresh profile, run the following from the Desktop package using its Node runtime. Set `PROFILE` to the private test profile first. Never initialize fresh keys to repair an existing profile with lost identity files.

   ```sh
   node --input-type=module -e 'import {loadOrCreateIdentity} from "./app/agentspaces-node.mjs"; import {join} from "node:path"; console.log(loadOrCreateIdentity(join(process.argv[1],"fabric-keys")).peerId)' "$PROFILE"
   ```

2. Choose a new private directory outside repositories and synchronized storage. Set `RELAY`, `MEMBER_A` and `MEMBER_B` privately, then initialize once. On every subsequent startup run only the second command.

   ```sh
   node app/local-relay.mjs init "$RELAY" "$MEMBER_A" "$MEMBER_B"
   node app/local-relay.mjs start "$RELAY" 7500
   ```

3. In the Desktop sample workspace open **Settings → AgentSpaces fabric**. Choose pinned TLS. Enter the reported port, seed PeerID, signed founding document and group ID. Keep the workspace observation option off. Verify both public fingerprints out of band. Never send the relay directory or keys.
4. Stop the test listener when done. Preserve its complete directory privately. On restart the same identity and membership are required. To remove a member, stop the relay, remove its exact public ID from the member list in the private group file and restart. The list enforces admission at this relay only. It does not rotate keys or recall copies. A missing, mismatched or unreadable group needs owner recovery from a trusted backup. Do not create a replacement group over it.

The listener is never exposed on a LAN by this tool. There is no startup service or automatic connection to a user's saved chats. The service keeps membership and founding across restarts. Its traffic is ephemeral. A client socket alone does not prove admission. Verify a signed read on the other endpoint. Run `node --test test/local-relay.test.mjs` for two approved clients, a denied third peer, restart and damaged-state checks.
