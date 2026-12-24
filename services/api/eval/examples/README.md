# Curated agent examples

`gold.jsonl` holds hand-written, reviewed examples of how Codaq should respond. One JSON object
per line:

```json
{ "id": "...", "category": "...", "mode": "chat|agent", "history": [{"user": "...", "assistant": "..."}],
  "files": {"path": "contents"}, "user": "latest message", "ideal": "the response we want", "notes": "why" }
```

They are used for:

1. **Prompt work.** Reviewing a prompt change against these before running the eval suite.
2. **Few-shot candidates.** If an orchestration change needs examples in the prompt, take them from here.
3. **Fine-tuning data, later.** Only if the eval suite shows prompts and orchestration have stopped
   improving (see `docs/AGENT_QUALITY.md` § Training strategy). No model has been fine-tuned on
   these. Fine-tuning would need several hundred examples like these, reviewed, plus a held-out set.

Rules for adding an example:
- It must be a response you'd be happy to ship, written or edited by a person.
- It must not claim anything the platform didn't verify (no "I tested it", "it's live").
- Never include real secrets, customer code or personal data.
- Don't copy eval cases into this file: the held-out eval split must stay unseen.
