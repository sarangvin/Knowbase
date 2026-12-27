# Listening to a note

1. **Trigger.** Somebody, signed in or not, presses Listen: beside Description
   in their own collection, under the title in a library collection.
2. **Steps.**
   - `src/features/reader/ListenButton.tsx` knows from `GET /api/voice?path=`
     whether there is a recording. If so it plays.
   - If not, `POST /api/voice {path, next}` queues this note and the one after
     it (`backend/src/voice/voiceovers.ts`), and the button checks every 20
     seconds while the page is open. Playing a recorded note also queues the
     next one if it has none.
   - Two recorders work through the queue, by the rules in
     `backend/src/voice/work.ts`. `worker.ts` runs on the owner's Mac,
     `hp/worker.py` on the HP laptop, which is given a note only when the Mac
     has left it waiting: asleep, shut, or busy with a video's voiceover. Both watch `GET /api/voice/queue`,
     which Vercel answers from its cache until a press clears it.
   - Every note is recorded twice: a **fast** version (LuxTTS) so it can be
     played soon, then a **good** one (Qwen 1.7B) that replaces it. Fast ones
     go first, also in the middle of a good one, and notes somebody pressed
     play on go before ones only lined up.
   - Each paragraph is transcribed and compared with its text, and recorded
     again if it does not match. A note the fast model cannot read goes
     straight to the good one.
   - The replacement waits while somebody is playing the note. The recording it
     replaced is deleted a day later, for pages that were already open.

   | 90 s of audio | fast | good |
   |---|---|---|
   | Mac | 20 s | 4-6 min |
   | HP | 5 min, and a minute first for the Mac | about an hour |

3. **Writes.** `voiceovers`, one row per library note: the text read, the
   status, the address, which version it is, and which recorder holds it. The audio is in Blob under `voice/`. `voice_log`
   (`backend/src/voice/log.ts`): who played what and how far they got, and who
   asked for a recording. Shown in the admin Listening tab, kept 90 days.
4. **Limits** (`voiceovers.ts`, `work.ts`). Twenty recordings queued per
   reader in 24 hours, forty waiting at once, 900 MB stored in all: going over
   Vercel's free 1 GB blocks every recording for thirty days.
5. **Invariants.**
   - Only library notes, and only the library's text. Anything else would let a
     reader have their own words spoken in the owner's voice.
   - The text is kept with the recording. A note that has been rewritten counts
     as having none.
   - Nothing on Vercel makes audio or waits for it.
   - The HP has a key for `/api/voice/work` and nothing else: no database, no
     storage. The Mac goes to both directly.
6. **Known gaps.** With both laptops off the queue waits. A press during a good
   version on the Mac waits for its current paragraph, up to a minute. On
   battery the HP makes only fast versions. A note that never reached the
   library has no Listen button.

Setting up the Mac: `npx vercel env pull .env.vercel`, LuxTTS and Qwen 1.7B
downloaded in Voicebox, then `scripts/voice-worker.sh install`. Log:
`~/Library/Logs/rabbithole-voiceover.log`.

Setting up the HP, in `%LOCALAPPDATA%\rabbithole-voice`: `venv` from
`hp/requirements.txt`; `models\` with `luxtts` (YatharthS/LuxTTS), `qwen-1.7B`
(Qwen/Qwen3-TTS-12Hz-1.7B-Base) and `whisper-base`; `worker.py`, `install.ps1`,
the voice samples it lists, and `key.txt` with the same key as
`VOICE_WORKER_KEY` on Vercel, which also needs `BLOB_READ_WRITE_TOKEN`. Then
`install.ps1`. Log: `worker.log` in that folder.
