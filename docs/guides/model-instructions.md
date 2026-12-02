# Model-specific instructions

Zyra’s shared prompt sets the behavior and the selected speaking style sets the voice. Use an optional model note for a behavior you can reproduce on one model, such as repeating progress updates in its final answer. Keep workspace rules in `AGENTS.md`.

Create `.zyra/model-instructions.json` in the active runtime’s **data root** (the directory set by `ZYRA_DATA_ROOT`), not in the current project. The runtime data root is profile-specific in Desktop. Example file:

```json
{
  "openai-codex/gpt-6.2-sol": "Make the final reply understandable with the work timeline collapsed. Include findings the user needs and skip routine play-by-play."
}
```

Each key is the exact, case-sensitive `provider/model-id`. Zyra uses only the entry for the actual model serving the request. No overrides ship by default. Edit or remove an entry to change the next request without restarting a runtime that supports this feature. A missing or malformed file, a non-string or empty note, and a note over 2,000 characters are ignored. The file can be up to 64 KiB.

The note supplements the shared guide. Follow the selected speaking style, applicable workspace instructions, and user request. Permissions and required batch headings still apply. The file stays local, but the matching text is **sent to the model provider** in the request, so leave credentials and private data out of it. Workspace-local copies are not loaded, and the note is not saved in the chat transcript.

Run `node scripts/test-zyra-model-instructions.mjs` for the source regression. It captures actual runtime requests with a synthetic provider, without using a live model or the installed app.
