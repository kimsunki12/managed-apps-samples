---
name: viva-engage
description: |
  Finds and works with Viva Engage (formerly Yammer) conversations, communities, and people
  through the Viva Engage connector. Use when the user asks to "search Viva Engage",
  "find Engage posts about ...", "what's new in my Engage feed", "summarize this Engage thread",
  "which communities am I in", "show recent posts in the ... community", "unanswered questions in ...",
  "who is ... on Engage", "what did ... post on Engage", "post this to Engage", "reply on Engage",
  "like that post", or Korean requests such as "Engage에서 찾아줘", "Viva Engage 피드 요약",
  "커뮤니티 게시물 보여줘", "엔게이지에 게시해줘", "스레드에 답글 달아줘".
license: MIT
metadata:
  author: Viva Engage Cowork Plugin
  version: "0.1.0"
---

# Viva Engage

Use the **Viva Engage** connector tools to read and (if enabled) act on Viva Engage as the signed-in user.
Every call runs with the user's own permissions; private communities and direct messages are only
visible if the user can already see them.

## Tools

| Need | Tool |
|------|------|
| Keyword search across posts, people, communities, topics | `search` |
| Recent conversations from the user's feed | `get_home_feed` |
| Messages sent to the user (mentions, replies, DMs) | `get_inbox_posts` (`filter`: `all` or `direct_messages`) |
| Full conversation with replies | `get_conversation_by_id` (`thread_id`) |
| Communities the user belongs to / all public communities | `get_communities` (`scope`: `mine` or `company_wide`) |
| Conversations in one community (optionally unanswered only) | `get_community_posts` |
| A person's profile | `get_user_profile` (`user_id` or `email`) |
| A person's recent posts | `get_user_posts` |
| Threads the user has posted or replied in | `get_user_participated_threads` |
| Download a file attached to a post | `download_attachment` (`thread_id`, `attachment_id`) |
| Formatting rules before writing | `get_message_body_formatting_guidelines` |
| Start a conversation / announcement / private message | `create_conversation` |
| Reply in a conversation | `reply_in_thread` |
| Attach a file or link to a new post or reply | `upload_attachment` |
| Like or unlike a message | `add_message_reaction` |

Write tools (`create_conversation`, `reply_in_thread`, `upload_attachment`, `add_message_reaction`) appear only
when the administrator has enabled them on the server.

## Workflows

### Find and summarize
1. Call `search` with focused keywords (2–4 words). Narrow with `types` (for example `["threads"]` or `["users"]`).
2. For each relevant thread, call `get_conversation_by_id` to read the replies before summarizing.
3. Summarize with the community name, author, date, and the `web_url` link for each conversation.

### Catch up on a community
1. If the user gives a community name, call `get_communities` (`scope: "mine"`, then `company_wide` if not found) to get its `id`.
2. Call `get_community_posts` with that `community_id`. Use `unanswered_only: true` for "unanswered questions".
3. Page with `older_than` = `next_older_than` while `has_more` is true and the user needs more.

### Catch up on my activity
- "What's new": `get_home_feed`. "What needs my attention": `get_inbox_posts`. "Where did I post": `get_user_participated_threads`.

### Post or reply (write tools)
1. Call `get_message_body_formatting_guidelines` once per session before drafting.
2. Draft the message and **show the exact text, destination (community, thread, or recipients), and any attachments to the user. Do not call a write tool until the user explicitly confirms.**
3. For files, call `upload_attachment` first (base64 `file` + `file_name`, max 4 MB; or `url` for a link) and pass the returned `attachment_id` in `attachment_ids`.
4. Call `create_conversation` (`conversation_type`: `community_post` or `announcement` with a `title`) or `reply_in_thread` (`replied_to_id`).
5. Report back with the `web_url` of the created message.

## Output format

For lists of conversations, use a table:

| Date | Community | Author | Summary | Link |
|------|-----------|--------|---------|------|
| 2025-10-02 | Sales Champions | David Choi | Fabrikam deal closed; thanks Product team | [Open](https://…) |

Always cite the `web_url` for each conversation you summarize. Keep message quotes short.

## Limits

- The public Viva Engage API does not provide: unread filters, favorite communities, trending themes, events,
  campaigns, storylines, scheduled posts, recommendations, editing posts, marking best replies, bookmarking,
  muting, pinning, or featuring. If asked, explain that this action isn't available through the connector and
  offer the closest supported alternative (for example, give the `web_url` so the user can do it in Viva Engage).
- Only `like` reactions are supported. Only `community_post` and `announcement` conversation types are supported.
- The API is rate limited; avoid unnecessary repeated calls and prefer `search` over paging through large feeds.
- If a tool returns a consent or permission error, ask the user to contact their administrator (admin consent for
  the Viva Engage connector is required, and the Viva Engage network must be in native mode).
