"""How closely each recording matches its text: reads [{"wav","text"}] on
stdin, prints one 0-1 number for each. Used by worker.ts, because a voice
model now and then skips a line or makes up a word."""
import difflib, json, re, sys

import mlx_whisper

norm = lambda s: re.sub(r"[^a-z0-9]+", " ", re.sub(r"['’]", "", s.lower())).split()
out = []
for job in json.load(sys.stdin):
    heard = mlx_whisper.transcribe(job["wav"], path_or_hf_repo="mlx-community/whisper-large-v3-turbo", language="en", condition_on_previous_text=False)["text"]
    out.append(round(difflib.SequenceMatcher(None, norm(job["text"]), norm(heard), autojunk=False).ratio(), 3))
print(json.dumps(out))
