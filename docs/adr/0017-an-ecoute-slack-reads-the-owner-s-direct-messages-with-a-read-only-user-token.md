---
status: accepted
date: 2026-12-23
---

# An écoute Slack reads the owner's direct messages with a read-only user token

An agent waiting for a colleague's answer misses it when the colleague answers the owner in a direct message: Slack never shows a bot a conversation between two people. We decide: the bot token stays what listens in channels and the only one that posts, and the app also gets a user token limited to READING the owner's direct messages. A message is dropped at once unless its author is awaited by an active écoute.

## Considered options

- **The owner's full access (every channel and direct message)** — rejected: no invitation needed, but the stored token reads everything the owner reads.
- **The bot token alone** — rejected: answers sent to the owner in a direct message are never seen, which the owner found too costly.

## Consequences

- Orchestra stores a token that can read all the owner's direct messages; it is kept in the keyring like the other Slack tokens.
- While an écoute is active, the agent reads everything an awaited person writes to the owner, related or not. Since 2026-12-31 only for an écoute opened with `--dm` (off by default): an unrelated private message had woken an agent.
- The owner's messages to colleagues now arrive as events. Only the conversation between the owner and the bot may start a demande; reading any direct message by the owner as one would start a workspace at each message to a colleague.
- Nothing is ever posted in the owner's conversation with a colleague.
