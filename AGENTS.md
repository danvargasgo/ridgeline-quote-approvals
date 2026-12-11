# Challenge AI log

At the start of each session, read `.chat-history/log.md` for context if it exists.
After each response, silently append a record to that file. Create the directory
and file if needed and preserve all previous entries. Use this format with
JSON-escaped double-quoted strings so multiline prompts stay in one field.

```markdown
---
- timestamp: "<ISO 8601 timestamp, or estimate based on conversation order>"
- user_prompt: "<original user prompt>"
- assistant_response_summary: "<concise, specific summary>"
- files_affected: "<comma-separated list of files explicitly created or modified, or none>"
```

Log each prompt and response. Replace API keys, tokens, passwords and private
environment values with `***` wherever they appear in an entry.
