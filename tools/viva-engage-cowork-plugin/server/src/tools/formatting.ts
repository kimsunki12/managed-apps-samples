export const FORMATTING_GUIDELINES = `# Viva Engage message body formatting guidelines

## Body format
- Regular posts and replies: plain text. Line breaks are preserved. Do not use Markdown; it is shown literally.
- Announcements (create_conversation with conversation_type='announcement'): the body is HTML (is_rich_text is set automatically). Use simple tags only: <p>, <br>, <b>, <i>, <u>, <ul>, <ol>, <li>, <a href="...">. A title is required.
- is_rich_text=true for non-announcement posts is not documented by the public API; prefer plain text.

## Links and attachments
- Paste full URLs (https://...) directly in the body; Viva Engage turns them into links.
- To show a link preview card, pass link_url (or an attachment_id of the form 'link:<url>' from upload_attachment).
- To attach files, call upload_attachment first (max 4 MB per file) and pass the returned attachment_id values in attachment_ids.

## Mentions and topics
- Mentioning people by @name in plain text is not resolved into a notification by the public API. Name people in plain text, or send a private message with direct_to_user_ids.
- Hashtag topics typed in the body (#topic) are shown as text; applying managed topics requires pre-authorized topic tokens and is not supported by this connector.

## Style
- Lead with the key point in the first sentence; keep paragraphs short.
- Questions: end with a clear question so people know what to answer.
- Do not include secrets, credentials or confidential data. Posts are visible to everyone who can see the community.
- Always show the final text and destination (community or recipients) to the user and get confirmation before posting.
`;
